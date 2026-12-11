import type { SupabaseClient } from '@supabase/supabase-js'
import { criarCifra } from '../cifra.ts'
import { urlDeWebhookPermitida } from '../automacoes-v2/webhook-seguro.ts'
import {
  assinar, corpoDoEvento, ehEventoWebhook, FALHAS_PARA_DESLIGAR, proximaTentativa, TENTATIVAS_MAXIMAS,
  type CorpoWebhook,
} from './eventos.ts'

// ---------------------------------------------------------------------------
// Fila dos webhooks de saída (webhook_entregas, migração 170).
//
// enfileirarWebhooks: o despacho do motor chama para todo evento; cria uma
// entrega para cada webhook ativo da unidade que assina o evento.
// processarEntregas: o cron (/api/cron/webhooks-saida) reserva as entregas
// vencidas com uma atualização condicional (duas execuções nunca mandam a
// mesma), envia com assinatura e, se falhar, reagenda (1, 5, 30 min) ou
// desiste e avisa a unidade.
// ---------------------------------------------------------------------------

/** Segredo que assina as entregas, cifrado em webhooks_saida.segredo. */
export const cifraDoWebhook = criarCifra('WEBHOOK_SAIDA_CHAVE')

const LOTE = 50
/** Uma entrega reservada e não concluída (processo caiu) volta para a fila depois disto. */
const RESERVA_MS = 5 * 60_000
const RETENCAO_DIAS = 30

export async function enfileirarWebhooks(
  supabase: SupabaseClient,
  evento: { gatilho: string; unit_id: string; lead_id?: string | null; conversation_id?: string | null; dados_extras?: Record<string, unknown> },
  agora: Date = new Date(),
): Promise<number> {
  if (!ehEventoWebhook(evento.gatilho) || !evento.unit_id) return 0
  const { data: webhooks } = await supabase
    .from('webhooks_saida')
    .select('id')
    .eq('unit_id', evento.unit_id)
    .eq('ativo', true)
    .contains('eventos', [evento.gatilho])
  if (!webhooks?.length) return 0

  const payload = corpoDoEvento(evento, agora)
  const { error } = await supabase.from('webhook_entregas').insert(
    webhooks.map(w => ({ webhook_id: w.id, unit_id: evento.unit_id, evento: evento.gatilho, payload })),
  )
  if (error) {
    console.error('[webhooks] entregas não enfileiradas:', error.message)
    return 0
  }
  return webhooks.length
}

interface Entrega {
  id: string
  webhook_id: string
  unit_id: string
  evento: string
  payload: CorpoWebhook
  status: 'pendente' | 'enviando'
  tentativas: number
  proxima_tentativa: string
}

export async function processarEntregas(
  supabase: SupabaseClient,
  agora: Date = new Date(),
  enviar: typeof fetch = fetch,
): Promise<{ entregues: number; reagendadas: number; falharam: number }> {
  const resumo = { entregues: 0, reagendadas: 0, falharam: 0 }

  const { data: vencidas } = await supabase
    .from('webhook_entregas')
    .select('id, webhook_id, unit_id, evento, payload, status, tentativas, proxima_tentativa')
    .in('status', ['pendente', 'enviando'])
    .lte('proxima_tentativa', agora.toISOString())
    .order('proxima_tentativa')
    .limit(LOTE)

  for (const e of (vencidas ?? []) as Entrega[]) {
    // Reserva: só quem trocar o status/horário que leu fica com a entrega
    const tentativa = e.tentativas + 1
    const { data: reservada } = await supabase
      .from('webhook_entregas')
      .update({ status: 'enviando', tentativas: tentativa, proxima_tentativa: new Date(agora.getTime() + RESERVA_MS).toISOString() })
      .eq('id', e.id)
      .eq('status', e.status)
      .eq('proxima_tentativa', e.proxima_tentativa)
      .select('id')
      .maybeSingle()
    if (!reservada) continue

    const r = await entregar(supabase, e, agora, enviar)
    if (r.ok) {
      resumo.entregues++
      await supabase.from('webhook_entregas')
        .update({ status: 'entregue', status_http: r.status, erro: null, entregue_em: agora.toISOString() })
        .eq('id', e.id)
      await supabase.from('webhooks_saida')
        .update({ falhas_seguidas: 0, ultimo_envio_em: agora.toISOString() })
        .eq('id', e.webhook_id)
      continue
    }

    const proxima = r.definitivo ? null : proximaTentativa(tentativa, agora)
    if (proxima && tentativa < TENTATIVAS_MAXIMAS) {
      resumo.reagendadas++
      await supabase.from('webhook_entregas')
        .update({ status: 'pendente', status_http: r.status ?? null, erro: r.erro, proxima_tentativa: proxima.toISOString() })
        .eq('id', e.id)
      continue
    }

    resumo.falharam++
    await supabase.from('webhook_entregas')
      .update({ status: 'falhou', status_http: r.status ?? null, erro: r.erro })
      .eq('id', e.id)
    await registrarFalha(supabase, e, r.erro)
  }

  // Histórico curto: entregas concluídas há mais de 30 dias saem
  await supabase.from('webhook_entregas')
    .delete()
    .in('status', ['entregue', 'falhou'])
    .lt('criado_em', new Date(agora.getTime() - RETENCAO_DIAS * 86_400_000).toISOString())

  return resumo
}

type Envio = { ok: true; status: number } | { ok: false; status?: number; erro: string; definitivo: boolean }

async function entregar(supabase: SupabaseClient, e: Entrega, agora: Date, enviar: typeof fetch): Promise<Envio> {
  const { data: w } = await supabase
    .from('webhooks_saida')
    .select('url, segredo, ativo')
    .eq('id', e.webhook_id)
    .maybeSingle<{ url: string; segredo: string; ativo: boolean }>()
  if (!w || !w.ativo) return { ok: false, erro: 'webhook desligado ou removido', definitivo: true }

  const segredo = cifraDoWebhook.decifrar(w.segredo)
  if (!segredo) return { ok: false, erro: 'segredo do webhook não decifra (WEBHOOK_SAIDA_CHAVE)', definitivo: false }

  // Confere a URL a cada envio: o DNS pode passar a apontar para a rede interna
  const url = await urlDeWebhookPermitida(w.url)
  if (!url.ok) return { ok: false, erro: url.erro, definitivo: true }

  const corpo = JSON.stringify(e.payload)
  const ts = Math.floor(agora.getTime() / 1000)
  try {
    const res = await enviar(url.url.toString(), {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'VittaDesk-Webhooks/1',
        'X-VittaDesk-Evento': e.evento,
        'X-VittaDesk-Entrega': e.id,
        'X-VittaDesk-Timestamp': String(ts),
        'X-VittaDesk-Assinatura': assinar(segredo, ts, corpo),
      },
      body: corpo,
    })
    if (res.status >= 200 && res.status < 300) return { ok: true, status: res.status }
    return { ok: false, status: res.status, erro: `HTTP ${res.status}`, definitivo: false }
  } catch (err) {
    return { ok: false, erro: err instanceof Error ? err.message.slice(0, 200) : 'erro de rede', definitivo: false }
  }
}

async function registrarFalha(supabase: SupabaseClient, e: Entrega, erro: string): Promise<void> {
  const { data: w } = await supabase
    .from('webhooks_saida')
    .select('nome, falhas_seguidas')
    .eq('id', e.webhook_id)
    .maybeSingle<{ nome: string; falhas_seguidas: number }>()
  if (!w) return
  const falhas = w.falhas_seguidas + 1
  const desligar = falhas >= FALHAS_PARA_DESLIGAR
  await supabase.from('webhooks_saida')
    .update({ falhas_seguidas: falhas, ...(desligar ? { ativo: false } : {}) })
    .eq('id', e.webhook_id)

  // Aviso para a unidade (user_id null: todos da unidade veem)
  await supabase.from('notifications').insert({
    unit_id: e.unit_id,
    user_id: null,
    type: 'webhook_falhou',
    title: desligar ? `Webhook "${w.nome}" desligado` : `Webhook "${w.nome}" não entregou um evento`,
    body: desligar
      ? `${falhas} entregas seguidas falharam (${erro}). Confira o endereço em Configurações › Integrações e ligue de novo.`
      : `O evento ${e.evento} não foi entregue depois de ${TENTATIVAS_MAXIMAS} tentativas (${erro}).`,
    lead_id: e.payload?.lead_id ?? null,
  })
}
