import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inputBRParaISO, isoParaInputBR } from '../src/lib/datas-br.ts'

test('16h escolhida no picker grava 19h UTC, não 16h UTC', () => {
  assert.equal(inputBRParaISO('2026-11-30T16:00'), '2026-11-30T19:00:00.000Z')
})

test('a hora gravada volta para o picker como foi escolhida', () => {
  for (const v of ['2026-11-30T16:00', '2026-12-31T23:30', '2027-01-01T00:05']) {
    assert.equal(isoParaInputBR(inputBRParaISO(v)), v)
  }
})

test('virada de dia em UTC não muda o dia em Brasília', () => {
  assert.equal(inputBRParaISO('2026-12-02T22:00'), '2026-12-03T01:00:00.000Z')
  assert.equal(isoParaInputBR('2026-12-03T01:00:00.000Z'), '2026-12-02T22:00')
})
