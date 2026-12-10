/**
 * GET /api/dashboard/campanhas
 *
 * Agrega dados de campanhas para o dashboard:
 * - Leads por campanha
 * - Orçamentos por status por campanha
 * - Receita (orçamentos aceitos)
 *
 * Query params:
 *   periodo: 7d | 30d | 90d | all (default: 30d)
 */
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { buscarPerfil } from '@/lib/supabase/perfil'
import { redirect } from 'next/navigation'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const profileResult = await buscarPerfil(supabase, user.id, 'unit_id')
  if (!profileResult.data) redirect('/login')

  const profile = profileResult.data
  const unitId = profile.unit_id

  const { searchParams } = req.nextUrl
  const periodo = searchParams.get('periodo') ?? '30d'
  const dataInicio = periodo === 'all' ? null : calcDataInicio(periodo)

  const admin = (await import('@supabase/supabase-js')).createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
  )

  const leadsBase = admin.from('leads').select('lead_id, campanha_id, created_at').eq('unit_id', unitId).neq('campanha_id', null)
  const leadsQuery = dataInicio ? leadsBase.gte('created_at', dataInicio) : leadsBase

  const orcBase = admin.from('quotes').select('lead_id, status, total_calculado, enviado_em').eq('unit_id', unitId)
  const orcQuery = dataInicio ? orcBase.gte('enviado_em', dataInicio) : orcBase

  const [campanhasRes, leadsRes, orcamentosRes] = await Promise.all([
    admin
      .from('campanhas')
      .select('id, nome, plataforma, utm_source, utm_campaign, ativa')
      .eq('unit_id', unitId)
      .order('nome'),

    leadsQuery,

    orcQuery,
  ])

  const campanhas = (campanhasRes.data ?? []) as {
    id: string
    nome: string
    plataforma: string
    utm_source: string | null
    utm_campaign: string | null
    ativa: boolean
  }[]

  const leads = (leadsRes.data ?? []) as { lead_id: string; campanha_id: string; created_at: string }[]
  const orcamentos = (orcamentosRes.data ?? []) as {
    lead_id: string
    status: string
    total_calculado: number | null
    enviado_em: string | null
  }[]

  // ── Agregação ─────────────────────────────────────────────────────────────

  const mapa: Record<string, {
    campanha_id: string
    nome: string
    plataforma: string
    ativa: boolean
    leads: number
    enviados: number
    aceitos: number
    recusados: number
    receita: number
  }> = {}

  for (const c of campanhas) {
    mapa[c.id] = {
      campanha_id: c.id,
      nome: c.nome,
      plataforma: c.plataforma,
      ativa: c.ativa,
      leads: 0,
      enviados: 0,
      aceitos: 0,
      recusados: 0,
      receita: 0,
    }
  }

  for (const l of leads) {
    if (mapa[l.campanha_id]) {
      mapa[l.campanha_id].leads++
    }
  }

  // Mapa lead_id → campanha_id para join
  const leadCampanhaMap = new Map(leads.map(l => [l.lead_id, l.campanha_id]))

  for (const o of orcamentos) {
    const campId = leadCampanhaMap.get(o.lead_id)
    if (!campId || !mapa[campId]) continue

    switch (o.status) {
      case 'enviado':
      case 'visualizado':
        mapa[campId].enviados++
        break
      case 'aceito':
        mapa[campId].aceitos++
        mapa[campId].receita += o.total_calculado ?? 0
        break
      case 'recusado':
        mapa[campId].recusados++
        break
    }
  }

  const dados = Object.values(mapa)

  return NextResponse.json({ campanhas: dados, periodo })
}

function calcDataInicio(periodo: string): string {
  const dias = { '7d': 7, '30d': 30, '90d': 90 }
  const n = dias[periodo as keyof typeof dias] ?? 30
  const d = new Date()
  d.setDate(d.getDate() - n)
  return d.toISOString().slice(0, 10)
}
