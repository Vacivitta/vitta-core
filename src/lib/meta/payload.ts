import { createHash } from 'node:crypto'

// ---------------------------------------------------------------------------
// O evento da Meta Conversions API, no formato que ela aceita.
//
// - Dados do paciente só com hash SHA-256 (e-mail, telefone, id do lead):
//   nada em claro sai do VittaDesk. Normalização da Meta: e-mail em
//   minúsculas sem espaços; telefone só com dígitos, com o código do país.
// - O clique vem como `fbc` (fb.1.<ms do clique>.<fbclid>), não como fbclid.
// - action_source 'system_generated': o evento nasce no CRM (orçamento
//   aceito), não no navegador do paciente — por isso não há
//   client_user_agent nem IP.
// - event_id é o id da linha da fila: a Meta deduplica o reenvio.
// - Orçamento recusado não vira evento: não há evento padrão para isso, e
//   mandar como AddToCart ensinava o algoritmo errado.
// ---------------------------------------------------------------------------

export type TipoEventoMeta = 'lead' | 'orcamento_enviado' | 'orcamento_aceito'

export const NOME_EVENTO_META: Record<TipoEventoMeta, string> = {
  lead: 'Lead',
  orcamento_enviado: 'InitiateCheckout',
  orcamento_aceito: 'Purchase',
}

/** A Meta recusa evento com mais de 7 dias. */
export const IDADE_MAXIMA_MS = 7 * 24 * 60 * 60 * 1000

export function sha256(valor: string): string {
  return createHash('sha256').update(valor).digest('hex')
}

export function hashEmail(email: string | null | undefined): string | null {
  const limpo = (email ?? '').trim().toLowerCase()
  return limpo.includes('@') ? sha256(limpo) : null
}

/** Telefone só com dígitos e com o país; número brasileiro sem DDI ganha 55. */
export function hashTelefone(telefone: string | null | undefined): string | null {
  let digitos = (telefone ?? '').replace(/\D/g, '')
  if (digitos.length === 10 || digitos.length === 11) digitos = '55' + digitos
  return digitos.length >= 12 ? sha256(digitos) : null
}

/** O fbc a partir do fbclid do link e da hora do clique. */
export function montarFbc(fbclid: string | null | undefined, cliqueEm: Date): string | null {
  const id = (fbclid ?? '').trim()
  return id ? `fb.1.${cliqueEm.getTime()}.${id}` : null
}

export interface DadosDoEvento {
  tipo: TipoEventoMeta
  leadId: string
  email?: string | null
  telefone?: string | null
  fbclid?: string | null
  cliqueEm?: Date | null
  valor?: number | null
  /** Quando aconteceu (não quando a fila envia) */
  quando: Date
}

/** O evento pronto para a fila (só hashes; nada em claro). */
export function montarEventoMeta(d: DadosDoEvento): Record<string, unknown> {
  const userData: Record<string, unknown> = { external_id: [sha256(d.leadId)] }
  const em = hashEmail(d.email)
  const ph = hashTelefone(d.telefone)
  const fbc = montarFbc(d.fbclid, d.cliqueEm ?? d.quando)
  if (em) userData.em = [em]
  if (ph) userData.ph = [ph]
  if (fbc) userData.fbc = fbc

  const evento: Record<string, unknown> = {
    event_name: NOME_EVENTO_META[d.tipo],
    event_time: Math.floor(d.quando.getTime() / 1000),
    action_source: 'system_generated',
    user_data: userData,
  }
  if (d.tipo === 'orcamento_aceito' || (d.valor != null && d.valor > 0)) {
    evento.custom_data = { value: Number(d.valor ?? 0), currency: 'BRL' }
  }
  return evento
}
