// ---- Motor de automação V2.0: o modelo do fluxo -------------------------------
// As formas das linhas do banco (automacao_fluxos, automacao_execucoes,
// automacao_locks, unit_features) e o modelo do fluxo (gatilho, condições,
// ações) moram em src/types/database.ts — a fonte única de verdade do app.
// Aqui ficam só os rótulos para a tela e o contexto que a engine carrega.

import type {
  AcaoAutomacao,
  AutomacaoExecucao,
  AutomacaoFluxo,
  AutomacaoLock,
  CondicaoAutomacao,
  ConfigFluxoAutomacao,
  DefinicaoFluxoAutomacao,
  ResultadoExecucaoAutomacao,
  TipoAcaoAutomacao,
  TipoCondicaoAutomacao,
  TriggerAutomacao,
  UnitFeature,
} from '@/types/database'

export type {
  AcaoAutomacao,
  AutomacaoExecucao,
  AutomacaoFluxo,
  AutomacaoLock,
  CondicaoAutomacao,
  ConfigFluxoAutomacao,
  DefinicaoFluxoAutomacao,
  ResultadoExecucaoAutomacao,
  TipoAcaoAutomacao,
  TipoCondicaoAutomacao,
  TriggerAutomacao,
  UnitFeature,
}

export const TRIGGER_LABELS: Record<TriggerAutomacao, string> = {
  mensagem_recebida:    'Mensagem recebida',
  mensagem_enviada:     'Mensagem enviada',
  etapa_movida:         'Etapa movida',
  orcamento_criado:     'Orçamento criado',
  orcamento_enviado:    'Orçamento enviado',
  orcamento_visualizado:'Orçamento visualizado',
  orcamento_aceito:     'Orçamento aceito',
  orcamento_recusado:   'Orçamento recusado',
  orcamento_expirado:   'Orçamento expirado',
  orcamento_em_negociacao: 'Orçamento em negociação',
  data_chegou:          'Data chegou',
  data_dia_anterior:    'Dia anterior à data',
  lead_criado:          'Lead criado',
  lead_ganho:           'Lead ganho',
  lead_perdido:         'Lead perdido',
  lead_reaberto:        'Lead reaberto',
  lead_arquivado:       'Lead arquivado',
  lead_desarquivado:    'Lead desarquivado',
  lead_verificado:      'Verificação periódica',
  compareceu_sim:       'Compareceu',
  compareceu_nao:       'Não compareceu',
  tarefa_criada:        'Tarefa criada',
  tarefa_concluida:     'Tarefa concluída',
  tarefa_reaberta:      'Tarefa reaberta',
  webhook:              'Webhook',
}

export const CONDICAO_LABELS: Record<TipoCondicaoAutomacao, string> = {
  etapa_eq:                  'Etapa é',
  etapa_in:                  'Etapa está em',
  funil_eq:                  'Funil é',
  valor_gt:                  'Valor maior que',
  valor_lt:                  'Valor menor que',
  campo_eq:                  'Campo é',
  campo_gt:                  'Campo maior que',
  campo_lt:                  'Campo menor que',
  tempo_parado_dias:         'Parado na etapa há (dias)',
  sem_resposta_paciente_horas:  'Sem resposta do paciente há (horas)',
  sem_resposta_atendente_horas: 'Sem resposta do atendente há (horas)',
  sem_tarefa_pendente:       'Sem tarefa pendente',
  orcamento_status:          'Status do orçamento',
  campanha_eq:               'Campanha é',
  usuario_eq:                'Responsável é',
  tag_presente:              'Tem tag',
}

export const ACAO_LABELS: Record<TipoAcaoAutomacao, string> = {
  mover_etapa:     'Mover etapa',
  marcar_perdido:  'Marcar como perdido',
  enviar_modelo:   'Enviar modelo',
  adicionar_tag:   'Adicionar tag',
  remover_tag:     'Remover tag',
  atribuir:        'Atribuir atendente',
  notificar:       'Notificar',
  abrir_ganho:     'Abrir como ganho',
  abrir_perdido:   'Abrir como perdido',
  reabrir_lead:    'Reabrir lead',
  criar_tarefa:    'Criar tarefa',
  remover_tarefa:  'Remover tarefa',
  aguardar:        'Aguardar',
  ramificar:       'Ramificar',
  executar_fluxo:  'Executar outro fluxo',
  webhook:         'Chamar webhook',
}

/**
 * O que a engine sabe do lead e do evento quando roda um fluxo.
 *
 * `lead` traz só o que as condições comparam; quem chama preenche. `valor` é
 * o valor do negócio: o negociado, senão o da proposta, senão a soma dos
 * orçamentos ativos (a mesma ordem do funil e do dashboard).
 */
/**
 * Quem causou o evento. 'usuario' e 'sistema' são a origem (alguém clicou, o
 * paciente escreveu, o cron rodou); 'fluxo' e 'agente' são consequência de uma
 * automação. Um evento causado por um agente de IA nunca chega ao paciente: na
 * cascata dele, enviar_modelo e executar_fluxo não rodam. 'agente_aprovado' é a
 * ação que o agente sugeriu e uma pessoa aprovou: ela roda, mas o que ela
 * causar volta a ser 'agente'.
 */
export type OrigemEvento = 'usuario' | 'sistema' | 'fluxo' | 'agente' | 'agente_aprovado'

export interface ContextoExecucao {
  unit_id: string
  lead_id: string
  conversation_id?: string | null
  /** Quem causou o evento (padrão: 'sistema') */
  origem?: OrigemEvento
  lead?: {
    id: string
    nome: string | null
    stage_id: string | null
    funnel_id?: string | null
    valor?: number | null
    tags?: string[]
    campanha_id?: string | null
    responsavel_id?: string | null
    /** Status do negócio: aberto, ganho ou perdido */
    status?: string | null
    /** Arquivado (spam, fornecedor, contato errado...): fora do quadro */
    arquivado?: boolean
    /** Quando o lead mudou de etapa (condição tempo_parado_dias) */
    stage_changed_at?: string | null
    /** Última mensagem do paciente e do atendente (condições de sem resposta) */
    ultima_mensagem_paciente_em?: string | null
    ultima_mensagem_atendente_em?: string | null
    /** Quantas tarefas pendentes o lead tem (condição sem_tarefa_pendente) */
    tarefas_pendentes?: number
  }
  dados_extras?: Record<string, unknown>
}

/** O que a engine devolve para quem chamou. */
export type FluxoResultado =
  | { ok: true; acoes_executadas: string[]; aguardando?: string }
  | { ok: false; motivo: string }
