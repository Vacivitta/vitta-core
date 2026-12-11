import { test } from 'node:test'
import assert from 'node:assert/strict'
import { contatosPorCampanha, inicioDoPeriodo, periodoValido } from '../src/lib/campanhas/contatos.ts'

const campanhas = [
  { id: 'a', nome: 'Gripe', plataforma: 'meta', ativa: true },
  { id: 'b', nome: 'Bebê', plataforma: 'meta', ativa: true },
  { id: 'c', nome: 'Antiga', plataforma: 'google', ativa: false },
  { id: 'd', nome: 'Antiga com contato', plataforma: 'outro', ativa: false },
]
const contato = (id, campanha_id, created_at) => ({ id, nome: id, campanha_id, created_at })

test('conta por campanha, mais contatos primeiro, e o último é o mais recente', () => {
  const linhas = contatosPorCampanha(campanhas, [
    contato('1', 'b', '2026-12-01T10:00:00Z'),
    contato('2', 'b', '2026-12-03T10:00:00Z'),
    contato('3', 'a', '2026-12-02T10:00:00Z'),
    contato('4', 'd', '2026-12-02T09:00:00Z'),
  ])
  assert.deepEqual(linhas.map(l => [l.campanha.id, l.contatos.length]), [['b', 2], ['d', 1], ['a', 1]])
  assert.equal(linhas[0].ultimo, '2026-12-03T10:00:00Z')
  assert.deepEqual(linhas[0].contatos.map(c => c.id), ['2', '1'])
})

test('campanha inativa sem contato some; ativa sem contato aparece com zero', () => {
  const linhas = contatosPorCampanha(campanhas, [])
  assert.deepEqual(linhas.map(l => l.campanha.id), ['b', 'a'])
  assert.equal(linhas[0].ultimo, null)
})

test('contato de campanha de outra unidade (fora da lista) é ignorado', () => {
  assert.equal(contatosPorCampanha(campanhas, [contato('9', 'x', '2026-12-01T00:00:00Z')]).every(l => l.contatos.length === 0), true)
})

test('período: valor desconhecido vira 30 dias; início conta os dias para trás', () => {
  assert.equal(periodoValido('all'), '30d')
  assert.equal(periodoValido(undefined), '30d')
  assert.equal(periodoValido('7d'), '7d')
  assert.equal(inicioDoPeriodo('7d', new Date('2026-12-11T12:00:00Z')), '2026-12-04T12:00:00.000Z')
})
