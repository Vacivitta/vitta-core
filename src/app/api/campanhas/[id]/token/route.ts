/**
 * PUT /api/campanhas/[id]/token — grava ou apaga o token da Meta da campanha.
 *
 * O navegador não lê nem grava campanhas.access_token_meta (migração 167):
 * o token só entra por aqui e só sai no servidor, para a Conversions API.
 * Só o gestor da unidade da campanha (a policy de campanhas já restringe a
 * ele: se a campanha não aparece com a sessão dele, é 404).
 *
 * O token é gravado cifrado (src/lib/meta/token.ts). Sem META_TOKEN_CHAVE no
 * servidor, a rota recusa gravar (503) em vez de guardar em texto puro.
 */

import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { cifraDisponivel, cifrarToken } from '@/lib/meta/token'

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Não autenticado' }, { status: 401 })

  const body = await req.json().catch(() => null) as { token?: unknown } | null
  const bruto = body?.token
  if (bruto !== null && typeof bruto !== 'string') {
    return NextResponse.json({ error: 'token deve ser texto ou null' }, { status: 400 })
  }
  const token = typeof bruto === 'string' ? bruto.trim() : null
  if (token !== null && (token.length < 20 || token.length > 1000 || /\s/.test(token))) {
    return NextResponse.json({ error: 'Token da Meta inválido' }, { status: 400 })
  }

  if (token && !cifraDisponivel()) {
    return NextResponse.json({ error: 'O servidor ainda não tem a chave para guardar o token. Fale com a Infra.' }, { status: 503 })
  }

  const { data: visivel } = await supabase.from('campanhas').select('id').eq('id', id).maybeSingle()
  if (!visivel) return NextResponse.json({ error: 'Campanha não encontrada' }, { status: 404 })

  const { data, error } = await createAdminClient()
    .from('campanhas')
    .update({ access_token_meta: token ? cifrarToken(token) : null })
    .eq('id', id)
    .select('meta_conectada')
    .single()

  if (error) return NextResponse.json({ error: 'Não foi possível salvar o token' }, { status: 500 })
  return NextResponse.json({ meta_conectada: data.meta_conectada })
}
