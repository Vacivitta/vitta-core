import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { buscarPerfil } from '@/lib/supabase/perfil'

// ── POST: aprova sugestão ─────────────────────────────────────────────────────

export async function POST(
  _request: Request,
  { params }: { params: { sugestaoId: string } },
) {
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'não autenticado' }, { status: 401 })

  const { data: profile } = await buscarPerfil(supabase, user.id)
  if (!profile) return NextResponse.json({ error: 'sem perfil' }, { status: 403 })

  const sugestaoId = params.sugestaoId

  // Buscar sugestão
  const { data: sugestao } = await supabase
    .from('ia_sugestoes')
    .select('*')
    .eq('id', sugestaoId)
    .single()

  if (!sugestao) return NextResponse.json({ error: 'sugestão não encontrada' }, { status: 404 })
  if (sugestao.unit_id !== profile.unit_id) return NextResponse.json({ error: 'sem permissão' }, { status: 403 })

  // Atualizar status
  const { error } = await supabase
    .from('ia_sugestoes')
    .update({
      status: 'aprovada',
      decidido_por: user.id,
      decidido_em: new Date().toISOString(),
    })
    .eq('id', sugestaoId)
    .eq('status', 'pendente')

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  // TODO: executar a ação via motor V2.0-A

  return NextResponse.json({ ok: true, status: 'aprovada' })
}
