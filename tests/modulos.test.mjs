import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { MODULOS, modulosLigados, rotaNoMenu } from '../src/lib/modulos.ts'

// O CHECK de unidade_modulos.modulo é redefinido por migrações (146 cria, 156
// aperta): vale o último que define a lista.
function ultimaListaDeModulos() {
  const pasta = new URL('../supabase/migrations/', import.meta.url)
  const arquivos = readdirSync(pasta).filter(f => f.endsWith('.sql')).sort()
  let lista = null
  for (const arquivo of arquivos) {
    const sql = readFileSync(new URL(`../supabase/migrations/${arquivo}`, import.meta.url), 'utf8')
    const achado = sql.match(/modulo IN \(([^)]+)\)\)[,;]/)
    if (achado) lista = achado[1].match(/'([a-z]+)'/g).map(s => s.slice(1, -1)).sort()
  }
  return lista
}

test('sem exceção vale o padrão; a exceção gravada vence', () => {
  assert.deepEqual([...modulosLigados([])].sort(), ['campanhas', 'catalogo', 'orcamentos'])
  const ligados = modulosLigados([{ modulo: 'qrcode', ativo: true }, { modulo: 'catalogo', ativo: false }])
  assert.equal(ligados.has('qrcode'), true)
  assert.equal(ligados.has('catalogo'), false)
  assert.equal(ligados.has('orcamentos'), true)
})

test('o padrão do app é o mesmo da modulo_ativo() da migração 146', () => {
  const sql = readFileSync(new URL('../supabase/migrations/146_modulos.sql', import.meta.url), 'utf8')
  const doSql = sql.match(/p_modulo IN \(([^)]+)\)/)[1].match(/'([a-z]+)'/g).map(s => s.slice(1, -1)).sort()
  assert.deepEqual(MODULOS.filter(m => m.padrao).map(m => m.chave).sort(), doSql)
})

test('a lista de módulos do app é a mesma do CHECK do banco', () => {
  assert.deepEqual(MODULOS.map(m => m.chave).sort(), ultimaListaDeModulos())
})

test('menu: rota de módulo desligado some; as outras ficam', () => {
  const ligados = modulosLigados([{ modulo: 'orcamentos', ativo: false }])
  assert.equal(rotaNoMenu('/orcamento', ligados), false)
  assert.equal(rotaNoMenu('/produtos', ligados), true)
  assert.equal(rotaNoMenu('/funil', ligados), true)
})
