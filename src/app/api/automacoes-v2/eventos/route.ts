/**
 * POST /api/automacoes-v2/eventos — o navegador avisa um evento do lead
 * (criado, ganho, perdido, reaberto, etapa movida, arquivado, tarefa...).
 *
 * O motor roda aqui, no servidor, com o cliente admin: a sessão do navegador
 * não tem acesso às tabelas de trava e de rastro (automacao_locks,
 * automacao_execucoes), então o motor rodando no navegador nunca executava.
 *
 * Quem chama não escolhe a unidade nem inventa o fato: a unidade vem do lead
 * (lido com a sessão, então só passa lead que o usuário vê) e o estado do lead
 * tem que bater com o evento (lead_ganho só com o negócio ganho, etapa_movida
 * só com o lead na etapa de destino, e assim por diante).
 *
 * Body: { gatilho, lead_id, dados_extras? }
 */
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { despacharEvento } from '@/lib/automacoes-v2'
import { EVENTOS_DO_NAVEGADOR, type EventoDoNavegador } from '@/lib/automacoes-v2/evento-do-navegador'

export const maxDuration = 30

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

interface LeadLido {
  id: string
  unit_id: string
  stage_id: string | null
  status: string
  arquivado: boolean
}

export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Não autenticado' }, { status: 401 })

  const body = await req.json().catch(() => null) as {
    gatilho?: unknown
    lead_id?: unknown
    dados_extras?: unknown
  } | null

  const gatilho = body?.gatilho
  if (typeof gatilho !== 'string' || !(EVENTOS_DO_NAVEGADOR as readonly string[]).includes(gatilho)) {
    return NextResponse.json({ error: 'gatilho inválido' }, { status: 400 })
  }
  const leadId = body?.lead_id
  if (typeof leadId !== 'string' || !UUID.test(leadId)) {
    return NextResponse.json({ error: 'lead_id inválido' }, { status: 400 })
  }
  const extras = body?.dados_extras
  const dadosExtras = extras && typeof extras === 'object' && !Array.isArray(extras)
    ? extras as Record<string, unknown>
    : {}
  if (JSON.stringify(dadosExtras).length > 4000) {
    return NextResponse.json({ error: 'dados_extras grande demais' }, { status: 400 })
  }

  const { data: lead } = await supabase
    .from('leads')
    .select('id, unit_id, stage_id, status, arquivado')
    .eq('id', leadId)
    .maybeSingle<LeadLido>()
  if (!lead) return NextResponse.json({ error: 'Lead não encontrado' }, { status: 404 })

  const confere = await eventoConfereComOLead(supabase, gatilho as EventoDoNavegador, lead, dadosExtras)
  if (!confere) return NextResponse.json({ error: 'o lead não está no estado do evento' }, { status: 409 })

  const resultado = await despacharEvento(createAdminClient(), {
    gatilho: gatilho as EventoDoNavegador,
    lead_id: lead.id,
    unit_id: lead.unit_id,
    dados_extras: dadosExtras,
    origem: 'usuario',
  })

  return NextResponse.json({
    motor_ativo: resultado.motor_ativo,
    fluxos: resultado.fluxos.length,
  })
}

async function eventoConfereComOLead(
  supabase: Awaited<ReturnType<typeof createClient>>,
  gatilho: EventoDoNavegador,
  lead: LeadLido,
  extras: Record<string, unknown>,
): Promise<boolean> {
  switch (gatilho) {
    case 'lead_criado':       return true
    case 'lead_ganho':        return lead.status === 'ganho'
    case 'lead_perdido':      return lead.status === 'perdido'
    case 'lead_reaberto':     return lead.status === 'aberto'
    case 'lead_arquivado':    return lead.arquivado
    case 'lead_desarquivado': return !lead.arquivado
    case 'etapa_movida':      return typeof extras.para_stage_id === 'string' && extras.para_stage_id === lead.stage_id
    case 'tarefa_criada':
    case 'tarefa_concluida':
    case 'tarefa_reaberta': {
      const tarefaId = extras.task_id
      if (typeof tarefaId !== 'string' || !UUID.test(tarefaId)) return false
      const { data: tarefa } = await supabase
        .from('lead_tasks')
        .select('concluida')
        .eq('id', tarefaId)
        .eq('lead_id', lead.id)
        .maybeSingle<{ concluida: boolean }>()
      if (!tarefa) return false
      return gatilho === 'tarefa_concluida' ? tarefa.concluida : !tarefa.concluida
    }
  }
}
