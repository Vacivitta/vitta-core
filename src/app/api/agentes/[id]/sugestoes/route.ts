import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { buscarPerfil } from '@/lib/supabase/perfil'
import type { IaSugestao } from '@/types/database'

// ── GET: sugestões de um agente ───────────────────────────────────────────────

export async function GET(
  _request: Request,
  { params }: { params: { id: string } },
) {
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'não autenticado' }, { status: 401 })

  const { data: profile } = await buscarPerfil(supabase, user.id)
  if (!profile) return NextResponse.json({ error: 'sem perfil' }, { status: 403 })

  const agenteId = params.id

  const { data: agente } = await supabase
    .from('ia_agentes')
    .select('unit_id')
    .eq('id', agenteId)
    .single()

  if (!agente || agente.unit_id !== profile.unit_id) {
    return NextResponse.json({ error: 'sem permissão' }, { status: 403 })
  }

  const { data: sugestoes } = await supabase
    .from('ia_sugestoes')
    .select('*')
    .eq('agente_id', agenteId)
    .order('criado_em', { ascending: false })

  return NextResponse.json({ sugestoes: sugestoes ?? [] })
}
