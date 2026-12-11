import type { QuoteStatus } from '../../types/database.ts'

// ---------------------------------------------------------------------------
// Quem muda o status do orçamento, e para onde.
//
// Decisão de 11/12/2026: o paciente não aceita, recusa nem marca dúvida na
// página. Ele responde no WhatsApp e a equipe muda o status à mão. Por isso:
//   - a equipe escolhe só enviado, em negociação, aceito e recusado;
//   - visualizado vem da página do paciente (/api/orcamento/visualizado);
//   - expirado vem do cron (check-expiring), e sai dele quando a equipe estende
//     a validade (/api/orcamento/validade);
//   - aceito e recusado podem ser desfeitos: a equipe marca por engano e,
//     sem desfazer, o orçamento ficava preso (a rota devolvia 409).
// ---------------------------------------------------------------------------

/** Os status que a equipe escolhe na tela. */
export const STATUS_DA_EQUIPE = ['enviado', 'em_negociacao', 'aceito', 'recusado'] as const satisfies readonly QuoteStatus[]
export type StatusDaEquipe = (typeof STATUS_DA_EQUIPE)[number]

/** 'criado' não muda o status: avisa as automações de que o orçamento nasceu. */
export type PedidoDeStatus = StatusDaEquipe | 'criado'

export type Transicao =
  | { ok: true; mudar: false }
  | { ok: true; mudar: true; campos: Record<string, unknown> }
  | { ok: false; http: 400 | 409; erro: string }

export function ehPedidoDeStatus(valor: unknown): valor is PedidoDeStatus {
  return valor === 'criado' || (STATUS_DA_EQUIPE as readonly unknown[]).includes(valor)
}

/** O orçamento passou da validade? `hoje` e `validadeAte` em AAAA-MM-DD. */
export function vencido(validadeAte: string | null | undefined, hoje: string): boolean {
  return !!validadeAte && validadeAte < hoje
}

/**
 * O que gravar quando a equipe pede um status.
 *
 * @param hoje - o dia de hoje (AAAA-MM-DD) no fuso de Brasília
 * @param agora - o instante, para as datas de enviado e aceito
 */
export function transicaoDoStatus(
  atual: QuoteStatus,
  pedido: PedidoDeStatus,
  opcoes: { motivo?: string | null; validadeAte?: string | null; hoje: string; agora: string },
): Transicao {
  if (pedido === 'criado') return { ok: true, mudar: false }

  if (pedido === 'recusado' && !opcoes.motivo?.trim()) {
    return { ok: false, http: 400, erro: 'Informe o motivo da recusa.' }
  }

  // Mandar de novo um orçamento vencido mandaria um link que já mostra
  // "expirado": primeiro estende a validade.
  if ((pedido === 'enviado' || pedido === 'em_negociacao')
      && (atual === 'expirado' || vencido(opcoes.validadeAte, opcoes.hoje))) {
    return { ok: false, http: 409, erro: 'O orçamento está vencido. Estenda a validade antes de continuar.' }
  }

  if (pedido === atual && pedido !== 'recusado') return { ok: true, mudar: false }

  const campos: Record<string, unknown> = { status: pedido }
  if (pedido === 'enviado') campos.enviado_em = opcoes.agora
  if (pedido === 'aceito') campos.aceito_em = opcoes.agora
  if (pedido === 'recusado') campos.motivo_recusa = opcoes.motivo!.trim()

  // Desfazer: o que valia só para o status anterior sai junto
  if (atual === 'aceito' && pedido !== 'aceito') campos.aceito_em = null
  if (atual === 'recusado' && pedido !== 'recusado') campos.motivo_recusa = null

  return { ok: true, mudar: true, campos }
}
