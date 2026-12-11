// npm run dev:teste — o app local (porta 3001) sobre o ambiente de teste da VPS.
// Abre o túnel SSH para 127.0.0.1:54321 da VPS e roda `next dev` com as chaves de
// .env.ambiente-teste.local (gerado por scripts/ambiente-teste/subir.sh). As
// variáveis do processo valem antes dos arquivos .env, então um .env.local
// apontando para a produção não é usado.
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createConnection } from 'node:net'

const ARQUIVO = '.env.ambiente-teste.local'
// Porta local do túnel. Se outra porta for escolhida, a URL do Supabase segue
// para ela (o .env aponta para a porta padrão).
const PORTA_TUNEL = Number(process.env.AMBIENTE_TESTE_PORTA ?? 54321)
const host = process.env.AMBIENTE_TESTE_SSH ?? 'vps'

let texto
try {
  texto = readFileSync(ARQUIVO, 'utf8')
} catch {
  console.error(`${ARQUIVO} não existe: rode antes  bash scripts/ambiente-teste/subir.sh`)
  process.exit(1)
}
const variaveis = Object.fromEntries(
  texto.split(/\r?\n/).filter(l => /^[A-Z_]+=/.test(l)).map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
)

// O .env aponta para a porta do servidor na VPS; com outra porta local, só a URL
// do app muda: o túnel continua chegando à porta da VPS.
const PORTA_REMOTA = Number(/:(\d+)(?=\/|$)/.exec(variaveis.NEXT_PUBLIC_SUPABASE_URL ?? '')?.[1] ?? 54321)
if (variaveis.NEXT_PUBLIC_SUPABASE_URL) {
  variaveis.NEXT_PUBLIC_SUPABASE_URL = variaveis.NEXT_PUBLIC_SUPABASE_URL.replace(
    /:\d+(?=\/|$)/, `:${PORTA_TUNEL}`,
  )
}

const portaAberta = () => new Promise(resolve => {
  const s = createConnection(PORTA_TUNEL, '127.0.0.1')
  s.once('connect', () => { s.end(); resolve(true) })
  s.once('error', () => resolve(false))
})

/**
 * O servidor que está na porta é o ambiente de teste? Só este ambiente conhece
 * a service role de .env.ambiente-teste.local, então um 200 na REST com essa
 * chave provou que a porta é o servidor certo.
 */
const servidorDoAmbiente = async () => {
  const url = variaveis.NEXT_PUBLIC_SUPABASE_URL
  const chave = variaveis.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !chave) return false
  try {
    const r = await fetch(`${url}/rest/v1/units?select=id&limit=1`, {
      headers: { apikey: chave, Authorization: `Bearer ${chave}` },
    })
    return r.ok
  } catch {
    return false
  }
}

let tunel = null
if (await portaAberta()) {
  // A porta pode estar ocupada por outro Supabase (o de outro projeto, por
  // exemplo). Reaproveitar em silêncio faria o app falar com o banco errado:
  // conferimos se o servidor aceita as chaves deste ambiente.
  const nosso = await servidorDoAmbiente()
  if (!nosso) {
    console.error(
      `a porta ${PORTA_TUNEL} já está em uso por outro serviço e ele não aceita as chaves ` +
      `de ${ARQUIVO}. O app apontaria para o banco errado.`,
    )
    console.error(`libere a porta ${PORTA_TUNEL} ou rode com AMBIENTE_TESTE_PORTA=<outra porta>`)
    process.exit(1)
  }
  console.log(`túnel já aberto em localhost:${PORTA_TUNEL} (é o ambiente de teste)`)
} else {
  // Com o conector de QR Code (subir.sh evolution): a API da Evolution em
  // localhost:8089 e o webhook dela chegando ao app pelo túnel reverso 3012 → 3001
  const evolution = variaveis.EVOLUTION_URL
    ? ['-L', '8089:127.0.0.1:8089', '-R', '127.0.0.1:3012:localhost:3001']
    : []
  tunel = spawn('ssh', ['-N', '-o', 'ExitOnForwardFailure=yes', '-L', `${PORTA_TUNEL}:127.0.0.1:${PORTA_REMOTA}`, ...evolution, host], { stdio: 'inherit' })
  for (let i = 0; i < 30 && !(await portaAberta()); i++) await new Promise(r => setTimeout(r, 500))
  if (!(await portaAberta())) {
    console.error(`túnel para ${host} não abriu (localhost:${PORTA_TUNEL})`)
    tunel.kill()
    process.exit(1)
  }
  console.log(`túnel aberto: localhost:${PORTA_TUNEL} → ${host}:127.0.0.1:${PORTA_REMOTA}`)
}

const next = spawn('npx', ['next', 'dev', '-p', '3001'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: { ...process.env, ...variaveis },
})
const encerrar = () => { tunel?.kill(); next.kill() }
process.on('SIGINT', encerrar)
process.on('SIGTERM', encerrar)
next.on('exit', codigo => { tunel?.kill(); process.exit(codigo ?? 0) })
