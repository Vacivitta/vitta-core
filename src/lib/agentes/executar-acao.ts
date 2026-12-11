import type { SupabaseClient } from '@supabase/supabase-js'
import { executarAcao } from '@/lib/automacoes-v2/acoes'
import { montarContexto } from '@/lib/automacoes-v2/contexto'
import type { AcaoAutomacao, OrigemEvento } from '@/lib/automacoes-v2/tipos'
import { ACOES_COM_PACIENTE, estadoAntes, validarParametros } from './monitor/regras'

// ---------------------------------------------------------------------------
// Uma ação de agente rodando pelo motor V2.0, com as mesmas travas de um
// fluxo: parâmetros conferidos por tipo, lead da unidade, contexto completo
// do lead (status, arquivado, etapa) e a origem marcada — o que nasce de
// agente não manda mensagem ao paciente pela cascata (acoes.ts).
// Devolve o estado de antes, para o "desfazer".
// ---------------------------------------------------------------------------

export interface AcaoDoAgente {
  unitId: string
  leadId: string
  agenteId: string
  execucaoId: string | null
  conversationId?: string | null
  acao: string
  parametros: unknown
  /** 'agente': o próprio agente executou; 'agente_aprovado': uma pessoa aprovou a sugestão */
  origem: Extract<OrigemEvento, 'agente' | 'agente_aprovado'>
}

export async function executarAcaoDoAgente(
  supabase: SupabaseClient,
  a: AcaoDoAgente,
): Promise<{ ok: boolean; erro?: string; params: Record<string, unknown>; antes: Record<string, unknown> }> {
  const v = validarParametros(a.acao, a.parametros)
  if (!v.ok) return { ok: false, erro: v.erro, params: {}, antes: {} }
  if (a.origem === 'agente' && ACOES_COM_PACIENTE.has(a.acao)) {
    return { ok: false, erro: 'ação com o paciente só roda com aprovação', params: v.params, antes: {} }
  }

  const { data: lead } = await supabase
    .from('leads')
    .select('stage_id, responsavel_id')
    .eq('id', a.leadId)
    .eq('unit_id', a.unitId)
    .maybeSingle<{ stage_id: string | null; responsavel_id: string | null }>()
  if (!lead) return { ok: false, erro: 'lead não é desta unidade', params: v.params, antes: {} }

  const contexto = await montarContexto(supabase, a.unitId, a.leadId, {
    conversation_id: a.conversationId ?? null,
    dados_extras: { agente_id: a.agenteId, execucao_id: a.execucaoId },
  })
  contexto.origem = a.origem

  const antes = estadoAntes(a.acao, lead)
  const acao: AcaoAutomacao = { tipo: a.acao as AcaoAutomacao['tipo'], params: v.params }
  try {
    const r = await executarAcao(supabase, acao, contexto, { fluxo_id: a.agenteId, gatilho: 'mensagem_recebida', profundidade: 0 })
    return { ok: r.ok, erro: r.erro, params: v.params, antes }
  } catch (err) {
    return { ok: false, erro: err instanceof Error ? err.message : 'erro desconhecido', params: v.params, antes }
  }
}

/** Notifica o responsável pelo lead (colunas de notifications: type, title, body). */
export async function notificarResponsavel(
  supabase: SupabaseClient,
  unitId: string,
  leadId: string,
  titulo: string,
  corpo: string,
): Promise<void> {
  const { data: lead } = await supabase
    .from('leads')
    .select('responsavel_id')
    .eq('id', leadId)
    .eq('unit_id', unitId)
    .maybeSingle<{ responsavel_id: string | null }>()
  if (!lead?.responsavel_id) return
  const { error } = await supabase.from('notifications').insert({
    unit_id: unitId,
    user_id: lead.responsavel_id,
    type: 'agente_ia',
    title: titulo,
    body: corpo.slice(0, 500),
    lead_id: leadId,
  })
  if (error) console.error('[agentes] notificação não gravada:', error.message)
}
