import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { buscarPerfil } from '@/lib/supabase/perfil'

// ── POST: alterna feature flag IA_ATIVA ───────────────────────────────────────

export async function POST(request: Request) {
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'não autenticado' }, { status: 401 })

  const { data: profile } = await buscarPerfil(supabase, user.id)
  if (!profile) return NextResponse.json({ error: 'sem perfil' }, { status: 403 })
  if (profile.perfil === 'atendente') return NextResponse.json({ error: 'sem permissão' }, { status: 403 })

  const body = await request.json().catch(() => null) as { ativo?: unknown } | null
  if (typeof body?.ativo !== 'boolean') {
    return NextResponse.json({ error: 'ativo deve ser true ou false' }, { status: 400 })
  }
  const ativo = body.ativo

  const unitId = profile.unit_id
  if (!unitId) return NextResponse.json({ error: 'sem unidade' }, { status: 400 })

  // unit_features é só leitura para a sessão (migração 159): o servidor grava,
  // depois de conferir acima que é gestor da unidade.
  const { error } = await createAdminClient()
    .from('unit_features')
    .upsert({ unit_id: unitId, flag: 'IA_ATIVA', ativo }, { onConflict: 'unit_id,flag' })

  if (error) return NextResponse.json({ error: 'Não foi possível salvar' }, { status: 500 })

  return NextResponse.json({ ok: true, ativo })
}
