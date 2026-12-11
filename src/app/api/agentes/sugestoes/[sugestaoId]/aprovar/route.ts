/**
 * POST /api/agentes/sugestoes/[sugestaoId]/aprovar — o gestor aprova uma
 * sugestão do agente e ela roda pelo motor.
 *
 * - Só roda uma vez: a sugestão passa de 'pendente' para 'aprovada' numa
 *   atualização condicional (pendente e ainda no prazo). Duplo clique,
 *   sugestão vencida ou já recusada recebem 409 e nada roda.
 * - Só o gestor da unidade (a policy de ia_sugestoes: o atendente não grava).
 * - A ação roda com as travas de um fluxo (executarAcaoDoAgente): parâmetros
 *   conferidos, lead da unidade, contexto do lead, origem 'agente_aprovado'.
 * - Executada, guarda o estado de antes nos parâmetros (para desfazer).
 */
import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { isFlagAtiva } from '@/lib/feature-flags'
import { executarAcaoDoAgente } from '@/lib/agentes/executar-acao'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

interface Sugestao {
  id: string
  unit_id: string
  lead_id: string
  agente_id: string
  execucao_id: string | null
  acao: string
  parametros: Record<string, unknown>
  status: string
  expira_em: string
}

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ sugestaoId: string }> },
) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'não autenticado' }, { status: 401 })

  const { sugestaoId } = await params
  if (!UUID.test(sugestaoId)) return NextResponse.json({ error: 'sugestão não encontrada' }, { status: 404 })

  const { data: atual } = await supabase
    .from('ia_sugestoes')
    .select('id, unit_id, status, expira_em')
    .eq('id', sugestaoId)
    .maybeSingle<Pick<Sugestao, 'id' | 'unit_id' | 'status' | 'expira_em'>>()
  if (!atual) return NextResponse.json({ error: 'sugestão não encontrada' }, { status: 404 })

  const admin = createAdminClient()
  if (!await isFlagAtiva('IA_ATIVA', admin, atual.unit_id)) {
    return NextResponse.json({ error: 'IA desligada nesta unidade' }, { status: 403 })
  }

  const agora = new Date().toISOString()
  const { data: sugestao, error } = await supabase
    .from('ia_sugestoes')
    .update({ status: 'aprovada', decidido_por: user.id, decidido_em: agora })
    .eq('id', sugestaoId)
    .eq('status', 'pendente')
    .gt('expira_em', agora)
    .select('id, unit_id, lead_id, agente_id, execucao_id, acao, parametros, status, expira_em')
    .maybeSingle<Sugestao>()

  if (error) return NextResponse.json({ error: 'Não foi possível aprovar' }, { status: 500 })
  if (!sugestao) {
    const motivo = atual.status !== 'pendente' ? `a sugestão já está ${atual.status}` : 'a sugestão venceu'
    return NextResponse.json({ error: motivo }, { status: 409 })
  }

  const r = await executarAcaoDoAgente(admin, {
    unitId: sugestao.unit_id,
    leadId: sugestao.lead_id,
    agenteId: sugestao.agente_id,
    execucaoId: sugestao.execucao_id,
    acao: sugestao.acao,
    parametros: sugestao.parametros,
    origem: 'agente_aprovado',
  })

  if (r.ok) {
    await admin
      .from('ia_sugestoes')
      .update({ status: 'executada', parametros: { ...r.params, ...r.antes } })
      .eq('id', sugestao.id)
      .eq('status', 'aprovada')
  }
  // Se falhou, fica 'aprovada' (decidida): não volta para a fila nem roda de novo

  return NextResponse.json({ ok: true, status: r.ok ? 'executada' : 'aprovada', executada: r.ok, erro: r.erro })
}
