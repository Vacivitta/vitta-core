import { test } from 'node:test'
import assert from 'node:assert/strict'
import { somaOrcamentosAtivos, valorDoNegocio } from '../src/lib/valor-negocio.ts'

test('valor do negócio: negociado, senão proposta, senão orçamentos ativos', () => {
  assert.strictEqual(valorDoNegocio(250, 400, 900), 250)
  assert.strictEqual(valorDoNegocio('0', 400, 900), 0, 'negociado zero é um valor confirmado')
  assert.strictEqual(valorDoNegocio(null, '180.5', 900), 180.5)
  assert.strictEqual(valorDoNegocio(null, null, 150), 150)
  assert.strictEqual(valorDoNegocio(null, null, 0), null)
  assert.strictEqual(valorDoNegocio(undefined, '', null), null)
})

test('valor do negócio: só os orçamentos ativos somam (os mesmos da view leads_kanban)', () => {
  const soma = somaOrcamentosAtivos(['enviado', 'visualizado', 'em_negociacao', 'aceito', 'recusado', 'expirado', 'rascunho']
    .map(status => ({ status, total_calculado: '10' })))
  assert.strictEqual(soma, 40)
})
