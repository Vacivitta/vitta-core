import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

/**
 * O proxy (src/proxy.ts) roda antes de qualquer rota. Uma rota que não está
 * na lista de caminhos públicos é redirecionada para /login — e a rota nunca
 * chega a responder. O caso que quebrou: /api/cron/automacoes-v2 respondia
 * 307 /login em vez de 200 (o job do pg_cron receberia 307 e o motor nunca
 * rodaria).
 *
 * A regra guardada aqui: toda rota que valida o CRON_SECRET tem de ser
 * alcançável pelo proxy — ela responde 401 sozinha quando o segredo vem
 * errado, que é o comportamento que o job do pg_cron espera.
 */

const RAIZ = join(import.meta.dirname, '..')
const API = join(RAIZ, 'src', 'app', 'api')

/** Caminhos públicos do proxy, lidos do próprio arquivo (fonte da verdade). */
function caminhosPublicos() {
  const fonte = readFileSync(join(RAIZ, 'src', 'proxy.ts'), 'utf8')
  const bloco = fonte.match(/PUBLIC_PATHS\s*=\s*\[([\s\S]*?)\]/)
  assert.ok(bloco, 'PUBLIC_PATHS não encontrado em src/proxy.ts')

  return [...bloco[1].matchAll(/'([^']+)'/g)].map(m => m[1])
}

/** Todas as rotas de API que validam o CRON_SECRET, com o caminho de URL. */
function rotasDeCron() {
  const encontradas = []

  const andar = (dir) => {
    for (const entrada of readdirSync(dir)) {
      const caminho = join(dir, entrada)
      if (statSync(caminho).isDirectory()) {
        andar(caminho)
        continue
      }
      if (!entrada.endsWith('route.ts')) continue

      const fonte = readFileSync(caminho, 'utf8')
      if (!fonte.includes('cronAutorizado')) continue

      const relativo = relative(API, caminho).split(sep).join('/')
      encontradas.push('/api/' + relativo.replace(/route\.ts$/, '').replace(/\/$/, ''))
    }
  }

  andar(API)
  return encontradas
}

test('toda rota que valida o CRON_SECRET é alcançável pelo proxy', () => {
  const publicos = caminhosPublicos()
  const rotas = rotasDeCron()

  assert.ok(rotas.length > 0, 'nenhuma rota de cron encontrada — o teste não está olhando para nada')

  for (const rota of rotas) {
    const coberta = publicos.some(p => rota === p || rota.startsWith(p))
    assert.ok(
      coberta,
      `${rota} valida o CRON_SECRET mas não está na lista pública do proxy: ` +
      `o proxy responde 307 /login antes de a rota ver o segredo. ` +
      `Acrescente o caminho em PUBLIC_PATHS (src/proxy.ts).`,
    )
  }
})
