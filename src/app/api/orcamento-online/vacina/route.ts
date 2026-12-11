/**
 * PUT /api/orcamento-online/vacina — como uma vacina aparece na página do
 * orçamento (nome curto, marca, foto, descrição, "protege contra"...).
 * Body: { id, ...campos }. Só gestor/admin, e só produto da unidade ativa.
 * O nome do produto, o preço e o tipo não mudam por aqui.
 */
import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { gestorDaUnidade } from '@/lib/orcamento-online/gestor'
import { validarVacina } from '@/lib/orcamento-online/config'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function PUT(req: Request) {
  const g = await gestorDaUnidade()
  if ('erro' in g) return g.erro
  const corpo = await req.json().catch(() => null) as Record<string, unknown> | null
  const id = typeof corpo?.id === 'string' ? corpo.id : ''
  if (!corpo || !UUID.test(id)) return NextResponse.json({ error: 'id inválido' }, { status: 400 })

  const v = validarVacina(corpo)
  if (!v.ok) return NextResponse.json({ error: v.erro }, { status: 400 })

  const { data, error } = await createAdminClient()
    .from('products')
    .update(v.valor)
    .eq('id', id)
    .eq('unit_id', g.unitId)
    .select('id, nome, nome_exibicao, marca, categoria, cor, descricao, protege_contra, aplicacao, tipo_vacina, imagem, imagem_fit')
    .maybeSingle()
  if (error) return NextResponse.json({ error: 'Não foi possível salvar a vacina' }, { status: 500 })
  if (!data) return NextResponse.json({ error: 'Vacina não encontrada nesta unidade' }, { status: 404 })
  return NextResponse.json({ vacina: data })
}
