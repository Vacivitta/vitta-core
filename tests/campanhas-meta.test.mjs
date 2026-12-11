import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

import { hashEmail, hashTelefone, montarEventoMeta, montarFbc } from '../src/lib/meta/payload.ts'
import { cifrarToken, decifrarToken } from '../src/lib/meta/token.ts'
import { agregarCampanhas, inicioDoPeriodo } from '../src/lib/campanhas/dashboard.ts'

const sha = v => createHash('sha256').update(v).digest('hex')

test('meta: e-mail e telefone só com hash, normalizados como a Meta pede', () => {
  assert.strictEqual(hashEmail('  Maria@Exemplo.COM '), sha('maria@exemplo.com'))
  assert.strictEqual(hashEmail('sem-arroba'), null)
  assert.strictEqual(hashTelefone('(11) 98765-4321'), sha('5511987654321'))
  assert.strictEqual(hashTelefone('+55 11 98765-4321'), sha('5511987654321'))
  assert.strictEqual(hashTelefone('123'), null)
})

test('meta: o clique vira fbc', () => {
  assert.strictEqual(montarFbc('AbC123', new Date(1700000000000)), 'fb.1.1700000000000.AbC123')
  assert.strictEqual(montarFbc('', new Date()), null)
})

test('meta: o evento não leva nada em claro e usa system_generated', () => {
  const quando = new Date('2026-12-11T12:00:00Z')
  const evento = montarEventoMeta({
    tipo: 'orcamento_aceito', leadId: 'lead-1', email: 'a@b.com', telefone: '11987654321',
    fbclid: 'XYZ', cliqueEm: new Date('2026-12-10T12:00:00Z'), valor: 350.5, quando,
  })
  assert.strictEqual(evento.event_name, 'Purchase')
  assert.strictEqual(evento.action_source, 'system_generated')
  assert.strictEqual(evento.event_time, Math.floor(quando.getTime() / 1000))
  assert.deepStrictEqual(evento.custom_data, { value: 350.5, currency: 'BRL' })
  assert.deepStrictEqual(evento.user_data.external_id, [sha('lead-1')])
  assert.strictEqual(evento.user_data.fbc, `fb.1.${Date.parse('2026-12-10T12:00:00Z')}.XYZ`)
  const texto = JSON.stringify(evento)
  for (const claro of ['a@b.com', '11987654321', 'lead-1']) assert.ok(!texto.includes(claro), claro)
  assert.ok(!('fbclid' in evento.user_data) && !('click_id' in evento.user_data))
})

test('meta: o token gravado é cifrado e volta igual; texto puro antigo ainda lê', () => {
  process.env.META_TOKEN_CHAVE = 'a'.repeat(64)
  const gravado = cifrarToken('EAAtokenSecreto123456')
  assert.ok(gravado.startsWith('v1:'))
  assert.ok(!gravado.includes('EAAtokenSecreto'))
  assert.strictEqual(decifrarToken(gravado), 'EAAtokenSecreto123456')
  assert.strictEqual(decifrarToken('EAAantigoEmTextoPuro'), 'EAAantigoEmTextoPuro')

  process.env.META_TOKEN_CHAVE = 'b'.repeat(64)
  assert.strictEqual(decifrarToken(gravado), null, 'chave errada não decifra')
  delete process.env.META_TOKEN_CHAVE
  assert.throws(() => cifrarToken('x'))
})

test('painel: leads e orçamentos contam por campanha; receita só para gestor', () => {
  const campanhas = [{ id: 'c1', nome: 'Gripe', plataforma: 'meta', ativa: true }, { id: 'c2', nome: 'HPV', plataforma: 'google', ativa: true }]
  const leads = [
    { id: 'l1', campanha_id: 'c1', status: 'ganho', valor_negociado: null, valor_proposta: null },
    { id: 'l2', campanha_id: 'c1', status: 'perdido', valor_negociado: 500, valor_proposta: null },
    { id: 'l3', campanha_id: 'c2', status: 'ganho', valor_negociado: 120, valor_proposta: 90 },
  ]
  const orcamentos = [
    { lead_id: 'l1', status: 'aceito', total_calculado: 200, enviado_em: '2026-12-01' },
    { lead_id: 'l2', status: 'recusado', total_calculado: 90, enviado_em: '2026-12-01' },
    { lead_id: 'l3', status: 'rascunho', total_calculado: 50, enviado_em: null },
    { lead_id: 'fora', status: 'aceito', total_calculado: 999, enviado_em: '2026-12-01' },
  ]
  const gestor = agregarCampanhas(campanhas, leads, orcamentos, { verReceita: true })
  assert.deepStrictEqual(gestor.find(c => c.campanha_id === 'c1'),
    { campanha_id: 'c1', nome: 'Gripe', plataforma: 'meta', ativa: true, leads: 2, enviados: 2, aceitos: 1, recusados: 1, ganhos: 1, receita: 200 })
  const c2 = gestor.find(c => c.campanha_id === 'c2')
  assert.strictEqual(c2.enviados, 0)
  assert.strictEqual(c2.receita, 120, 'o valor negociado vale mais que o orçamento (regra única do valor)')

  const atendente = agregarCampanhas(campanhas, leads, orcamentos, { verReceita: false })
  assert.ok(atendente.every(c => c.receita === null))
})

test('painel: período', () => {
  const agora = new Date('2026-12-11T00:00:00Z')
  assert.strictEqual(inicioDoPeriodo('all', agora), null)
  assert.strictEqual(inicioDoPeriodo('7d', agora), '2026-12-04T00:00:00.000Z')
  assert.strictEqual(inicioDoPeriodo('lixo', agora), '2026-11-11T00:00:00.000Z')
})
