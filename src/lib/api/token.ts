import { createHash, createHmac, randomBytes } from 'node:crypto'

// ---------------------------------------------------------------------------
// Token de API (V2.0-F2): "vd_" + 43 caracteres base64url (32 bytes). O banco
// guarda só o SHA-256 (api_tokens.hash) e um prefixo para a pessoa reconhecer
// o token na tela. Puro, testado em tests/api-integracao.test.mjs.
// ---------------------------------------------------------------------------

const FORMATO = /^vd_[A-Za-z0-9_-]{43}$/

export function gerarToken(): { token: string; prefixo: string; hash: string } {
  const token = 'vd_' + randomBytes(32).toString('base64url')
  return { token, prefixo: token.slice(0, 10), hash: hashDoToken(token) }
}

export function hashDoToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

/** O token do cabeçalho Authorization, se tiver o formato certo. */
export function tokenDoCabecalho(cabecalho: string | null): string | null {
  const m = /^Bearer\s+(\S+)$/i.exec(cabecalho ?? '')
  return m && FORMATO.test(m[1]) ? m[1] : null
}

/**
 * JWT HS256 de curta duração para o usuário do token: com ele, o Supabase
 * aplica a RLS do próprio usuário (a API vê o que ele vê na tela).
 */
export function jwtDoUsuario(userId: string, segredo: string, agora: Date, segundos = 300): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
  const iat = Math.floor(agora.getTime() / 1000)
  const corpo = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: userId, role: 'authenticated', aud: 'authenticated', iat, exp: iat + segundos })}`
  return `${corpo}.${createHmac('sha256', segredo).update(corpo).digest('base64url')}`
}

/** Limite por token, por janela de um minuto (memória do processo). */
export function criarLimitador(porMinuto: number) {
  const janelas = new Map<string, { inicio: number; usos: number }>()
  return (chave: string, agora: number): boolean => {
    const j = janelas.get(chave)
    if (!j || agora - j.inicio >= 60_000) {
      if (janelas.size > 10_000) janelas.clear()
      janelas.set(chave, { inicio: agora, usos: 1 })
      return true
    }
    j.usos++
    return j.usos <= porMinuto
  }
}
