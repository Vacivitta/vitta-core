import { NextResponse } from 'next/server'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { createAdminClient } from '@/lib/supabase/admin'
import { criarLimitador, hashDoToken, jwtDoUsuario, tokenDoCabecalho } from './token'

// ---------------------------------------------------------------------------
// Autenticação da API de leitura (/api/mcp/*, V2.0-F2).
//
// O token é de um usuário e de uma unidade (api_tokens). A cada chamada:
// confere o hash, a validade e a revogação; confere que o usuário ainda é da
// unidade (user_units); e cria um cliente do Supabase com um JWT de 5 minutos
// desse usuário — o banco aplica a RLS dele, como na tela. Toda consulta
// filtra também pela unidade do token.
// ---------------------------------------------------------------------------

export interface ContextoApi {
  supabase: SupabaseClient
  userId: string
  unitId: string
  tokenId: string
}

const limitar = criarLimitador(120)
const USO_MINIMO_MS = 5 * 60_000

export function erroApi(status: number, mensagem: string) {
  return NextResponse.json({ erro: mensagem }, { status })
}

export async function autenticarApi(req: Request): Promise<{ ok: true; ctx: ContextoApi } | { ok: false; resposta: NextResponse }> {
  const token = tokenDoCabecalho(req.headers.get('authorization'))
  if (!token) return { ok: false, resposta: erroApi(401, 'token ausente ou inválido') }

  const segredoJwt = process.env.SUPABASE_JWT_SECRET
  if (!segredoJwt) return { ok: false, resposta: erroApi(503, 'API ainda não configurada no servidor') }

  const admin = createAdminClient()
  const { data: t } = await admin
    .from('api_tokens')
    .select('id, user_id, unit_id, expira_em, revogado_em, ultimo_uso_em')
    .eq('hash', hashDoToken(token))
    .maybeSingle<{ id: string; user_id: string; unit_id: string; expira_em: string | null; revogado_em: string | null; ultimo_uso_em: string | null }>()
  const agora = new Date()
  if (!t || t.revogado_em || (t.expira_em && new Date(t.expira_em) <= agora)) {
    return { ok: false, resposta: erroApi(401, 'token inválido, revogado ou vencido') }
  }
  if (!limitar(t.id, agora.getTime())) {
    return { ok: false, resposta: erroApi(429, 'limite de 120 chamadas por minuto') }
  }

  const { data: vinculo } = await admin
    .from('user_units').select('unit_id').eq('user_id', t.user_id).eq('unit_id', t.unit_id).maybeSingle()
  if (!vinculo) return { ok: false, resposta: erroApi(403, 'o usuário do token não é mais desta unidade') }

  if (!t.ultimo_uso_em || agora.getTime() - new Date(t.ultimo_uso_em).getTime() > USO_MINIMO_MS) {
    await admin.from('api_tokens').update({ ultimo_uso_em: agora.toISOString() }).eq('id', t.id)
  }

  const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    global: { headers: { Authorization: `Bearer ${jwtDoUsuario(t.user_id, segredoJwt, agora)}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  })
  return { ok: true, ctx: { supabase, userId: t.user_id, unitId: t.unit_id, tokenId: t.id } }
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Data ISO válida do parâmetro, ou null. */
export function dataDoParametro(v: string | null): string | null {
  if (!v) return null
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}
