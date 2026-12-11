// Lista dos eventos de webhook, sem dependência do Node: a tela importa daqui.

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
