import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import AgendamentosClient from './AgendamentosClient'
import type { Profile } from '@/types/database'
import { buscarPerfil } from '@/lib/supabase/perfil'
import { faixaDoDia } from '@/lib/agendamento'
import { FUSO_BR } from '@/lib/datas-br'

export const metadata = { title: 'Agendamentos — VittaDesk' }

export default async function AgendamentosPage() {
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const { data: profileData } = await buscarPerfil(supabase, user.id, '*')
  const unitId = (profileData as Profile)?.unit_id

  const { data: unidade } = await supabase
    .from('units').select('id, nome, fuso').eq('id', unitId).maybeSingle()
  const fuso = (unidade as { fuso?: string | null } | null)?.fuso || FUSO_BR

  // Hoje e amanhã, no fuso da unidade
  const hoje   = faixaDoDia(fuso, 0)
  const depois = faixaDoDia(fuso, 2)

  const [{ data: leads }, { data: funis }, { data: etapas }] = await Promise.all([
    supabase
      .from('leads')
      .select('id, nome, sobrenome, telefone, agendado_para, compareceu, stage_id, funnel_id, status')
      .eq('unit_id', unitId)
      .eq('arquivado', false)
      .gte('agendado_para', hoje.inicio.toISOString())
      .lt('agendado_para', depois.inicio.toISOString())
      .order('agendado_para'),
    supabase.from('funnels').select('id, nome, config').eq('objeto', 'negocio').eq('unit_id', unitId),
    supabase.from('funnel_stages').select('id, funnel_id, nome, ordem, resultado').eq('unit_id', unitId).order('ordem'),
  ])

  const leadIds = (leads ?? []).map(l => l.id)
  const { data: conversas } = leadIds.length > 0
    ? await supabase
        .from('wa_conversations')
        .select('id, lead_id, wa_contact_name, last_message_at')
        .eq('unit_id', unitId)
        .in('lead_id', leadIds)
    : { data: [] }

  // A conversa mais recente de cada negócio (é a que o atendente vai abrir)
  const conversaPorLead = new Map<string, string>()
  for (const c of [...(conversas ?? [])].sort(
    (a, b) => String(b.last_message_at ?? '').localeCompare(String(a.last_message_at ?? '')),
  )) {
    if (c.lead_id && !conversaPorLead.has(c.lead_id)) conversaPorLead.set(c.lead_id, c.id)
  }

  return (
    <AgendamentosClient
      agendamentos={(leads ?? []) as never[]}
      conversas={Object.fromEntries(conversaPorLead)}
      funis={(funis ?? []) as never[]}
      etapas={(etapas ?? []) as never[]}
      fuso={fuso}
    />
  )
}
