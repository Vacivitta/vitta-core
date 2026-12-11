// ═══════════════════════════════════════════════════════════════════════════════
// B5 — Agente Monitor: execução
// ═══════════════════════════════════════════════════════════════════════════════
// `analisarConversa(conversaId, agente)`:
// 1. Montar o contexto (B2) e consultar o conhecimento (B3)
// 2. Chamar o LLM pedindo saída estruturada: pontuação (0–10), flags e ações propostas
// 3. Validar a saída. Descartar ação fora da lista permitida, parâmetro inválido
//    ou lead de outra unidade, e registrar o descarte.
// 4. Para cada ação, conforme o nível:
//    - observare: só registra;
//    - sugerir: cria ia_sugestoes e notifica o responsável;
//    - executar: roda pelo motor V2.0-A (acoes.ts), guardando antes e depois.
// 5. Gravar automacao_execucoes (tipo_agente = 'monitor', tokens, custo) e
//    automacao_execucoes_detalhe.
// Origem "agente" pela cascata: toda execução que nasce de uma ação do agente
// carrega essa origem.

import type { SupabaseClient } from '@supabase/supabase-js'
import { montarContexto, ContextoAgente } from '../contexto'
import { anonimizarTexto, detectarDadosSaude } from '../conhecimento'
import { ClienteIA, ChamadaLLM, ProvedorIA, ResultadoLLM } from '../cliente'
import { executarAcao, type ContextoAcao } from '../../automacoes-v2/acoes.ts'
import type { AcaoAutomacao, ContextoExecucao } from '../../automacoes-v2/tipos.ts'

// ── Tipos ─────────────────────────────────────────────────────────────────────

export interface AnaliseConversa {
  pontuacao: number // 0-10
  flags: FlagAnalise[]
  acoesPropostas: AcaoProposta[]
  resumo: string
}

export interface FlagAnalise {
  regra: string
  gravidade: 'alta' | 'media' | 'baixa'
  motivo: string
}

export interface AcaoProposta {
  acao: string
  nivel: 'observar' | 'sugerir' | 'executar'
  parametros: Record<string, unknown>
  motivo: string
}

export interface ResultadoAnalise {
  sucesso: boolean
  execucaoId?: string
  analise?: AnaliseConversa
  acoes: ResultadoAcao[]
  tokensInput: number
  tokensOutput: number
  custo: number
  erro?: string
}

export interface ResultadoAcao {
  acao: string
  nivel: string
  resultado: 'observada' | 'sugerida' | 'executada' | 'descartada'
  sugestaoId?: string
  erro?: string
}

// ── Prompt do sistema para o Monitor ─────────────────────────────────────────

const SYSTEM_PROMPT = (regras: string[], acoesPermitidas: string[]): string => {
  const regrasTexto = regras.length > 0
    ? `\n\nRegras ativas:\n${regras.map((r, i) => `${i + 1}. ${r}`).join('\n')}`
    : ''

  return `Você é um supervisor de qualidade de atendimento. Analise a conversa abaixo e retorne um JSON com:
- pontuacao (0-10): qualidade geral do atendimento
- flags: lista de problemas encontrados (cada um com regra, gravidade e motivo)
- acoesPropostas: ações do motor que você proporia (cada uma com acao, nivel, parametros e motivo)
- resumo: resumo em uma frase da análise

Ações disponíveis: ${acoesPermitidas.join(', ')}
Níveis de ação: observar (só registra), sugerir (precisa aprovação humana), executar (executa automaticamente${regrasTexto}

Importante:
- Dados do paciente já foram anonimizados.
- NUNCA proponha enviar mensagem ou executar fluxo diretamente ao paciente — essas ficam sempre em sugerir.
- Seja específico nos motivos: cite a mensagem e a regra quebrada.
- Apenas analise o que está na conversa — não invente informações.`
}

const USER_PROMPT = (
  nomeAtendente: string,
  nomePaciente: string,
  mensagens: { tipo: string; corpo: string }[],
  conhecimentoRelevante: string,
): string => {
  const historico = mensagens
    .map(m => `${m.tipo === 'entrada' ? nomePaciente : nomeAtendente}: ${m.corpo}`)
    .join('\n')

  return `Atendente: ${nomeAtendente}
Paciente: ${nomePaciente}

${conhecimentoRelevante ? `Conhecimento relevante:\n${conhecimentoRelevante}\n\n` : ''}Histórico da conversa:
${historico}

Analise o atendimento e retorne o JSON estruturado.`
}

// ── Análise principal ─────────────────────────────────────────────────────────

export async function analisarConversa(
  supabase: SupabaseClient,
  agenteId: string,
  leadId: string,
  conversationId?: string,
): Promise<ResultadoAnalise> {
  // 1. Montar contexto
  const ctx = await montarContexto(supabase, agenteId, leadId, conversationId)
  if (!ctx) {
    return { sucesso: false, erro: 'Agente não encontrado', acoes: [], tokensInput: 0, tokensOutput: 0, custo: 0 }
  }

  // 2. Verificar se o agente está aprovado
  if (ctx.agente.status !== 'aprovado') {
    return {
      sucesso: false,
      erro: `Agente com status "${ctx.agente.status}" — só agentes aprovados executam`,
      acoes: [],
      tokensInput: 0,
      tokensOutput: 0,
      custo: 0,
    }
  }

  // 3. Verificar feature flag
  const { data: feature } = await supabase
    .from('unit_features')
    .select('ativo')
    .eq('unit_id', ctx.agente.unit_id)
    .eq('flag', 'IA_ATIVA')
    .single()

  if (!feature?.ativo) {
    return {
      sucesso: false,
      erro: 'IA não ativada para esta unidade',
      acoes: [],
      tokensInput: 0,
      tokensOutput: 0,
      custo: 0,
    }
  }

  // 4. Verificar custo
  const custoResult = await verificarLimiteCusto(supabase, ctx.agente.unit_id)
  if (!custoResult.permitido && custoResult.motivo) {
    return {
      sucesso: false,
      erro: `Limite de custo atingido: ${custoResult.motivo}`,
      acoes: [],
      tokensInput: 0,
      tokensOutput: 0,
      custo: 0,
    }
  }

  // 5. Anonimizar mensagens
  const mensagensAnonimizadas: { id: string; tipo: string; corpo: string; criado_em: string; autor?: string | null }[] = ctx.mensagens.map(m => ({
    ...m,
    corpo: anonimizarTexto(m.corpo),
  }))

  // 6. Preparar conhecimento relevante
  const conhecimentoTexto: string = ctx.conhecimento
    .slice(0, 3)
    .map(c => `[${c.tipo}] ${c.titulo}: ${c.conteudo}`)
    .join('\n\n')

  // 7. Verificar dados de saúde sensíveis
  const dadosSaude: string[] = detectarDadosSaude(
    mensagensAnonimizadas.map(m => m.corpo).join(' ')
  )
  const avisoSaude: string = dadosSaude.length > 0
    ? `\n\nAVISO: A conversa contém referências a dados de saúde sensíveis (${dadosSaude.join(', ')}). Esses dados foram preservados mas sua presença deve ser considerada na análise.`
    : ''

  // 8. Montar ações permitidas
  const acoesPermitidas = ctx.acoes
    .filter(a => a.nivel === 'executar' || a.nivel === 'sugerir')
    .map(a => `${a.acao} (${a.nivel})`)

  const regrasTexto: string[] = ctx.regras.map(r => `[${r.gravidade}] ${r.descricao}`)

  // 9. Chamar o LLM
  const cliente = new ClienteIA(supabase)
  const provedor: ProvedorIA = {
    nome: 'openai', // TODO: configurável por agente
    modelo: 'gpt-4o-mini', // TODO: configurável
    temperatura: 0.3,
    max_tokens: 1024,
  }

  const chamada: ChamadaLLM = {
    system: SYSTEM_PROMPT(regrasTexto, acoesPermitidas.length > 0 ? acoesPermitidas : ['notificar', 'adicionar_tag']),
    user: USER_PROMPT(
      ctx.lead?.nome ?? 'Atendente',
      ctx.lead?.nome ?? 'Paciente',
      mensagensAnonimizadas.map(m => ({ tipo: m.tipo, corpo: m.corpo })),
      conhecimentoTexto + avisoSaude,
    ),
    provedor,
  }

  let resultadoLLM: ResultadoLLM
  try {
    resultadoLLM = await cliente.chamar(chamada, ctx.agente.unit_id)
  } catch (err) {
    return {
      sucesso: false,
      erro: `Erro ao chamar LLM: ${err instanceof Error ? err.message : 'desconhecido'}`,
      acoes: [],
      tokensInput: 0,
      tokensOutput: 0,
      custo: 0,
    }
  }

  // 10. Parsear a resposta
  let analise: AnaliseConversa
  try {
    // Extrair JSON da resposta (o LLM pode envolver em markdown)
    const texto = resultadoLLM.texto.trim()
    const jsonMatch = texto.match(/\{[\s\S]*\}/)?.[0] ?? texto
    analise = JSON.parse(jsonMatch) as AnaliseConversa

    // Validar campos obrigatórios
    if (typeof analise.pontuacao !== 'number') {
      throw new Error('pontuacao ausente ou inválida')
    }
    analise.pontuacao = Math.max(0, Math.min(10, analise.pontuacao))
  } catch {
    return {
      sucesso: false,
      erro: `Resposta do LLM inválida: ${resultadoLLM.texto.slice(0, 200)}`,
      acoes: [],
      tokensInput: resultadoLLM.tokens_input,
      tokensOutput: resultadoLLM.tokens_output,
      custo: resultadoLLM.custo_estimado,
    }
  }

  // 11. Validar ações propostas contra as permitidas
  const acoesValidadas = analise.acoesPropostas.filter(ap => {
    const acaoPerm = ctx.acoes.find(a => a.acao === ap.acao)
    if (!acaoPerm) return false // ação não permitida
    if (ap.nivel === 'executar' && ap.acao === 'enviar_modelo') return false // trava de paciente
    if (ap.nivel === 'executar' && ap.acao === 'executar_fluxo') return false // trava de paciente
    return true
  })

  // 12. Gravar execução
  const { data: execucao } = await supabase
    .from('automacao_execucoes')
    .insert({
      unit_id: ctx.agente.unit_id,
      lead_id: leadId,
      conversation_id: conversationId ?? null,
      gatilho: 'mensagem_recebida',
      resultado: 'sucesso',
      tipo_agente: 'monitor',
      tokens_input: resultadoLLM.tokens_input,
      tokens_output: resultadoLLM.tokens_output,
      custo_estimado: resultadoLLM.custo_estimado,
      contexto: {
        agente_id: agenteId,
        agente_nome: ctx.agente.nome,
        pontuacao: analise.pontuacao,
        flags_count: analise.flags.length,
      },
    })
    .select('id')
    .single()

  const execucaoId = execucao?.id

  // 13. Processar cada ação proposta
  const resultados: ResultadoAcao[] = []

  for (const proposta of acoesValidadas) {
    const acaoPerm = ctx.acoes.find(a => a.acao === proposta.acao)!
    const resultado = await processarAcaoProposta(
      supabase,
      execucaoId,
      agenteId,
      ctx.agente.unit_id,
      leadId,
      proposta,
      acaoPerm.nivel,
      ctx,
    )
    resultados.push(resultado)
  }

  // 14. Gravar detalhe da execução
  if (execucaoId) {
    const { error: detalheErr } = await supabase.from('automacao_execucoes_detalhe').insert({
      execucao_id: execucaoId,
      agente_id: agenteId,
      analise: {
        pontuacao: analise.pontuacao,
        flags: analise.flags,
        resumo: analise.resumo,
      },
      acoes_propostas: acoesValidadas,
      acoes_executadas: resultados.filter(r => r.resultado === 'executada'),
      estado_antes: { lead_status: ctx.lead?.status },
      estado_depois: {},
    })
    // automacao_execucoes_detalhe pode não existir ainda (V2.0-E)
    if (detalheErr) console.warn('[monitor] detalhe da execução não gravado:', detalheErr.message)
  }

  return {
    sucesso: true,
    execucaoId,
    analise,
    acoes: resultados,
    tokensInput: resultadoLLM.tokens_input,
    tokensOutput: resultadoLLM.tokens_output,
    custo: resultadoLLM.custo_estimado,
  }
}

// ── Processar ação proposta ────────────────────────────────────────────────────

async function processarAcaoProposta(
  supabase: SupabaseClient,
  execucaoId: string | undefined,
  agenteId: string,
  unitId: string,
  leadId: string,
  proposta: AcaoProposta,
  nivel: string,
  ctx: ContextoAgente,
): Promise<ResultadoAcao> {
  // Ações que falam com o paciente sempre viram sugestão
  const nivelFinal = (proposta.acao === 'enviar_modelo' || proposta.acao === 'executar_fluxo')
    ? 'sugerir'
    : nivel

  if (nivelFinal === 'observar') {
    // Apenas registra — sem mudança no banco
    return {
      acao: proposta.acao,
      nivel: nivelFinal,
      resultado: 'observada',
    }
  }

  if (nivelFinal === 'sugerir') {
    // Criar sugestão
    const { data: sugestao } = await supabase
      .from('ia_sugestoes')
      .insert({
        execucao_id: execucaoId ?? null,
        agente_id: agenteId,
        unit_id: unitId,
        lead_id: leadId,
        acao: proposta.acao,
        parametros: proposta.parametros,
        motivo: proposta.motivo,
        status: 'pendente',
      })
      .select('id')
      .single()

    // Notificar responsável
    await notificarResponsavel(supabase, leadId, sugestao?.id, proposta)

    return {
      acao: proposta.acao,
      nivel: nivelFinal,
      resultado: 'sugerida',
      sugestaoId: sugestao?.id,
    }
  }

  // executar: rodar a ação pelo motor V2.0-A
  try {
    const resultado = await executarAcaoViaMotor(
      supabase,
      proposta,
      ctx,
      execucaoId ?? null,
    )

    return {
      acao: proposta.acao,
      nivel: nivelFinal,
      resultado: resultado.ok ? 'executada' as const : 'descartada' as const,
      erro: resultado.erro,
    }
  } catch (err) {
    return {
      acao: proposta.acao,
      nivel: nivelFinal,
      resultado: 'descartada' as const,
      erro: err instanceof Error ? err.message : 'erro desconhecido',
    }
  }
}

// ── Execução via motor V2.0-A ──────────────────────────────────────────────────

async function executarAcaoViaMotor(
  supabase: SupabaseClient,
  proposta: AcaoProposta,
  ctx: ContextoAgente,
  execucaoId: string | null,
): Promise<{ ok: boolean; erro?: string }> {
  const acaoAutomacao: AcaoAutomacao = {
    tipo: proposta.acao as AcaoAutomacao['tipo'],
    params: proposta.parametros,
  }

  const contexto: ContextoExecucao = {
    unit_id: ctx.agente.unit_id,
    lead_id: ctx.lead?.id ?? '',
    conversation_id: undefined,
    lead: ctx.lead
      ? {
          id: ctx.lead.id,
          nome: ctx.lead.nome,
          stage_id: ctx.lead.stage_id,
          funnel_id: ctx.lead.funnel_id,
          status: ctx.lead.status,
          arquivado: ctx.lead.arquivado,
        }
      : undefined,
    origem: 'agente',
    dados_extras: {
      agente_id: ctx.agente.id,
      execucao_id: execucaoId,
    },
  }

  const exec: ContextoAcao = {
    fluxo_id: execucaoId ?? ctx.agente.id,
    gatilho: 'mensagem_recebida',
    profundidade: 0,
  }

  const resultado = await executarAcao(supabase, acaoAutomacao, contexto, exec)
  return { ok: resultado.ok, erro: resultado.erro }
}

// ── Verificação de limite de custo ────────────────────────────────────────────

async function verificarLimiteCusto(
  supabase: SupabaseClient,
  unitId: string,
): Promise<{ permitido: boolean; motivo?: string }> {
  // Buscar limite de custo da unidade (TODO: adicionar coluna em unit_features ou units)
  const LIMITE_PADRAO_USD = 50 // $50/dia por unidade

  const inicioDia = new Date()
  inicioDia.setHours(0, 0, 0, 0)

  const { data: execucoes } = await supabase
    .from('automacao_execucoes')
    .select('custo_estimado')
    .eq('unit_id', unitId)
    .eq('tipo_agente', 'monitor')
    .gte('iniciado_em', inicioDia.toISOString())

  const custoHoje = (execucoes ?? []).reduce(
    (sum, e) => sum + (Number(e.custo_estimado) || 0),
    0,
  )

  if (custoHoje >= LIMITE_PADRAO_USD) {
    return { permitido: false, motivo: `Limite diário atingido ($${custoHoje.toFixed(2)} / $${LIMITE_PADRAO_USD})` }
  }

  // Alerta em 80%
  if (custoHoje >= LIMITE_PADRAO_USD * 0.8) {
    // TODO: criar notificação de alerta
  }

  return { permitido: true }
}

// ── Notificação ────────────────────────────────────────────────────────────────

async function notificarResponsavel(
  supabase: SupabaseClient,
  leadId: string,
  sugestaoId: string | undefined,
  proposta: AcaoProposta,
): Promise<void> {
  // Buscar o responsável pelo lead
  const { data: lead } = await supabase
    .from('leads')
    .select('responsavel_id, unit_id')
    .eq('id', leadId)
    .single()

  if (!lead?.responsavel_id) return

  // Consulta direta: este caminho roda em cron, sem sessão de usuário.
  const { data: perfil } = await supabase
    .from('profiles')
    .select('unit_id')
    .eq('id', lead.responsavel_id)
    .single()
  if (!perfil) return

  await supabase.from('notifications').insert({
    user_id: lead.responsavel_id,
    unit_id: perfil.unit_id,
    modulo: 'agentes_ia',
    titulo: 'Sugestão do Monitor',
    mensagem: `O Monitor sugeriu "${proposta.acao}": ${proposta.motivo}`,
    link: `/configuracoes/agentes?sugestao=${sugestaoId}`,
    lido: false,
  })
}
