/**
 * GET /api/mcp/leads/{id} — o lead, as tags, o histórico de etapas e os
 * orçamentos (sem o link público). API de leitura, V2.0-F2.
 */
import { NextResponse } from 'next/server'
import { autenticarApi, erroApi, UUID } from '@/lib/api/autenticar'
import { CAMPOS_LEAD, leadDaApi } from '@/lib/api/lead'

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await autenticarApi(req)
  if (!auth.ok) return auth.resposta
  const { supabase, unitId } = auth.ctx
  const { id } = await params
  if (!UUID.test(id)) return erroApi(404, 'lead não encontrado')

  const { data: lead } = await supabase.from('leads').select(CAMPOS_LEAD).eq('id', id).eq('unit_id', unitId).maybeSingle()
  if (!lead) return erroApi(404, 'lead não encontrado')

  const [{ data: tags }, { data: historico }, { data: orcamentos }, { data: conversas }] = await Promise.all([
    supabase.from('lead_tags').select('tag:wa_tags(name)').eq('lead_id', id),
    supabase.from('lead_stage_history').select('de_stage_id, para_stage_id, criado_em, movido_via').eq('lead_id', id).order('criado_em'),
    supabase.from('quotes')
      .select('id, numero, status, total_calculado, validade_ate, enviado_em, visualizado_em, aceito_em, motivo_recusa, criado_em')
      .eq('lead_id', id).eq('unit_id', unitId).order('criado_em', { ascending: false }),
    supabase.from('wa_conversations').select('id, status, last_message_at').eq('lead_id', id).eq('unit_id', unitId),
  ])

  return NextResponse.json({
    dados: {
      ...leadDaApi(lead as unknown as Parameters<typeof leadDaApi>[0]),
      tags: (tags ?? []).flatMap(t => {
        const tag = (Array.isArray(t.tag) ? t.tag[0] : t.tag) as { name: string } | null
        return tag ? [tag.name] : []
      }),
      historico_etapas: historico ?? [],
      orcamentos: orcamentos ?? [],
      conversas: conversas ?? [],
    },
  })
}
