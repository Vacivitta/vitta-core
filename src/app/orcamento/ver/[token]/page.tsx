import { createAdminClient } from '@/lib/supabase/admin'
import { notFound } from 'next/navigation'
import { despacharEvento } from '@/lib/automacoes-v2'
import PublicQuoteClient from './PublicQuoteClient'
import type { QuoteWithItems } from '@/types/database'

export const metadata = { title: 'Orçamento — VittaDesk' }

interface Props {
  params: Promise<{ token: string }>
}

export default async function PublicQuotePage({ params }: Props) {
  const { token } = await params
  const supabase = createAdminClient()

  const { data } = await supabase
    .from('quotes')
    .select(`
      *,
      quote_items (*),
      template:quote_templates (*),
      lead:leads (nome, sobrenome, telefone)
    `)
    .eq('token_publico', token)
    .single()

  if (!data) notFound()

  // Marcar como visualizado se ainda não foi
  if (!data.visualizado_em && ['rascunho', 'enviado'].includes(data.status)) {
    await supabase
      .from('quotes')
      .update({
        visualizado_em: new Date().toISOString(),
        status: data.status === 'enviado' ? 'visualizado' : data.status,
      })
      .eq('token_publico', token)

    // ── Dispatch v2: orcamento_visualizado ────────────────────────────────────
    if (data.status === 'enviado' && data.lead_id) {
      try {
        await despacharEvento(supabase, {
          gatilho: 'orcamento_visualizado',
          lead_id: data.lead_id,
          unit_id: data.unit_id,
          dados_extras: { quote_id: data.id, quote_numero: data.numero ?? null },
        })
      } catch (e) {
        console.error('[orcamento/page] despacharEvento falhou:', e instanceof Error ? e.message : String(e))
      }
    }
  }

  const quote: QuoteWithItems = {
    ...data,
    items: data.quote_items ?? [],
    template: data.template ?? null,
    lead: data.lead ?? null,
  }

  return <PublicQuoteClient quote={quote} token={token} />
}
