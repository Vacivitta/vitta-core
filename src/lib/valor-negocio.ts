// ---------------------------------------------------------------------------
// O valor de um negócio: uma regra só, para o funil, o motor de automação,
// o dashboard, o painel de campanhas e a exportação (V2.0-E1).
//
//   1. o valor negociado (lead_negotiation.valor_negociado) — é o que a equipe
//      confirma ao marcar o ganho;
//   2. senão, o valor da proposta (lead_negotiation.valor_proposta);
//   3. senão, a soma dos orçamentos ativos do lead (enviado, visualizado, em
//      negociação, aceito) — a mesma da view leads_kanban (valor_orcamentos).
//
// Sem nenhum dos três (ou soma zero), o negócio não tem valor: null.
// ---------------------------------------------------------------------------

export const STATUS_ORCAMENTO_NO_VALOR = ['enviado', 'visualizado', 'em_negociacao', 'aceito'] as const

type Numero = number | string | null | undefined

function numero(v: Numero): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/** Soma dos orçamentos que entram no valor do negócio. */
export function somaOrcamentosAtivos(orcamentos: readonly { status: string; total_calculado: Numero }[]): number {
  return orcamentos.reduce((soma, q) =>
    (STATUS_ORCAMENTO_NO_VALOR as readonly string[]).includes(q.status) ? soma + (numero(q.total_calculado) ?? 0) : soma, 0)
}

export function valorDoNegocio(valorNegociado: Numero, valorProposta: Numero, somaOrcamentos: Numero): number | null {
  const negociado = numero(valorNegociado)
  if (negociado !== null) return negociado
  const proposta = numero(valorProposta)
  if (proposta !== null) return proposta
  const soma = numero(somaOrcamentos)
  return soma !== null && soma > 0 ? soma : null
}
