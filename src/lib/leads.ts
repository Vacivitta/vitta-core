import { createClient } from './supabase/client'
import { etapaAoGanhar, etapaAoPerder, etapaAoReabrir } from './status-lead'
import { despacharEvento } from '@/lib/automacoes-v2'
import type { Lead, LeadGravavel, LeadKanban, FunnelStage, FunnelWithStages, MotivoPerda } from '@/types/database'

// ---- Funis ----------------------------------------------------------------

export async function getFunnelsWithStages(): Promise<FunnelWithStages[]> {
  const supabase = createClient()
  const [{ data: funnels }, { data: stages }] = await Promise.all([
    supabase.from('funnels').select('*').eq('objeto', 'negocio').eq('ativo', true).order('ordem'),
    supabase.from('funnel_stages').select('*').order('funnel_id').order('ordem'),
  ])
  return (funnels ?? []).map(f => ({
    ...f,
    stages: (stages ?? []).filter(s => s.funnel_id === f.id),
  })) as FunnelWithStages[]
}

// ---- Leads ----------------------------------------------------------------

export async function getLeadsKanban(filters?: {
  funnel_id?: string
  responsavel_id?: string
  cidade?: string
  profissao?: string
  stage_id?: string
}): Promise<LeadKanban[]> {
  const supabase = createClient()
  let query = supabase.from('leads_kanban').select('*')

  if (filters?.funnel_id)      query = query.eq('funnel_id', filters.funnel_id)
  if (filters?.responsavel_id) query = query.eq('responsavel_id', filters.responsavel_id)
  if (filters?.cidade)         query = query.ilike('cidade', `%${filters.cidade}%`)
  if (filters?.profissao)      query = query.ilike('profissao', `%${filters.profissao}%`)
  if (filters?.stage_id)       query = query.eq('stage_id', filters.stage_id)

  const { data, error } = await query.order('stage_ordem').order('ordem').order('created_at')
  if (error) throw error
  return data as LeadKanban[]
}

export async function createLead(
  lead: Omit<LeadGravavel, 'arquivado_em' | 'arquivado_motivo' | 'arquivado_por'
    | 'status' | 'ganho_em' | 'perdido_em'
    | 'motivo_perda_id' | 'motivo_perda' | 'ordem' | 'stage_changed_at' | 'campos'>
    & Partial<Pick<LeadGravavel, 'campos'>>
): Promise<Lead> {
  const supabase = createClient()
  const { data, error } = await supabase
    .from('leads')
    .insert(lead)
    .select()
    .single()
  if (error) throw error

  // ── Dispatch v2: lead_criado ───────────────────────────────────────────────
  if (data?.id && data?.unit_id) {
    try {
      await despacharEvento(supabase, {
        gatilho: 'lead_criado',
        lead_id: data.id,
        unit_id: data.unit_id,
        dados_extras: { funnel_id: data.funnel_id ?? null, stage_id: data.stage_id ?? null },
      })
    } catch (e) {
      console.error('[createLead] despacharEvento falhou:', e instanceof Error ? e.message : String(e))
    }
  }

  return data
}

// Status e datas do negócio mudam só por marcarGanho/marcarPerdido/reabrir; o
// arquivamento, só por arquivar/desarquivar
export async function updateLead(
  id: string,
  updates: Partial<Omit<LeadGravavel, 'arquivado_em' | 'arquivado_motivo' | 'arquivado_por'
    | 'status' | 'ganho_em' | 'perdido_em' | 'motivo_perda_id'>>,
): Promise<Lead> {
  const supabase = createClient()
  const { data, error } = await supabase
    .from('leads')
    .update(updates)
    .eq('id', id)
    .select()
    .single()
  if (error) throw error
  return data
}

// O trigger fn_lead_status (migração 126) preenche ganho_em/perdido_em, marca
// is_converted no ganho e limpa o motivo ao sair de perdido.

type EtapaResumo = Pick<FunnelStage, 'id' | 'ordem' | 'resultado'>

/** Etapa atual do lead e as etapas do funil dele, para decidir para onde vai. */
async function etapasDoLead(id: string): Promise<{ stage_id: string; atual: EtapaResumo | null; lista: EtapaResumo[] }> {
  const supabase = createClient()
  const { data: lead, error: leadErr } = await supabase
    .from('leads').select('stage_id, funnel_id').eq('id', id).single()
  if (leadErr) throw leadErr

  const { data: etapas, error: etapasErr } = await supabase
    .from('funnel_stages').select('id, ordem, resultado').eq('funnel_id', lead.funnel_id)
  if (etapasErr) throw etapasErr
  const lista = (etapas ?? []) as EtapaResumo[]
  return { stage_id: lead.stage_id, atual: lista.find(s => s.id === lead.stage_id) ?? null, lista }
}

async function registrarMudancaDeEtapa(id: string, de: string, para: string, via: 'ganho' | 'perdido', origem: string) {
  const supabase = createClient()
  const { data: { user } } = await supabase.auth.getUser()
  const { error } = await supabase.rpc('record_stage_history', {
    p_lead_id:    id,
    p_de_stage:   de,
    p_para_stage: para,
    p_movido_por: user?.id ?? null,
    p_movido_via: via,
  })
  if (error) console.error(`[${origem}] record_stage_history falhou:`, error)
}

/**
 * Marca o negócio como ganho. Se o funil tem etapa de ganho e o lead não está
 * nela, move para ela no mesmo update e grava o histórico de etapa. A etapa de
 * ganho pode exigir campos (migração 130): o erro VC001 sobe para quem chamou.
 *
 * @returns A etapa para onde o lead foi, ou null se ficou onde estava
 */
export async function marcarGanho(id: string): Promise<string | null> {
  const supabase = createClient()
  const { stage_id, atual, lista } = await etapasDoLead(id)
  const destino = etapaAoGanhar(atual, lista)

  const { error } = await supabase
    .from('leads')
    .update(destino ? { status: 'ganho', stage_id: destino } : { status: 'ganho' })
    .eq('id', id)
  if (error) throw error

  if (destino) await registrarMudancaDeEtapa(id, stage_id, destino, 'ganho', 'marcarGanho')

  // ── Dispatch v2: lead_ganho ────────────────────────────────────────────────
  try {
    const { data: lRow } = await supabase.from('leads').select('unit_id').eq('id', id).maybeSingle()
    if (lRow?.unit_id) {
      await despacharEvento(supabase, { gatilho: 'lead_ganho', lead_id: id, unit_id: lRow.unit_id })
    }
  } catch (e) {
    console.error('[marcarGanho] despacharEvento falhou:', e instanceof Error ? e.message : String(e))
  }

  return destino
}

/**
 * Marca o negócio como perdido. Se o funil tem etapa de perda e o lead não está
 * nela, move para ela no mesmo update (o lead continua no kanban, na coluna de
 * perda) e grava o histórico de etapa com a etapa de onde saiu.
 *
 * @param detalhe - Texto livre (obrigatório no motivo "Outro"; valide com gravacaoPerda)
 * @param etapaEscolhida - Etapa de perda onde o card foi solto no kanban (no lugar
 *   da primeira etapa de perda do funil)
 */
export async function marcarPerdido(
  id: string, motivoId: string, detalhe?: string | null, etapaEscolhida?: string,
): Promise<void> {
  const supabase = createClient()
  const { stage_id, atual, lista } = await etapasDoLead(id)
  const escolhida = lista.find(s => s.id === etapaEscolhida && s.resultado === 'perdido')
  const destino = escolhida
    ? (escolhida.id === stage_id ? null : escolhida.id)
    : etapaAoPerder(atual, lista)

  const valores = { status: 'perdido', motivo_perda_id: motivoId, motivo_perda: detalhe?.trim() || null } as const
  const { error } = await supabase
    .from('leads')
    .update(destino ? { ...valores, stage_id: destino } : valores)
    .eq('id', id)
  if (error) throw error

  if (destino) await registrarMudancaDeEtapa(id, stage_id, destino, 'perdido', 'marcarPerdido')

  // ── Dispatch v2: lead_perdido ──────────────────────────────────────────────
  try {
    const { data: lRow } = await supabase.from('leads').select('unit_id').eq('id', id).maybeSingle()
    if (lRow?.unit_id) {
      await despacharEvento(supabase, { gatilho: 'lead_perdido', lead_id: id, unit_id: lRow.unit_id })
    }
  } catch (e) {
    console.error('[marcarPerdido] despacharEvento falhou:', e instanceof Error ? e.message : String(e))
  }
}

/**
 * Reabre o negócio. Se o lead está numa etapa com resultado (ex.: "Perdido"),
 * volta para a primeira etapa sem resultado do funil e grava o histórico.
 */
export async function reabrir(id: string): Promise<void> {
  const supabase = createClient()
  const { data: lead, error: leadErr } = await supabase
    .from('leads').select('stage_id, funnel_id').eq('id', id).single()
  if (leadErr) throw leadErr

  const { data: etapas, error: etapasErr } = await supabase
    .from('funnel_stages').select('id, ordem, resultado').eq('funnel_id', lead.funnel_id)
  if (etapasErr) throw etapasErr
  const lista = (etapas ?? []) as Pick<FunnelStage, 'id' | 'ordem' | 'resultado'>[]
  const destino = etapaAoReabrir(lista.find(s => s.id === lead.stage_id) ?? null, lista)

  const { error } = await supabase
    .from('leads')
    .update(destino ? { status: 'aberto', stage_id: destino } : { status: 'aberto' })
    .eq('id', id)
  if (error) throw error

  if (destino) {
    const { data: { user } } = await supabase.auth.getUser()
    const { error: rpcErr } = await supabase.rpc('record_stage_history', {
      p_lead_id:    id,
      p_de_stage:   lead.stage_id,
      p_para_stage: destino,
      p_movido_por: user?.id ?? null,
      p_movido_via: 'reabertura',
    })
    if (rpcErr) console.error('[reabrir] record_stage_history falhou:', rpcErr)
  }

  // ── Dispatch v2: lead_reaberto ─────────────────────────────────────────────
  try {
    const { data: lRow } = await supabase.from('leads').select('unit_id').eq('id', id).maybeSingle()
    if (lRow?.unit_id) {
      await despacharEvento(supabase, {
        gatilho: 'lead_reaberto',
        lead_id: id,
        unit_id: lRow.unit_id,
        dados_extras: destino ? { de_stage_id: lead.stage_id, para_stage_id: destino } : {},
      })
    }
  } catch (e) {
    console.error('[reabrir] despacharEvento falhou:', e instanceof Error ? e.message : String(e))
  }
}

/** Motivos de perda do funil, na ordem configurada. */
export async function getMotivosPerda(funnelId: string, apenasAtivos = true): Promise<MotivoPerda[]> {
  const supabase = createClient()
  let query = supabase.from('motivos_perda').select('*').eq('funnel_id', funnelId)
  if (apenasAtivos) query = query.eq('ativo', true)
  const { data, error } = await query.order('ordem').order('nome')
  if (error) throw error
  return (data ?? []) as MotivoPerda[]
}

export async function moveLeadStage(
  id: string, stage_id: string, ordem: number, de_stage_id?: string, movido_via?: string
): Promise<void> {
  const supabase = createClient()

  // Busca estágio atual ANTES do update para garantir histórico correto
  let fromStageId = de_stage_id
  if (!fromStageId) {
    const { data: cur } = await supabase.from('leads').select('stage_id').eq('id', id).single()
    fromStageId = cur?.stage_id ?? undefined
  }

  // Busca unit_id antes do update (necessário para dispatch do motor v2)
  const { data: leadRow } = await supabase.from('leads').select('unit_id').eq('id', id).maybeSingle()

  const { error } = await supabase
    .from('leads')
    .update({ stage_id, ordem })
    .eq('id', id)
  if (error) throw error

  if (!fromStageId || fromStageId === stage_id) return

  const { data: { user } } = await supabase.auth.getUser()
  const { error: rpcErr } = await supabase.rpc('record_stage_history', {
    p_lead_id:    id,
    p_de_stage:   fromStageId,
    p_para_stage: stage_id,
    p_movido_por: user?.id ?? null,
    p_movido_via: movido_via ?? 'manual',
  })
  if (rpcErr) console.error('[moveLeadStage] record_stage_history falhou:', rpcErr)

  // ── Dispatch v2: etapa_movida ─────────────────────────────────────────────
  if (leadRow?.unit_id) {
    try {
      await despacharEvento(supabase, {
        gatilho: 'etapa_movida',
        lead_id: id,
        unit_id: leadRow.unit_id,
        dados_extras: { de_stage_id: fromStageId, para_stage_id: stage_id, movido_via: movido_via ?? 'manual' },
      })
    } catch (e) {
      console.error('[moveLeadStage] despacharEvento falhou:', e instanceof Error ? e.message : String(e))
    }
  }
}

export async function reorderLeads(updates: { id: string; ordem: number }[]): Promise<void> {
  const supabase = createClient()
  await Promise.all(
    updates.map(({ id, ordem }) =>
      supabase.from('leads').update({ ordem }).eq('id', id)
    )
  )
}

// ---- Arquivamento (migração 132) -------------------------------------------
// Arquivar tira o lead do quadro (leads_kanban) sem mudar o negócio: status,
// motivo da perda e etapa ficam. O trigger fn_lead_arquivado grava a data e o
// autor (o navegador não escolhe); desarquivar limpa motivo e autor.

/**
 * @param texto - Motivo já validado por motivoArquivamento (src/lib/status-lead.ts)
 */
export async function arquivar(id: string, texto: string): Promise<void> {
  const supabase = createClient()

  // Busca dados antes para o dispatch v2
  const { data: leadRow } = await supabase.from('leads').select('unit_id').eq('id', id).maybeSingle()

  const { error } = await supabase.from('leads')
    .update({ arquivado_em: new Date().toISOString(), arquivado_motivo: texto })
    .eq('id', id)
  if (error) throw error

  // ── Dispatch v2: lead_arquivado ────────────────────────────────────────────
  if (leadRow?.unit_id) {
    try {
      await despacharEvento(supabase, {
        gatilho: 'lead_arquivado',
        lead_id: id,
        unit_id: leadRow.unit_id,
        dados_extras: { arquivado_motivo: texto },
      })
    } catch (e) {
      console.error('[arquivar] despacharEvento falhou:', e instanceof Error ? e.message : String(e))
    }
  }
}

/** Grava o valor negociado do negócio (lead_negotiation), sem mexer na proposta nem no modelo. */
export async function salvarValorNegociado(id: string, valor: number): Promise<void> {
  const supabase = createClient()
  const { error } = await supabase.from('lead_negotiation')
    .upsert({ lead_id: id, valor_negociado: valor }, { onConflict: 'lead_id' })
  if (error) throw error
}

// ---- Agendamento (migração 157) ---------------------------------------------

/**
 * Agenda o negócio: grava o instante do agendamento e zera o comparecimento
 * (quem marcou "compareceu" na visita anterior não vale para a nova data — o
 * banco também zera, por trigger). O instante vem do inputBRParaISO, ou seja, a
 * hora de Brasília já convertida.
 */
export async function agendarLead(id: string, instanteISO: string): Promise<void> {
  const supabase = createClient()
  const { error } = await supabase.from('leads')
    .update({ agendado_para: instanteISO, compareceu: null })
    .eq('id', id)
  if (error) throw error
}

/**
 * Responde o comparecimento: true = o paciente compareceu, false = faltou.
 * Não mexe na etapa nem no status — quem chama decide o que fazer com isso.
 */
export async function marcarCompareceu(id: string, compareceu: boolean): Promise<void> {
  const supabase = createClient()
  const { error } = await supabase.from('leads').update({ compareceu }).eq('id', id)
  if (error) throw error
}

export async function desarquivar(id: string): Promise<void> {
  const supabase = createClient()

  // Busca dados antes para o dispatch v2
  const { data: leadRow } = await supabase.from('leads').select('unit_id').eq('id', id).maybeSingle()

  const { error } = await supabase.from('leads').update({ arquivado_em: null }).eq('id', id)
  if (error) throw error

  // ── Dispatch v2: lead_desarquivado ─────────────────────────────────────────
  if (leadRow?.unit_id) {
    try {
      await despacharEvento(supabase, {
        gatilho: 'lead_desarquivado',
        lead_id: id,
        unit_id: leadRow.unit_id,
      })
    } catch (e) {
      console.error('[desarquivar] despacharEvento falhou:', e instanceof Error ? e.message : String(e))
    }
  }
}

/** Leads arquivados (painel Arquivados do funil), mais recentes primeiro. */
export async function getLeadsArquivados(funnel_id?: string, unit_id?: string | null): Promise<LeadKanban[]> {
  const supabase = createClient()
  let query = supabase.from('leads_arquivados').select('*')
  if (funnel_id) query = query.eq('funnel_id', funnel_id)
  if (unit_id) query = query.eq('unit_id', unit_id)
  const { data, error } = await query
  if (error) throw error
  return data as LeadKanban[]
}
