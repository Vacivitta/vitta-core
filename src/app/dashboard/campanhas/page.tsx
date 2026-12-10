/**
 * Server component: carrega dados de campanhas para o dashboard.
 */
import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import CampanhasDashboardClient from './CampanhasDashboardClient'
import { buscarPerfil } from '@/lib/supabase/perfil'

export const metadata = { title: 'Dashboard de Campanhas — VittaDesk' }

export default async function CampanhasDashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ periodo?: string }>
}) {
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const profileResult = await buscarPerfil(supabase, user.id, 'unit_id')
  if (!profileResult.data) redirect('/login')

  const profile = profileResult.data
  if (!profile.unit_id) redirect('/login')

  const unitId = profile.unit_id
  const params = await searchParams
  const periodo = params.periodo ?? '30d'

  const url = new URL(`${process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3000'}/api/dashboard/campanhas`)
  url.searchParams.set('periodo', periodo)

  const admin = (await import('@supabase/supabase-js')).createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
  )

  const { data, error } = await admin
    .from('campanhas')
    .select('id, nome, plataforma, utm_source, utm_campaign, ativa, criado_em')
    .eq('unit_id', unitId)
    .order('nome')

  const campanhas = (data ?? []) as { id: string; nome: string; plataforma: string; utm_source: string | null; utm_campaign: string | null; ativa: boolean; criado_em: string }[]

  return (
    <CampanhasDashboardClient
      campanhas={campanhas}
      unitId={unitId!}
      periodoInicial={periodo}
    />
  )
}
