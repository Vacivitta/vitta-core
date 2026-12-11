import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

// ---------------------------------------------------------------------------
// Segredos de terceiros gravados cifrados no banco (token da Meta, chave de
// IA). AES-256-GCM com a chave numa variável de ambiente (32 bytes em hex,
// 64 caracteres), que só o servidor tem: quem lê o banco (um backup, um dump)
// não usa o segredo. Formato gravado: "v1:<iv>:<tag>:<cifrado>", em base64url.
// Um valor antigo em texto puro (sem "v1:") ainda é lido.
// ---------------------------------------------------------------------------

const PREFIXO = 'v1:'

export interface Cifra {
  /** A chave está configurada? Sem ela, nada é gravado. */
  disponivel(): boolean
  cifrar(valor: string): string
  /** O valor em claro, ou null se não der para decifrar (chave errada, valor corrompido). */
  decifrar(gravado: string | null | undefined): string | null
}

export function criarCifra(variavel: string): Cifra {
  const chave = (): Buffer | null => {
    const hex = process.env[variavel] ?? ''
    return /^[0-9a-f]{64}$/i.test(hex) ? Buffer.from(hex, 'hex') : null
  }
  return {
    disponivel: () => chave() !== null,
    cifrar(valor) {
      const k = chave()
      if (!k) throw new Error(`${variavel} não configurada`)
      const iv = randomBytes(12)
      const cifra = createCipheriv('aes-256-gcm', k, iv)
      const cifrado = Buffer.concat([cifra.update(valor, 'utf8'), cifra.final()])
      return PREFIXO + [iv, cifra.getAuthTag(), cifrado].map(b => b.toString('base64url')).join(':')
    },
    decifrar(gravado) {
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
    },
  }
}
