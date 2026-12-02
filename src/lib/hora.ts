/**
 * Lê uma hora digitada à mão no seletor de data/hora.
 * Aceita "16", "16:30", "16h", "16h30", "1630", "9.15" e "9 30".
 * Devolve null quando não for uma hora válida (0–23 h, 0–59 min).
 */
export function lerHora(texto: string): { hora: number; minuto: number } | null {
  const t = texto.trim().toLowerCase()
  const m = /^(\d{1,2})(?:\s*[:h.\s]\s*(\d{1,2})?)?$/.exec(t) ?? /^(\d{1,2})(\d{2})$/.exec(t)
  if (!m) return null
  const hora = Number(m[1])
  const minuto = m[2] === undefined ? 0 : Number(m[2])
  if (hora > 23 || minuto > 59) return null
  if (m[2] !== undefined && m[2].length === 1 && /[:.\s]/.test(t)) return null
  return { hora, minuto }
}

/** Atalhos de horário oferecidos no seletor. */
export const HORARIOS_RAPIDOS = ['08:00', '09:00', '10:00', '14:00', '16:00'] as const
