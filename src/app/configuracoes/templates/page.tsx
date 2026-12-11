import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { buscarPerfil } from '@/lib/supabase/perfil'
import { isPerfilGestor } from '@/lib/auth/access'
import type { Profile, QuoteTemplate } from '@/types/database'
import OrcamentoOnlineClient, { type UnidadeOrcamento, type VacinaOrcamento } from './OrcamentoOnlineClient'

export const metadata = { title: 'Orçamento online — VittaDesk' }

export default async function OrcamentoOnlinePage() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const { data: profileData } = await buscarPerfil(supabase, user.id, '*')
  if (!profileData) redirect('/login')
  if (!isPerfilGestor(profileData.perfil)) redirect('/funil')
  const unitId = (profileData as Profile).unit_id
  if (!unitId) redirect('/funil')

  const [{ data: unidade }, { data: vacinas }, { data: templates }] = await Promise.all([
    // units: leitura pelo servidor depois de conferir o perfil (a página só mostra a unidade ativa)
    createAdminClient().from('units')
      .select('id, nome, slug, endereco, complemento, bairro, cep, telefone, whatsapp, usa_central_whatsapp, mapa_link, cnpj, foto')
      .eq('id', unitId).single<UnidadeOrcamento>(),
    supabase.from('products')
      .select('id, nome, nome_exibicao, marca, categoria, cor, descricao, protege_contra, aplicacao, tipo_vacina, imagem, imagem_fit')
      .eq('unit_id', unitId).eq('ativo', true).order('nome')
      .returns<VacinaOrcamento[]>(),
    supabase.from('quote_templates').select('*').eq('unit_id', unitId).order('nome'),
  ])
  if (!unidade) redirect('/funil')

  return (
    <OrcamentoOnlineClient
      currentUser={profileData as Profile}
      unidade={unidade}
      vacinas={vacinas ?? []}
      templates={(templates ?? []) as QuoteTemplate[]}
    />
  )
}
