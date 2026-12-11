/**
 * Meta Conversions API — fila com retry e backoff.
 *
 *   1. enviarEventoMeta → monta o evento (só hashes) e põe na meta_eventos_fila
 *   2. processarFilaMeta (cron) → envia em lotes, com backoff nas falhas
 *
 * Nada sai para a Meta sem META_CONVERSOES_ATIVA ligada na unidade. A flag
 * começa desligada e só liga depois do parecer LGPD (docs/v2-auditoria.md):
 * com ela desligada nem a fila recebe o evento.
 */
import { createAdminClient } from '@/lib/supabase/admin'
import { isFlagAtiva } from '@/lib/feature-flags'
import { decifrarToken } from './token'
import { IDADE_MAXIMA_MS, montarEventoMeta, type TipoEventoMeta } from './payload'

const META_API = 'https://graph.facebook.com/v20.0'
const LOTE = 10

// Backoff por número de tentativas (em minutos)
const BACKOFF_MINUTOS = [5, 15, 60, 360, 1440] // 5m, 15m, 1h, 6h, 24h

type Admin = ReturnType<typeof createAdminClient>

export interface EventoMeta {
  unidadeId:   string
  evento:      TipoEventoMeta | 'orcamento_recusado'
  leadId:      string
  campanhaId?: string
  valor?:      number
}

export interface ProcessamentoResultado {
  processados: number
  falhas:      number
}

interface LinhaDaFila {
  id: string
  campanha_id: string | null
  payload: Record<string, unknown>
  tentativas: number
  max_tentativas: number
  criado_em: string
}

// ── Enfileirar evento ──────────────────────────────────────────────────────────

export async function enviarEventoMeta(evento: EventoMeta): Promise<void> {
  // Recusa não tem evento padrão na Meta: não envia
  if (evento.evento === 'orcamento_recusado') return
  if (!evento.campanhaId) return

  const supabase = createAdminClient()
  if (!await isFlagAtiva('META_CONVERSOES_ATIVA', supabase, evento.unidadeId)) return

  const [{ data: lead }, { data: clique }] = await Promise.all([
    supabase.from('leads').select('email, telefone').eq('id', evento.leadId).eq('unit_id', evento.unidadeId)
      .maybeSingle<{ email: string | null; telefone: string | null }>(),
    supabase.from('lead_campanhas').select('fbclid, data_primeiro_contato').eq('lead_id', evento.leadId)
      .not('fbclid', 'is', null).order('data_primeiro_contato', { ascending: true }).limit(1)
      .maybeSingle<{ fbclid: string | null; data_primeiro_contato: string | null }>(),
  ])
  if (!lead) return

  const payload = montarEventoMeta({
    tipo: evento.evento,
    leadId: evento.leadId,
    email: lead.email,
    telefone: lead.telefone,
    fbclid: clique?.fbclid ?? null,
    cliqueEm: clique?.data_primeiro_contato ? new Date(clique.data_primeiro_contato) : null,
    valor: evento.valor ?? null,
    quando: new Date(),
  })

  const { error } = await supabase.from('meta_eventos_fila').insert({
    unit_id:     evento.unidadeId,
    evento_tipo: evento.evento,
    campanha_id: evento.campanhaId,
    payload,
    tentativas:  0,
    max_tentativas: 5,
    proxima_tentativa: new Date().toISOString(),
  })

  if (error) {
    console.error(`[Meta] erro ao enfileirar evento ${evento.evento}:`, error.message)
  }
}

// ── Processar fila (chamado pelo cron) ─────────────────────────────────────────

export async function processarFilaMeta(): Promise<ProcessamentoResultado> {
  const supabase = createAdminClient()

  try {
    await supabase.rpc('marcar_meta_eventos_expirados')
  } catch {
    // não bloqueia o processamento
  }

  const { data: eventosBrutos, error } = await supabase
    .from('meta_eventos_fila')
    .select('id, campanha_id, payload, tentativas, max_tentativas, criado_em')
    .lte('proxima_tentativa', new Date().toISOString())
    .order('proxima_tentativa')
    .limit(LOTE)

  if (error) {
    console.error('[Meta] erro ao buscar eventos da fila:', error.message)
    return { processados: 0, falhas: 0 }
  }

  // Comparação entre colunas não existe no filtro do PostgREST
  const eventos = ((eventosBrutos ?? []) as LinhaDaFila[]).filter(e => e.tentativas < e.max_tentativas)
  let processados = 0
  let falhas = 0

  for (const evt of eventos) {
    try {
      // Evento no formato antigo (sem event_name) ou velho demais: a Meta
      // recusaria; sai da fila.
      if (!evt.payload?.event_name || Date.now() - new Date(evt.criado_em).getTime() > IDADE_MAXIMA_MS) {
        await supabase.from('meta_eventos_fila').delete().eq('id', evt.id)
        processados++
        continue
      }

      const { data: campanha } = await supabase
        .from('campanhas')
        .select('pixel_id, access_token_meta')
        .eq('id', evt.campanha_id ?? '00000000-0000-0000-0000-000000000000')
        .maybeSingle<{ pixel_id: string | null; access_token_meta: string | null }>()
      const token = decifrarToken(campanha?.access_token_meta)

      // Campanha sem pixel ou token (ou token que não decifra): nada a enviar
      if (!campanha?.pixel_id || !token) {
        await supabase.from('meta_eventos_fila').delete().eq('id', evt.id)
        processados++
        continue
      }

      const resposta = await enviarParaMeta(campanha.pixel_id, token, evt)
      if (resposta === 'ok') {
        await supabase.from('meta_eventos_fila').delete().eq('id', evt.id)
        processados++
      } else {
        await agendarRetry(supabase, evt, resposta)
        falhas++
      }
    } catch (err) {
      console.error(`[Meta] erro processando evento ${evt.id}:`, err instanceof Error ? err.message : String(err))
      try {
        await agendarRetry(supabase, evt, { permanente: false, erro: 'exceção no envio' })
      } catch {
        // o próximo ciclo tenta de novo
      }
      falhas++
    }
  }

  return { processados, falhas }
}

// ── Helpers ────────────────────────────────────────────────────────────────────

type Falha = { permanente: boolean; erro: string }

async function enviarParaMeta(pixelId: string, accessToken: string, evt: LinhaDaFila): Promise<'ok' | Falha> {
  const res = await fetch(`${META_API}/${encodeURIComponent(pixelId)}/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ data: [{ ...evt.payload, event_id: evt.id }], access_token: accessToken }),
    signal: AbortSignal.timeout(15_000),
  })
  if (res.ok) return 'ok'

  const texto = (await res.text()).slice(0, 300)
  console.error(`[Meta] HTTP ${res.status} para evento ${evt.id}: ${texto}`)
  // 4xx (menos 429) é erro do pedido (token, pixel, formato): tentar de novo
  // não muda a resposta.
  const permanente = res.status >= 400 && res.status < 500 && res.status !== 429
  return { permanente, erro: `HTTP ${res.status}: ${texto}` }
}

async function agendarRetry(supabase: Admin, evt: LinhaDaFila, falha: Falha): Promise<void> {
  const tentativas = falha.permanente ? evt.max_tentativas : evt.tentativas + 1
  const minutos = !falha.permanente && tentativas <= BACKOFF_MINUTOS.length ? BACKOFF_MINUTOS[tentativas - 1] : null

  await supabase
    .from('meta_eventos_fila')
    .update({
      tentativas,
      proxima_tentativa: minutos
        ? new Date(Date.now() + minutos * 60_000).toISOString()
        : new Date('9999-12-31T23:59:59Z').toISOString(),
      erro: falha.permanente
        ? `erro permanente: ${falha.erro}`
        : `tentativa ${tentativas}/${evt.max_tentativas}: ${falha.erro}`,
    })
    .eq('id', evt.id)
}
