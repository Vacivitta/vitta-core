import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lerHora } from '../src/lib/hora.ts'

test('formas comuns de digitar a hora', () => {
  const casos = {
    '16': [16, 0], '9': [9, 0], '16:30': [16, 30], '09:05': [9, 5], '16h': [16, 0],
    '16h30': [16, 30], '9h5': [9, 5], '1630': [16, 30], '0930': [9, 30], '9.15': [9, 15],
    '9 30': [9, 30], ' 7:45 ': [7, 45], '0': [0, 0], '23:59': [23, 59],
  }
  for (const [texto, [hora, minuto]] of Object.entries(casos)) {
    assert.deepEqual(lerHora(texto), { hora, minuto }, texto)
  }
})

test('hora inválida não é aceita', () => {
  for (const texto of ['', 'abc', '24', '25:00', '16:60', '16:3', '12345', '-1', '16:30:00', 'h30']) {
    assert.equal(lerHora(texto), null, texto)
  }
})
