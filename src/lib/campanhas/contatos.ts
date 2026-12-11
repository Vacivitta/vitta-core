/**
 * Contatos por campanha: quantos contatos cada campanha de marketing trouxe no
 * período. Conta negócios (leads) criados no período pela campanha em
 * leads.campanha_id; não olha orçamentos nem disparos.
 */

export const PERIODOS = [
  { chave: '7d', label: '7 dias', dias: 7 },
  { chave: '30d', label: '30 dias', dias: 30 },
  { chave: '90d', label: '90 dias', dias: 90 },
] as const

export type Periodo = (typeof PERIODOS)[number]['chave']

export function periodoValido(valor: string | undefined): Periodo {
  return PERIODOS.find(p => p.chave === valor)?.chave ?? '30d'
}

export function inicioDoPeriodo(periodo: Periodo, agora: Date = new Date()): string {
  const dias = PERIODOS.find(p => p.chave === periodo)!.dias
  return new Date(agora.getTime() - dias * 86_400_000).toISOString()
}

export interface CampanhaResumo {
  id: string
  nome: string
  plataforma: string
  ativa: boolean
}

export interface ContatoRecebido {
  id: string
  nome: string
  campanha_id: string
  created_at: string
}

export interface LinhaCampanha {
  campanha: CampanhaResumo
  contatos: ContatoRecebido[] // do mais recente para o mais antigo
  ultimo: string | null
}

/** Uma linha por campanha que trouxe contato, mais as ativas sem nenhum; ordem: mais contatos primeiro. */
export function contatosPorCampanha(campanhas: CampanhaResumo[], contatos: ContatoRecebido[]): LinhaCampanha[] {
  const porCampanha = new Map<string, ContatoRecebido[]>()
  for (const c of contatos) {
    const lista = porCampanha.get(c.campanha_id) ?? []
    lista.push(c)
    porCampanha.set(c.campanha_id, lista)
  }
  return campanhas
    .filter(c => c.ativa || porCampanha.has(c.id))
    .map(campanha => {
      const lista = (porCampanha.get(campanha.id) ?? []).sort((a, b) => b.created_at.localeCompare(a.created_at))
      return { campanha, contatos: lista, ultimo: lista[0]?.created_at ?? null }
    })
    .sort((a, b) => b.contatos.length - a.contatos.length || a.campanha.nome.localeCompare(b.campanha.nome, 'pt-BR'))
}
