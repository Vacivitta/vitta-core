/**
 * GET /api/dashboard/campanhas?periodo=7d|30d|90d|all
 *
 * Por campanha da unidade ativa: leads que chegaram por ela no período e o que
 * aconteceu com os orçamentos desses leads (enviados, aceitos, recusados).
 * A receita (soma dos orçamentos aceitos) só vai para gestor e admin.
 *
 * Leads e orçamentos vêm com a sessão do usuário (a RLS limita às unidades dele).
 */
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { buscarPerfil } from '@/lib/supabase/perfil'
import { isPerfilGestor } from '@/lib/auth/access'
import { agregarCampanhas, inicioDoPeriodo } from '@/lib/campanhas/dashboard'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Não autenticado' }, { status: 401 })

  const { data: perfil } = await buscarPerfil(supabase, user.id, 'unit_id, perfil')
  const unitId = perfil?.unit_id
  if (!unitId) return NextResponse.json({ error: 'Sem unidade ativa' }, { status: 403 })
  const verReceita = isPerfilGestor(perfil?.perfil)

  const periodo = req.nextUrl.searchParams.get('periodo') ?? '30d'
  const desde = inicioDoPeriodo(periodo, new Date())

  // A policy de campanhas é só do gestor (161); o atendente também vê o painel.
  // Só o nome e a plataforma, da unidade ativa (validada por buscarPerfil
  // contra user_units): o token não sai.
  const { data: campanhas, error: campErr } = await createAdminClient()
    .from('campanhas')
    .select('id, nome, plataforma, ativa')
    .eq('unit_id', unitId)
    .order('nome')
  if (campErr) return NextResponse.json({ error: 'Não deu para ler as campanhas' }, { status: 500 })

  let leadsQuery = supabase
    .from('leads')
    .select('id, campanha_id, status, negociacao:lead_negotiation(valor_negociado, valor_proposta)')
    .eq('unit_id', unitId)
    .not('campanha_id', 'is', null)
  if (desde) leadsQuery = leadsQuery.gte('created_at', desde)
  const { data: leads, error: leadsErr } = await leadsQuery
  if (leadsErr) return NextResponse.json({ error: 'Não deu para ler os leads' }, { status: 500 })

  // Orçamentos dos leads de campanha (em lotes, para a lista caber na URL)
  const ids = (leads ?? []).map(l => l.id as string)
  const orcamentos: { lead_id: string; status: string; total_calculado: number | null; enviado_em: string | null }[] = []
  for (let i = 0; i < ids.length; i += 150) {
    const { data, error } = await supabase
      .from('quotes')
      .select('lead_id, status, total_calculado, enviado_em')
      .eq('unit_id', unitId)
      .in('lead_id', ids.slice(i, i + 150))
    if (error) return NextResponse.json({ error: 'Não deu para ler os orçamentos' }, { status: 500 })
    orcamentos.push(...(data ?? []))
  }

  type Negociacao = { valor_negociado: number | null; valor_proposta: number | null }
  const linhas = (leads ?? []).map(l => {
    const n = (Array.isArray(l.negociacao) ? l.negociacao[0] : l.negociacao) as Negociacao | null | undefined
    return {
      id: l.id as string,
      campanha_id: l.campanha_id as string,
      status: l.status as string,
      valor_negociado: n?.valor_negociado ?? null,
      valor_proposta: n?.valor_proposta ?? null,
    }
  })

  const dados = agregarCampanhas(
    campanhas ?? [],
    linhas,
    orcamentos,
    { verReceita },
  )

  return NextResponse.json({ campanhas: dados, periodo, ver_receita: verReceita })
}
