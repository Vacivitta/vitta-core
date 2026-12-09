import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { buscarPerfil } from '@/lib/supabase/perfil'

// ── POST: alterna feature flag IA_ATIVA ───────────────────────────────────────

export async function POST(request: Request) {
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'não autenticado' }, { status: 401 })

  const { data: profile } = await buscarPerfil(supabase, user.id)
  if (!profile) return NextResponse.json({ error: 'sem perfil' }, { status: 403 })
  if (profile.perfil === 'atendente') return NextResponse.json({ error: 'sem permissão' }, { status: 403 })

  const body = await request.json()
  const { ativo } = body as { ativo: boolean }

  const unitId = profile.unit_id ?? ''

  // Upsert na feature flag
  const { error } = await supabase
    .from('unit_features')
    .upsert({ unit_id: unitId, flag: 'IA_ATIVA', ativo }, { onConflict: 'unit_id,flag' })

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  return NextResponse.json({ ok: true, ativo })
}
