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

  // Com a sessão do usuário: a RLS limita às unidades dele
  const { data } = await supabase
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
