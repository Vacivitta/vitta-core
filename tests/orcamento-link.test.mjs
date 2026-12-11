import { test } from 'node:test'
import assert from 'node:assert/strict'
import { linkDoOrcamento } from '../src/lib/orcamento/link.ts'

const q = { token_publico: '00000000-0000-4000-8000-000000000001', codigo: 'Xk3pQ9aZ2m' }

test('link curto no domínio do app, não no endereço da equipe', () => {
  assert.equal(linkDoOrcamento(q, 'https://vittadesk.com.br', 'https://vittadesk.app.vacivitta.com.br'), 'https://vittadesk.com.br/o/Xk3pQ9aZ2m')
  assert.equal(linkDoOrcamento(q, 'https://vittadesk.com.br/', ''), 'https://vittadesk.com.br/o/Xk3pQ9aZ2m')
})

test('sem domínio configurado, usa o endereço atual', () => {
  assert.equal(linkDoOrcamento(q, undefined, 'http://localhost:3000'), 'http://localhost:3000/o/Xk3pQ9aZ2m')
})

test('sem código, cai no link longo (que continua valendo)', () => {
  assert.equal(linkDoOrcamento({ token_publico: q.token_publico }, 'https://vittadesk.com.br', ''),
    'https://vittadesk.com.br/orcamento/ver/00000000-0000-4000-8000-000000000001')
  assert.equal(linkDoOrcamento({ token_publico: q.token_publico, codigo: null }, 'https://vittadesk.com.br', '').includes('/orcamento/ver/'), true)
})
