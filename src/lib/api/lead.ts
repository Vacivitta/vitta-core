import { valorDoNegocio, somaOrcamentosAtivos } from '@/lib/valor-negocio'

// Colunas do lead na API (/api/mcp/leads) e a linha com o valor do negócio.

export const CAMPOS_LEAD = 'id, nome, sobrenome, telefone, email, origem, status, funnel_id, stage_id, responsavel_id,'
  + ' created_at, ganho_em, perdido_em, arquivado, agendado_para, compareceu,'
  + ' negociacao:lead_negotiation(valor_negociado, valor_proposta), orcamentos:quotes(status, total_calculado)'

export type LinhaLead = Record<string, unknown> & {
  negociacao?: { valor_negociado: number | null; valor_proposta: number | null } | { valor_negociado: number | null; valor_proposta: number | null }[] | null
  orcamentos?: { status: string; total_calculado: number | null }[] | null
}

/** A linha com o valor do negócio (regra do card do funil) no lugar das tabelas de origem. */
export function leadDaApi(l: LinhaLead) {
  const { negociacao, orcamentos, ...resto } = l
  const n = Array.isArray(negociacao) ? negociacao[0] : negociacao
  return { ...resto, valor: valorDoNegocio(n?.valor_negociado, n?.valor_proposta, somaOrcamentosAtivos(orcamentos ?? [])) }
}
