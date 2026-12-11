/**
 * GET /api/mcp/orcamentos/{id} — o orçamento e os itens (sem o link público
 * do paciente). API de leitura, V2.0-F2.
 */
import { NextResponse } from 'next/server'
import { autenticarApi, erroApi, UUID } from '@/lib/api/autenticar'

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await autenticarApi(req)
  if (!auth.ok) return auth.resposta
  const { supabase, unitId } = auth.ctx
  const { id } = await params
  if (!UUID.test(id)) return erroApi(404, 'orçamento não encontrado')

  const { data: orcamento } = await supabase
    .from('quotes')
    .select('id, lead_id, numero, status, motivo_recusa, responsavel_id, validade_ate, total_calculado, enviado_em, visualizado_em, aceito_em, criado_em, atualizado_em,'
      + ' itens:quote_items(id, product_id, nome_snapshot, valor_snapshot, quantidade, desconto, valor_final)')
    .eq('id', id).eq('unit_id', unitId).maybeSingle()
  if (!orcamento) return erroApi(404, 'orçamento não encontrado')
  return NextResponse.json({ dados: orcamento })
}
