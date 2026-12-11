/**
 * POST /api/agentes/sugestoes/[sugestaoId]/desfazer — o gestor desfaz uma
 * ação do agente já executada.
 *
 * A volta usa o estado gravado na execução (etapa e responsável de antes,
 * regras.ts: estadoAntes/reversaoDe). Ação sem volta segura (tarefa, aviso,
 * mensagem) recebe 400. O clique do gestor é a decisão: a reversão roda na
 * hora, pelo motor, e fica registrada como uma sugestão executada que aponta
 * para a original — por isso uma ação só é desfeita uma vez.
 */
import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { isFlagAtiva } from '@/lib/feature-flags'
import { executarAcaoDoAgente } from '@/lib/agentes/executar-acao'
import { reversaoDe } from '@/lib/agentes/monitor/regras'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ sugestaoId: string }> },
) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'não autenticado' }, { status: 401 })

  const { sugestaoId } = await params
  if (!UUID.test(sugestaoId)) return NextResponse.json({ error: 'sugestão não encontrada' }, { status: 404 })

  // Com a sessão: a policy de ia_sugestoes só mostra ao gestor da unidade
  const { data: original } = await supabase
    .from('ia_sugestoes')
    .select('id, unit_id, lead_id, agente_id, execucao_id, acao, parametros, status')
    .eq('id', sugestaoId)
    .maybeSingle<{
      id: string; unit_id: string; lead_id: string; agente_id: string; execucao_id: string
      acao: string; parametros: Record<string, unknown>; status: string
    }>()
  if (!original) return NextResponse.json({ error: 'sugestão não encontrada' }, { status: 404 })
  if (original.status !== 'executada') {
    return NextResponse.json({ error: 'só ações executadas podem ser desfeitas' }, { status: 400 })
  }

  const admin = createAdminClient()
  if (!await isFlagAtiva('IA_ATIVA', admin, original.unit_id)) {
    return NextResponse.json({ error: 'IA desligada nesta unidade' }, { status: 403 })
  }

  const reversao = reversaoDe(original.acao, original.parametros ?? {})
  if (!reversao) return NextResponse.json({ error: 'esta ação não tem como ser desfeita' }, { status: 400 })

  const { data: jaDesfeita } = await admin
    .from('ia_sugestoes')
    .select('id')
    .eq('unit_id', original.unit_id)
    .eq('parametros->>desfaz', original.id)
    .limit(1)
    .maybeSingle()
  if (jaDesfeita) return NextResponse.json({ error: 'esta ação já foi desfeita' }, { status: 409 })

  const r = await executarAcaoDoAgente(admin, {
    unitId: original.unit_id,
    leadId: original.lead_id,
    agenteId: original.agente_id,
    execucaoId: original.execucao_id,
    acao: reversao.acao,
    parametros: reversao.params,
    origem: 'agente_aprovado',
  })
  if (!r.ok) return NextResponse.json({ error: `não foi possível desfazer: ${r.erro ?? 'erro'}` }, { status: 409 })

  const agora = new Date().toISOString()
  await admin.from('ia_sugestoes').insert({
    execucao_id: original.execucao_id,
    agente_id: original.agente_id,
    unit_id: original.unit_id,
    lead_id: original.lead_id,
    acao: reversao.acao,
    parametros: { ...r.params, ...r.antes, desfaz: original.id },
    motivo: `Desfaz "${original.acao}"`,
    status: 'executada',
    decidido_por: user.id,
    decidido_em: agora,
  })

  return NextResponse.json({ ok: true })
}
