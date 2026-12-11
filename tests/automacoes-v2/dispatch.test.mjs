/**
 * Testes de integração do despacho V2.0.
 *
 * Verifica por inspeção estática que:
 * 1. despacho.ts exporta despacharEvento com a assinatura correta
 * 2. a rota /api/orcamento/visualizado (chamada pelo script da página)
 *    despacha orcamento_visualizado; o GET da página não marca nada
 * 3. feature-flags.ts expõe isFlagAtiva
 * 4. respond route.ts despacha orcamento_<status>
 *
 * Para teste de execução real do engine, use os testes do engine.ts que rodam
 * com o fake supabase.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..', '..')

function readSource(...segments) {
  return fs.readFileSync(path.join(ROOT, ...segments), 'utf-8')
}

// ─── 1. despacharEvento tem a assinatura correta ────────────────────────────

test('despacho: despacharEvento exportado com assinatura correta', () => {
  const content = readSource('src', 'lib', 'automacoes-v2', 'despacho.ts')

  assert.ok(content.includes('export async function despacharEvento'), 'exportado')
  assert.ok(content.includes('supabase: SupabaseClient'), 'aceita SupabaseClient')
  assert.ok(content.includes('evento: EventoAutomacao'), 'aceita EventoAutomacao')
  assert.ok(content.includes('_verificarFlag'), 'aceita override de isFlagAtiva')
  assert.ok(content.includes('typeof isFlagAtiva'), 'tipado como isFlagAtiva')
  assert.ok(content.includes('motor_ativo: boolean'), 'retorna motor_ativo')
  assert.ok(content.includes('fluxos: {'), 'retorna lista de fluxos')
})

// ─── 2. visualizado vem do script da página, não do GET ─────────────────────

test('despacho: o GET da página não marca visualizado (a prévia do WhatsApp também faz GET)', () => {
  const pagina = readSource('src', 'app', 'orcamento', 'ver', '[token]', 'route.ts')
  assert.ok(!pagina.includes('despacharEvento'), 'o GET não despacha')
  assert.ok(!pagina.includes("status: 'visualizado'"), 'o GET não grava visualizado')
  assert.ok(readSource('public', 'orcamento-online', 'orcamento.js').includes('/api/orcamento/visualizado'), 'o script avisa')
})

test('despacho: /api/orcamento/visualizado chama despacharEvento para orcamento_visualizado', () => {
  const content = readSource('src', 'app', 'api', 'orcamento', 'visualizado', 'route.ts')

  assert.ok(content.includes('despacharEvento'), 'importa/chama despacharEvento')
  assert.ok(content.includes('orcamento_visualizado'), 'gatilho orcamento_visualizado presente')
  assert.ok(content.includes('dados_extras'), 'passa dados_extras')
})

// ─── 3. feature-flags expõe isFlagAtiva ─────────────────────────────────────

test('despacho: feature-flags expoe isFlagAtiva com flag correta', () => {
  const content = readSource('src', 'lib', 'feature-flags.ts')

  assert.ok(content.includes('export async function isFlagAtiva'), 'exporta isFlagAtiva')
  assert.ok(content.includes('AUTOMACAO_V2_ATIVA'), 'conhece a flag AUTOMACAO_V2_ATIVA')
  assert.ok(content.includes("from('unit_features')"), 'consulta unit_features')
})

// ─── 4. respond route.ts despacha orcamento_<status> ────────────────────────

test('despacho: respond route.ts despacha orcamento_<status>', () => {
  const content = readSource('src', 'app', 'api', 'orcamento', 'respond', 'route.ts')

  assert.ok(content.includes('despacharEvento'), 'chama despacharEvento')
  assert.ok(content.includes('orcamento_${status}'), 'despacha orcamento_<status>')
})

// ─── 5. tipos.ts define TriggerAutomacao com orcamento_visualizado ──────────

test('despacho: TriggerAutomacao inclui orcamento_visualizado', () => {
  const content = readSource('src', 'lib', 'automacoes-v2', 'tipos.ts')

  assert.ok(
    content.includes('orcamento_visualizado'),
    'TriggerAutomacao inclui orcamento_visualizado'
  )
})
