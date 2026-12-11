// ---------------------------------------------------------------------------
// Agregação do painel de campanhas (puro, para testar sem banco).
// ---------------------------------------------------------------------------

export interface CampanhaDoPainel {
  campanha_id: string
  nome: string
  plataforma: string
  ativa: boolean
  leads: number
  /** Orçamentos que saíram para o paciente (têm data de envio) */
  enviados: number
  aceitos: number
  recusados: number
  /** Soma dos orçamentos aceitos; null para quem não é gestor */
  receita: number | null
}

const DIAS: Record<string, number> = { '7d': 7, '30d': 30, '90d': 90 }

/** Início do período (ISO) ou null para "todo o período". Período desconhecido vale 30 dias. */
export function inicioDoPeriodo(periodo: string, agora: Date): string | null {
  if (periodo === 'all') return null
  const dias = DIAS[periodo] ?? 30
  return new Date(agora.getTime() - dias * 24 * 60 * 60 * 1000).toISOString()
}

export function agregarCampanhas(
  campanhas: { id: string; nome: string; plataforma: string; ativa: boolean }[],
  leads: { id: string; campanha_id: string }[],
  orcamentos: { lead_id: string; status: string; total_calculado: number | null; enviado_em: string | null }[],
  opcoes: { verReceita: boolean },
): CampanhaDoPainel[] {
  const mapa = new Map<string, CampanhaDoPainel>()
  for (const c of campanhas) {
    mapa.set(c.id, {
      campanha_id: c.id, nome: c.nome, plataforma: c.plataforma, ativa: c.ativa,
      leads: 0, enviados: 0, aceitos: 0, recusados: 0, receita: opcoes.verReceita ? 0 : null,
    })
  }

  const campanhaDoLead = new Map<string, string>()
  for (const lead of leads) {
    const linha = mapa.get(lead.campanha_id)
    if (!linha) continue
    linha.leads++
    campanhaDoLead.set(lead.id, lead.campanha_id)
  }

  for (const o of orcamentos) {
    const linha = mapa.get(campanhaDoLead.get(o.lead_id) ?? '')
    if (!linha) continue
    if (o.enviado_em || o.status !== 'rascunho') linha.enviados++
    if (o.status === 'aceito') {
      linha.aceitos++
      if (linha.receita !== null) linha.receita += Number(o.total_calculado ?? 0)
    }
    if (o.status === 'recusado') linha.recusados++
  }

  return [...mapa.values()]
}
