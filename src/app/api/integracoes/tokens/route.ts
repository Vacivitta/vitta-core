/**
 * /api/integracoes/tokens — os tokens de API do usuário logado (V2.0-F2).
 *   GET              lista os tokens dele (sem o hash)
 *   POST {nome, dias?} cria um token para a unidade ativa; devolve o token em
 *                    claro só nesta resposta
 *   DELETE ?id=      revoga um token dele
 * Só gestor/admin cria token: a API lê dados de pacientes fora da tela.
 */
import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { gestorDaUnidade } from '@/lib/api/gestor'
import { gerarToken } from '@/lib/api/token'
import { UUID } from '@/lib/api/autenticar'

const MAX_ATIVOS = 5

export async function GET() {
  const g = await gestorDaUnidade()
  if ('erro' in g) return g.erro
  const { data } = await createAdminClient()
    .from('api_tokens')
    .select('id, unit_id, nome, prefixo, criado_em, expira_em, ultimo_uso_em, revogado_em')
    .eq('user_id', g.userId)
    .order('criado_em', { ascending: false })
  return NextResponse.json({ tokens: data ?? [] })
}

export async function POST(req: Request) {
  const g = await gestorDaUnidade()
  if ('erro' in g) return g.erro
  const body = await req.json().catch(() => null) as { nome?: unknown; dias?: unknown } | null
  const nome = typeof body?.nome === 'string' ? body.nome.trim() : ''
  if (!nome || nome.length > 80) return NextResponse.json({ error: 'Dê um nome ao token (até 80 caracteres)' }, { status: 400 })
  const dias = body?.dias === undefined || body?.dias === null ? 365 : Number(body.dias)
  if (!Number.isInteger(dias) || dias < 1 || dias > 365) {
    return NextResponse.json({ error: 'A validade vai de 1 a 365 dias' }, { status: 400 })
  }

  const admin = createAdminClient()
  const agora = new Date()
  const { count } = await admin.from('api_tokens')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', g.userId).is('revogado_em', null).gt('expira_em', agora.toISOString())
  if ((count ?? 0) >= MAX_ATIVOS) {
    return NextResponse.json({ error: `Você já tem ${MAX_ATIVOS} tokens ativos. Revogue um antes.` }, { status: 409 })
  }

  const { token, prefixo, hash } = gerarToken()
  const { data, error } = await admin.from('api_tokens').insert({
    user_id: g.userId, unit_id: g.unitId, nome, prefixo, hash,
    expira_em: new Date(agora.getTime() + dias * 86_400_000).toISOString(),
  }).select('id, unit_id, nome, prefixo, criado_em, expira_em, ultimo_uso_em, revogado_em').single()
  if (error) return NextResponse.json({ error: 'Não foi possível criar o token' }, { status: 500 })
  return NextResponse.json({ token, registro: data }, { status: 201 })
}

export async function DELETE(req: Request) {
  const g = await gestorDaUnidade()
  if ('erro' in g) return g.erro
  const id = new URL(req.url).searchParams.get('id') ?? ''
  if (!UUID.test(id)) return NextResponse.json({ error: 'id inválido' }, { status: 400 })
  const { data } = await createAdminClient().from('api_tokens')
    .update({ revogado_em: new Date().toISOString() })
    .eq('id', id).eq('user_id', g.userId).is('revogado_em', null)
    .select('id').maybeSingle()
  if (!data) return NextResponse.json({ error: 'Token não encontrado ou já revogado' }, { status: 404 })
  return NextResponse.json({ ok: true })
}
