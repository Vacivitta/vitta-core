import type { SupabaseClient } from '@supabase/supabase-js'
import { falha, type ResultadoAutomacao } from './execucao.ts'
import { despacharEvento } from '../automacoes-v2/despacho.ts'

/**
 * Move um lead para outra etapa do funil por automação (evento ou tempo).
 * Atualiza `stage_id` e `funnel_id` (senão o card some do kanban quando a etapa
 * é de outro funil) e grava `lead_stage_history`, que nenhum trigger grava: o app
 * registra o histórico desde a 030.
 *
 * Quando o motor V2 está ativo para a unidade, dispara o gatilho `etapa_movida`
 * para os fluxos V2 consumirem em paralelo com o motor antigo.
 */
export async function moverLeadDeEtapa(
  supabase:    SupabaseClient,
  lead:        { id: string; stage_id: string | null },
  paraStageId: string,
): Promise<ResultadoAutomacao> {
  if (lead.stage_id === paraStageId) return { kind: 'pulado', motivo: 'ja_na_etapa' }

  const { data: stage, error: stageErr } = await supabase
    .from('funnel_stages')
    .select('funnel_id')
    .eq('id', paraStageId)
    .maybeSingle()

  if (stageErr) return falha('banco', stageErr)
  if (!stage) return { kind: 'pulado', motivo: 'mal_configurada' }

  // Precisamos do unit_id antes do update para o dispatch V2
  const { data: leadRow } = await supabase
    .from('leads').select('unit_id').eq('id', lead.id).maybeSingle()
  const unitId: string | undefined = leadRow?.unit_id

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
    movido_via:    'automacao',
  })

  if (historyErr) return falha('banco', historyErr)

  // ── Dispatch v2: etapa_movida ─────────────────────────────────────────────
  if (unitId) {
    try {
      await despacharEvento(supabase, {
        gatilho: 'etapa_movida',
        lead_id: lead.id,
        unit_id: unitId,
        dados_extras: { de_stage_id: lead.stage_id, para_stage_id: paraStageId, movido_via: 'automacao' },
      })
    } catch (e) {
      console.error('[moverLeadDeEtapa] despacharEvento falhou:', e instanceof Error ? e.message : String(e))
    }
  }

  return { kind: 'etapa_movida', de: lead.stage_id, para: paraStageId }
}
