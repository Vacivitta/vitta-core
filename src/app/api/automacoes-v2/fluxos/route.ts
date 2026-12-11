/**
 * GET /api/automacoes-v2/fluxos          — lista fluxos da unidade
 * POST /api/automacoes-v2/fluxos         — cria fluxo
 * PUT /api/automacoes-v2/fluxos          — atualiza fluxo
 * DELETE /api/automacoes-v2/fluxos       — remove fluxo
 *
 * Autenticação: sessão do usuário (createClient). RLS garante que cada um
 * vê só os fluxos da própria unidade.
 */

import { randomBytes } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { buscarPerfil } from '@/lib/supabase/perfil'
import type { AutomacaoFluxo } from '@/types/database'

/** 24 bytes em hexadecimal (o formato que a 166 exige). */
function novoTokenWebhook(): string {
  return randomBytes(24).toString('hex')
}

// ── GET ──────────────────────────────────────────────────────────────────────

export async function GET(req: NextRequest) {
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Não autenticado' }, { status: 401 })

  const { data: profile } = await buscarPerfil(supabase, user.id, 'unit_id,perfil')
  if (!profile || profile.perfil === 'atendente') {
    return NextResponse.json({ error: 'Sem permissão' }, { status: 403 })
  }

  const unitId = profile.unit_id
  if (!unitId) return NextResponse.json({ fluxos: [] })

  const { data: fluxos } = await supabase
    .from('automacao_fluxos')
    .select('*')
    .eq('unit_id', unitId)
    .order('criado_em', { ascending: false })

  return NextResponse.json({ fluxos: (fluxos ?? []) as unknown as AutomacaoFluxo[] })
}

// ── POST ─────────────────────────────────────────────────────────────────────

export async function POST(req: NextRequest) {
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Não autenticado' }, { status: 401 })

  const { data: profile } = await buscarPerfil(supabase, user.id, 'unit_id,perfil')
  if (!profile || profile.perfil === 'atendente') {
    return NextResponse.json({ error: 'Sem permissão' }, { status: 403 })
  }

  const unitId = profile.unit_id
  if (!unitId) return NextResponse.json({ error: 'Sem unidade' }, { status: 400 })

  let body: {
    nome: string
    ativo?: boolean
    definicao: {
      trigger: string
      condicoes: unknown[]
      acoes: unknown[]
      config?: { loop_max?: number; paralelo?: boolean }
    }
  }

  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Body inválido' }, { status: 400 })
  }

  const { nome, ativo = true, definicao } = body

  if (!nome?.trim() || !definicao?.trigger) {
    return NextResponse.json({ error: 'nome e definicao.trigger são obrigatórios' }, { status: 400 })
  }

  const isWebhook = definicao.trigger === 'webhook'

  const { data, error } = await supabase
    .from('automacao_fluxos')
    .insert({
      unit_id: unitId,
      nome: nome.trim(),
      ativo,
      definicao: {
        ...definicao,
        config: definicao.config ?? { loop_max: 10, paralelo: false },
      },
      criado_por: user.id,
      ...(isWebhook ? { webhook_token: novoTokenWebhook() } : {}),
    })
    .select('*')
    .single()

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  return NextResponse.json({ fluxo: data }, { status: 201 })
}

// ── PUT ───────────────────────────────────────────────────────────────────────

export async function PUT(req: NextRequest) {
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Não autenticado' }, { status: 401 })

  const { data: profile } = await buscarPerfil(supabase, user.id, 'unit_id,perfil')
  if (!profile || profile.perfil === 'atendente') {
    return NextResponse.json({ error: 'Sem permissão' }, { status: 403 })
  }

  const unitId = profile.unit_id
  if (!unitId) return NextResponse.json({ error: 'Sem unidade' }, { status: 400 })

  let body: {
    id: string
    nome?: string
    ativo?: boolean
    definicao?: {
      trigger: string
      condicoes: unknown[]
      acoes: unknown[]
      config?: { loop_max?: number; paralelo?: boolean }
    }
  }

  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Body inválido' }, { status: 400 })
  }

  const { id, nome, ativo, definicao } = body
  if (!id) return NextResponse.json({ error: 'id é obrigatório' }, { status: 400 })

  const updateData: Record<string, unknown> = { atualizado_em: new Date().toISOString() }
  if (nome !== undefined) updateData.nome = nome.trim()
  if (ativo !== undefined) updateData.ativo = ativo
  if (definicao) {
    updateData.definicao = {
      ...definicao,
      config: definicao.config ?? { loop_max: 10, paralelo: false },
    }
  }

  // O token do webhook nasce uma vez e não muda ao salvar: a URL já
  // configurada no sistema externo continua valendo.
  if (definicao?.trigger === 'webhook') {
    const { data: atual } = await supabase
      .from('automacao_fluxos')
      .select('webhook_token')
      .eq('id', id)
      .eq('unit_id', unitId)
      .maybeSingle()
    if (!atual) return NextResponse.json({ error: 'Fluxo não encontrado' }, { status: 404 })
    if (!atual.webhook_token) updateData.webhook_token = novoTokenWebhook()
  }

  const { data, error } = await supabase
    .from('automacao_fluxos')
    .update(updateData)
    .eq('id', id)
    .eq('unit_id', unitId)
    .select('*')
    .single()

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  return NextResponse.json({ fluxo: data })
}

// ── DELETE ────────────────────────────────────────────────────────────────────

export async function DELETE(req: NextRequest) {
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Não autenticado' }, { status: 401 })

  const { data: profile } = await buscarPerfil(supabase, user.id, 'unit_id,perfil')
  if (!profile || profile.perfil === 'atendente') {
    return NextResponse.json({ error: 'Sem permissão' }, { status: 403 })
  }

  const unitId = profile.unit_id
  if (!unitId) return NextResponse.json({ error: 'Sem unidade' }, { status: 400 })

  const { searchParams } = new URL(req.url)
  const id = searchParams.get('id')
  if (!id) return NextResponse.json({ error: 'id é obrigatório' }, { status: 400 })

  const { error } = await supabase
    .from('automacao_fluxos')
    .delete()
    .eq('id', id)
    .eq('unit_id', unitId)

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  return NextResponse.json({ ok: true })
}
