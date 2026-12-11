/**
 * PUT /api/orcamento-online/unidade — dados da unidade ativa que a página
 * pública do orçamento mostra (endereço, telefone, WhatsApp, rotas, CNPJ,
 * foto). Só gestor/admin da unidade.
 *
 * Gravar em units é só do admin pela RLS; esta rota usa o cliente admin
 * depois de conferir o perfil, e só mexe nas colunas da página: nome, tipo,
 * fuso, cor e o resto da configuração da unidade não passam por aqui.
 */
import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { gestorDaUnidade } from '@/lib/orcamento-online/gestor'
import { validarUnidade } from '@/lib/orcamento-online/config'

export async function PUT(req: Request) {
  const g = await gestorDaUnidade()
  if ('erro' in g) return g.erro
  const corpo = await req.json().catch(() => null) as Record<string, unknown> | null
  if (!corpo || typeof corpo !== 'object') return NextResponse.json({ error: 'corpo inválido' }, { status: 400 })

  const v = validarUnidade(corpo)
  if (!v.ok) return NextResponse.json({ error: v.erro }, { status: 400 })

  const { data, error } = await createAdminClient()
    .from('units')
    .update(v.valor)
    .eq('id', g.unitId)
    .select('id, endereco, complemento, bairro, cep, telefone, telefone_link, whatsapp, whatsapp_numero, usa_central_whatsapp, mapa_link, cnpj, foto')
    .single()
  if (error) return NextResponse.json({ error: 'Não foi possível salvar a unidade' }, { status: 500 })
  return NextResponse.json({ unidade: data })
}
