import { test } from 'node:test'
import assert from 'node:assert/strict'

import { adquirirLock, liberarLock, limparLocksExpirados } from '../../src/lib/automacoes-v2/lock.ts'
import { criarSupabaseFalso } from './fake-supabase.mjs'

const LEAD = 'lead-1'
const FLUXO = 'fluxo-1'

test('lock: adquire quando não existe', async () => {
  const supabase = criarSupabaseFalso()
  const trava = await adquirirLock(supabase, LEAD, FLUXO)

  assert.strictEqual(trava.adquiriu, true)
  assert.ok(trava.expira_em, 'a trava tem validade')
  assert.strictEqual(supabase._dados.automacao_locks.size, 1)
})

test('lock: não adquire quando já existe e não expirou', async () => {
  const supabase = criarSupabaseFalso()
  await adquirirLock(supabase, LEAD, FLUXO)

  const segunda = await adquirirLock(supabase, LEAD, FLUXO)

  assert.strictEqual(segunda.adquiriu, false)
})

test('lock: adquire quando a trava anterior venceu', async () => {
  const supabase = criarSupabaseFalso()
  supabase._dados.automacao_locks.set(`${LEAD}|${FLUXO}`, {
    lead_id: LEAD,
    fluxo_id: FLUXO,
    expira_em: new Date(Date.now() - 1000).toISOString(),
  })

  const trava = await adquirirLock(supabase, LEAD, FLUXO)

  assert.strictEqual(trava.adquiriu, true)
  assert.strictEqual(supabase._dados.automacao_locks.size, 1)
})

test('lock: duas chamadas ao mesmo tempo — só uma entra', async () => {
  const supabase = criarSupabaseFalso()

  const [primeira, segunda] = await Promise.all([
    adquirirLock(supabase, LEAD, FLUXO),
    adquirirLock(supabase, LEAD, FLUXO),
  ])

  assert.strictEqual(primeira.adquiriu, true)
  assert.strictEqual(segunda.adquiriu, false)
})

test('lock: trava de outro lead não atrapalha', async () => {
  const supabase = criarSupabaseFalso()
  await adquirirLock(supabase, 'lead-1', FLUXO)

  const outra = await adquirirLock(supabase, 'lead-2', FLUXO)

  assert.strictEqual(outra.adquiriu, true)
})

test('lock: liberar só solta a trava que é nossa', async () => {
  const supabase = criarSupabaseFalso()
  const nossa = await adquirirLock(supabase, LEAD, FLUXO)

  // Outra pessoa renova a trava (a nossa venceu)
  await liberarLock(supabase, LEAD, FLUXO, '2999-01-01T00:00:00.000Z')
  assert.strictEqual(supabase._dados.automacao_locks.size, 1, 'a trava renewed por outro continua')

  await liberarLock(supabase, LEAD, FLUXO, nossa.expira_em)
  assert.strictEqual(supabase._dados.automacao_locks.size, 0)
})

test('lock: limpar tira só as vencidas', async () => {
  const supabase = criarSupabaseFalso()
  await adquirirLock(supabase, 'lead-1', FLUXO)
  supabase._dados.automacao_locks.set('lead-2|fluxo-1', {
    lead_id: 'lead-2',
    fluxo_id: FLUXO,
    expira_em: new Date(Date.now() - 1000).toISOString(),
  })

  const removidas = await limparLocksExpirados(supabase)

  assert.strictEqual(removidas, 1)
  assert.strictEqual(supabase._dados.automacao_locks.size, 1)
  assert.ok(supabase._dados.automacao_locks.has('lead-1|fluxo-1'))
})
