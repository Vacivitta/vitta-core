import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { buscarPerfil } from '@/lib/supabase/perfil'
import { isPerfilGestor } from '@/lib/auth/access'
import IntegracoesClient from './IntegracoesClient'

export const metadata = { title: 'Integrações — VittaDesk' }

export default async function IntegracoesPage() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  const { data: profile } = await buscarPerfil(supabase, user.id, 'unit_id, perfil')
  if (!profile?.unit_id) redirect('/login')
  if (!isPerfilGestor(profile.perfil)) redirect('/funil')
  return <IntegracoesClient />
}
