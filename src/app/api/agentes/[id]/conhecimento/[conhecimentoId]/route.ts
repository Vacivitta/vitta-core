import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { buscarPerfil } from '@/lib/supabase/perfil'
import type { IaConhecimentoTipo } from '@/types/database'

// ── PATCH: atualiza item de conhecimento ──────────────────────────────────────

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string; conhecimentoId: string }> },
) {
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'não autenticado' }, { status: 401 })

  const { data: profile } = await buscarPerfil(supabase, user.id)
  if (!profile) return NextResponse.json({ error: 'sem perfil' }, { status: 403 })
  if (profile.perfil === 'atendente') return NextResponse.json({ error: 'sem permissão' }, { status: 403 })

  const { id: agenteId } = await params
  const { conhecimentoId } = await params

  const { data: agente } = await supabase
    .from('ia_agentes')
    .select('unit_id')
    .eq('id', agenteId)
    .single()

  if (!agente || agente.unit_id !== profile.unit_id) {
    return NextResponse.json({ error: 'sem permissão' }, { status: 403 })
  }

  const body = await request.json()
  const { titulo, conteudo, tipo, ativo } = body as {
    titulo?: string
    conteudo?: string
    tipo?: IaConhecimentoTipo
    ativo?: boolean
  }

  const updates: Record<string, unknown> = { atualizado_em: new Date().toISOString() }
  if (titulo !== undefined) updates.titulo = titulo
  if (conteudo !== undefined) updates.conteudo = conteudo
  if (tipo !== undefined) updates.tipo = tipo
  if (ativo !== undefined) updates.ativo = ativo

  const { data: item, error } = await supabase
    .from('ia_agente_conhecimento')
    .update(updates)
    .eq('id', conhecimentoId)
    .eq('agente_id', agenteId)
    .select()
    .single()

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  return NextResponse.json({ conhecimento: item })
}

// ── DELETE: remove item de conhecimento ───────────────────────────────────────

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string; conhecimentoId: string }> },
) {
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'não autenticado' }, { status: 401 })

  const { data: profile } = await buscarPerfil(supabase, user.id)
  if (!profile) return NextResponse.json({ error: 'sem perfil' }, { status: 403 })

  const { id: agenteId } = await params
  const { conhecimentoId } = await params

  const { data: agente } = await supabase
    .from('ia_agentes')
    .select('unit_id')
    .eq('id', agenteId)
    .single()

  if (!agente || agente.unit_id !== profile.unit_id) {
    return NextResponse.json({ error: 'sem permissão' }, { status: 403 })
  }

  const { error } = await supabase
    .from('ia_agente_conhecimento')
    .delete()
    .eq('id', conhecimentoId)
    .eq('agente_id', agenteId)

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  return NextResponse.json({ ok: true })
}
