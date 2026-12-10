import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const raiz = join(import.meta.dirname, '..')
const ler = (...p) => readFileSync(join(raiz, ...p), 'utf8')

const HTML = ler('public', 'orcamento-online', 'index.html')
const JS = ler('public', 'orcamento-online', 'orcamento.js')

test('orçamento online: HTML tem o placeholder de dados que a rota substitui', () => {
  assert.ok(HTML.includes('<script>window.VACIVITTA_DADOS={};</script>'))
  assert.ok(HTML.includes('<script src="orcamento.js"></script>'))
  assert.ok(HTML.includes('assets/marca/logo-vacivitta-colorido.webp'))
})

test('orçamento online: a rota substitui o placeholder e injeta o JSON', () => {
  const dados = {
    orcamento: { numero: '0246', status: 'enviado', valido_ate: '2026-12-17', unidade_slug: 'itu' },
    catalogo: [],
    unidades: { central: { telefone: '0800' }, unidades: [{ slug: 'itu', nome: 'Vacivitta Itu', foto: '/orcamento-online/assets/unidades/itu.webp' }] },
  }
  const json = JSON.stringify(dados).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026')
  const html = HTML.replace('<script>window.VACIVITTA_DADOS={};</script>', `<script>window.VACIVITTA_DADOS=${json};</script>`)

  assert.ok(!html.includes('window.VACIVITTA_DADOS={};'), 'placeholder foi substituído')
  const m = html.match(/window\.VACIVITTA_DADOS=(.*?);<\/script>/s)
  assert.ok(m, 'script de dados presente')
  assert.deepEqual(JSON.parse(m[1]), dados, 'JSON volta idêntico ao embutido')
})

test('orçamento online: texto com </script> não quebra o HTML embutido', () => {
  const json = JSON.stringify({ nome: 'Fulano</script><b>x' }).replace(/</g, '\\u003c')
  const html = HTML.replace('<script>window.VACIVITTA_DADOS={};</script>', `<script>window.VACIVITTA_DADOS=${json};</script>`)
  const scripts = html.split('</script>').length - 1
  assert.equal(scripts, 2, 'só os dois scripts originais (dados + orcamento.js)')
})

test('orçamento online: capa usa a foto da unidade, não template/age_group', () => {
  assert.ok(JS.includes('U.foto'), 'usa U.foto como capa')
  assert.ok(!JS.includes('CAPAS'), 'não tem mais mapa CAPAS por faixa etária')
  assert.ok(!JS.includes('O.template'), 'não lê template do orçamento')
})

test('orçamento online: assets existem no public', () => {
  const fontes = [
    ler('public', 'orcamento-online', 'assets', 'marca', 'logo-vacivitta-colorido.webp'),
    ler('public', 'orcamento-online', 'assets', 'capa', 'og-whatsapp.jpg'),
  ]
  assert.ok(fontes.every(f => f.length > 0))
})
