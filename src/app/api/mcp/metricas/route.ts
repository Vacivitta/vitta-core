/**
 * GET /api/mcp/metricas — números da unidade no período (desde/ate, padrão:
 * últimos 30 dias): leads novos, ganhos, perdidos, taxa de ganho, valor
 * ganho (regra do card do funil) e orçamentos por status. API de leitura,
 * V2.0-F2.
 */
import { NextResponse } from 'next/server'
import { autenticarApi, dataDoParametro, erroApi } from '@/lib/api/autenticar'
import { fetchAll } from '@/lib/supabase/fetch-all'
import { indicadores, valorGanho, ganhosNaJanela, type LeadNegocio } from '@/lib/dashboard/negocios'
import { STATUS_ORCAMENTO_NO_VALOR } from '@/lib/valor-negocio'

export async function GET(req: Request) {
  const auth = await autenticarApi(req)
  if (!auth.ok) return auth.resposta
  const { supabase, unitId } = auth.ctx
  const p = new URL(req.url).searchParams

  const agora = new Date()
  const desde = dataDoParametro(p.get('desde')) ?? new Date(agora.getTime() - 30 * 86_400_000).toISOString()
  const ate = dataDoParametro(p.get('ate')) ?? agora.toISOString()
  if (desde > ate) return erroApi(400, 'desde depois de ate')
  const janela = { desde: new Date(desde), ate: new Date(ate) }

  const [{ data: leads, error }, { data: negociacoes }, { data: orcamentos }, { data: doPeriodo }] = await Promise.all([
    fetchAll((de, a) => supabase.from('leads')
      .select('id, funnel_id, stage_id, responsavel_id, status, created_at, ganho_em, perdido_em')
      .eq('unit_id', unitId).eq('arquivado', false).order('id').range(de, a)),
    fetchAll((de, a) => supabase.from('lead_negotiation')
      .select('lead_id, valor_negociado, valor_proposta, lead:leads!inner(unit_id)')
      .eq('lead.unit_id', unitId).order('lead_id').range(de, a)),
    fetchAll((de, a) => supabase.from('quotes')
      .select('lead_id, status, total_calculado, criado_em, aceito_em')
      .eq('unit_id', unitId).in('status', [...STATUS_ORCAMENTO_NO_VALOR]).order('id').range(de, a)),
    fetchAll((de, a) => supabase.from('quotes')
      .select('status').eq('unit_id', unitId).gte('criado_em', desde).lte('criado_em', ate).order('id').range(de, a)),
  ])
  if (error) return erroApi(500, 'não foi possível ler os leads')

  const lista = ((leads ?? []) as Omit<LeadNegocio, 'motivo'>[]).map(l => ({ ...l, motivo: null }))
  const ind = indicadores(lista, janela)
  const valor = valorGanho(
    ganhosNaJanela(lista, janela),
    (negociacoes ?? []).map(n => ({ lead_id: n.lead_id as string, valor_negociado: n.valor_negociado as number | null, valor_proposta: n.valor_proposta as number | null })),
    (orcamentos ?? []) as { lead_id: string | null; status: string; total_calculado: number | null; criado_em: string; aceito_em: string | null }[],
  )
  const porStatus: Record<string, number> = {}
  for (const q of (doPeriodo ?? []) as { status: string }[]) porStatus[q.status] = (porStatus[q.status] ?? 0) + 1

  return NextResponse.json({
    dados: {
      periodo: { desde, ate },
      leads: { novos: ind.novos, ganhos: ind.ganhos, perdidos: ind.perdidos, abertos: ind.abertos, taxa_ganho: ind.taxaGanho },
      valor_ganho: { total: valor.total, ganhos_com_valor: valor.comValor, ganhos_sem_valor: valor.semValor },
      orcamentos_criados_por_status: porStatus,
    },
  })
}
