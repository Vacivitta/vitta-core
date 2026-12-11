/**
 * Contatos por campanha: o que cada campanha de marketing trouxe no período.
 * Lê com a sessão do usuário (RLS por unidade); não usa o service-role.
 */
import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { buscarPerfil } from '@/lib/supabase/perfil'
import {
  contatosPorCampanha, inicioDoPeriodo, periodoValido,
  type CampanhaResumo, type ContatoRecebido,
} from '@/lib/campanhas/contatos'
import ContatosPorCampanhaClient from './ContatosPorCampanhaClient'

export const metadata = { title: 'Contatos por campanha — VittaDesk' }

// Teto de contatos listados por período; acima disso a contagem continua certa
// pelo total, mas a lista de nomes fica truncada.
const MAX_CONTATOS = 5000

export default async function ContatosPorCampanhaPage({
  searchParams,
}: {
  searchParams: Promise<{ periodo?: string }>
}) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const { data: profile } = await buscarPerfil(supabase, user.id, 'unit_id')
  if (!profile?.unit_id) redirect('/login')
  const unitId = profile.unit_id

  const periodo = periodoValido((await searchParams).periodo)
  const inicio = inicioDoPeriodo(periodo)

  const [campanhasRes, contatosRes, totalRes] = await Promise.all([
    supabase.from('campanhas').select('id, nome, plataforma, ativa').eq('unit_id', unitId).order('nome'),
    supabase.from('leads')
      .select('id, nome, sobrenome, campanha_id, created_at')
      .eq('unit_id', unitId)
      .not('campanha_id', 'is', null)
      .gte('created_at', inicio)
      .order('created_at', { ascending: false })
      .limit(MAX_CONTATOS),
    supabase.from('leads').select('id', { count: 'exact', head: true })
      .eq('unit_id', unitId)
      .gte('created_at', inicio),
  ])

  const campanhas = (campanhasRes.data ?? []) as CampanhaResumo[]
  const contatos: ContatoRecebido[] = ((contatosRes.data ?? []) as {
    id: string; nome: string | null; sobrenome: string | null; campanha_id: string; created_at: string
  }[]).map(l => ({
    id: l.id,
    nome: [l.nome, l.sobrenome].filter(Boolean).join(' ') || 'Sem nome',
    campanha_id: l.campanha_id,
    created_at: l.created_at,
  }))

  return (
    <ContatosPorCampanhaClient
      periodo={periodo}
      linhas={contatosPorCampanha(campanhas, contatos)}
      totalNovos={totalRes.count ?? 0}
      deCampanha={contatos.length}
      erro={campanhasRes.error?.message ?? contatosRes.error?.message ?? totalRes.error?.message ?? null}
    />
  )
}
