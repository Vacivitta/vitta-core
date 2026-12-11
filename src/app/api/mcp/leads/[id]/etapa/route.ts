/**
 * POST /api/mcp/leads/{id}/etapa — move o lead para outra etapa (API de
 * escrita, V2.0-F3). Body: { stage_id }. A etapa tem que ser da unidade do
 * token; a mudança é feita com a sessão do usuário do token (RLS dele), grava
 * o histórico como "api" e avisa o motor (etapa_movida). Um negócio ganho ou
 * perdido muda de status pela etapa, como no quadro.
 */
import { NextResponse } from 'next/server'
import { autenticarApi, erroApi, UUID } from '@/lib/api/autenticar'
import { createAdminClient } from '@/lib/supabase/admin'
import { despacharEvento } from '@/lib/automacoes-v2/despacho'

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await autenticarApi(req)
  if (!auth.ok) return auth.resposta
  const { supabase, unitId, userId } = auth.ctx
  const { id } = await params
  if (!UUID.test(id)) return erroApi(404, 'lead não encontrado')
  const body = await req.json().catch(() => null) as { stage_id?: unknown } | null
  const stageId = typeof body?.stage_id === 'string' ? body.stage_id : ''
  if (!UUID.test(stageId)) return erroApi(400, 'stage_id inválido')

  const [{ data: lead }, { data: etapa }] = await Promise.all([
    supabase.from('leads').select('id, stage_id, arquivado').eq('id', id).eq('unit_id', unitId).maybeSingle<{ id: string; stage_id: string | null; arquivado: boolean }>(),
    supabase.from('funnel_stages').select('id, funnel_id').eq('id', stageId).eq('unit_id', unitId).maybeSingle<{ id: string; funnel_id: string }>(),
  ])
  if (!lead) return erroApi(404, 'lead não encontrado')
  if (!etapa) return erroApi(400, 'stage_id não é uma etapa desta unidade')
  if (lead.arquivado) return erroApi(409, 'lead arquivado: desarquive na tela antes de mover')
  if (lead.stage_id === stageId) return NextResponse.json({ dados: { id, stage_id: stageId, movido: false } })

  const { data: movido, error } = await supabase
    .from('leads')
    .update({ stage_id: stageId, funnel_id: etapa.funnel_id })
    .eq('id', id)
    .select('id')
    .maybeSingle()
  if (error || !movido) return erroApi(403, 'sem permissão para mover este lead')

  const { error: histErr } = await supabase.rpc('record_stage_history', {
    p_lead_id: id, p_de_stage: lead.stage_id, p_para_stage: stageId, p_movido_por: userId, p_movido_via: 'api',
  })
  if (histErr) console.error('[api/mcp] record_stage_history falhou:', histErr.message)

  try {
    await despacharEvento(createAdminClient(), {
      gatilho: 'etapa_movida', lead_id: id, unit_id: unitId, origem: 'usuario',
      dados_extras: { de_stage_id: lead.stage_id, para_stage_id: stageId, movido_via: 'api' },
    })
  } catch (e) {
    console.error('[api/mcp] despacharEvento falhou:', e instanceof Error ? e.message : String(e))
  }
  return NextResponse.json({ dados: { id, stage_id: stageId, movido: true } })
}
