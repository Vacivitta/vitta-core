/**
 * Processa parâmetros UTM da URL e associa a uma campanha.
 *
 * Se nenhuma campanha bater os UTM params, busca (ou cria) a campanha
 * "Sem origem" da unidade como fallback.
 */
import { createClient } from '@/lib/supabase/client'
import type { SupabaseClient } from '@supabase/supabase-js'

export interface UTMResult {
  campanha_id: string | null
  origem:     string
}

export async function processarUTM(
  supabase: SupabaseClient,
  unitId: string,
  params: URLSearchParams,
): Promise<UTMResult> {
  const utmSource   = params.get('utm_source')  ?.trim() ?? null
  const utmMedium   = params.get('utm_medium')  ?.trim() ?? null
  const utmCampaign = params.get('utm_campaign')?.trim() ?? null
  const utmContent  = params.get('utm_content')?.trim() ?? null
  const utmTerm     = params.get('utm_term')    ?.trim() ?? null

  const fbclid   = params.get('fbclid')?.trim()   ?? undefined
  const clickId  = params.get('gclid')?.trim()    ?? undefined

  let campanhaId: string | null = null
  let origem: string = 'direto'

  // Só tenta casar UTM se houver source + campaign (os dois mínimos)
  if (utmSource && utmCampaign) {
    const { data: match } = await supabase
      .from('campanhas')
      .select('id')
      .eq('unit_id', unitId)
      .eq('ativa', true)
      .eq('utm_source', utmSource)
      .eq('utm_campaign', utmCampaign)
      .maybeSingle()

    if (match?.id) {
      campanhaId = match.id
      origem = 'utm'
    }
  }

  // Fallback: "Sem origem"
  if (!campanhaId) {
    const { data: semOrigem } = await supabase
      .from('campanhas')
      .select('id')
      .eq('unit_id', unitId)
      .eq('nome', 'Sem origem')
      .eq('plataforma', 'direto')
      .maybeSingle()

    if (semOrigem?.id) {
      campanhaId = semOrigem.id
    } else {
      // Cria a campanha "Sem origem" se não existir
      const { data: nova, error } = await supabase
        .from('campanhas')
        .insert({
          unit_id: unitId,
          nome: 'Sem origem',
          plataforma: 'direto',
          ativa: true,
        })
        .select('id')
        .maybeSingle()

      if (error) {
        console.error('[UTM] erro ao criar campanha "Sem origem":', error.message)
      }
      campanhaId = nova?.id ?? null
    }

    origem = 'direto'
  }

  return { campanha_id: campanhaId, origem }
}
