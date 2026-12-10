import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { buscarPerfil } from '@/lib/supabase/perfil'
import type { IaConhecimentoTipo } from '@/types/database'

// ── GET: conhecimento do agente ───────────────────────────────────────────────

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'não autenticado' }, { status: 401 })

  const { data: profile } = await buscarPerfil(supabase, user.id)
  if (!profile) return NextResponse.json({ error: 'sem perfil' }, { status: 403 })

  const { id: agenteId } = await params

  // Verificar acesso ao agente
  const { data: agente } = await supabase
    .from('ia_agentes')
    .select('unit_id')
    .eq('id', agenteId)
    .single()

  if (!agente || agente.unit_id !== profile.unit_id) {
    return NextResponse.json({ error: 'sem permissão' }, { status: 403 })
  }

  const { data: conhecimento } = await supabase
    .from('ia_agente_conhecimento')
    .select('*')
    .eq('agente_id', agenteId)
    .order('criado_em', { ascending: false })

  return NextResponse.json({ conhecimento: conhecimento ?? [] })
}

// ── POST: adiciona conhecimento ───────────────────────────────────────────────

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'não autenticado' }, { status: 401 })

  const { data: profile } = await buscarPerfil(supabase, user.id)
  if (!profile) return NextResponse.json({ error: 'sem perfil' }, { status: 403 })
  if (profile.perfil === 'atendente') return NextResponse.json({ error: 'sem permissão' }, { status: 403 })

  const { id: agenteId } = await params

  // Verificar acesso
  const { data: agente } = await supabase
    .from('ia_agentes')
    .select('unit_id')
    .eq('id', agenteId)
    .single()

  if (!agente || agente.unit_id !== profile.unit_id) {
    return NextResponse.json({ error: 'sem permissão' }, { status: 403 })
  }

  const body = await request.json()
  const { titulo, conteudo, tipo } = body as {
    titulo: string
    conteudo: string
    tipo?: IaConhecimentoTipo
  }

  if (!titulo || !conteudo) {
    return NextResponse.json({ error: 'título e conteúdo são obrigatórios' }, { status: 400 })
  }

  const { data: item, error } = await supabase
    .from('ia_agente_conhecimento')
    .insert({
      agente_id: agenteId,
      titulo,
      conteudo,
      tipo: tipo ?? 'geral',
      ativo: true,
    })
    .select()
    .single()

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  return NextResponse.json({ conhecimento: item }, { status: 201 })
}
