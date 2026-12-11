/**
 * POST /api/orcamento/visualizado — a página do paciente avisa que abriu.
 * Body: { token }
 *
 * Quem chama é o JavaScript da página, depois de carregar: a prévia do link
 * no WhatsApp (e outros robôs que só leem o HTML) não roda o script, então não
 * conta como visualização — antes, o GET da página marcava, e a prévia já
 * deixava o orçamento como visualizado antes de o paciente abrir.
 *
 * Sem sessão (rota pública): o token do orçamento é a credencial. Marca uma
 * vez só, e só orçamento enviado. Quem está logado no VittaDesk (a equipe
 * conferindo o link) não conta.
 */
import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { createClient } from '@/lib/supabase/server'
import { despacharEvento } from '@/lib/automacoes-v2'

export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null) as { token?: unknown } | null
  const token = typeof body?.token === 'string' ? body.token : ''
  if (!UUID.test(token)) return NextResponse.json({ visualizado: false }, { status: 400 })

  const sessao = await createClient()
  const { data: { user } } = await sessao.auth.getUser()
  if (user) return NextResponse.json({ visualizado: false, motivo: 'equipe' })

  const admin = createAdminClient()

  // Uma vez só: o UPDATE condicional é a trava (duas abas ao mesmo tempo
  // marcam uma vez e despacham um evento).
  const { data: marcado } = await admin
    .from('quotes')
    .update({ status: 'visualizado', visualizado_em: new Date().toISOString() })
    .eq('token_publico', token)
    .eq('status', 'enviado')
    .is('visualizado_em', null)
    .select('id, unit_id, lead_id, numero')
    .maybeSingle<{ id: string; unit_id: string; lead_id: string | null; numero: number | null }>()

  if (!marcado) return NextResponse.json({ visualizado: false })

  if (marcado.lead_id) {
    try {
      await despacharEvento(admin, {
        gatilho: 'orcamento_visualizado',
        lead_id: marcado.lead_id,
        unit_id: marcado.unit_id,
        dados_extras: { quote_id: marcado.id, quote_numero: marcado.numero ?? null },
      })
    } catch (e) {
      console.error('[orcamento/visualizado] despacharEvento falhou:', e instanceof Error ? e.message : String(e))
    }
  }

  return NextResponse.json({ visualizado: true })
}
