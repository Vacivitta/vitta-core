import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { gerarToken, hashDoToken, tokenDoCabecalho, jwtDoUsuario, criarLimitador } from '../src/lib/api/token.ts'
import {
  EVENTOS_WEBHOOK, ehEventoWebhook, corpoDoEvento, assinar, proximaTentativa, TENTATIVAS_MAXIMAS,
} from '../src/lib/webhooks/eventos.ts'

// ── Token de API ────────────────────────────────────────────────────────────

test('token: formato vd_, prefixo e hash batem; dois tokens nunca se repetem', () => {
  const a = gerarToken()
  const b = gerarToken()
  assert.match(a.token, /^vd_[A-Za-z0-9_-]{43}$/)
  assert.equal(a.prefixo, a.token.slice(0, 10))
  assert.equal(a.hash, hashDoToken(a.token))
  assert.match(a.hash, /^[0-9a-f]{64}$/)
  assert.notEqual(a.token, b.token)
})

test('token: só aceita Bearer com o formato do token', () => {
  const { token } = gerarToken()
  assert.equal(tokenDoCabecalho(`Bearer ${token}`), token)
  assert.equal(tokenDoCabecalho(`bearer ${token}`), token)
  assert.equal(tokenDoCabecalho(token), null)
  assert.equal(tokenDoCabecalho('Bearer eyJhbGciOiJIUzI1NiJ9.e30.x'), null)
  assert.equal(tokenDoCabecalho(`Bearer ${token}x`), null)
  assert.equal(tokenDoCabecalho(null), null)
})

test('jwt do usuário: HS256 assinado, papel authenticated, vale 5 minutos', () => {
  const agora = new Date('2026-12-11T12:00:00Z')
  const jwt = jwtDoUsuario('u-1', 'segredo', agora)
  const [cab, corpo, ass] = jwt.split('.')
  assert.deepEqual(JSON.parse(Buffer.from(cab, 'base64url').toString()), { alg: 'HS256', typ: 'JWT' })
  const c = JSON.parse(Buffer.from(corpo, 'base64url').toString())
  assert.equal(c.sub, 'u-1')
  assert.equal(c.role, 'authenticated')
  assert.equal(c.exp - c.iat, 300)
  assert.equal(ass, createHmac('sha256', 'segredo').update(`${cab}.${corpo}`).digest('base64url'))
})

test('limitador: N por minuto por chave, e a janela recomeça', () => {
  const limitar = criarLimitador(2)
  assert.equal(limitar('t', 0), true)
  assert.equal(limitar('t', 1000), true)
  assert.equal(limitar('t', 2000), false)
  assert.equal(limitar('outro', 2000), true)
  assert.equal(limitar('t', 61_000), true)
})

// ── Webhooks de saída ───────────────────────────────────────────────────────

test('eventos: os de tempo e o próprio webhook não saem', () => {
  assert.ok(ehEventoWebhook('lead_ganho'))
  assert.ok(ehEventoWebhook('mensagem_recebida'))
  for (const e of ['webhook', 'data_chegou', 'data_dia_anterior', 'lead_verificado', 'qualquer']) {
    assert.equal(ehEventoWebhook(e), false, e)
  }
  assert.equal(new Set(EVENTOS_WEBHOOK).size, EVENTOS_WEBHOOK.length)
})

test('corpo: leva ids e status, nunca texto digitado (título de tarefa, motivo, mensagem)', () => {
  const corpo = corpoDoEvento({
    gatilho: 'tarefa_criada', unit_id: 'u', lead_id: 'l', conversation_id: '',
    dados_extras: {
      task_id: 't1', titulo: 'Ligar para Maria (diabetes)', arquivado_motivo: 'paciente faleceu',
      quote_numero: 12, content: 'oi', objeto: { a: 1 },
    },
  }, new Date('2026-12-11T12:00:00Z'))
  assert.deepEqual(corpo, {
    evento: 'tarefa_criada', ocorrido_em: '2026-12-11T12:00:00.000Z', unidade_id: 'u',
    lead_id: 'l', conversa_id: null, dados: { task_id: 't1', quote_numero: 12 },
  })
})

test('assinatura: HMAC-SHA256 de "<timestamp>.<corpo>"', () => {
  const esperado = 'sha256=' + createHmac('sha256', 'whsec_x').update('1700000000.{"a":1}').digest('hex')
  assert.equal(assinar('whsec_x', 1700000000, '{"a":1}'), esperado)
  assert.notEqual(assinar('whsec_x', 1700000001, '{"a":1}'), esperado)
})

test('backoff: 1, 5 e 30 minutos; depois desiste', () => {
  const t0 = new Date('2026-12-11T12:00:00Z')
  const min = (n) => proximaTentativa(n, t0) && (proximaTentativa(n, t0).getTime() - t0.getTime()) / 60_000
  assert.equal(min(1), 1)
  assert.equal(min(2), 5)
  assert.equal(min(3), 30)
  assert.equal(proximaTentativa(4, t0), null)
  assert.equal(TENTATIVAS_MAXIMAS, 4)
})
