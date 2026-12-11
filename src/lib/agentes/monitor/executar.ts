// ═══════════════════════════════════════════════════════════════════════════════
// Monitor de IA: análise de uma conversa
// ═══════════════════════════════════════════════════════════════════════════════
// 1. Contexto do agente e do lead (da unidade do agente), as últimas mensagens
//    da conversa (wa_messages) e a configuração (provedor, modelo, janela,
//    limite diário no fuso da unidade).
// 2. Nada vai ao LLM com nome do paciente ou do atendente, nem com contato,
//    CPF, endereço (regras.ts). Conversa com dado de saúde não vai: fica
//    registrada como pulada até o parecer LGPD.
// 3. A saída do LLM é validada (regras.ts): ação fora das configuradas ou com
//    parâmetro inválido é descartada; o nível vem da configuração, não do LLM.
// 4. observar: só registra. sugerir: ia_sugestoes + aviso ao responsável.
//    executar: roda pelo motor com as travas de um fluxo e vira uma
//    ia_sugestoes "executada", com o estado de antes (para desfazer).
// 5. Toda análise grava automacao_execucoes (tipo_agente 'monitor'), mesmo a
//    que falhou ou foi pulada: é o que soma o custo do dia e o que o cron usa
//    para não analisar de novo a mesma conversa sem mensagem nova.

import type { SupabaseClient } from '@supabase/supabase-js'
import { isFlagAtiva } from '@/lib/feature-flags'
import { montarContexto, type ContextoAgente } from '../contexto'
import { detectarDadosSaude } from '../conhecimento'
import { ClienteIA, type ResultadoLLM } from '../cliente'
import { executarAcaoDoAgente, notificarResponsavel } from '../executar-acao'
import {
  configDoAgente, dentroDaJanela, extrairJson, inicioDoDiaNoFuso, montarHistorico, validarAnalise,
  type AcaoValidada, type AnaliseValidada, type NivelAcao,
} from './regras'

export interface ResultadoAcao {
  acao: string
  nivel: NivelAcao
  resultado: 'observada' | 'sugerida' | 'executada' | 'descartada'
  sugestaoId?: string
  erro?: string
}

export interface ResultadoAnalise {
  sucesso: boolean
  execucaoId?: string
  analise?: AnaliseValidada
  acoes: ResultadoAcao[]
  tokensInput: number
  tokensOutput: number
  custo: number
  erro?: string
}

const FALHA = (erro: string, extra: Partial<ResultadoAnalise> = {}): ResultadoAnalise =>
  ({ sucesso: false, erro, acoes: [], tokensInput: 0, tokensOutput: 0, custo: 0, ...extra })

// ── Prompt ────────────────────────────────────────────────────────────────────

function promptDoSistema(ctx: ContextoAgente, acoes: string[]): string {
  const versao = ctx.modeloVersao
  const instrucoes = (versao?.instrucoes || ctx.agente.instrucoes || '').trim()
  const identidade = { ...(versao?.identidade ?? {}), ...(ctx.agente.identidade ?? {}) }
  const regras = ctx.regras.map((r, i) => `${i + 1}. [${r.gravidade}] ${r.descricao}`).join('\n')

  return [
    'Você é um supervisor de qualidade de atendimento de uma clínica de vacinação.',
    Object.keys(identidade).length ? `Identidade: ${JSON.stringify(identidade)}` : '',
    instrucoes ? `Instruções da unidade:\n${instrucoes}` : '',
    regras ? `Regras ativas:\n${regras}` : '',
    `Retorne só um JSON com:
- pontuacao (0-10): qualidade geral do atendimento
- flags: lista de problemas (cada um com regra, gravidade "alta"|"media"|"baixa" e motivo)
- acoesPropostas: ações que você propõe (cada uma com acao, parametros e motivo)
- resumo: a análise em uma frase`,
    acoes.length ? `Ações que você pode propor: ${acoes.join(', ')}` : 'Não proponha ações (lista vazia).',
    `Importante:
- O paciente e o atendente aparecem só como "Paciente" e "Atendente"; dados de contato foram trocados por marcadores.
- Cite a mensagem e a regra quebrada no motivo. Não invente informação que não está na conversa.`,
  ].filter(Boolean).join('\n\n')
}

// ── Análise ───────────────────────────────────────────────────────────────────

export async function analisarConversa(
  supabase: SupabaseClient,
  agenteId: string,
  leadId: string,
  conversationId?: string,
  agora: Date = new Date(),
): Promise<ResultadoAnalise> {
  const ctx = await montarContexto(supabase, agenteId, leadId, conversationId)
  if (!ctx) return FALHA('agente ou lead não encontrado')
  if (ctx.agente.status !== 'aprovado') return FALHA(`agente com status "${ctx.agente.status}": só agentes aprovados executam`)

  const unitId = ctx.agente.unit_id
  if (!await isFlagAtiva('IA_ATIVA', supabase, unitId)) return FALHA('IA não ativada para esta unidade')

  const cfg = configDoAgente(ctx.agente.funcionamento)
  if (!cfg.modelo) return FALHA(`modelo não configurado para o provedor ${cfg.provedor}`)
  const fuso = ctx.unidade.fuso || 'America/Sao_Paulo'
  if (!dentroDaJanela(cfg.janela, agora, fuso)) return FALHA('fora da janela de horário do agente')

  const custoHoje = await custoDoDia(supabase, unitId, agenteId, inicioDoDiaNoFuso(agora, fuso))
  if (custoHoje >= cfg.limiteDiarioUsd) {
    return FALHA(`limite diário atingido (US$ ${custoHoje.toFixed(2)} de ${cfg.limiteDiarioUsd})`)
  }

  const registrar = (r: Registro) => registrarExecucao(supabase, unitId, leadId, conversationId, agenteId, ctx.agente.nome, r)

  const historico = montarHistorico(ctx.mensagens, ctx.lead?.nome)
  if (!historico) {
    await registrar({ resultado: 'pulado', erro: 'conversa sem mensagens de texto' })
    return FALHA('conversa sem mensagens de texto')
  }
  const saude = detectarDadosSaude(historico)
  if (saude.length > 0) {
    // Dado de saúde é sensível (LGPD art. 11): não sai para o LLM até o parecer.
    await registrar({ resultado: 'pulado', erro: 'conversa com dado de saúde: não enviada ao modelo' })
    return FALHA('conversa com dado de saúde: não enviada ao modelo')
  }

  // Ações configuradas para o agente (o nível é o da configuração)
  const permitidas = new Map<string, NivelAcao>(
    ctx.acoes.map(a => [a.acao, a.nivel as NivelAcao]),
  )
  const conhecimento = ctx.conhecimento.slice(0, 3).map(c => `[${c.tipo}] ${c.titulo}: ${c.conteudo}`).join('\n\n')

  let llm: ResultadoLLM
  try {
    llm = await new ClienteIA(supabase).chamar({
      system: promptDoSistema(ctx, [...permitidas.keys()]),
      user: `${conhecimento ? `Conhecimento relevante:\n${conhecimento}\n\n` : ''}Conversa:\n${historico}\n\nAnalise o atendimento e retorne o JSON.`,
      provedor: { nome: cfg.provedor, modelo: cfg.modelo, temperatura: 0.2, max_tokens: 1024 },
    }, unitId)
  } catch (err) {
    const erro = `erro ao chamar o modelo: ${err instanceof Error ? err.message.slice(0, 300) : 'desconhecido'}`
    await registrar({ resultado: 'falhou', erro })
    return FALHA(erro)
  }

  const uso = { tokensInput: llm.tokens_input, tokensOutput: llm.tokens_output, custo: llm.custo_estimado }
  let analise: AnaliseValidada
  try {
    analise = validarAnalise(extrairJson(llm.texto), permitidas)
  } catch (err) {
    // A chamada foi paga: o custo entra no dia mesmo com a resposta inválida
    const erro = `resposta do modelo inválida: ${err instanceof Error ? err.message : ''}`
    await registrar({ resultado: 'falhou', erro, llm })
    return FALHA(erro, uso)
  }

  const execucaoId = await registrar({
    resultado: 'sucesso',
    llm,
    extra: { pontuacao: analise.pontuacao, flags: analise.flags.length, descartadas: analise.descartadas },
  })
  if (!execucaoId) return FALHA('não foi possível registrar a execução', uso)

  const acoes: ResultadoAcao[] = analise.descartadas.map(d => ({ acao: d.acao, nivel: 'observar' as const, resultado: 'descartada' as const, erro: d.erro }))
  for (const proposta of analise.acoes) {
    acoes.push(await processarAcao(supabase, execucaoId, ctx, unitId, leadId, conversationId, proposta))
  }

  return { sucesso: true, execucaoId, analise, acoes, ...uso }
}

// ── Ações ─────────────────────────────────────────────────────────────────────

async function processarAcao(
  supabase: SupabaseClient,
  execucaoId: string,
  ctx: ContextoAgente,
  unitId: string,
  leadId: string,
  conversationId: string | undefined,
  p: AcaoValidada,
): Promise<ResultadoAcao> {
  if (p.nivel === 'observar') return { acao: p.acao, nivel: p.nivel, resultado: 'observada' }

  const sugestao = {
    execucao_id: execucaoId,
    agente_id: ctx.agente.id,
    unit_id: unitId,
    lead_id: leadId,
    acao: p.acao,
    motivo: p.motivo,
  }

  if (p.nivel === 'sugerir') {
    const { data, error } = await supabase
      .from('ia_sugestoes')
      .insert({ ...sugestao, parametros: p.parametros, status: 'pendente' })
      .select('id')
      .single<{ id: string }>()
    if (error || !data) return { acao: p.acao, nivel: p.nivel, resultado: 'descartada', erro: 'sugestão não gravada' }
    await notificarResponsavel(supabase, unitId, leadId, 'Sugestão do Monitor de IA', `${p.acao}: ${p.motivo}`)
    return { acao: p.acao, nivel: p.nivel, resultado: 'sugerida', sugestaoId: data.id }
  }

  const r = await executarAcaoDoAgente(supabase, {
    unitId, leadId, agenteId: ctx.agente.id, execucaoId, conversationId, acao: p.acao, parametros: p.parametros, origem: 'agente',
  })
  if (!r.ok) return { acao: p.acao, nivel: p.nivel, resultado: 'descartada', erro: r.erro }

  // Fica registrada como sugestão executada: aparece na tela e pode ser desfeita
  const { data } = await supabase
    .from('ia_sugestoes')
    .insert({ ...sugestao, parametros: { ...r.params, ...r.antes }, status: 'executada', decidido_em: new Date().toISOString() })
    .select('id')
    .single<{ id: string }>()
  return { acao: p.acao, nivel: p.nivel, resultado: 'executada', sugestaoId: data?.id }
}

// ── Custo e registro ──────────────────────────────────────────────────────────

async function custoDoDia(supabase: SupabaseClient, unitId: string, agenteId: string, desde: Date): Promise<number> {
  const { data } = await supabase
    .from('automacao_execucoes')
    .select('custo_estimado')
    .eq('unit_id', unitId)
    .eq('tipo_agente', 'monitor')
    .eq('contexto->>agente_id', agenteId)
    .gte('iniciado_em', desde.toISOString())
  return (data ?? []).reduce((soma, e) => soma + (Number(e.custo_estimado) || 0), 0)
}

interface Registro {
  resultado: 'sucesso' | 'pulado' | 'falhou'
  erro?: string
  llm?: ResultadoLLM
  extra?: Record<string, unknown>
}

async function registrarExecucao(
  supabase: SupabaseClient,
  unitId: string,
  leadId: string,
  conversationId: string | undefined,
  agenteId: string,
  agenteNome: string,
  r: Registro,
): Promise<string | undefined> {
  const agora = new Date().toISOString()
  const { data, error } = await supabase
    .from('automacao_execucoes')
    .insert({
      unit_id: unitId,
      lead_id: leadId,
      conversation_id: conversationId ?? null,
      gatilho: 'mensagem_recebida',
      resultado: r.resultado,
      erro: r.erro ?? null,
      tipo_agente: 'monitor',
      tokens_input: r.llm?.tokens_input ?? 0,
      tokens_output: r.llm?.tokens_output ?? 0,
      custo_estimado: r.llm?.custo_estimado ?? 0,
      contexto: { agente_id: agenteId, agente_nome: agenteNome, modelo: r.llm?.modelo ?? null, ...r.extra },
      iniciado_em: agora,
      finalizado_em: agora,
    })
    .select('id')
    .single<{ id: string }>()
  if (error) console.error('[monitor] execução não registrada:', error.message)
  return data?.id
}
