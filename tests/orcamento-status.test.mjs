import { test } from 'node:test'
import assert from 'node:assert/strict'

import { ehPedidoDeStatus, transicaoDoStatus, vencido } from '../src/lib/orcamento/status.ts'

const base = { hoje: '2026-12-11', agora: '2026-12-11T15:00:00.000Z', validadeAte: '2026-12-20' }

test('orçamento: a equipe só pede os status dela (e criado)', () => {
  for (const s of ['criado', 'enviado', 'em_negociacao', 'aceito', 'recusado']) assert.ok(ehPedidoDeStatus(s), s)
  for (const s of ['visualizado', 'expirado', 'rascunho', 'em_analise', '', null]) assert.ok(!ehPedidoDeStatus(s), String(s))
})

test('orçamento: recusar exige motivo', () => {
  const r = transicaoDoStatus('enviado', 'recusado', { ...base, motivo: '  ' })
  assert.deepStrictEqual(r, { ok: false, http: 400, erro: 'Informe o motivo da recusa.' })
  const ok = transicaoDoStatus('enviado', 'recusado', { ...base, motivo: ' achou caro ' })
  assert.ok(ok.ok && ok.mudar)
  assert.strictEqual(ok.campos.motivo_recusa, 'achou caro')
})

test('orçamento: aceito e recusado podem ser desfeitos, limpando o que era deles', () => {
  const deAceito = transicaoDoStatus('aceito', 'em_negociacao', base)
  assert.ok(deAceito.ok && deAceito.mudar)
  assert.deepStrictEqual(deAceito.campos, { status: 'em_negociacao', aceito_em: null })

  const deRecusado = transicaoDoStatus('recusado', 'aceito', base)
  assert.ok(deRecusado.ok && deRecusado.mudar)
  assert.deepStrictEqual(deRecusado.campos, { status: 'aceito', aceito_em: base.agora, motivo_recusa: null })
})

test('orçamento: vencido não volta a enviado nem a negociação sem estender', () => {
  for (const pedido of ['enviado', 'em_negociacao']) {
    const porStatus = transicaoDoStatus('expirado', pedido, base)
    assert.strictEqual(porStatus.ok, false)
    assert.strictEqual(porStatus.http, 409)
    const porData = transicaoDoStatus('visualizado', pedido, { ...base, validadeAte: '2026-12-10' })
    assert.strictEqual(porData.ok, false)
  }
  // O paciente aceitou depois de vencer: a equipe registra
  assert.ok(transicaoDoStatus('expirado', 'aceito', base).ok)
})

test('orçamento: o mesmo status de novo não muda nada; criado só avisa', () => {
  assert.deepStrictEqual(transicaoDoStatus('enviado', 'enviado', base), { ok: true, mudar: false })
  assert.deepStrictEqual(transicaoDoStatus('rascunho', 'criado', base), { ok: true, mudar: false })
})

test('orçamento: vencido compara o dia', () => {
  assert.strictEqual(vencido('2026-12-10', '2026-12-11'), true)
  assert.strictEqual(vencido('2026-12-11', '2026-12-11'), false)
  assert.strictEqual(vencido(null, '2026-12-11'), false)
})
