/**
 * POST /api/orcamento/validade — a equipe estende a validade do orçamento.
 * Body: { quote_id, dias }  (1 a 90 dias a partir de hoje, no fuso de Brasília)
 *
 * O link continua o mesmo (mesmo token_publico). Um orçamento expirado volta
 * ao status que tinha antes de vencer — visualizado, enviado ou rascunho,
 * pelas datas que ele guarda — e a página deixa de mostrar "expirado".
 * Aceito e recusado não mudam de status: só ganham a data nova.
 *
 * Exige sessão; o orçamento precisa ser visível pela RLS do usuário.
 */
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { partesBR } from '@/lib/datas-br'

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null) as { quote_id?: unknown; dias?: unknown } | null
  const quoteId = typeof body?.quote_id === 'string' ? body.quote_id : ''
  const dias = Number(body?.dias)
  if (!quoteId || !Number.isInteger(dias) || dias < 1 || dias > 90) {
    return NextResponse.json({ error: 'Informe o orçamento e de 1 a 90 dias.' }, { status: 400 })
  }

  const sessao = await createClient()
  const { data: { user } } = await sessao.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Não autorizado' }, { status: 401 })

  const { data: visivel } = await sessao.from('quotes').select('id').eq('id', quoteId).maybeSingle()
  if (!visivel) return NextResponse.json({ error: 'Orçamento não encontrado' }, { status: 404 })

  const admin = createAdminClient()
  const { data: quote } = await admin
    .from('quotes')
    .select('id, status, enviado_em, visualizado_em')
    .eq('id', quoteId)
    .single<{ id: string; status: string; enviado_em: string | null; visualizado_em: string | null }>()
  if (!quote) return NextResponse.json({ error: 'Orçamento não encontrado' }, { status: 404 })

  const { ano, mes, dia } = partesBR(new Date())
  const fim = new Date(Date.UTC(ano, mes - 1, dia + dias))
  const validadeAte = fim.toISOString().slice(0, 10)

  const campos: Record<string, unknown> = { validade_ate: validadeAte }
  if (quote.status === 'expirado') {
    campos.status = quote.visualizado_em ? 'visualizado' : quote.enviado_em ? 'enviado' : 'rascunho'
  }

  const { error } = await admin.from('quotes').update(campos).eq('id', quoteId)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  return NextResponse.json({ validade_ate: validadeAte, status: campos.status ?? quote.status })
}
