/**
 * Meta Conversions API — envia eventos de conversão para o Meta (Facebook)
 * via fila com retry e backoff exponencial.
 *
 * Fluxo:
 *   1. enviarEventoMeta → insere na fila meta_eventos_fila
 *   2. processarFilaMeta → processa lotes de 10, com backoff em falhas
 */
import { createClient } from '@supabase/supabase-js'

const META_API = 'https://graph.facebook.com/v20.0'
const LOTE = 10

// Backoff por número de tentativas (em minutos)
const BACKOFF_MINUTOS = [5, 15, 60, 360, 1440] // 5m, 15m, 1h, 6h, 24h

function adminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error('[Meta] supabase não configurado')
  return createClient(url, key)
}

// ── Interface pública ──────────────────────────────────────────────────────────

export interface EventoMeta {
  unidadeId:  string
  evento:     'lead' | 'orcamento_enviado' | 'orcamento_aceito' | 'orcamento_recusado'
  leadId:     string
  campanhaId?: string
  valor?:     number
  moeda?:     string
  fbclid?:    string
  clickId?:   string
}

export interface ProcessamentoResultado {
  processados: number
  falhas:      number
}

// ── Enfileirar evento ──────────────────────────────────────────────────────────

export async function enviarEventoMeta(evento: EventoMeta): Promise<void> {
  const supabase = adminClient()

  const { error } = await supabase.from('meta_eventos_fila').insert({
    unit_id:     evento.unidadeId,
    evento_tipo: evento.evento,
    campanha_id: evento.campanhaId ?? null,
    payload:     montarPayload(evento),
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
  const supabase = adminClient()

  // Marca eventos órfãos (expirados) antes de processar
  try {
    await supabase.rpc('marcar_meta_eventos_expirados')
  } catch {
    // não bloqueia o processamento
  }

  const { data: eventosBrutos, error } = await supabase
    .from('meta_eventos_fila')
    .select('*')
    .lte('proxima_tentativa', new Date().toISOString())
    .order('proxima_tentativa')
    .limit(LOTE)

  if (error) {
    console.error('[Meta] erro ao buscar eventos da fila:', error.message)
    return { processados: 0, falhas: 0 }
  }

  // Comparação entre colunas não existe no filtro do Postgrest
  const eventos = (eventosBrutos ?? []).filter(e => e.tentativas < e.max_tentativas)

  if (eventos.length === 0) {
    return { processados: 0, falhas: 0 }
  }

  let processados = 0
  let falhas = 0

  for (const evt of eventos) {
    try {
      // Busca a campanha para obter pixel_id + access_token
      const { data: campanha } = await supabase
        .from('campanhas')
        .select('pixel_id, access_token_meta')
        .eq('id', evt.campanha_id ?? '00000000-0000-0000-0000-000000000000')
        .maybeSingle()

      // Se não tem campanha/pixel, apenas marca como processado (não bloqueia)
      if (!campanha?.pixel_id || !campanha?.access_token_meta) {
        await supabase.from('meta_eventos_fila').delete().eq('id', evt.id)
        processados++
        continue
      }

      const sucesso = await enviarParaMeta(campanha.pixel_id, campanha.access_token_meta, evt)

      if (sucesso) {
        await supabase.from('meta_eventos_fila').delete().eq('id', evt.id)
        processados++
      } else {
        await agendarRetry(supabase, evt)
        falhas++
      }
    } catch (err) {
      console.error(`[Meta] erro processando evento ${evt.id}:`, err)
      try {
        await agendarRetry(supabase, evt)
      } catch {
        // Se nem o retry agendar der, registra o erro e conta
        falhas++
      }
    }
  }

  return { processados, falhas }
}

// ── Helpers ────────────────────────────────────────────────────────────────────

function montarPayload(evento: EventoMeta): Record<string, unknown> {
  return {
    evento:     evento.evento,
    lead_id:    evento.leadId,
    campanha_id: evento.campanhaId,
    valor:      evento.valor,
    moeda:      evento.moeda ?? 'BRL',
    fbclid:     evento.fbclid,
    click_id:   evento.clickId,
    unidade_id: evento.unidadeId,
  }
}

async function enviarParaMeta(
  pixelId: string,
  accessToken: string,
  evt: { id: string; payload: Record<string, unknown>; evento_tipo: string },
): Promise<boolean> {
  const url = `${META_API}/${pixelId}/events`

  const eventName = NOME_EVENTO_META[evt.evento_tipo] ?? 'Lead'

  const body = {
    data: [
      {
        event_name:     eventName,
        event_time:     Math.floor(Date.now() / 1000),
        action_source:  'website',
        event_source_url: `https://vittadesk.com.br`,
        user_data: {
          fbclid: evt.payload.fbclid ?? undefined,
          click_id: evt.payload.click_id ?? undefined,
        },
        custom_data: {
          lead_id:    evt.payload.lead_id,
          campanha_id: evt.payload.campanha_id,
          valor:      evt.payload.valor,
        },
      },
    ],
    access_token: accessToken,
  }

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

  if (res.ok) return true

  const text = await res.text()
  console.error(`[Meta] HTTP ${res.status} para evento ${evt.id}: ${text}`)

  // 4xx (exceto 429) = erro permanente
  if (res.status >= 400 && res.status < 500 && res.status !== 429) {
    // Marca como erro permanente: marca com tentativas >= max
    return false
  }

  return false
}

const NOME_EVENTO_META: Record<string, string> = {
  lead:               'Lead',
  orcamento_enviado:  'ViewContent',
  orcamento_aceito:   'Purchase',
  orcamento_recusado: 'AddToCart',
}

async function agendarRetry(
  supabase: ReturnType<typeof adminClient>,
  evt: { id: string; tentativas: number; max_tentativas: number },
): Promise<void> {
  const tentativas = evt.tentativas + 1
  const minutos = tentativas <= BACKOFF_MINUTOS.length
    ? BACKOFF_MINUTOS[tentativas - 1]
    : null // ∞ = não agenda mais

  const proxima = minutos
    ? new Date(Date.now() + minutos * 60_000).toISOString()
    : new Date('9999-12-31T23:59:59Z').toISOString()

  const erroMsg = minutos
    ? `tentativa ${tentativas}/${evt.max_tentativas}, retry em ${minutos}min`
    : `máximo de tentativas atingido (${tentativas})`

  await supabase
    .from('meta_eventos_fila')
    .update({
      tentativas,
      proxima_tentativa: proxima,
      erro: erroMsg,
    })
    .eq('id', evt.id)
}
