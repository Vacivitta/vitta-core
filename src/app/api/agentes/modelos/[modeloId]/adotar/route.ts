/**
 * POST /api/agentes/modelos/[modeloId]/adotar — a unidade ativa adota um
 * modelo de agente compartilhado com ela (pela unidade ou pelo licenciado).
 *
 * - Só gestor/admin; a unidade é a ativa do perfil (nunca a do body).
 * - O compartilhamento é conferido com a sessão (a policy mostra só os da
 *   unidade e do licenciado dela). O modelo e a versão vêm depois pelo
 *   servidor: a unidade adotante não lê ia_modelos direto.
 * - O agente nasce em rascunho, com a configuração da versão adotada
 *   (identidade, instruções, funcionamento) e as ações dela; o gestor revisa
 *   e aprova. Instruções e identidade de agente adotado não são editáveis
 *   (src/app/api/agentes/[id]/route.ts): mudam só com nova versão do modelo.
 */
import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { buscarPerfil } from '@/lib/supabase/perfil'
import { isPerfilGestor } from '@/lib/auth/access'
import { ACOES_DO_AGENTE, nivelEfetivo, type NivelAcao } from '@/lib/agentes/monitor/regras'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const NIVEIS = new Set<NivelAcao>(['observar', 'sugerir', 'executar'])

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ modeloId: string }> },
) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'não autenticado' }, { status: 401 })

  const { data: perfil } = await buscarPerfil(supabase, user.id, 'unit_id, perfil')
  if (!perfil?.unit_id || !isPerfilGestor(perfil.perfil)) return NextResponse.json({ error: 'sem permissão' }, { status: 403 })
  const unitId = perfil.unit_id as string

  const { modeloId } = await params
  if (!UUID.test(modeloId)) return NextResponse.json({ error: 'modelo não encontrado' }, { status: 404 })

  const admin = createAdminClient()
  const { data: unidade } = await admin.from('units').select('tenant_id').eq('id', unitId).maybeSingle<{ tenant_id: string | null }>()

  let busca = supabase
    .from('ia_modelo_compartilhamentos')
    .select('versao_adotada')
    .eq('modelo_id', modeloId)
  busca = unidade?.tenant_id
    ? busca.or(`unit_id.eq.${unitId},licenciado_id.eq.${unidade.tenant_id}`)
    : busca.eq('unit_id', unitId)
  const { data: compartilhamentos } = await busca
  const compartilhamento = (compartilhamentos ?? [])[0] as { versao_adotada: number } | undefined
  if (!compartilhamento) return NextResponse.json({ error: 'modelo não compartilhado com esta unidade' }, { status: 404 })

  const { data: jaAdotado } = await admin
    .from('ia_agentes').select('id').eq('unit_id', unitId).eq('modelo_id', modeloId).limit(1).maybeSingle()
  if (jaAdotado) return NextResponse.json({ error: 'a unidade já adotou este modelo' }, { status: 409 })

  const [{ data: modelo }, { data: versao }] = await Promise.all([
    admin.from('ia_modelos').select('id, nome, tipo, identidade, instrucoes, funcionamento').eq('id', modeloId).maybeSingle(),
    admin.from('ia_modelo_versoes')
      .select('id, identidade, instrucoes, funcionamento, acoes')
      .eq('modelo_id', modeloId)
      .eq('versao', compartilhamento.versao_adotada)
      .maybeSingle(),
  ])
  if (!modelo) return NextResponse.json({ error: 'modelo não encontrado' }, { status: 404 })

  const { data: agente, error } = await supabase
    .from('ia_agentes')
    .insert({
      unit_id: unitId,
      tipo: modelo.tipo,
      nome: modelo.nome,
      identidade: versao?.identidade ?? modelo.identidade ?? {},
      instrucoes: versao?.instrucoes ?? modelo.instrucoes ?? '',
      funcionamento: versao?.funcionamento ?? modelo.funcionamento ?? {},
      status: 'rascunho',
      versao: compartilhamento.versao_adotada,
      modelo_id: modelo.id,
      modelo_versao_id: versao?.id ?? null,
      criado_por: user.id,
    })
    .select()
    .single()
  if (error || !agente) {
    console.error('[agentes/adotar]', error?.message)
    return NextResponse.json({ error: 'Não foi possível adotar o modelo' }, { status: 500 })
  }

  // Ações da versão: só as que um agente pode ter, e nunca executando direto com o paciente
  const acoes = (Array.isArray(versao?.acoes) ? versao.acoes : []).flatMap((a: unknown) => {
    const r = (a && typeof a === 'object' ? a : {}) as Record<string, unknown>
    const acao = String(r.acao ?? '')
    const nivel = String(r.nivel ?? '') as NivelAcao
    return ACOES_DO_AGENTE.has(acao) && NIVEIS.has(nivel)
      ? [{ agente_id: agente.id, acao, nivel: nivelEfetivo(acao, nivel) }]
      : []
  })
  if (acoes.length) {
    const { error: acoesErr } = await supabase.from('ia_agente_acoes').insert(acoes)
    if (acoesErr) console.error('[agentes/adotar] ações:', acoesErr.message)
  }

  return NextResponse.json({ agente })
}
