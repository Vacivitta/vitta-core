import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { buscarPerfil } from '@/lib/supabase/perfil'
import FluxosClient from '@/app/configuracoes/automacoes/criar-fluxo/FluxosClient'
import type { Profile, FunnelStage, Funnel } from '@/types/database'

export const metadata = { title: 'Fluxos de Automação — VittaDesk' }

export default async function CriarFluxoPage() {
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const { data: profile } = await buscarPerfil(supabase, user.id, 'unit_id,perfil,full_name')
  if (!profile) redirect('/login')
  if (profile.perfil === 'atendente') redirect('/funil')

  const unitId = (profile as Profile).unit_id ?? ''

  const [stagesRes, funnelsRes, templatesRes, usuariosRes] = await Promise.all([
    supabase.from('funnel_stages').select('id, nome, funnel_id').order('ordem'),
    supabase.from('funnels').select('id, nome').eq('objeto', 'negocio'),
    supabase.from('wa_message_templates').select('id, name').eq('unit_id', unitId).eq('ativo', true).order('name'),
    supabase.from('profiles').select('id, full_name').eq('unit_id', unitId).order('full_name'),
  ])

  const stages = (stagesRes.data ?? []) as unknown as FunnelStage[]
  const funnels = (funnelsRes.data ?? []) as { id: string; nome: string }[]
  const templates = (templatesRes.data ?? []) as { id: string; name: string }[]
  const usuarios = (usuariosRes.data ?? []).map(u => ({ id: (u as { id: string }).id, nome: (u as { full_name: string }).full_name }))

  return (
    <FluxosClient
      currentUser={profile as Profile}
      stages={stages}
      funnels={funnels}
      templates={templates}
      usuarios={usuarios}
    />
  )
}
