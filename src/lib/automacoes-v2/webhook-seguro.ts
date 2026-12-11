import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'

// ---------------------------------------------------------------------------
// Para onde a ação "webhook" pode mandar os dados do lead.
//
// A URL vem da definição do fluxo (o gestor digita). O servidor que faz a
// chamada está na VPS, ao lado do banco, do Coolify e de outros serviços: uma
// URL interna (localhost, 10.x, 172.16-31.x, 192.168.x, 169.254.x, o nome de
// um container) mandaria os dados do lead para dentro da rede. Só passa https
// na porta padrão, para host que resolve apenas para endereços públicos.
//
// Resta o risco de o DNS mudar entre a verificação e a chamada (rebinding):
// aceitável aqui, porque o fluxo é configurado por gestor autenticado.
// ---------------------------------------------------------------------------

export type UrlVerificada = { ok: true; url: URL } | { ok: false; erro: string }

/** O endereço IP é privado, local, reservado ou de loopback? */
export function ipInterno(ip: string): boolean {
  const versao = isIP(ip)
  if (versao === 4) {
    const [a, b] = ip.split('.').map(Number)
    return a === 0 || a === 10 || a === 127
      || (a === 100 && b >= 64 && b <= 127)   // CGNAT
      || (a === 169 && b === 254)             // link-local, metadados de nuvem
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 192 && b === 0)
      || (a === 198 && (b === 18 || b === 19)) // testes de rede
      || a >= 224                              // multicast e reservados
  }
  if (versao === 6) {
    const v = ip.toLowerCase()
    if (v === '::' || v === '::1') return true
    const mapeado = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
    if (mapeado) return ipInterno(mapeado[1])
    return v.startsWith('fc') || v.startsWith('fd')   // ULA
      || v.startsWith('fe8') || v.startsWith('fe9') || v.startsWith('fea') || v.startsWith('feb') // link-local
      || v.startsWith('ff')                             // multicast
  }
  return true
}

export async function urlDeWebhookPermitida(
  texto: string,
  resolver: (host: string) => Promise<{ address: string }[]> = (host) => lookup(host, { all: true }),
): Promise<UrlVerificada> {
  let url: URL
  try {
    url = new URL(texto)
  } catch {
    return { ok: false, erro: 'url inválida' }
  }
  if (url.protocol !== 'https:') return { ok: false, erro: 'url precisa ser https' }
  if (url.port && url.port !== '443') return { ok: false, erro: 'url precisa usar a porta padrão (443)' }
  if (url.username || url.password) return { ok: false, erro: 'url não pode ter usuário e senha' }

  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (isIP(host)) {
    return ipInterno(host) ? { ok: false, erro: 'url aponta para a rede interna' } : { ok: true, url }
  }
  if (!host.includes('.') || host.endsWith('.local') || host.endsWith('.internal') || host === 'localhost') {
    return { ok: false, erro: 'url aponta para a rede interna' }
  }

  let enderecos: { address: string }[]
  try {
    enderecos = await resolver(host)
  } catch {
    return { ok: false, erro: 'o host da url não existe' }
  }
  if (enderecos.length === 0 || enderecos.some(e => ipInterno(e.address))) {
    return { ok: false, erro: 'url aponta para a rede interna' }
  }
  return { ok: true, url }
}
