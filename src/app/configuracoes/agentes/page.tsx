import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import AgentesClient from './AgentesClient'
import { buscarPerfil } from '@/lib/supabase/perfil'

export const metadata = { title: 'Agentes de IA — VittaDesk' }

export default async function AgentesPage() {
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const { data: profile } = await buscarPerfil(supabase, user.id, '*')
  if (!profile) redirect('/login')

  if (profile.perfil === 'atendente') redirect('/funil')

  const unitId = profile.unit_id ?? ''

  const { data: agentes } = await supabase
    .from('ia_agentes')
    .select('*')
    .eq('unit_id', unitId)
    .order('criado_em', { ascending: false })

  // Carregar feature flag
  const { data: feature } = await supabase
    .from('unit_features')
    .select('ativo')
    .eq('unit_id', unitId)
    .eq('flag', 'IA_ATIVA')
    .single()

  const iaAtiva = feature?.ativo ?? false

  // Carregar modelos compartilhados (unit como licenciado)
  const { data: compartilhamentos } = await supabase
    .from('ia_modelo_compartilhamentos')
    .select(`
      *,
      ia_modelos (
        id, nome, tipo, unit_id_origem
      )
    `)
    .eq('unit_id', unitId)

  return (
    <AgentesClient
      agentes={agentes ?? []}
      iaAtiva={iaAtiva}
      compartilhamentos={(compartilhamentos ?? []).map(c => ({
        ...c,
        ia_modelos: c.ia_modelos as { id: string; nome: string; tipo: string; unit_id_origem: string } | null,
      }))}
      unitId={unitId}
    />
  )
}
