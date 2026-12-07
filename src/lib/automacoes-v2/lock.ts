import type { SupabaseClient } from '@supabase/supabase-js'

// ---------------------------------------------------------------------------
// Trava de concorrência: um lead não entra em dois workers ao mesmo tempo no
// mesmo fluxo.
//
// A trava vive em `automacao_locks` (lead_id, fluxo_id) com validade de 30s.
// A aquisição é feita em duas etapas, cada uma atômica:
//   1. INSERT com ON CONFLICT DO NOTHING: se a linha não existia, é nossa.
//   2. UPDATE ... WHERE expira_em < now(): só rouba a trava de quem já venceu;
//      se não returned nada, há trava viva de outro worker e a gente não entra.
// Sem função no banco: a trava é dada e tirada pelo servidor (service_role).
// ---------------------------------------------------------------------------

export const LOCK_TTL_MS = 30_000

export interface ResultadoLock {
  /** true = a trava é nossa (nova ou roubada de uma vencida) */
  adquiriu: boolean
  /** A validade que gravamos; serve para só liberar a trava que é nossa */
  expira_em?: string
}

/**
 * Tenta adquirir a trava de (lead, fluxo).
 *
 * @param ttlMs - Validade da trava (30s por padrão)
 */
export async function adquirirLock(
  supabase: SupabaseClient,
  leadId: string,
  fluxoId: string,
  ttlMs: number = LOCK_TTL_MS,
): Promise<ResultadoLock> {
  const expiraEm = new Date(Date.now() + ttlMs).toISOString()

  // 1. A trava não existia? INSERT ... ON CONFLICT DO NOTHING
  const { data: inserido, error: insertErr } = await supabase
    .from('automacao_locks')
    .upsert(
      { lead_id: leadId, fluxo_id: fluxoId, expira_em: expiraEm },
      { onConflict: 'lead_id,fluxo_id', ignoreDuplicates: true },
    )
    .select('lead_id, fluxo_id, expira_em')

  if (insertErr) {
    console.error('[automacao-v2] não deu para tentar a trava:', insertErr.message)
    return { adquiriu: false }
  }

  if (inserido && inserido.length > 0) {
    return { adquiriu: true, expira_em: expiraEm }
  }

  // 2. Existia: só entra se a de outro worker já venceu
  const agora = new Date().toISOString()
  const { data: roubado, error: updateErr } = await supabase
    .from('automacao_locks')
    .update({ expira_em: expiraEm })
    .eq('lead_id', leadId)
    .eq('fluxo_id', fluxoId)
    .lt('expira_em', agora)
    .select('lead_id, fluxo_id, expira_em')

  if (updateErr) {
    console.error('[automacao-v2] não deu para renovar a trava vencida:', updateErr.message)
    return { adquiriu: false }
  }

  return { adquiriu: (roubado?.length ?? 0) > 0, expira_em: expiraEm }
}

/**
 * Libera a trava — só se ainda for a nossa (mesma validade). Se outro worker
 * já roubou a trava vencida, não há o que soltar.
 */
export async function liberarLock(
  supabase: SupabaseClient,
  leadId: string,
  fluxoId: string,
  expiraEm?: string,
): Promise<void> {
  let consulta = supabase
    .from('automacao_locks')
    .delete()
    .eq('lead_id', leadId)
    .eq('fluxo_id', fluxoId)

  if (expiraEm) consulta = consulta.eq('expira_em', expiraEm)

  const { error } = await consulta
  if (error) console.error('[automacao-v2] não deu para liberar a trava:', error.message)
}

/**
 * Apaga as travas vencidas. Chamada pelo cron: sem isso a tabela só cresce.
 */
export async function limparLocksExpirados(supabase: SupabaseClient): Promise<number> {
  const agora = new Date().toISOString()
  const { data, error } = await supabase
    .from('automacao_locks')
    .delete()
    .lt('expira_em', agora)
    .select('lead_id, fluxo_id')

  if (error) {
    console.error('[automacao-v2] não deu para limpar as travas:', error.message)
    return 0
  }

  return data?.length ?? 0
}
