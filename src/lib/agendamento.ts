import type { FunnelConfig, FunnelStage } from '@/types/database'
import { FUSO_BR } from './datas-br.ts'

// Regras do agendamento (Fatia 3 do diagnóstico, migração 157). A data e a hora
// morem no negócio (leads.agendado_para); o que o gestor configura por funil é
// o nome que aparece, a etapa em que o negócio fica agendado e a etapa para
// onde ele volta quando o paciente não compareceu.
//
// Funções puras de propósito: quem chama (o atendimento, a lista do dia) só
// precisa saber para onde mover o card.

/** Etapas que podem receber o negócio: as de resultado (ganho/perdido) não. */
export function etapasDeAgendamento(etapas: FunnelStage[]): FunnelStage[] {
  return etapas.filter(s => s.resultado === null)
}

/** Nome que aparece para o atendente. */
export function rotuloDoAgendamento(config: FunnelConfig | null | undefined): string {
  const rotulo = config?.rotulo_agendamento?.trim()
  return rotulo && rotulo.length > 0 ? rotulo : 'Agendado para'
}

/**
 * Para onde o negócio vai quando é agendado. null = não move (o funil não
 * configurou etapa de agendamento, ou o negócio já está nela).
 */
export function etapaDoAgendamento(
  config: FunnelConfig | null | undefined,
  etapas: FunnelStage[],
  stageAtual: string | null | undefined,
): FunnelStage | null {
  return etapaDe(config?.etapa_agendamento, etapas, stageAtual)
}

/**
 * Para onde o negócio volta quando o paciente não compareceu. null = não move
 * (o funil não configurou etapa de retorno, ou o negócio já está nela).
 */
export function etapaDoRetorno(
  config: FunnelConfig | null | undefined,
  etapas: FunnelStage[],
  stageAtual: string | null | undefined,
): FunnelStage | null {
  return etapaDe(config?.etapa_retorno, etapas, stageAtual)
}

function etapaDe(
  etapaId: string | undefined,
  etapas: FunnelStage[],
  stageAtual: string | null | undefined,
): FunnelStage | null {
  if (!etapaId) return null
  const etapa = etapas.find(s => s.id === etapaId)
  if (!etapa) return null
  if (etapa.resultado !== null) return null   // ganho/perdido não recebem agendamento
  if (etapa.id === stageAtual) return null     // já está onde precisa ir
  return etapa
}

// ---- Dia no fuso da unidade -------------------------------------------------

function partesComFuso(d: Date, fuso: string) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: fuso, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  })
  const p: Record<string, string> = {}
  for (const parte of fmt.formatToParts(d)) p[parte.type] = parte.value
  return {
    ano: Number(p.year), mes: Number(p.month), dia: Number(p.day),
    hora: Number(p.hour), minuto: Number(p.minute),
  }
}

/** Partes do instante no fuso da unidade; fuso inválido cai em Brasília. */
export function partesNaUnidade(d: Date, fuso: string | null | undefined) {
  try {
    return partesComFuso(d, fuso || FUSO_BR)
  } catch {
    return partesComFuso(d, FUSO_BR)
  }
}

/** Instante real (UTC) de uma hora de parede no fuso da unidade. */
export function instanteNoFuso(
  fuso: string, ano: number, mes: number, dia: number, hora: number, minuto: number,
): Date {
  const palpite = Date.UTC(ano, mes - 1, dia, hora, minuto)
  const p = partesNaUnidade(new Date(palpite), fuso)
  const deslocamento = Date.UTC(p.ano, p.mes - 1, p.dia, p.hora, p.minuto) - palpite
  return new Date(palpite - deslocamento)
}

/**
 * O dia que fica `dias` dias à frente, no fuso da unidade, em instantes UTC.
 * Serve para o lembrete antes do agendamento (a antecedência que o funil
 * configurou) e para a lista do dia.
 */
export function faixaDoDia(
  fuso: string | null | undefined, dias: number, agora = new Date(),
): { inicio: Date; fim: Date } {
  const p = partesNaUnidade(agora, fuso)
  const alvo = new Date(Date.UTC(p.ano, p.mes - 1, p.dia + dias))
  const ano = alvo.getUTCFullYear(), mes = alvo.getUTCMonth() + 1, dia = alvo.getUTCDate()
  return {
    inicio: instanteNoFuso(fuso || FUSO_BR, ano, mes, dia, 0, 0),
    fim: instanteNoFuso(fuso || FUSO_BR, ano, mes, dia + 1, 0, 0),
  }
}

/** Quantos dias antes do agendamento o lembrete sai (1 = D-1). */
export function antecedenciaDoFunil(config: FunnelConfig | null | undefined): number {
  const n = config?.antecedencia_dias
  if (typeof n !== 'number' || !Number.isFinite(n)) return 1
  return Math.min(Math.max(Math.round(n), 0), 30)
}

/**
 * O mesmo agendamento, `dias` dias à frente, mantendo a hora. Serve para
 * "retornar hoje" e "confirmar amanhã" na lista do dia.
 */
export function instanteNoDia(
  fuso: string | null | undefined, iso: string, dias: number,
): string {
  const p = partesNaUnidade(new Date(iso), fuso)
  const base = new Date(Date.UTC(p.ano, p.mes - 1, p.dia + dias))
  const ano = base.getUTCFullYear(), mes = base.getUTCMonth() + 1, dia = base.getUTCDate()
  return instanteNoFuso(fuso || FUSO_BR, ano, mes, dia, p.hora, p.minuto).toISOString()
}
