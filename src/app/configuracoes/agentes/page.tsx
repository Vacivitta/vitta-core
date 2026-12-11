import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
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

  // Modelos compartilhados com a unidade ou com o licenciado dela. Os
  // compartilhamentos vêm com a sessão (a policy limita às unidades do
  // usuário); o nome e o tipo do modelo, pelo servidor: a unidade adotante
  // não lê ia_modelos (uma policy direta entraria em recursão com a de autor
  // dos compartilhamentos).
  const admin = createAdminClient()
  const { data: unidade } = unitId
    ? await admin.from('units').select('tenant_id').eq('id', unitId).maybeSingle<{ tenant_id: string | null }>()
    : { data: null }
  let busca = supabase.from('ia_modelo_compartilhamentos').select('*')
  busca = unidade?.tenant_id
    ? busca.or(`unit_id.eq.${unitId},licenciado_id.eq.${unidade.tenant_id}`)
    : busca.eq('unit_id', unitId)
  const { data: linhas } = unitId ? await busca : { data: [] }
  const ids = [...new Set((linhas ?? []).map(c => c.modelo_id as string))]
  const { data: modelos } = ids.length
    ? await admin.from('ia_modelos').select('id, nome, tipo, unit_id_origem').in('id', ids).eq('ativo', true)
    : { data: [] }
  const porId = new Map((modelos ?? []).map(m => [m.id as string, m]))
  const compartilhamentos = (linhas ?? []).map(c => ({ ...c, ia_modelos: porId.get(c.modelo_id as string) ?? null }))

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
