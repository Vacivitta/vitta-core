import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

// ---------------------------------------------------------------------------
// O token da Meta (campanhas.access_token_meta) fica cifrado no banco.
//
// AES-256-GCM com a chave em META_TOKEN_CHAVE (32 bytes em hexadecimal, 64
// caracteres), que só o servidor tem. Quem lê o banco (um backup, um dump)
// não usa o token. Formato gravado: "v1:<iv>:<tag>:<cifrado>", em base64url.
//
// Um token antigo, gravado em texto puro antes desta versão, ainda é lido
// (não tem o prefixo "v1:") e passa a ser cifrado na próxima vez que o gestor
// salvar.
// ---------------------------------------------------------------------------

const PREFIXO = 'v1:'

function chave(): Buffer | null {
  const hex = process.env.META_TOKEN_CHAVE ?? ''
  if (!/^[0-9a-f]{64}$/i.test(hex)) return null
  return Buffer.from(hex, 'hex')
}

/** A chave está configurada? Sem ela, a tela não grava token. */
export function cifraDisponivel(): boolean {
  return chave() !== null
}

export function cifrarToken(token: string): string {
  const k = chave()
  if (!k) throw new Error('META_TOKEN_CHAVE não configurada')
  const iv = randomBytes(12)
  const cifra = createCipheriv('aes-256-gcm', k, iv)
  const cifrado = Buffer.concat([cifra.update(token, 'utf8'), cifra.final()])
  return PREFIXO + [iv, cifra.getAuthTag(), cifrado].map(b => b.toString('base64url')).join(':')
}

/** O token em claro, ou null se não der para decifrar (chave errada, valor corrompido). */
export function decifrarToken(gravado: string | null | undefined): string | null {
  if (!gravado) return null
  if (!gravado.startsWith(PREFIXO)) return gravado
  const k = chave()
  if (!k) return null
  const partes = gravado.slice(PREFIXO.length).split(':')
  if (partes.length !== 3) return null
  try {
    const [iv, tag, cifrado] = partes.map(p => Buffer.from(p, 'base64url'))
    const decifra = createDecipheriv('aes-256-gcm', k, iv)
    decifra.setAuthTag(tag)
    return Buffer.concat([decifra.update(cifrado), decifra.final()]).toString('utf8')
  } catch {
    return null
  }
}
