import { test } from 'node:test'
import assert from 'node:assert/strict'

import { ipInterno, urlDeWebhookPermitida } from '../../src/lib/automacoes-v2/webhook-seguro.ts'

const publico = async () => [{ address: '93.184.216.34' }]
const interno = async () => [{ address: '10.0.0.5' }]

test('webhook: endereços internos são reconhecidos', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.0.10',
    '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1']) {
    assert.strictEqual(ipInterno(ip), true, ip)
  }
  for (const ip of ['93.184.216.34', '8.8.8.8', '172.32.0.1', '2606:4700::1111']) {
    assert.strictEqual(ipInterno(ip), false, ip)
  }
})

test('webhook: só https público na porta padrão passa', async () => {
  assert.strictEqual((await urlDeWebhookPermitida('https://exemplo.com.br/gancho', publico)).ok, true)

  for (const url of [
    'http://exemplo.com.br/gancho',
    'https://exemplo.com.br:8443/gancho',
    'https://user:senha@exemplo.com.br/',
    'https://localhost/',
    'https://supabase-db/',
    'https://servico.internal/',
    'https://127.0.0.1/',
    'https://[::1]/',
    'https://169.254.169.254/latest/meta-data',
    'ftp://exemplo.com.br/',
    'não é url',
  ]) {
    assert.strictEqual((await urlDeWebhookPermitida(url, publico)).ok, false, url)
  }
})

test('webhook: host que resolve para a rede interna é recusado', async () => {
  const r = await urlDeWebhookPermitida('https://parece-publico.com.br/', interno)
  assert.strictEqual(r.ok, false)
  const misto = async () => [{ address: '93.184.216.34' }, { address: '192.168.1.1' }]
  assert.strictEqual((await urlDeWebhookPermitida('https://misto.com.br/', misto)).ok, false)
})
