// ---------------------------------------------------------------------------
// Anúncio que trouxe a conversa (migração 173).
//
// Quando a pessoa clica num anúncio "Enviar mensagem" da Meta (click-to-
// WhatsApp) e escreve, a mensagem chega no webhook com o objeto `referral`:
// id e tipo do anúncio, título, texto, link, mídia e o ctwa_clid (o clique,
// para a Conversions API). Aqui:
//   anuncioDaMensagem   lê o referral, só as chaves conhecidas e com limite
//   campanhaDoAnuncio   acha a campanha da unidade que tem esse id de anúncio
//                       ou cria "Anúncio: <título>" para o lead não se perder
//   atribuirAnuncio     liga o lead à campanha (origem 'anuncio')
// ---------------------------------------------------------------------------

import type { SupabaseClient } from '@supabase/supabase-js'

export interface Anuncio {
  /** id do anúncio (ou do post) na Meta */
  id:        string | null
  /** 'ad' (anúncio) ou 'post' (publicação impulsionada) */
  tipo:      string | null
  titulo:    string | null
  texto:     string | null
  url:       string | null
  midia:     'image' | 'video' | null
  imagem:    string | null
  ctwa_clid: string | null
}

function texto(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null
  const t = v.trim()
  return t ? t.slice(0, max) : null
}

function link(v: unknown): string | null {
  const t = texto(v, 2000)
  if (!t) return null
  try {
    const u = new URL(t)
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null
  } catch {
    return null
  }
}

/** O anúncio do `referral` da mensagem, ou null se não veio de anúncio. */
export function anuncioDaMensagem(referral: unknown): Anuncio | null {
  if (!referral || typeof referral !== 'object' || Array.isArray(referral)) return null
  const r = referral as Record<string, unknown>
  const id = texto(r.source_id, 64)
  const a: Anuncio = {
    id:        id && /^[0-9A-Za-z_-]+$/.test(id) ? id : null,
    tipo:      texto(r.source_type, 20),
    titulo:    texto(r.headline, 300),
    texto:     texto(r.body, 1000),
    url:       link(r.source_url),
    midia:     r.media_type === 'image' || r.media_type === 'video' ? r.media_type : null,
    imagem:    link(r.image_url) ?? link(r.thumbnail_url),
    ctwa_clid: texto(r.ctwa_clid, 200),
  }
  return a.id || a.titulo || a.url || a.ctwa_clid ? a : null
}

/** Nome da campanha criada sozinha para um anúncio que ninguém cadastrou. */
export function nomeDaCampanhaDoAnuncio(a: Anuncio): string {
  const base = a.titulo ?? (a.id ? `id ${a.id}` : 'sem identificação')
  return `Anúncio: ${base}`.slice(0, 120)
}

/**
 * A campanha da unidade que tem o id do anúncio em `meta_ad_ids`. Sem campanha
 * cadastrada, cria uma ("Anúncio: <título>") já com o id, para o gestor só
 * renomear ou juntar depois. Sem id do anúncio, não há como casar: null.
 */
export async function campanhaDoAnuncio(
  supabase: SupabaseClient,
  unitId: string,
  a: Anuncio,
): Promise<string | null> {
  if (!a.id) return null

  const { data: achadas } = await supabase
    .from('campanhas')
    .select('id, ativa')
    .eq('unit_id', unitId)
    .contains('meta_ad_ids', [a.id])
    .order('ativa', { ascending: false })
    .order('criado_em', { ascending: true })
    .limit(1)
  const achada = (achadas ?? [])[0] as { id: string } | undefined
  if (achada) return achada.id

  const { data: nova, error } = await supabase
    .from('campanhas')
    .insert({
      unit_id:     unitId,
      nome:        nomeDaCampanhaDoAnuncio(a),
      plataforma:  'meta',
      meta_ad_ids: [a.id],
      ativa:       true,
    })
    .select('id')
    .maybeSingle()
  if (error) {
    console.error('[campanhas] erro ao criar a campanha do anúncio:', error.message)
    return null
  }
  return (nova as { id: string } | null)?.id ?? null
}

/** Liga o lead à campanha do anúncio. Idempotente; o primeiro anúncio do negócio fica. */
export async function atribuirAnuncio(
  supabase: SupabaseClient,
  unitId: string,
  leadId: string,
  a: Anuncio,
): Promise<string | null> {
  const campanhaId = await campanhaDoAnuncio(supabase, unitId, a)
  if (!campanhaId) return null
  const { error } = await supabase.rpc('atribuir_campanha_lead', {
    p_lead_id:      leadId,
    p_campanha_id:  campanhaId,
    p_origem:       'anuncio',
    p_fbclid:       null,
    p_click_id:     a.ctwa_clid,
    p_dados_extras: { anuncio_id: a.id, titulo: a.titulo, url: a.url },
  })
  if (error) {
    console.error(`[campanhas] erro ao atribuir o anúncio ao lead ${leadId}:`, error.message)
    return null
  }
  return campanhaId
}

/**
 * Os ids de anúncio digitados na tela de Campanhas (um por linha, ou
 * separados por vírgula/espaço): só [0-9A-Za-z_-], sem repetir, até 200.
 */
export function idsDeAnuncio(texto: string): string[] {
  const ids = texto.split(/[\s,;]+/).map(t => t.trim()).filter(t => /^[0-9A-Za-z_-]{1,64}$/.test(t))
  return [...new Set(ids)].slice(0, 200)
}

/**
 * Colunas de campanhas que o navegador pode ler (173): todas menos o token da
 * Meta, que só o servidor lê. `select('*')` falharia por falta de privilégio.
 */
export const CAMPANHA_COLUNAS =
  'id, unit_id, nome, plataforma, utm_source, utm_medium, utm_campaign, utm_content, utm_term, ' +
  'pixel_id, gasto_diario, ativa, criado_em, atualizado_em, meta_conectada, meta_ad_ids'
