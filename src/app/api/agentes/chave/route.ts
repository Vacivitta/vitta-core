/**
 * GET/PUT /api/agentes/chave — a chave de IA da unidade ativa.
 *
 * O navegador não lê nem grava unidade_configs (migração 167). O GET só diz
 * se há chave (nunca a devolve). O PUT grava cifrada (IA_TOKEN_CHAVE,
 * src/lib/agentes/chave.ts) ou apaga com null; sem a variável no servidor,
 * recusa (503) em vez de guardar em texto puro. Só gestor/admin.
 */
import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { buscarPerfil } from '@/lib/supabase/perfil'
import { isPerfilGestor } from '@/lib/auth/access'
import { cifraDaChaveIA } from '@/lib/agentes/chave'

async function gestorDaUnidade() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { erro: NextResponse.json({ error: 'não autenticado' }, { status: 401 }) }
  const { data: perfil } = await buscarPerfil(supabase, user.id, 'unit_id, perfil')
  if (!perfil?.unit_id || !isPerfilGestor(perfil.perfil)) {
    return { erro: NextResponse.json({ error: 'sem permissão' }, { status: 403 }) }
  }
  return { unitId: perfil.unit_id as string }
}

export async function GET() {
  const g = await gestorDaUnidade()
  if ('erro' in g) return g.erro
  const { data } = await createAdminClient()
    .from('unidade_configs')
    .select('ia_api_key')
    .eq('unit_id', g.unitId)
    .maybeSingle<{ ia_api_key: string | null }>()
  return NextResponse.json({
    configurada: !!data?.ia_api_key,
    cifrada: !!data?.ia_api_key?.startsWith('v1:'),
    pode_gravar: cifraDaChaveIA.disponivel(),
  })
}

export async function PUT(request: Request) {
  const g = await gestorDaUnidade()
  if ('erro' in g) return g.erro

  const body = await request.json().catch(() => null) as { chave?: unknown } | null
  const bruto = body?.chave
  if (bruto !== null && typeof bruto !== 'string') {
    return NextResponse.json({ error: 'chave deve ser texto ou null' }, { status: 400 })
  }
  const chave = typeof bruto === 'string' ? bruto.trim() : null
  if (chave && (chave.length < 20 || chave.length > 300 || /\s/.test(chave))) {
    return NextResponse.json({ error: 'Chave de IA inválida' }, { status: 400 })
  }
  if (chave && !cifraDaChaveIA.disponivel()) {
    return NextResponse.json({ error: 'O servidor ainda não tem a chave para guardar a chave de IA. Fale com a Infra.' }, { status: 503 })
  }

  const { error } = await createAdminClient()
    .from('unidade_configs')
    .upsert(
      { unit_id: g.unitId, ia_api_key: chave ? cifraDaChaveIA.cifrar(chave) : null, atualizado_em: new Date().toISOString() },
      { onConflict: 'unit_id' },
    )
  if (error) return NextResponse.json({ error: 'Não foi possível salvar a chave' }, { status: 500 })
  return NextResponse.json({ configurada: !!chave })
}
