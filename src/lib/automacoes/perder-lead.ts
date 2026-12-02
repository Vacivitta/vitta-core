import type { SupabaseClient } from '@supabase/supabase-js'
import { falha, type ResultadoAutomacao } from '@/lib/automacoes/execucao'
import { etapaAoPerder } from '@/lib/status-lead'
import type { ResultadoEtapa, StatusLead } from '@/types/database'

/**
 * Marca o negócio como perdido por automação (regra por tempo "Marcar perdido",
 * ex.: X dias sem resposta → "Sem retorno"). Mesma regra de marcarPerdido: vai
 * para a etapa de perda do funil, se houver, e grava o histórico. Negócio ganho,
 * já perdido ou arquivado fica como está. Os motivos são por funil: numa regra
 * sem filtro de funil, o motivo escolhido é trocado pelo de mesmo nome do funil
 * do negócio; sem um igual, grava só o nome.
 *
 * @param supabase - Cliente service-role
 * @param leadId - Negócio a perder
 * @param motivoId - Motivo em `motivos_perda`
 */
export async function perderLeadPorAutomacao(
  supabase: SupabaseClient,
  leadId:   string | null,
  motivoId: string,
): Promise<ResultadoAutomacao> {
  if (!leadId) return { kind: 'pulado', motivo: 'sem_lead' }

  const { data: lead, error } = await supabase
    .from('leads')
    .select('id, stage_id, funnel_id, status, arquivado')
    .eq('id', leadId)
    .maybeSingle<{ id: string; stage_id: string | null; funnel_id: string | null; status: StatusLead; arquivado: boolean }>()
  if (error) return falha('banco', error)
  if (!lead) return { kind: 'pulado', motivo: 'sem_lead' }
  if (lead.status === 'perdido') return { kind: 'pulado', motivo: 'ja_perdido' }
  if (lead.status === 'ganho') return { kind: 'pulado', motivo: 'negocio_ganho' }
  if (lead.arquivado) return { kind: 'pulado', motivo: 'arquivado' }

  const { data: etapas, error: etapasErr } = lead.funnel_id
    ? await supabase.from('funnel_stages').select('id, ordem, resultado').eq('funnel_id', lead.funnel_id)
    : { data: [], error: null }
  if (etapasErr) return falha('banco', etapasErr)
  const lista = (etapas ?? []) as { id: string; ordem: number; resultado: ResultadoEtapa | null }[]
  const destino = etapaAoPerder(lista.find(s => s.id === lead.stage_id) ?? null, lista)

  const motivo = await motivoNoFunil(supabase, motivoId, lead.funnel_id)
  if (motivo === 'erro') return falha('banco', 'motivo de perda')
  if (!motivo) return { kind: 'pulado', motivo: 'mal_configurada' }

  const valores = { status: 'perdido', motivo_perda_id: motivo.id, motivo_perda: motivo.id ? null : motivo.nome }
  const { error: updateErr } = await supabase
    .from('leads')
    .update(destino ? { ...valores, stage_id: destino } : valores)
    .eq('id', lead.id)
  if (updateErr) return falha('banco', updateErr)

  if (destino) {
    const { error: histErr } = await supabase.from('lead_stage_history').insert({
      lead_id: lead.id, de_stage_id: lead.stage_id, para_stage_id: destino, movido_por: null, movido_via: 'perdido',
    })
    if (histErr) return falha('banco', histErr)
  }
  return { kind: 'lead_perdido', de: lead.stage_id, para: destino }
}

/** Motivo a gravar no negócio: o próprio, o de mesmo nome no funil do negócio, ou só o nome. */
async function motivoNoFunil(
  supabase: SupabaseClient,
  motivoId: string,
  funnelId: string | null,
): Promise<{ id: string | null; nome: string } | null | 'erro'> {
  const { data: motivo, error } = await supabase
    .from('motivos_perda').select('id, nome, funnel_id').eq('id', motivoId).maybeSingle()
  if (error) return 'erro'
  if (!motivo) return null
  if (!funnelId || motivo.funnel_id === funnelId) return { id: motivo.id, nome: motivo.nome }

  const { data: igual, error: igualErr } = await supabase
    .from('motivos_perda').select('id').eq('funnel_id', funnelId).eq('nome', motivo.nome).eq('ativo', true)
    .limit(1).maybeSingle()
  if (igualErr) return 'erro'
  return { id: igual?.id ?? null, nome: motivo.nome }
}
