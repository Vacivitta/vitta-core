// ---------------------------------------------------------------------------
// Regras puras do Monitor de IA (testadas em tests/agentes-monitor.test.mjs).
//
// - Configuração do agente (funcionamento): provedor, modelo, limite diário
//   de custo, intervalo e janela de horário, com padrões seguros.
// - Histórico da conversa para o LLM: sem nome do paciente nem do atendente
//   (só "Paciente"/"Atendente"), com e-mail, telefone, CPF etc. trocados por
//   marcadores, e com o nome do lead trocado por [PACIENTE] no texto.
// - Saída do LLM validada: o que não tem a forma esperada é descartado com
//   o motivo; nada vai ao motor sem passar por aqui.
// - Parâmetros de cada ação conferidos por tipo. A unidade da etapa, do
//   usuário e da tag o motor confere ao executar (acoes.ts, mover-etapa.ts).
// ---------------------------------------------------------------------------

import { anonimizarTexto } from '../conhecimento.ts'

export type NivelAcao = 'observar' | 'sugerir' | 'executar'

/** Ações que um agente pode propor, com os parâmetros que cada uma aceita. */
const PARAMETROS: Record<string, Record<string, 'texto' | 'uuid' | 'numero'>> = {
  mover_etapa:    { etapa_id: 'uuid' },
  marcar_perdido: { motivo_id: 'uuid', motivo: 'texto' },
  abrir_ganho:    { valor: 'numero' },
  reabrir_lead:   {},
  adicionar_tag:  { tag: 'texto' },
  remover_tag:    { tag: 'texto' },
  atribuir:       { usuario_id: 'uuid' },
  notificar:      { titulo: 'texto', corpo: 'texto', usuario_id: 'uuid' },
  criar_tarefa:   { titulo: 'texto', descricao: 'texto', responsavel_id: 'uuid' },
  enviar_modelo:  { template_id: 'uuid' },
  executar_fluxo: { fluxo_id: 'uuid' },
}
const OBRIGATORIOS: Record<string, string[]> = {
  mover_etapa: ['etapa_id'], adicionar_tag: ['tag'], remover_tag: ['tag'], atribuir: ['usuario_id'],
  notificar: ['titulo'], criar_tarefa: ['titulo'], enviar_modelo: ['template_id'], executar_fluxo: ['fluxo_id'],
}

/** Falam com o paciente: nunca rodam sem uma pessoa aprovar. */
export const ACOES_COM_PACIENTE = new Set(['enviar_modelo', 'executar_fluxo'])

export const ACOES_DO_AGENTE = new Set(Object.keys(PARAMETROS))

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TEXTO_MAX = 500

export function validarParametros(
  acao: string,
  bruto: unknown,
): { ok: true; params: Record<string, unknown> } | { ok: false; erro: string } {
  const esperado = PARAMETROS[acao]
  if (!esperado) return { ok: false, erro: `ação "${acao}" não pode ser proposta por agente` }
  const entrada = bruto && typeof bruto === 'object' && !Array.isArray(bruto) ? bruto as Record<string, unknown> : {}
  const params: Record<string, unknown> = {}
  for (const [nome, tipo] of Object.entries(esperado)) {
    const v = entrada[nome]
    if (v === undefined || v === null || v === '') continue
    if (tipo === 'uuid') {
      if (typeof v !== 'string' || !UUID.test(v)) return { ok: false, erro: `${nome} inválido` }
      params[nome] = v
    } else if (tipo === 'numero') {
      const n = typeof v === 'number' ? v : Number(v)
      if (!Number.isFinite(n) || n < 0 || n > 1_000_000) return { ok: false, erro: `${nome} inválido` }
      params[nome] = n
    } else {
      if (typeof v !== 'string') return { ok: false, erro: `${nome} inválido` }
      const t = v.trim().slice(0, TEXTO_MAX)
      if (t) params[nome] = t
    }
  }
  for (const nome of OBRIGATORIOS[acao] ?? []) {
    if (params[nome] === undefined) return { ok: false, erro: `${nome} é obrigatório` }
  }
  return { ok: true, params }
}

/** O nível que vale: ação com o paciente nunca é executada direto. */
export function nivelEfetivo(acao: string, nivel: NivelAcao): NivelAcao {
  return ACOES_COM_PACIENTE.has(acao) && nivel === 'executar' ? 'sugerir' : nivel
}

// ── Saída do LLM ────────────────────────────────────────────────────────────

export interface FlagAnalise { regra: string; gravidade: 'alta' | 'media' | 'baixa'; motivo: string }
export interface AcaoValidada { acao: string; nivel: NivelAcao; parametros: Record<string, unknown>; motivo: string }
export interface AnaliseValidada {
  pontuacao: number
  flags: FlagAnalise[]
  resumo: string
  acoes: AcaoValidada[]
  descartadas: { acao: string; erro: string }[]
}

/** Extrai o JSON da resposta (o LLM pode envolver em markdown). */
export function extrairJson(texto: string): unknown {
  const t = texto.trim()
  const inicio = t.indexOf('{')
  const fim = t.lastIndexOf('}')
  if (inicio < 0 || fim <= inicio) throw new Error('sem JSON na resposta')
  return JSON.parse(t.slice(inicio, fim + 1))
}

/**
 * Valida a análise. `permitidas` é o nível configurado para cada ação do
 * agente (ia_agente_acoes): ação fora dela é descartada; o nível vem da
 * configuração, nunca do LLM.
 */
export function validarAnalise(bruto: unknown, permitidas: Map<string, NivelAcao>): AnaliseValidada {
  if (!bruto || typeof bruto !== 'object' || Array.isArray(bruto)) throw new Error('resposta não é um objeto')
  const o = bruto as Record<string, unknown>
  const pontuacao = typeof o.pontuacao === 'number' ? o.pontuacao : Number(o.pontuacao)
  if (!Number.isFinite(pontuacao)) throw new Error('pontuacao ausente ou inválida')

  const flags: FlagAnalise[] = (Array.isArray(o.flags) ? o.flags : []).slice(0, 20).flatMap(f => {
    if (!f || typeof f !== 'object') return []
    const r = f as Record<string, unknown>
    const gravidade = r.gravidade === 'alta' || r.gravidade === 'baixa' ? r.gravidade : 'media'
    return [{ regra: String(r.regra ?? '').slice(0, 200), gravidade, motivo: String(r.motivo ?? '').slice(0, TEXTO_MAX) }]
  })

  const acoes: AcaoValidada[] = []
  const descartadas: { acao: string; erro: string }[] = []
  for (const p of (Array.isArray(o.acoesPropostas) ? o.acoesPropostas : []).slice(0, 10)) {
    const r = (p && typeof p === 'object' ? p : {}) as Record<string, unknown>
    const acao = String(r.acao ?? '')
    const nivel = permitidas.get(acao)
    if (!nivel) { descartadas.push({ acao, erro: 'ação não permitida para este agente' }); continue }
    const v = validarParametros(acao, r.parametros)
    if (!v.ok) { descartadas.push({ acao, erro: v.erro }); continue }
    acoes.push({ acao, nivel: nivelEfetivo(acao, nivel), parametros: v.params, motivo: String(r.motivo ?? '').slice(0, TEXTO_MAX) })
  }

  return {
    pontuacao: Math.max(0, Math.min(10, pontuacao)),
    flags,
    resumo: String(o.resumo ?? '').slice(0, TEXTO_MAX),
    acoes,
    descartadas,
  }
}

// ── Configuração do agente ──────────────────────────────────────────────────

export type NomeProvedor = 'openai' | 'anthropic' | 'google'

export interface ConfigMonitor {
  provedor: NomeProvedor
  /** null: provedor sem modelo configurado (só a OpenAI tem padrão) */
  modelo: string | null
  limiteDiarioUsd: number
  intervaloMinutos: number
  janela: { inicio: string; fim: string } | null
}

const HORA = /^([01]\d|2[0-3]):[0-5]\d$/

export function configDoAgente(funcionamento: unknown): ConfigMonitor {
  const f = (funcionamento && typeof funcionamento === 'object' ? funcionamento : {}) as Record<string, unknown>
  const provedor: NomeProvedor = f.provedor === 'anthropic' || f.provedor === 'google' ? f.provedor : 'openai'
  const modelo = typeof f.modelo === 'string' && /^[\w.:-]{2,80}$/.test(f.modelo) ? f.modelo : null
  const limite = Number(f.limite_custo_diario)
  const intervalo = Number(f.intervalo_minutos)
  const j = (f.janela && typeof f.janela === 'object' ? f.janela : null) as Record<string, unknown> | null
  const janela = j && typeof j.inicio === 'string' && typeof j.fim === 'string' && HORA.test(j.inicio) && HORA.test(j.fim)
    ? { inicio: j.inicio, fim: j.fim }
    : null
  return {
    provedor,
    modelo: modelo ?? (provedor === 'openai' ? 'gpt-4o-mini' : null),
    limiteDiarioUsd: Number.isFinite(limite) && limite > 0 ? Math.min(limite, 100) : 5,
    intervaloMinutos: Number.isFinite(intervalo) && intervalo >= 5 ? Math.min(intervalo, 24 * 60) : 30,
    janela,
  }
}

/** "HH:MM" no fuso dado. */
export function horaNoFuso(agora: Date, fuso: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: fuso, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(agora)
}

/** Está dentro da janela de horário do agente (sem janela, sempre)? */
export function dentroDaJanela(janela: ConfigMonitor['janela'], agora: Date, fuso: string): boolean {
  if (!janela) return true
  const h = horaNoFuso(agora, fuso)
  return janela.inicio <= janela.fim ? h >= janela.inicio && h < janela.fim : h >= janela.inicio || h < janela.fim
}

/** O instante da meia-noite de hoje no fuso da unidade (para somar o custo do dia). */
export function inicioDoDiaNoFuso(agora: Date, fuso: string): Date {
  const partes = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: fuso, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(agora).map(p => [p.type, p.value]))
  const comoUtc = Date.UTC(+partes.year, +partes.month - 1, +partes.day, +partes.hour, +partes.minute, +partes.second)
  const deslocamento = comoUtc - Math.floor(agora.getTime() / 1000) * 1000
  return new Date(Date.UTC(+partes.year, +partes.month - 1, +partes.day) - deslocamento)
}

// ── Histórico para o LLM ────────────────────────────────────────────────────

export interface MensagemDoBanco { direction: string | null; content: string | null; type?: string | null }

function escaparRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Troca o nome do paciente (completo e cada parte com 3+ letras) por [PACIENTE]. */
export function semNome(texto: string, nome: string | null | undefined): string {
  const partes = [...new Set([(nome ?? '').trim(), ...(nome ?? '').trim().split(/\s+/)])]
    .filter(p => p.length >= 3)
    .sort((a, b) => b.length - a.length)
  let r = texto
  for (const p of partes) r = r.replace(new RegExp(`(?<![\\p{L}])${escaparRegex(p)}(?![\\p{L}])`, 'giu'), '[PACIENTE]')
  return r
}

/** O histórico em ordem cronológica, sem nomes nem dados de contato. */
export function montarHistorico(mensagens: MensagemDoBanco[], nomePaciente: string | null | undefined): string {
  return mensagens
    .filter(m => (m.content ?? '').trim())
    .map(m => {
      const quem = m.direction === 'inbound' ? 'Paciente' : 'Atendente'
      const corpo = m.type && m.type !== 'text' ? `[${m.type}] ${m.content}` : String(m.content)
      return `${quem}: ${semNome(anonimizarTexto(corpo), nomePaciente)}`
    })
    .join('\n')
}

// ── Sugestão ────────────────────────────────────────────────────────────────

/** O que guardar antes de executar, para o "desfazer" ter como voltar. */
export function estadoAntes(
  acao: string,
  lead: { stage_id: string | null; responsavel_id?: string | null } | null,
): Record<string, unknown> {
  if (!lead) return {}
  if (acao === 'mover_etapa' || acao === 'marcar_perdido' || acao === 'abrir_ganho') return { stage_id_anterior: lead.stage_id }
  if (acao === 'atribuir') return { usuario_id_anterior: lead.responsavel_id ?? null }
  return {}
}

/** A reversão de uma ação executada, ou null se ela não tem volta segura. */
export function reversaoDe(
  acao: string,
  params: Record<string, unknown>,
): { acao: string; params: Record<string, unknown> } | null {
  const uuid = (v: unknown) => typeof v === 'string' && UUID.test(v) ? v : null
  switch (acao) {
    case 'mover_etapa': {
      const anterior = uuid(params.stage_id_anterior)
      return anterior ? { acao: 'mover_etapa', params: { etapa_id: anterior } } : null
    }
    case 'marcar_perdido':
    case 'abrir_ganho':
      return { acao: 'reabrir_lead', params: {} }
    case 'adicionar_tag':
      return typeof params.tag === 'string' ? { acao: 'remover_tag', params: { tag: params.tag } } : null
    case 'remover_tag':
      return typeof params.tag === 'string' ? { acao: 'adicionar_tag', params: { tag: params.tag } } : null
    case 'atribuir': {
      const anterior = uuid(params.usuario_id_anterior)
      return anterior ? { acao: 'atribuir', params: { usuario_id: anterior } } : null
    }
    default:
      return null
  }
}
