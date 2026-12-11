// ---------------------------------------------------------------------------
// Configuração do orçamento online (Configurações › Orçamento online).
// Valida o que o gestor grava nos dados da unidade e das vacinas que a página
// pública mostra (colunas das migrações 162 e 171). Puro, testado em
// tests/orcamento-online-config.test.mjs.
// ---------------------------------------------------------------------------

export const CAMPOS_UNIDADE = [
  'endereco', 'complemento', 'bairro', 'cep', 'telefone', 'whatsapp',
  'usa_central_whatsapp', 'mapa_link', 'cnpj', 'foto',
] as const

export const CAMPOS_VACINA = [
  'nome_exibicao', 'marca', 'categoria', 'cor', 'descricao', 'protege_contra',
  'aplicacao', 'tipo_vacina', 'imagem', 'imagem_fit',
] as const

export const AJUSTES_IMAGEM = ['contain', 'white', 'cover'] as const

type Resultado<T> = { ok: true; valor: T } | { ok: false; erro: string }

function texto(v: unknown, max: number, campo: string): Resultado<string | null> {
  if (v === null || v === undefined) return { ok: true, valor: null }
  if (typeof v !== 'string') return { ok: false, erro: `${campo} deve ser texto` }
  const t = v.trim()
  if (t.length > max) return { ok: false, erro: `${campo}: no máximo ${max} caracteres` }
  return { ok: true, valor: t || null }
}

/** Só dígitos. */
export function digitos(v: string): string {
  return v.replace(/\D/g, '')
}

/**
 * Telefone BR digitado ("(11) 94339-4444") → número com DDI para wa.me
 * ("5511943394444"). Aceita com ou sem 55; null se não tiver 10 ou 11 dígitos.
 */
export function numeroWhatsapp(v: string): string | null {
  let d = digitos(v)
  if (d.length >= 12 && d.startsWith('55')) d = d.slice(2)
  return d.length === 10 || d.length === 11 ? '55' + d : null
}

/** Telefone BR → link "tel:+55...", ou "tel:0800..." para 0800. */
export function linkTelefone(v: string): string | null {
  const d = digitos(v)
  if (d.startsWith('0800')) return 'tel:' + d
  const w = numeroWhatsapp(v)
  return w ? 'tel:+' + w : null
}

/** URL https, ou caminho do próprio site (/orcamento-online/...). */
function urlOuCaminho(v: string | null, campo: string): Resultado<string | null> {
  if (!v) return { ok: true, valor: null }
  if (v.startsWith('/') && !v.startsWith('//')) return { ok: true, valor: v }
  try {
    const u = new URL(v)
    if (u.protocol !== 'https:') return { ok: false, erro: `${campo} precisa começar com https://` }
    return { ok: true, valor: u.toString() }
  } catch {
    return { ok: false, erro: `${campo} não é um endereço válido` }
  }
}

export interface DadosUnidade {
  endereco: string | null
  complemento: string | null
  bairro: string | null
  cep: string | null
  telefone: string | null
  telefone_link: string | null
  whatsapp: string | null
  whatsapp_numero: string | null
  usa_central_whatsapp: boolean
  mapa_link: string | null
  cnpj: string | null
  foto: string | null
}

export function validarUnidade(corpo: Record<string, unknown>): Resultado<DadosUnidade> {
  const campos: [keyof DadosUnidade, number][] = [
    ['endereco', 200], ['complemento', 120], ['bairro', 120], ['cep', 9], ['telefone', 30],
    ['whatsapp', 30], ['mapa_link', 500], ['cnpj', 18], ['foto', 500],
  ]
  const r: Partial<DadosUnidade> = {}
  for (const [c, max] of campos) {
    const t = texto(corpo[c], max, c)
    if (!t.ok) return t
    ;(r as Record<string, unknown>)[c] = t.valor
  }
  if (r.cep && !/^\d{5}-?\d{3}$/.test(r.cep)) return { ok: false, erro: 'CEP deve ter 8 dígitos (00000-000)' }
  if (r.cnpj && digitos(r.cnpj).length !== 14) return { ok: false, erro: 'CNPJ deve ter 14 dígitos' }

  r.telefone_link = r.telefone ? linkTelefone(r.telefone) : null
  if (r.telefone && !r.telefone_link) return { ok: false, erro: 'Telefone inválido: use DDD + número' }
  r.whatsapp_numero = r.whatsapp ? numeroWhatsapp(r.whatsapp) : null
  if (r.whatsapp && !r.whatsapp_numero) return { ok: false, erro: 'WhatsApp inválido: use DDD + número' }

  const central = corpo.usa_central_whatsapp
  if (central !== undefined && typeof central !== 'boolean') return { ok: false, erro: 'usa_central_whatsapp deve ser true ou false' }
  r.usa_central_whatsapp = central === true

  for (const c of ['mapa_link', 'foto'] as const) {
    const u = urlOuCaminho(r[c] ?? null, c === 'foto' ? 'Foto' : 'Link de rotas')
    if (!u.ok) return u
    r[c] = u.valor
  }
  return { ok: true, valor: r as DadosUnidade }
}

export interface DadosVacina {
  nome_exibicao: string | null
  marca: string | null
  categoria: string | null
  cor: string | null
  descricao: string | null
  protege_contra: string[]
  aplicacao: string | null
  tipo_vacina: string | null
  imagem: string | null
  imagem_fit: typeof AJUSTES_IMAGEM[number]
}

export function validarVacina(corpo: Record<string, unknown>): Resultado<DadosVacina> {
  const campos: [keyof DadosVacina, number][] = [
    ['nome_exibicao', 80], ['marca', 120], ['categoria', 60], ['cor', 7], ['descricao', 1500],
    ['aplicacao', 120], ['tipo_vacina', 120], ['imagem', 500],
  ]
  const r: Partial<DadosVacina> = {}
  for (const [c, max] of campos) {
    const t = texto(corpo[c], max, c)
    if (!t.ok) return t
    ;(r as Record<string, unknown>)[c] = t.valor
  }
  if (r.cor && !/^#[0-9a-f]{6}$/i.test(r.cor)) return { ok: false, erro: 'Cor deve ser #RRGGBB' }

  const protege = corpo.protege_contra ?? []
  if (!Array.isArray(protege) || protege.some(p => typeof p !== 'string')) {
    return { ok: false, erro: 'protege_contra deve ser uma lista de doenças' }
  }
  const lista = [...new Set((protege as string[]).map(p => p.trim()).filter(Boolean))]
  if (lista.length > 30 || lista.some(p => p.length > 60)) return { ok: false, erro: 'Até 30 doenças, cada uma com até 60 caracteres' }
  r.protege_contra = lista

  const fit = corpo.imagem_fit ?? 'contain'
  if (!(AJUSTES_IMAGEM as readonly unknown[]).includes(fit)) return { ok: false, erro: 'Ajuste da imagem inválido' }
  r.imagem_fit = fit as DadosVacina['imagem_fit']

  const u = urlOuCaminho(r.imagem ?? null, 'Foto')
  if (!u.ok) return u
  r.imagem = u.valor
  return { ok: true, valor: r as DadosVacina }
}

/** Tipo da imagem pelos primeiros bytes (não confia na extensão nem no Content-Type). */
export function tipoDaImagem(b: Uint8Array): 'webp' | 'png' | 'jpg' | null {
  const ascii = (i: number, n: number) => String.fromCharCode(...b.slice(i, i + n))
  if (b.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') return 'webp'
  if (b.length >= 8 && b[0] === 0x89 && ascii(1, 3) === 'PNG') return 'png'
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg'
  return null
}

export const IMAGEM_MAX_BYTES = 2 * 1024 * 1024
