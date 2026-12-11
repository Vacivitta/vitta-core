import type { SupabaseClient } from '@supabase/supabase-js'
import { falha, type ResultadoAutomacao } from './execucao.ts'
import { despacharEvento } from '../automacoes-v2/despacho.ts'
import type { OrigemEvento } from '../automacoes-v2/tipos.ts'

/** De onde veio a mudança de etapa, para o evento que ela gera. */
export interface OrigemMovimento {
  /** Nível do fluxo que moveu (o evento sai com este nível + 1) */
  profundidade?: number
  /** Quem moveu: um fluxo ou um agente de IA */
  origem?: OrigemEvento
}

/**
 * Move um lead para outra etapa do funil por automação (evento ou tempo).
 * Atualiza `stage_id` e `funnel_id` (senão o card some do kanban quando a etapa
 * é de outro funil) e grava `lead_stage_history`, que nenhum trigger grava: o app
 * registra o histórico desde a 030.
 *
 * A etapa tem que ser da unidade do lead: quem chama é o servidor (cliente
 * admin, sem RLS), e o id da etapa vem de uma regra ou de um agente.
 *
 * Depois de mover, avisa o motor V2 (`etapa_movida`), com a profundidade e a
 * origem de quem moveu: assim a cascata respeita o limite e um movimento feito
 * por agente não termina em mensagem ao paciente.
 */
export async function moverLeadDeEtapa(
  supabase:    SupabaseClient,
  lead:        { id: string; stage_id: string | null },
  paraStageId: string,
  de:          OrigemMovimento = {},
): Promise<ResultadoAutomacao> {
  if (lead.stage_id === paraStageId) return { kind: 'pulado', motivo: 'ja_na_etapa' }

  const [{ data: stage, error: stageErr }, { data: leadRow, error: leadErr }] = await Promise.all([
    supabase.from('funnel_stages').select('funnel_id, unit_id').eq('id', paraStageId).maybeSingle(),
    supabase.from('leads').select('unit_id').eq('id', lead.id).maybeSingle(),
  ])

  if (stageErr) return falha('banco', stageErr)
  if (leadErr) return falha('banco', leadErr)
  if (!stage || !leadRow) return { kind: 'pulado', motivo: 'mal_configurada' }
  if (stage.unit_id !== leadRow.unit_id) return { kind: 'pulado', motivo: 'mal_configurada' }
  const unitId: string = leadRow.unit_id

  const { error: updateErr } = await supabase
    .from('leads')
    .update(stage.funnel_id ? { stage_id: paraStageId, funnel_id: stage.funnel_id } : { stage_id: paraStageId })
    .eq('id', lead.id)

  if (updateErr) return falha('banco', updateErr)

  const { error: historyErr } = await supabase.from('lead_stage_history').insert({
    lead_id:       lead.id,
    de_stage_id:   lead.stage_id,
    para_stage_id: paraStageId,
    movido_por:    null,
    movido_via:    de.origem === 'agente' ? 'agente' : 'automacao',
  })

  if (historyErr) return falha('banco', historyErr)

  try {
    await despacharEvento(supabase, {
      gatilho: 'etapa_movida',
      lead_id: lead.id,
      unit_id: unitId,
      dados_extras: { de_stage_id: lead.stage_id, para_stage_id: paraStageId, movido_via: 'automacao' },
      profundidade: (de.profundidade ?? 0) + 1,
      origem: de.origem ?? 'fluxo',
    })
  } catch (e) {
    console.error('[moverLeadDeEtapa] despacharEvento falhou:', e instanceof Error ? e.message : String(e))
  }

  return { kind: 'etapa_movida', de: lead.stage_id, para: paraStageId }
}
