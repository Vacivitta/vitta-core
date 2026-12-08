/**
 * PUT /api/automacoes-v2/fluxos/[id]    — atualiza fluxo
 * DELETE /api/automacoes-v2/fluxos/[id] — remove fluxo
 *
 * Autenticação: sessão do usuário. RLS restringe à própria unidade.
 */

import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { buscarPerfil } from '@/lib/supabase/perfil'

// ── Helpers ──────────────────────────────────────────────────────────────────

async function usuarioAutorizado(req: NextRequest, supabase: Awaited<ReturnType<typeof createClient>>) {
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return null

  const { data } = await buscarPerfil(supabase, user.id, 'unit_id,perfil')
  if (!data || (data as any).perfil === 'atendente') return null

  return { user, unitId: (data as any).unit_id }
}

// ── PUT ──────────────────────────────────────────────────────────────────────

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id: fluxoId } = await params
    const supabase = await createClient()
    const auth = await usuarioAutorizado(req, supabase)

    if (!auth?.unitId) {
      return NextResponse.json({ error: 'Sem permissão' }, { status: 403 })
    }

    let body: {
      nome?: string
      ativo?: boolean
      definicao?: {
        trigger?: string
        condicoes?: unknown[]
        acoes?: unknown[]
        config?: { loop_max?: number; paralelo?: boolean }
      }
    }

    try {
      body = await req.json()
    } catch {
      return NextResponse.json({ error: 'Body inválido' }, { status: 400 })
    }

    if (body.nome !== undefined) body.nome = body.nome.trim()

    const { data, error } = await supabase
      .from('automacao_fluxos')
      .update(body)
      .eq('id', fluxoId)
      .eq('unit_id', auth.unitId)
      .select('*')
      .single()

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 })
    }

    return NextResponse.json({ fluxo: data })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}

// ── DELETE ───────────────────────────────────────────────────────────────────

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id: fluxoId } = await params
    const supabase = await createClient()
    const auth = await usuarioAutorizado(req, supabase)

    if (!auth?.unitId) {
      return NextResponse.json({ error: 'Sem permissão' }, { status: 403 })
    }

    const { error } = await supabase
      .from('automacao_fluxos')
      .delete()
      .eq('id', fluxoId)
      .eq('unit_id', auth.unitId)

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 })
    }

    return NextResponse.json({ ok: true })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
