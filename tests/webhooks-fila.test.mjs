import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { criarSupabaseFalso } from './automacoes-v2/fake-supabase.mjs'

process.env.WEBHOOK_SAIDA_CHAVE = 'a'.repeat(64)
const { enfileirarWebhooks, processarEntregas, cifraDoWebhook } = await import('../src/lib/webhooks/fila.ts')

// URL com IP público literal: passa pela checagem de rede interna sem DNS
const URL_OK = 'https://93.184.216.34/gancho'
const T0 = new Date('2026-12-11T12:00:00Z')

function banco({ eventos = ['lead_ganho'], ativo = true, url = URL_OK, falhas = 0 } = {}) {
  return criarSupabaseFalso({
    webhooks_saida: [{
      id: 'w1', unit_id: 'u1', nome: 'ERP', url, eventos, ativo, falhas_seguidas: falhas,
      segredo: cifraDoWebhook.cifrar('whsec_teste'), ultimo_envio_em: null,
    }],
    webhook_entregas: [],
    notifications: [],
  })
}

function servidor(respostas) {
  const chamadas = []
  const enviar = async (url, init) => {
    chamadas.push({ url, init })
    const r = respostas.shift() ?? 200
    if (r instanceof Error) throw r
    return { status: r }
  }
  return { enviar, chamadas }
}

test('enfileirar: só webhooks ativos da unidade que assinam o evento', async () => {
  const db = banco({ eventos: ['lead_ganho', 'lead_perdido'] })
  db._dados.webhooks_saida.push(
    { id: 'w2', unit_id: 'u1', eventos: ['lead_criado'], ativo: true },
    { id: 'w3', unit_id: 'u2', eventos: ['lead_ganho'], ativo: true },
    { id: 'w4', unit_id: 'u1', eventos: ['lead_ganho'], ativo: false },
  )
  const n = await enfileirarWebhooks(db, { gatilho: 'lead_ganho', unit_id: 'u1', lead_id: 'l1', dados_extras: { titulo: 'x' } }, T0)
  assert.equal(n, 1)
  const [e] = db._dados.webhook_entregas
  assert.equal(e.webhook_id, 'w1')
  assert.deepEqual(e.payload.dados, {})
  assert.equal(e.payload.lead_id, 'l1')

  assert.equal(await enfileirarWebhooks(db, { gatilho: 'webhook', unit_id: 'u1', lead_id: 'l1' }, T0), 0)
  assert.equal(await enfileirarWebhooks(db, { gatilho: 'data_chegou', unit_id: 'u1', lead_id: 'l1' }, T0), 0)
})

test('entrega: POST assinado, marca entregue e zera as falhas', async () => {
  const db = banco({ falhas: 3 })
  await enfileirarWebhooks(db, { gatilho: 'lead_ganho', unit_id: 'u1', lead_id: 'l1' }, T0)
  db._dados.webhook_entregas[0].status = 'pendente'
  db._dados.webhook_entregas[0].tentativas = 0
  db._dados.webhook_entregas[0].proxima_tentativa = T0.toISOString()
  const { enviar, chamadas } = servidor([200])

  const r = await processarEntregas(db, T0, enviar)
  assert.deepEqual(r, { entregues: 1, reagendadas: 0, falharam: 0 })
  assert.equal(chamadas.length, 1)
  const { url, init } = chamadas[0]
  assert.equal(url, URL_OK)
  assert.equal(init.redirect, 'manual')
  const ts = init.headers['X-VittaDesk-Timestamp']
  const esperado = 'sha256=' + createHmac('sha256', 'whsec_teste').update(`${ts}.${init.body}`).digest('hex')
  assert.equal(init.headers['X-VittaDesk-Assinatura'], esperado)
  assert.equal(db._dados.webhook_entregas[0].status, 'entregue')
  assert.equal(db._dados.webhooks_saida[0].falhas_seguidas, 0)
})

function pendente(db) {
  db._dados.webhook_entregas.push({
    id: 'e1', webhook_id: 'w1', unit_id: 'u1', evento: 'lead_ganho',
    payload: { evento: 'lead_ganho', lead_id: 'l1' }, status: 'pendente', tentativas: 0,
    proxima_tentativa: T0.toISOString(), criado_em: T0.toISOString(),
  })
  return db._dados.webhook_entregas.at(-1)
}

test('retry: falha → 1 min → 5 min → 30 min → desiste e avisa a unidade', async () => {
  const db = banco()
  const e = pendente(db)
  const { enviar } = servidor([500, new Error('ECONNRESET'), 503, 500])
  let agora = T0
  const esperas = []
  for (let i = 0; i < 3; i++) {
    const r = await processarEntregas(db, agora, enviar)
    assert.equal(r.reagendadas, 1)
    assert.equal(e.status, 'pendente')
    const proxima = new Date(e.proxima_tentativa)
    esperas.push((proxima.getTime() - agora.getTime()) / 60_000)
    agora = proxima
  }
  assert.deepEqual(esperas, [1, 5, 30])

  const r = await processarEntregas(db, agora, enviar)
  assert.equal(r.falharam, 1)
  assert.equal(e.status, 'falhou')
  assert.equal(e.tentativas, 4)
  assert.equal(db._dados.webhooks_saida[0].falhas_seguidas, 1)
  assert.equal(db._dados.notifications.length, 1)
  assert.equal(db._dados.notifications[0].user_id, null)
  assert.equal(db._dados.notifications[0].unit_id, 'u1')
})

test('retry: falha e depois sucesso', async () => {
  const db = banco()
  const e = pendente(db)
  const { enviar } = servidor([502, 200])
  await processarEntregas(db, T0, enviar)
  const r = await processarEntregas(db, new Date(e.proxima_tentativa), enviar)
  assert.equal(r.entregues, 1)
  assert.equal(e.status, 'entregue')
  assert.equal(e.tentativas, 2)
})

test('ainda não venceu: não envia', async () => {
  const db = banco()
  const e = pendente(db)
  e.proxima_tentativa = new Date(T0.getTime() + 60_000).toISOString()
  const { enviar, chamadas } = servidor([200])
  await processarEntregas(db, T0, enviar)
  assert.equal(chamadas.length, 0)
})

test('url passou a apontar para a rede interna: desiste sem enviar', async () => {
  const db = banco({ url: 'https://10.0.0.5/x' })
  const e = pendente(db)
  const { enviar, chamadas } = servidor([200])
  const r = await processarEntregas(db, T0, enviar)
  assert.equal(chamadas.length, 0)
  assert.equal(r.falharam, 1)
  assert.equal(e.status, 'falhou')
  assert.match(e.erro, /rede interna/)
})

test('webhook desligado depois de enfileirar: desiste sem enviar', async () => {
  const db = banco({ ativo: false })
  const e = pendente(db)
  const { enviar, chamadas } = servidor([200])
  await processarEntregas(db, T0, enviar)
  assert.equal(chamadas.length, 0)
  assert.equal(e.status, 'falhou')
})

test('20 falhas seguidas: o webhook é desligado', async () => {
  const db = banco({ falhas: 19 })
  const e = pendente(db)
  e.tentativas = 3
  const { enviar } = servidor([500])
  await processarEntregas(db, T0, enviar)
  assert.equal(e.status, 'falhou')
  assert.equal(db._dados.webhooks_saida[0].ativo, false)
  assert.match(db._dados.notifications[0].title, /desligado/)
})

test('reserva: entrega já reservada por outra execução não é enviada de novo', async () => {
  const db = banco()
  const e = pendente(db)
  const { enviar, chamadas } = servidor([200, 200])
  // Outra execução leu a mesma entrega e reservou antes
  const original = db.from.bind(db)
  let primeira = true
  db.from = (nome) => {
    const b = original(nome)
    if (nome === 'webhook_entregas' && primeira) {
      primeira = false
      const then = b.then.bind(b)
      b.then = (res, rej) => then((r) => {
        // a outra execução grava no banco; a linha que esta leu fica como estava
        const lista = db._dados.webhook_entregas
        lista[lista.indexOf(e)] = { ...e, status: 'enviando', tentativas: 1, proxima_tentativa: new Date(T0.getTime() + 300_000).toISOString() }
        return res({ ...r, data: r.data.map(l => ({ ...l })) })
      }, rej)
    }
    return b
  }
  await processarEntregas(db, T0, enviar)
  assert.equal(chamadas.length, 0)
})
