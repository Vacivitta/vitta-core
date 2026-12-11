import { createHmac } from 'node:crypto'

// ---------------------------------------------------------------------------
// Webhooks de saída (V2.0-F1): quais eventos, o que vai no corpo, a
// assinatura e o backoff. Puro, testado em tests/api-integracao.test.mjs.
//
// O corpo leva ids e status, nunca dados do paciente (nome, telefone,
// mensagem, título de tarefa): quem recebe busca o detalhe na API de leitura,
// com um token e as permissões de um usuário.
// ---------------------------------------------------------------------------

/** Os eventos do motor que saem por webhook (os de tempo e o próprio webhook ficam de fora). */
export const EVENTOS_WEBHOOK = [
  'lead_criado', 'lead_ganho', 'lead_perdido', 'lead_reaberto', 'lead_arquivado', 'lead_desarquivado',
  'etapa_movida',
  'orcamento_criado', 'orcamento_enviado', 'orcamento_visualizado', 'orcamento_em_negociacao',
  'orcamento_aceito', 'orcamento_recusado', 'orcamento_expirado',
  'mensagem_recebida', 'mensagem_enviada',
  'tarefa_criada', 'tarefa_concluida', 'tarefa_reaberta',
  'compareceu_sim', 'compareceu_nao',
] as const
export type EventoWebhook = typeof EVENTOS_WEBHOOK[number]

export function ehEventoWebhook(e: string): e is EventoWebhook {
  return (EVENTOS_WEBHOOK as readonly string[]).includes(e)
}

/** Chaves de dados_extras que podem sair (ids e status; nada digitado por pessoas). */
const DADOS_PERMITIDOS = new Set([
  'de_stage_id', 'para_stage_id', 'movido_via', 'funnel_id', 'stage_id',
  'quote_id', 'quote_numero', 'quote_status', 'task_id', 'tipo', 'template_name',
])

export interface CorpoWebhook {
  evento: string
  ocorrido_em: string
  unidade_id: string
  lead_id: string | null
  conversa_id: string | null
  dados: Record<string, string | number | boolean | null>
}

export function corpoDoEvento(e: {
  gatilho: string
  unit_id: string
  lead_id?: string | null
  conversation_id?: string | null
  dados_extras?: Record<string, unknown>
}, agora: Date): CorpoWebhook {
  const dados: CorpoWebhook['dados'] = {}
  for (const [k, v] of Object.entries(e.dados_extras ?? {})) {
    if (!DADOS_PERMITIDOS.has(k)) continue
    if (v === null || typeof v === 'number' || typeof v === 'boolean') dados[k] = v
    else if (typeof v === 'string') dados[k] = v.slice(0, 200)
  }
  return {
    evento: e.gatilho,
    ocorrido_em: agora.toISOString(),
    unidade_id: e.unit_id,
    lead_id: e.lead_id || null,
    conversa_id: e.conversation_id || null,
    dados,
  }
}

/** Assinatura: HMAC-SHA256 de "<timestamp>.<corpo>" com o segredo do webhook. */
export function assinar(segredo: string, timestamp: number, corpo: string): string {
  return 'sha256=' + createHmac('sha256', segredo).update(`${timestamp}.${corpo}`).digest('hex')
}

/** Espera antes da próxima tentativa: 1, 5 e 30 minutos; depois disso, desiste (null). */
const BACKOFF_MIN = [1, 5, 30]
export const TENTATIVAS_MAXIMAS = BACKOFF_MIN.length + 1

export function proximaTentativa(tentativasFeitas: number, agora: Date): Date | null {
  const minutos = BACKOFF_MIN[tentativasFeitas - 1]
  return minutos === undefined ? null : new Date(agora.getTime() + minutos * 60_000)
}

/** Webhook que falhou tantas entregas seguidas é desligado (e o gestor avisado). */
export const FALHAS_PARA_DESLIGAR = 20
