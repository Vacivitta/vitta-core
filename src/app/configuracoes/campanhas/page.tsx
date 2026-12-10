/**
 * Server component: carrega as campanhas da unidade.
 */
import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import CampanhasClient from './CampanhasClient'
import { buscarPerfil } from '@/lib/supabase/perfil'

export const metadata = { title: 'Campanhas — VittaDesk' }

export default async function CampanhasPage() {
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const profileResult = await buscarPerfil(supabase, user.id, 'unit_id,perfil')
  if (!profileResult.data) redirect('/login')

  const profile = profileResult.data
  if (!profile.unit_id) redirect('/login')

  const unitId = profile.unit_id

  const { data: campanhas } = await supabase
    .from('campanhas')
    .select('*')
    .eq('unit_id', unitId)
    .order('nome')

  return (
    <CampanhasClient
      campanhas={(campanhas ?? []).filter(Boolean)}
      unitId={unitId}
      isGestor={profile.perfil === 'gestor_vacivitta' || profile.perfil === 'gestor_unidade' || profile.perfil === 'admin'}
    />
  )
}
