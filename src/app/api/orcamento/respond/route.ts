import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import type { AutomationTrigger, QuoteStatus, TriggerAutomacao } from '@/types/database'
import { enviarModeloParaConversa } from '@/lib/automacoes/enviar-modelo'
import { registrarExecucao, type ResultadoAutomacao } from '@/lib/automacoes/execucao'
import { despacharEvento } from '@/lib/automacoes-v2'
import { enviarEventoMeta } from '@/lib/meta/conversoes'
import { motorAntigoAtivo } from '@/lib/feature-flags'

// POST /api/orcamento/respond
// Body: { quote_id: string, status: AutomationTrigger, motivo?: string }
//
// Requer usuário autenticado. Atualiza o status e dispara automações.
// A página pública (orcamento-online) não envia mais aceitar/recusar —
// a mudança de status é feita pela equipe interna.

/**
 * POST /api/orcamento/respond
 * Body (autenticado): { quote_id: string, status: AutomationTrigger, motivo?: string }
 *
 * Atualiza o status do orçamento e dispara automações/notificações.
 * Qualquer status definido aqui requer usuário autenticado (RLS garante permissão).
 *
 * NOTA: a página pública (orcamento-online) NÃO envia mais aceitar/recusar.
 * A mudança de status é feita pela equipe interna via este endpoint.
 */

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null)
  if (!body?.quote_id || !body?.status) {
    return NextResponse.json({ error: 'quote_id e status são obrigatórios' }, { status: 400 })
  }

  const { quote_id, status, motivo } = body as {
    quote_id: string
    status:   AutomationTrigger
    motivo?:  string
  }

  if (status === 'recusado' && !motivo?.trim()) {
    return NextResponse.json({ error: 'motivo obrigatório para status recusado' }, { status: 400 })
  }

  // Requer usuário autenticado (nenhum status é mais público)
  const userClient = await createClient()
  const { data: { user } } = await userClient.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Não autorizado' }, { status: 401 })

  // RLS garante que o usuário pertence à unidade do orçamento
  const { data: own } = await userClient.from('quotes').select('id').eq('id', quote_id).maybeSingle()
  if (!own) return NextResponse.json({ error: 'Orçamento não encontrado' }, { status: 404 })

  const supabase = createAdminClient()

  // ── 1. Buscar o orçamento pelo ID ───────────────────────────────────────────
  const { data: quote, error: fetchErr } = await supabase
    .from('quotes')
    .select('id, unit_id, lead_id, status, responsavel_id, numero, total_calculado, lead:leads(nome,sobrenome)')
    .eq('id', quote_id)
    .single()

  if (fetchErr || !quote) {
    return NextResponse.json({ error: 'Orçamento não encontrado' }, { status: 404 })
  }

  // Impede re-processamento de status finais
  if (['aceito', 'recusado'].includes(quote.status)) {
    return NextResponse.json({ error: 'Orçamento já finalizado' }, { status: 409 })
  }

  // ── 2. Atualizar status do orçamento (não aplicável para 'criado') ─────────
  let updatedQuote = null
  if (status !== 'criado') {
    const now = new Date().toISOString()
    const quoteUpdate: Record<string, unknown> = { status: status as QuoteStatus }
    if (status === 'enviado')     quoteUpdate.enviado_em     = now
    if (status === 'visualizado') quoteUpdate.visualizado_em = now
    if (status === 'aceito')      quoteUpdate.aceito_em      = now
    if (status === 'recusado')    quoteUpdate.motivo_recusa  = motivo?.trim()

    const { data, error: updateErr } = await supabase
      .from('quotes')
      .update(quoteUpdate)
      .eq('id', quote_id)
      .select('*, quote_items(*), template:quote_templates(*), lead:leads(nome,sobrenome,telefone)')
      .single()

    if (updateErr) {
      return NextResponse.json({ error: updateErr.message }, { status: 500 })
    }
    updatedQuote = data
  }

  // ── 3. Executar automação de funil via função SECURITY DEFINER ────────────
  const leadId = quote.lead_id
  if (leadId) {
    // Um motor por unidade: no V2, os fluxos de orcamento_<status> tratam o evento
    const motorAntigo = await motorAntigoAtivo(supabase, quote.unit_id)
    if (motorAntigo) {
      const { error: autoErr } = await supabase.rpc('execute_quote_automation', {
        p_unit_id:      quote.unit_id,
        p_lead_id:      leadId,
        p_quote_status: status,
        p_motivo:       motivo ?? null,
      })
      if (autoErr) console.error('[orcamento/respond] execute_quote_automation:', autoErr.message)
    }

    // ── 3b. Dispatch v2: quote_<status> ─────────────────────────────────────
    try {
      await despacharEvento(supabase, {
        gatilho: `orcamento_${status}` as TriggerAutomacao,
        lead_id: leadId,
        unit_id: quote.unit_id,
        dados_extras: { quote_id: quote.id, quote_status: status, quote_numero: quote.numero ?? null },
      })
    } catch (e) {
      console.error('[orcamento/respond] despacharEvento:', e instanceof Error ? e.message : String(e))
    }

    // Copiar o link de novo repete 'enviado': o modelo só vai na primeira vez.
    if (motorAntigo && (status === 'criado' || quote.status !== status)) {
      await enviarModeloDaRegra(supabase, quote.unit_id, leadId, status)
    }

    // ── 3c. Meta Conversions API: enfileira evento do orçamento ─────────────
    const eventoMeta = status === 'enviado' ? 'orcamento_enviado'
      : status === 'aceito' ? 'orcamento_aceito'
      : status === 'recusado' ? 'orcamento_recusado'
      : null
    if (eventoMeta) {
      try {
        const admin = createAdminClient()
        const { data: leadCampanha } = await admin
          .from('leads').select('campanha_id').eq('id', leadId).single()
        if (leadCampanha?.campanha_id) {
          await enviarEventoMeta({
            unidadeId: quote.unit_id,
            evento:    eventoMeta,
            leadId,
            campanhaId: leadCampanha.campanha_id,
            valor:     quote.total_calculado ?? undefined,
          })
        }
      } catch (e) {
        console.error('[orcamento/respond] Meta evento:', e instanceof Error ? e.message : String(e))
      }
    }
  }

  // ── 4. Criar notificação in-app ao aceitar ou recusar ─────────────────────
  if (status === 'aceito' || status === 'recusado') {
    type QuoteRelation = { nome: string; sobrenome: string | null }
    type QuoteRow = typeof quote & {
      lead:            QuoteRelation | null
      responsavel_id:  string | null
    }
    const q          = quote as QuoteRow
    const patient    = q.lead
    const patientName = patient
      ? `${patient.nome}${patient.sobrenome ? ` ${patient.sobrenome}` : ''}`
      : 'Paciente'
    const numStr   = String(quote.numero ?? 0).padStart(4, '0')
    const fmtBRL   = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })
    const valorStr = quote.total_calculado != null ? fmtBRL.format(Number(quote.total_calculado)) : ''

    const { error: notifErr } = await supabase.rpc('create_quote_notification', {
      p_unit_id:  quote.unit_id,
      p_user_id:  q.responsavel_id ?? null,
      p_type:     `quote_${status}`,
      p_title:    status === 'aceito' ? '✅ Orçamento aceito' : '❌ Orçamento recusado',
      p_body:     `#${numStr} · ${patientName}${valorStr ? ` · ${valorStr}` : ''}`,
      p_quote_id: quote.id,
      p_lead_id:  leadId ?? null,
    })
    if (notifErr) console.error('[orcamento/respond] create_quote_notification:', notifErr.message)
  }

  return NextResponse.json({
    quote: updatedQuote ? {
      ...updatedQuote,
      items:    updatedQuote.quote_items ?? [],
      template: updatedQuote.template    ?? null,
      lead:     updatedQuote.lead        ?? null,
    } : null,
  })
}

/**
 * Envia o modelo da regra de orçamento (quote_automations.template_id), se houver,
 * para a conversa mais recente do contato, e registra em automation_runs.
 */
async function enviarModeloDaRegra(
  supabase: ReturnType<typeof createAdminClient>,
  unitId:   string,
  leadId:   string,
  status:   AutomationTrigger,
) {
  const { data: regra } = await supabase
    .from('quote_automations')
    .select('id, template_id')
    .eq('unit_id', unitId).eq('quote_status', status).eq('ativo', true)
    .maybeSingle<{ id: string; template_id: string | null }>()
  if (!regra?.template_id) return

  const { data: conv } = await supabase
    .from('wa_conversations')
    .select('id, wa_phone, conexao_id')
    .eq('unit_id', unitId).eq('lead_id', leadId)
    .order('last_message_at', { ascending: false, nullsFirst: false })
    .limit(1)
    .maybeSingle<{ id: string; wa_phone: string | null; conexao_id: string | null }>()

  let resultado: ResultadoAutomacao
  try {
    resultado = conv
      ? await enviarModeloParaConversa(supabase, unitId, conv, regra.template_id)
      : { kind: 'pulado', motivo: 'sem_conversa' }
  } catch (e) {
    console.error('[orcamento/respond] envio do modelo:', e instanceof Error ? e.message : 'erro')
    resultado = { kind: 'falhou', etapa: 'meta', erro: 'exceção no envio' }
  }
  await registrarExecucao(supabase, {
    unitId, origem: 'evento', automationId: regra.id, gatilho: `quote_${status}`,
    acao: 'send_template', leadId, conversationId: conv?.id ?? null,
  }, resultado)
}
