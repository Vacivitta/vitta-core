import type { SupabaseClient } from '@supabase/supabase-js'
import type { ContextoExecucao } from './tipos.ts'
import { STATUS_ORCAMENTO_NO_VALOR, somaOrcamentosAtivos, valorDoNegocio } from '../valor-negocio.ts'

// ---------------------------------------------------------------------------
// O que a engine sabe do lead quando um fluxo roda.
//
// As condições comparam o lead com o que o gestor configurou; para isso a
// engine precisa da etapa, do valor do negócio, das tags e de quem é o
// responsável. O valor é o mesmo do funil e do dashboard: o negociado, senão o
// da proposta, senão a soma dos orçamentos ativos.
// ---------------------------------------------------------------------------

export async function montarContexto(
  supabase: SupabaseClient,
  unitId: string,
  leadId: string,
  extras: {
    conversation_id?: string | null
    dados_extras?: Record<string, unknown>
  } = {},
): Promise<ContextoExecucao> {
  const { data: lead } = await supabase
    .from('leads')
    .select('id, nome, stage_id, funnel_id, responsavel_id, campanha_id, stage_changed_at, status, arquivado')
    .eq('id', leadId)
    .maybeSingle()

  if (!lead) {
    return {
      unit_id: unitId,
      lead_id: leadId,
      conversation_id: extras.conversation_id ?? null,
      dados_extras: extras.dados_extras ?? {},
    }
  }

  const [valor, tags, mensagens, tarefas] = await Promise.all([
    valorDoLead(supabase, leadId),
    tagsDoLead(supabase, leadId),
    mensagensDoLead(supabase, leadId),
    tarefasPendentes(supabase, leadId),
  ])

  return {
    unit_id: unitId,
    lead_id: leadId,
    conversation_id: extras.conversation_id ?? null,
    lead: {
      id: lead.id,
      nome: lead.nome,
      stage_id: lead.stage_id,
      funnel_id: lead.funnel_id,
      valor,
      tags,
      campanha_id: lead.campanha_id,
      responsavel_id: lead.responsavel_id,
      status: lead.status,
      arquivado: lead.arquivado,
      stage_changed_at: lead.stage_changed_at,
      ultima_mensagem_paciente_em: mensagens.paciente,
      ultima_mensagem_atendente_em: mensagens.atendente,
      tarefas_pendentes: tarefas,
    },
    dados_extras: extras.dados_extras ?? {},
  }
}

/** A última mensagem de cada lado na conversa do lead. */
async function mensagensDoLead(
  supabase: SupabaseClient,
  leadId: string,
): Promise<{ paciente: string | null; atendente: string | null }> {
  const { data: conversas } = await supabase
    .from('wa_conversations')
    .select('id')
    .eq('lead_id', leadId)

  const ids = (conversas ?? []).map((conversa) => conversa.id as string)
  if (ids.length === 0) return { paciente: null, atendente: null }

  const [doPaciente, doAtendente] = await Promise.all([
    supabase
      .from('wa_messages')
      .select('created_at')
      .in('conversation_id', ids)
      .eq('direction', 'inbound')
      .order('created_at', { ascending: false })
      .limit(1),
    supabase
      .from('wa_messages')
      .select('created_at')
      .in('conversation_id', ids)
      .eq('direction', 'outbound')
      .order('created_at', { ascending: false })
      .limit(1),
  ])

  return {
    paciente: doPaciente.data?.[0]?.created_at ?? null,
    atendente: doAtendente.data?.[0]?.created_at ?? null,
  }
}

/** Quantas tarefas pendentes o lead tem. */
async function tarefasPendentes(supabase: SupabaseClient, leadId: string): Promise<number> {
  const { count } = await supabase
    .from('lead_tasks')
    .select('id', { count: 'exact', head: true })
    .eq('lead_id', leadId)
    .eq('concluida', false)

  return count ?? 0
}

/** O valor do negócio (src/lib/valor-negocio.ts): negociado, senão proposta, senão a soma dos orçamentos ativos. */
async function valorDoLead(supabase: SupabaseClient, leadId: string): Promise<number | null> {
  const { data: negociacao } = await supabase
    .from('lead_negotiation')
    .select('valor_negociado, valor_proposta')
    .eq('lead_id', leadId)
    .maybeSingle()

  const semOrcamento = valorDoNegocio(negociacao?.valor_negociado, negociacao?.valor_proposta, null)
  if (semOrcamento !== null) return semOrcamento

  const { data: orcamentos } = await supabase
    .from('quotes')
    .select('status, total_calculado')
    .eq('lead_id', leadId)
    .in('status', [...STATUS_ORCAMENTO_NO_VALOR])

  return valorDoNegocio(null, null, somaOrcamentosAtivos(orcamentos ?? []))
}

/** Os nomes das tags do lead (o catálogo é wa_tags). */
async function tagsDoLead(supabase: SupabaseClient, leadId: string): Promise<string[]> {
  const { data: aplicacoes } = await supabase
    .from('lead_tags')
    .select('tag_id')
    .eq('lead_id', leadId)

  const ids = (aplicacoes ?? []).map((linha) => linha.tag_id as string)
  if (ids.length === 0) return []

  const { data: catalogo } = await supabase
    .from('wa_tags')
    .select('id, name')
    .in('id', ids)

  return (catalogo ?? []).map((tag) => tag.name as string)
}
