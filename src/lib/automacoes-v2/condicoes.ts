import type { CondicaoAutomacao, ContextoExecucao } from './tipos.ts'

// ---------------------------------------------------------------------------
// Avalia a lista de condições do fluxo.
//
// A cadeia é avaliada da esquerda para a direita: a primeira condição vale
// sozinha e cada uma seguinte diz, no seu `logica`, como se combina com a
// anterior (AND por padrão, OR quando vier "OR"). Com AND, a cadeia para na
// primeira condição falsa.
// ---------------------------------------------------------------------------

export function avaliarCondicoes(condicoes: CondicaoAutomacao[], contexto: ContextoExecucao): boolean {
  if (condicoes.length === 0) return true

  let resultado = avaliarUma(condicoes[0], contexto)

  for (let i = 1; i < condicoes.length; i++) {
    const proxima = avaliarUma(condicoes[i], contexto)
    const logica = condicoes[i].logica ?? 'AND'

    resultado = logica === 'OR' ? resultado || proxima : resultado && proxima

    // AND já falso: nenhuma condição depois muda o resultado
    if (logica === 'AND' && !resultado) return false
  }

  return resultado
}

function avaliarUma(condicao: CondicaoAutomacao, contexto: ContextoExecucao): boolean {
  const lead = contexto.lead
  if (!lead) return false

  switch (condicao.tipo) {
    case 'etapa_eq':
      return lead.stage_id === String(condicao.valor)

    case 'etapa_in': {
      const bruto = condicao.valor
      const etapas = Array.isArray(bruto) ? bruto.map(String) : [String(bruto)]
      return lead.stage_id != null && etapas.includes(lead.stage_id)
    }

    case 'funil_eq':
      return (lead.funnel_id ?? null) === String(condicao.valor)

    case 'valor_gt':
      return (lead.valor ?? 0) > Number(condicao.valor)

    case 'valor_lt':
      return (lead.valor ?? 0) < Number(condicao.valor)

    case 'campo_eq': {
      const campo = condicao.campo
      if (!campo) return false
      return String(valorDoCampo(lead, campo) ?? '') === String(condicao.valor)
    }

    case 'campo_gt': {
      const campo = condicao.campo
      if (!campo) return false
      return Number(valorDoCampo(lead, campo) ?? 0) > Number(condicao.valor)
    }

    case 'campo_lt': {
      const campo = condicao.campo
      if (!campo) return false
      return Number(valorDoCampo(lead, campo) ?? 0) < Number(condicao.valor)
    }

    case 'tempo_parado_dias': {
      // Precisa de quando o lead mudou de etapa: sem essa data a condição
      // não vale (e não vale como "true" por omissão).
      const mudouEm = lead.stage_changed_at ?? (contexto.dados_extras?.stage_changed_at as string | undefined)
      if (!mudouEm) return false
      if (condicao.etapa_id && lead.stage_id !== condicao.etapa_id) return false
      const diasParado = (Date.now() - new Date(mudouEm).getTime()) / (24 * 60 * 60 * 1000)
      return diasParado >= Number(condicao.valor)
    }

    case 'sem_resposta_paciente_horas': {
      // O paciente não responde: quem está em silêncio é ele, então a última
      // mensagem da conversa tem de ser do atendente — e ser antiga.
      const nossa = lead.ultima_mensagem_atendente_em
      if (!nossa) return false
      const dele = lead.ultima_mensagem_paciente_em
      if (dele && dele > nossa) return false  // o paciente já respondeu depois
      const horas = (Date.now() - new Date(nossa).getTime()) / (60 * 60 * 1000)
      return horas >= Number(condicao.valor)
    }

    case 'sem_resposta_atendente_horas': {
      // O atendente não responde: a última mensagem é do paciente.
      const dele = lead.ultima_mensagem_paciente_em
      if (!dele) return false
      const nossa = lead.ultima_mensagem_atendente_em
      if (nossa && nossa > dele) return false  // o atendente já respondeu depois
      const horas = (Date.now() - new Date(dele).getTime()) / (60 * 60 * 1000)
      return horas >= Number(condicao.valor)
    }

    case 'sem_tarefa_pendente':
      return (lead.tarefas_pendentes ?? 0) === 0

    case 'orcamento_status': {
      const status = contexto.dados_extras?.orcamento_status as string | undefined
      return !!status && status === String(condicao.valor)
    }

    case 'campanha_eq':
      return (lead.campanha_id ?? null) === String(condicao.valor)

    case 'usuario_eq':
      return (lead.responsavel_id ?? null) === String(condicao.valor)

    case 'tag_presente': {
      const tags = lead.tags ?? []
      return tags.includes(String(condicao.valor))
    }

    default:
      console.warn(`[automacao-v2] condição desconhecida: ${String(condicao.tipo)}`)
      return false
  }
}

/** Campos do lead que uma condição "campo_*" pode comparar. */
function valorDoCampo(lead: NonNullable<ContextoExecucao['lead']>, campo: string): unknown {
  return (lead as unknown as Record<string, unknown>)[campo] ?? null
}
