import type { SupabaseClient } from '@supabase/supabase-js'
import { moverLeadDeEtapa } from '../automacoes/mover-etapa.ts'
import { perderLeadPorAutomacao } from '../automacoes/perder-lead.ts'
import { etapaAoGanhar, etapaAoPerder, etapaAoReabrir } from '../status-lead.ts'
import { urlDeWebhookPermitida } from './webhook-seguro.ts'
import type { ResultadoEtapa } from '@/types/database'
import { avaliarCondicoes } from './condicoes.ts'
import type { AcaoAutomacao, ContextoExecucao } from './tipos.ts'

// ---------------------------------------------------------------------------
// As ações de um fluxo.
//
// Cada ação devolve o mesmo formato: se deu certo, o que ela fez; se não, o
// erro. As ações que mudam o negócio usam os mesmos caminhos do motor atual
// (moverLeadDeEtapa, perderLeadPorAutomacao) para não haver duas regras de
// "mover etapa" e "marcar perdido" no app.
// ---------------------------------------------------------------------------

/** Janela do mesmo modelo, como no motor atual (src/lib/whatsapp/automation.ts). */
const JANELA_MODELO_MS = 24 * 60 * 60 * 1000

export interface AcaoResultado {
  ok: boolean
  erro?: string
  /** A ação pediu pausa: o fluxo para aqui e o cron volta depois */
  aguardando?: string
  /** A ação não agiu (e o motivo): o fluxo continua sem ela */
  pulado?: string
}

/** O que a engine precisa saber para executar uma ação. */
export interface ContextoAcao {
  fluxo_id: string
  gatilho: string
  /** Nível dentro da cascata (0 é o fluxo disparado pelo evento) */
  profundidade: number
}

/** A origem do evento que esta ação causar: o que nasce de agente continua sendo de agente. */
function origemDaCascata(contexto: ContextoExecucao): 'agente' | 'fluxo' {
  return contexto.origem === 'agente' || contexto.origem === 'agente_aprovado' ? 'agente' : 'fluxo'
}

export async function executarAcao(
  supabase: SupabaseClient,
  acao: AcaoAutomacao,
  contexto: ContextoExecucao,
  exec: ContextoAcao,
): Promise<AcaoResultado> {
  // Um evento causado por um agente de IA nunca chega ao paciente nem abre
  // outro fluxo: o agente só envia mensagem com aprovação humana (V2.0-B).
  if (contexto.origem === 'agente' && (acao.tipo === 'enviar_modelo' || acao.tipo === 'executar_fluxo')) {
    return { ok: true, pulado: 'evento causado por agente de IA' }
  }

  switch (acao.tipo) {
    case 'mover_etapa':
      return moverEtapa(supabase, acao, contexto, exec)

    case 'marcar_perdido':
    case 'abrir_perdido':
      return marcarPerdido(supabase, acao, contexto)

    case 'enviar_modelo':
      return enviarModelo(supabase, acao, contexto)

    case 'adicionar_tag':
      return adicionarTag(supabase, acao, contexto)

    case 'remover_tag':
      return removerTag(supabase, acao, contexto)

    case 'atribuir':
      return atribuir(supabase, acao, contexto)

    case 'notificar':
      return notificar(supabase, acao, contexto)

    case 'abrir_ganho':
      return abrirGanho(supabase, acao, contexto)

    case 'reabrir_lead':
      return reabrirLead(supabase, acao, contexto)

    case 'criar_tarefa':
      return criarTarefa(supabase, acao, contexto)

    case 'remover_tarefa':
      return removerTarefa(supabase, acao, contexto)

    case 'aguardar':
      return aguardar(acao)

    case 'ramificar':
      return ramificar(supabase, acao, contexto, exec)

    case 'executar_fluxo':
      return executarOutroFluxo(supabase, acao, contexto, exec)

    case 'webhook':
      return chamarWebhook(acao, contexto)

    default:
      return { ok: false, erro: `ação desconhecida: ${String((acao as AcaoAutomacao).tipo)}` }
  }
}

// ---------------------------------------------------------------------------
// Etapa e desfecho
// ---------------------------------------------------------------------------

async function moverEtapa(
  supabase: SupabaseClient,
  acao: AcaoAutomacao,
  contexto: ContextoExecucao,
  exec: ContextoAcao,
): Promise<AcaoResultado> {
  const etapaId = String(acao.params.etapa_id ?? '')
  if (!etapaId) return { ok: false, erro: 'etapa_id é obrigatório' }

  // Mesmo quebra do motor atual (src/lib/whatsapp/automation.ts): negócio
  // ganho não sai da etapa de ganho (sair reabriria o negócio) e lead
  // arquivado fica fora do quadro.
  if (contexto.lead?.status === 'ganho') return { ok: false, erro: 'negócio ganho não muda de etapa' }
  if (contexto.lead?.arquivado) return { ok: false, erro: 'lead arquivado' }

  const resultado = await moverLeadDeEtapa(
    supabase,
    { id: contexto.lead_id, stage_id: contexto.lead?.stage_id ?? null },
    etapaId,
    { profundidade: exec.profundidade, origem: origemDaCascata(contexto) },
  )

  if (resultado.kind === 'falhou') return { ok: false, erro: resultado.erro }
  if (resultado.kind === 'pulado' && resultado.motivo === 'mal_configurada') {
    return { ok: false, erro: `etapa ${etapaId} não existe nesta unidade` }
  }
  return { ok: true }
}

async function marcarPerdido(
  supabase: SupabaseClient,
  acao: AcaoAutomacao,
  contexto: ContextoExecucao,
): Promise<AcaoResultado> {
  const motivoId = acao.params.motivo_id ? String(acao.params.motivo_id) : null
  const motivoTexto = acao.params.motivo ? String(acao.params.motivo) : null

  // Com motivo escolhido: o caminho do motor atual (motivo do funil, etapa de
  // perda, histórico).
  if (motivoId) {
    const resultado = await perderLeadPorAutomacao(supabase, contexto.lead_id, motivoId)
    if (resultado.kind === 'falhou') return { ok: false, erro: resultado.erro }
    if (resultado.kind === 'pulado' && resultado.motivo === 'negocio_ganho') {
      return { ok: true, pulado: 'negócio ganho não vira perdido por automação' }
    }
    return { ok: true }
  }

  // Sem motivo escolhido, só o texto: o que a regra de orçamento do motor
  // antigo gravava ("Perdido por automação de orçamento").
  if (!motivoTexto) return { ok: false, erro: 'motivo_id ou motivo é obrigatório' }

  const { data: lead, error: leadErr } = await supabase
    .from('leads')
    .select('id, stage_id, funnel_id, status')
    .eq('id', contexto.lead_id)
    .maybeSingle()
  if (leadErr) return { ok: false, erro: leadErr.message }
  if (!lead) return { ok: false, erro: 'lead não encontrado' }
  if (lead.status === 'perdido') return { ok: true }
  // Automação nunca mexe em negócio ganho (CLAUDE.md, status do lead)
  if (lead.status === 'ganho') return { ok: true, pulado: 'negócio ganho não vira perdido por automação' }

  const { data: etapas, error: etapasErr } = await supabase
    .from('funnel_stages')
    .select('id, ordem, resultado')
    .eq('funnel_id', lead.funnel_id)
  if (etapasErr) return { ok: false, erro: etapasErr.message }

  const lista = (etapas ?? []) as { id: string; ordem: number; resultado: ResultadoEtapa | null }[]
  const destino = etapaAoPerder(lista.find(s => s.id === lead.stage_id) ?? null, lista)

  const { error: updErr } = await supabase
    .from('leads')
    .update(destino
      ? { status: 'perdido', motivo_perda: motivoTexto, stage_id: destino }
      : { status: 'perdido', motivo_perda: motivoTexto })
    .eq('id', lead.id)
  if (updErr) return { ok: false, erro: updErr.message }

  if (destino) {
    await supabase.from('lead_stage_history').insert({
      lead_id: lead.id,
      de_stage_id: lead.stage_id,
      para_stage_id: destino,
      movido_por: null,
      movido_via: 'perdido',
    })
  }

  return { ok: true }
}

async function abrirGanho(
  supabase: SupabaseClient,
  acao: AcaoAutomacao,
  contexto: ContextoExecucao,
): Promise<AcaoResultado> {
  const { data: lead, error: leadErr } = await supabase
    .from('leads')
    .select('id, stage_id, funnel_id, status')
    .eq('id', contexto.lead_id)
    .maybeSingle()
  if (leadErr) return { ok: false, erro: leadErr.message }
  if (!lead) return { ok: false, erro: 'lead não encontrado' }
  if (lead.status === 'ganho') return { ok: true }

  const { data: etapas, error: etapasErr } = await supabase
    .from('funnel_stages')
    .select('id, ordem, resultado')
    .eq('funnel_id', lead.funnel_id)
  if (etapasErr) return { ok: false, erro: etapasErr.message }

  const lista = (etapas ?? []) as { id: string; ordem: number; resultado: ResultadoEtapa | null }[]
  const destino = etapaAoGanhar(lista.find(s => s.id === lead.stage_id) ?? null, lista)

  const valor = Number(acao.params.valor ?? 0)
  if (valor > 0) {
    const { error: negErr } = await supabase
      .from('lead_negotiation')
      .upsert({ lead_id: lead.id, valor_negociado: valor }, { onConflict: 'lead_id' })
    if (negErr) return { ok: false, erro: negErr.message }
  }

  const { error: updErr } = await supabase
    .from('leads')
    .update(destino ? { status: 'ganho', stage_id: destino } : { status: 'ganho' })
    .eq('id', lead.id)
  if (updErr) return { ok: false, erro: updErr.message }

  if (destino) {
    await supabase.from('lead_stage_history').insert({
      lead_id: lead.id,
      de_stage_id: lead.stage_id,
      para_stage_id: destino,
      movido_por: null,
      movido_via: 'automacao',
    })
  }

  return { ok: true }
}

// ---------------------------------------------------------------------------
// Mensagem
// ---------------------------------------------------------------------------

async function enviarModelo(
  supabase: SupabaseClient,
  acao: AcaoAutomacao,
  contexto: ContextoExecucao,
): Promise<AcaoResultado> {
  const templateId = String(acao.params.template_id ?? '')
  if (!templateId) return { ok: false, erro: 'template_id é obrigatório' }

  const { data: conversation, error: convErr } = await supabase
    .from('wa_conversations')
    .select('id, wa_phone, conexao_id')
    .eq('lead_id', contexto.lead_id)
    .neq('status', 'resolved')
    .order('last_message_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (convErr) return { ok: false, erro: convErr.message }
  if (!conversation?.wa_phone) return { ok: false, erro: 'lead sem conversa ativa' }

  // Um modelo por vez na janela de 24h, como no motor atual. Sem isso, um
  // fluxo que roda a cada minuto (48h sem resposta → avisar) manda a mesma
  // mensagem a cada minuto.
  const { data: modelo } = await supabase
    .from('wa_message_templates')
    .select('template_name')
    .eq('id', templateId)
    .maybeSingle()
  if (!modelo?.template_name) return { ok: false, erro: 'modelo não encontrado' }

  const desde = new Date(Date.now() - JANELA_MODELO_MS).toISOString()
  const { data: recentes } = await supabase
    .from('wa_messages')
    .select('id, template_name')
    .eq('conversation_id', conversation.id)
    .eq('direction', 'outbound')
    .eq('type', 'template')
    .gte('created_at', desde)

  if ((recentes ?? []).some(m => m.template_name === modelo.template_name)) {
    return { ok: true, pulado: 'modelo já enviado nas últimas 24h' }
  }

  const { enviarModeloParaConversa } = await import('../automacoes/enviar-modelo.ts')
  const resultado = await enviarModeloParaConversa(
    supabase,
    contexto.unit_id,
    { id: conversation.id, wa_phone: conversation.wa_phone, conexao_id: conversation.conexao_id },
    templateId,
  )

  if (resultado.kind === 'falhou') return { ok: false, erro: resultado.erro }
  if (resultado.kind === 'pulado') {
    // Sem telefone, sem modelo ou sem credenciais: não é erro do fluxo, é
    // da configuração do modelo. O fluxo segue.
    return { ok: true }
  }
  return { ok: true }
}

// ---------------------------------------------------------------------------
// Tags
// ---------------------------------------------------------------------------

/** A tag do catálogo da unidade (wa_tags) pelo nome. */
async function tagDaUnidade(
  supabase: SupabaseClient,
  unitId: string,
  nome: string,
): Promise<{ id: string } | null> {
  const { data } = await supabase
    .from('wa_tags')
    .select('id')
    .eq('unit_id', unitId)
    .eq('name', nome)
    .maybeSingle()
  return (data as { id: string } | null) ?? null
}

async function adicionarTag(
  supabase: SupabaseClient,
  acao: AcaoAutomacao,
  contexto: ContextoExecucao,
): Promise<AcaoResultado> {
  const nome = String(acao.params.tag ?? '').trim()
  if (!nome) return { ok: false, erro: 'tag é obrigatória' }

  const tag = await tagDaUnidade(supabase, contexto.unit_id, nome)
  if (!tag) return { ok: false, erro: `tag "${nome}" não existe nesta unidade` }

  const { error } = await supabase.from('lead_tags').insert({
    lead_id: contexto.lead_id,
    tag_id: tag.id,
    unit_id: contexto.unit_id,
  })
  // 23505: a tag já estava no lead — não é erro
  if (error && error.code !== '23505') return { ok: false, erro: error.message }
  return { ok: true }
}

async function removerTag(
  supabase: SupabaseClient,
  acao: AcaoAutomacao,
  contexto: ContextoExecucao,
): Promise<AcaoResultado> {
  const nome = String(acao.params.tag ?? '').trim()
  if (!nome) return { ok: false, erro: 'tag é obrigatória' }

  const tag = await tagDaUnidade(supabase, contexto.unit_id, nome)
  if (!tag) return { ok: true } // a tag não existe: nada a tirar

  const { error } = await supabase
    .from('lead_tags')
    .delete()
    .eq('lead_id', contexto.lead_id)
    .eq('tag_id', tag.id)
  if (error) return { ok: false, erro: error.message }
  return { ok: true }
}

// ---------------------------------------------------------------------------
// Responsável, aviso e tarefa
// ---------------------------------------------------------------------------

/**
 * O usuário pertence à unidade? O id vem da definição do fluxo ou de um agente
 * e as ações rodam com o cliente admin (sem RLS): sem conferir, um fluxo
 * atribuiria o lead ou mandaria aviso para alguém de outra unidade.
 */
async function usuarioDaUnidade(supabase: SupabaseClient, usuarioId: string, unitId: string): Promise<boolean> {
  const { data, error } = await supabase
    .from('user_units')
    .select('user_id')
    .eq('user_id', usuarioId)
    .eq('unit_id', unitId)
    .maybeSingle()
  return !error && !!data
}

async function atribuir(
  supabase: SupabaseClient,
  acao: AcaoAutomacao,
  contexto: ContextoExecucao,
): Promise<AcaoResultado> {
  const usuarioId = String(acao.params.usuario_id ?? '')
  if (!usuarioId) return { ok: false, erro: 'usuario_id é obrigatório' }
  if (!await usuarioDaUnidade(supabase, usuarioId, contexto.unit_id)) {
    return { ok: false, erro: 'usuário não é desta unidade' }
  }

  const { error } = await supabase
    .from('leads')
    .update({ responsavel_id: usuarioId })
    .eq('id', contexto.lead_id)
  if (error) return { ok: false, erro: error.message }
  return { ok: true }
}

async function notificar(
  supabase: SupabaseClient,
  acao: AcaoAutomacao,
  contexto: ContextoExecucao,
): Promise<AcaoResultado> {
  const titulo = String(acao.params.titulo ?? 'Automação')
  const corpo = String(acao.params.corpo ?? '')
  const usuarioId = acao.params.usuario_id ? String(acao.params.usuario_id) : null
  if (usuarioId && !await usuarioDaUnidade(supabase, usuarioId, contexto.unit_id)) {
    return { ok: false, erro: 'usuário não é desta unidade' }
  }

  const { error } = await supabase.from('notifications').insert({
    unit_id: contexto.unit_id,
    user_id: usuarioId,
    type: 'automacao',
    title: titulo,
    body: corpo,
    lead_id: contexto.lead_id,
  })
  if (error) return { ok: false, erro: error.message }
  return { ok: true }
}

async function criarTarefa(
  supabase: SupabaseClient,
  acao: AcaoAutomacao,
  contexto: ContextoExecucao,
): Promise<AcaoResultado> {
  const titulo = String(acao.params.titulo ?? '').trim()
  if (!titulo) return { ok: false, erro: 'titulo é obrigatório' }
  const responsavelId = acao.params.responsavel_id ? String(acao.params.responsavel_id) : null
  if (responsavelId && !await usuarioDaUnidade(supabase, responsavelId, contexto.unit_id)) {
    return { ok: false, erro: 'responsável não é desta unidade' }
  }

  const { error } = await supabase.from('lead_tasks').insert({
    lead_id: contexto.lead_id,
    unit_id: contexto.unit_id,
    titulo,
    descricao: String(acao.params.descricao ?? ''),
    responsavel_id: responsavelId,
  })
  if (error) return { ok: false, erro: error.message }
  return { ok: true }
}

async function reabrirLead(
  supabase: SupabaseClient,
  _acao: AcaoAutomacao,
  contexto: ContextoExecucao,
): Promise<AcaoResultado> {
  // A mesma regra do reabrir() da tela (src/lib/leads.ts): status aberto e,
  // se o negócio estava numa etapa de ganho ou perda, a etapa que
  // etapaAoReabrir escolhe. Negócio ganho não reabre por automação.
  const { data: lead, error: leadErr } = await supabase
    .from('leads')
    .select('id, stage_id, funnel_id, status')
    .eq('id', contexto.lead_id)
    .maybeSingle()
  if (leadErr) return { ok: false, erro: leadErr.message }
  if (!lead) return { ok: false, erro: 'lead não encontrado' }
  if (lead.status === 'aberto') return { ok: true, pulado: 'negócio já está aberto' }
  if (lead.status === 'ganho') return { ok: true, pulado: 'negócio ganho não reabre por automação' }

  const { data: etapas, error: etapasErr } = await supabase
    .from('funnel_stages')
    .select('id, ordem, resultado')
    .eq('funnel_id', lead.funnel_id)
  if (etapasErr) return { ok: false, erro: etapasErr.message }
  const lista = (etapas ?? []) as { id: string; ordem: number; resultado: ResultadoEtapa | null }[]
  const destino = etapaAoReabrir(lista.find(s => s.id === lead.stage_id) ?? null, lista)

  const { error } = await supabase
    .from('leads')
    .update(destino ? { status: 'aberto', stage_id: destino } : { status: 'aberto' })
    .eq('id', lead.id)
  if (error) return { ok: false, erro: error.message }

  if (destino) {
    await supabase.from('lead_stage_history').insert({
      lead_id: lead.id,
      de_stage_id: lead.stage_id,
      para_stage_id: destino,
      movido_por: null,
      movido_via: origemDaCascata(contexto) === 'agente' ? 'reabertura_agente' : 'reabertura',
    })
  }

  return { ok: true }
}

async function removerTarefa(
  supabase: SupabaseClient,
  acao: AcaoAutomacao,
  contexto: ContextoExecucao,
): Promise<AcaoResultado> {
  const tarefaId = String(acao.params.tarefa_id ?? '')
  if (!tarefaId) return { ok: false, erro: 'tarefa_id é obrigatório' }

  // Só a tarefa pendente deste lead: a concluída é histórico do atendimento
  // e fica.
  const { error } = await supabase
    .from('lead_tasks')
    .delete()
    .eq('id', tarefaId)
    .eq('lead_id', contexto.lead_id)
    .eq('concluida', false)

  if (error) return { ok: false, erro: error.message }
  return { ok: true }
}

// ---------------------------------------------------------------------------
// Espera, ramificação e cascata
// ---------------------------------------------------------------------------

/**
 * A espera: o fluxo para aqui e o cron volta depois.
 *
 * Quem registra a hora de volta é a engine, na linha de execução que ela
 * abriu: assim há uma única linha por espera (duas linhas com a mesma hora de
 * volta fariam o cron retomar o fluxo duas vezes).
 */
async function aguardar(acao: AcaoAutomacao): Promise<AcaoResultado> {
  const horas = Number(acao.params.horas ?? 24)
  if (!Number.isFinite(horas) || horas <= 0) return { ok: false, erro: 'horas deve ser um número positivo' }

  const reavaliarEm = new Date(Date.now() + horas * 60 * 60 * 1000).toISOString()
  return { ok: true, aguardando: reavaliarEm }
}

async function ramificar(
  supabase: SupabaseClient,
  acao: AcaoAutomacao,
  contexto: ContextoExecucao,
  exec: ContextoAcao,
): Promise<AcaoResultado> {
  const ramos = acao.ramos ?? []
  if (ramos.length === 0) return { ok: false, erro: 'ramificação sem ramos' }

  const escolhido =
    ramos.find(r => avaliarCondicoes(r.condicoes, contexto)) ??
    ramos.find(r => r.padrao)

  if (!escolhido) return { ok: true } // nenhum ramo serviu: o fluxo segue sem fazer nada

  return executarAcao(supabase, escolhido.acao, contexto, exec)
}

async function executarOutroFluxo(
  supabase: SupabaseClient,
  acao: AcaoAutomacao,
  contexto: ContextoExecucao,
  exec: ContextoAcao,
): Promise<AcaoResultado> {
  const fluxoId = String(acao.params.fluxo_id ?? '')
  if (!fluxoId) return { ok: false, erro: 'fluxo_id é obrigatório' }

  const { data: fluxo, error } = await supabase
    .from('automacao_fluxos')
    .select('*')
    .eq('id', fluxoId)
    .eq('ativo', true)
    .eq('unit_id', contexto.unit_id)
    .maybeSingle()
  if (error) return { ok: false, erro: error.message }
  if (!fluxo) return { ok: false, erro: `fluxo ${fluxoId} não encontrado` }

  // Importação dinâmica: a engine chama as ações e as ações chamam a engine.
  const { executarFluxo } = await import('./engine.ts')
  const resultado = await executarFluxo(supabase, fluxo, contexto, exec.gatilho, {
    profundidade: exec.profundidade + 1,
    ignorarGatilho: true,
  })

  if (!resultado.ok) return { ok: false, erro: resultado.motivo }
  return { ok: true }
}

// ---------------------------------------------------------------------------
// Webhook (HTTP POST para fora)
// ---------------------------------------------------------------------------

async function chamarWebhook(
  acao: AcaoAutomacao,
  contexto: ContextoExecucao,
): Promise<AcaoResultado> {
  const url = String(acao.params.url ?? '').trim()
  if (!url) return { ok: false, erro: 'url é obrigatória' }

  // https, porta padrão e host que resolve só para endereço público: sem isso
  // um fluxo chamaria serviços internos da VPS com os dados do lead.
  const verificada = await urlDeWebhookPermitida(url)
  if (!verificada.ok) return { ok: false, erro: verificada.erro }
  const alvo = verificada.url

  const metodo = String(acao.params.metodo ?? 'POST').toUpperCase()
  if (metodo !== 'POST' && metodo !== 'PUT') return { ok: false, erro: 'método precisa ser POST ou PUT' }
  const cabecalhos: Record<string, string> = { 'Content-Type': 'application/json' }
  if (acao.params.token) cabecalhos['Authorization'] = `Bearer ${String(acao.params.token)}`

  const corpo = {
    lead_id: contexto.lead_id,
    unit_id: contexto.unit_id,
    conversation_id: contexto.conversation_id ?? null,
    lead: contexto.lead ?? null,
    dados_extras: contexto.dados_extras ?? {},
    ...(typeof acao.params.payload === 'object' && acao.params.payload !== null
      ? (acao.params.payload as Record<string, unknown>)
      : {}),
  }

  const controlador = new AbortController()
  const timeout = setTimeout(() => controlador.abort(), 10_000)
  try {
    const resposta = await fetch(alvo.toString(), {
      method: metodo,
      headers: cabecalhos,
      body: JSON.stringify(corpo),
      signal: controlador.signal,
      // Um redirecionamento levaria a outro host, sem a verificação acima
      redirect: 'manual',
    })
    if (!resposta.ok) {
      return { ok: false, erro: `webhook respondeu ${resposta.status}` }
    }
    return { ok: true }
  } catch (e) {
    const mensagem = e instanceof Error ? e.message : 'erro desconhecido'
    return { ok: false, erro: `webhook falhou: ${mensagem}` }
  } finally {
    clearTimeout(timeout)
  }
}
