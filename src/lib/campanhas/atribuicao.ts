/**
 * Atribui uma campanha a um lead (idempotente).
 *
 * Usa a função SQL `atribuir_campanha_lead` que garante unicidade por
 * (lead_id, origem) e só atualiza leads.campanha_id se estiver null.
 */
import { createClient } from '@/lib/supabase/client'
import type { SupabaseClient } from '@supabase/supabase-js'

export async function atribuirCampanha(
  supabase: SupabaseClient,
  leadId: string,
  campanhaId: string | null,
  origem: string,
  fbclid?: string,
  clickId?: string,
): Promise<void> {
  if (!campanhaId) return

  const { error } = await supabase.rpc('atribuir_campanha_lead', {
    p_lead_id:     leadId,
    p_campanha_id: campanhaId,
    p_origem:      origem,
    p_fbclid:      fbclid ?? null,
    p_click_id:    clickId ?? null,
    p_dados_extras: {},
  })

  if (error) {
    console.error(`[campanhas] erro ao atribuir campanha ${campanhaId} ao lead ${leadId}:`, error.message)
  }
}
