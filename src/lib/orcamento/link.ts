// ---------------------------------------------------------------------------
// O link do orçamento que vai para o paciente. Curto (/o/<codigo>, migração
// 172) no domínio do app em produção (NEXT_PUBLIC_APP_URL, vittadesk.com.br),
// não no endereço por onde a equipe está usando o sistema. Sem código (linha
// antiga ainda não recarregada), cai no link longo, que continua valendo.
// Puro, testado em tests/orcamento-link.test.mjs.
// ---------------------------------------------------------------------------

export function linkDoOrcamento(
  quote: { token_publico: string; codigo?: string | null },
  base: string | undefined = process.env.NEXT_PUBLIC_APP_URL,
  origemAtual: string = typeof window !== 'undefined' ? window.location.origin : '',
): string {
  const raiz = (base || origemAtual).replace(/\/+$/, '')
  return quote.codigo ? `${raiz}/o/${quote.codigo}` : `${raiz}/orcamento/ver/${quote.token_publico}`
}
