/**
 * GET /api/automacoes-v2/fluxos          — lista fluxos da unidade
 * POST /api/automacoes-v2/fluxos         — cria fluxo
 *
 * Autenticação: sessão do usuário (createClient). RLS garante que cada um
 * vê só os fluxos da própria unidade.
 */

import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { buscarPerfil } from '@/lib/supabase/perfil'
import type { AutomacaoFluxo } from '@/types/database'

// ── GET ──────────────────────────────────────────────────────────────────────

export async function GET(req: NextRequest) {
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Não autenticado' }, { status: 401 })

  const { data: profile } = await buscarPerfil(supabase, user.id, 'unit_id,perfil')
  if (!profile || (profile as any).perfil === 'atendente') {
    return NextResponse.json({ error: 'Sem permissão' }, { status: 403 })
  }

  const unitId = (profile as any).unit_id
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
  if (!profile || (profile as any).perfil === 'atendente') {
    return NextResponse.json({ error: 'Sem permissão' }, { status: 403 })
  }

  const unitId = (profile as any).unit_id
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
    })
    .select('*')
    .single()

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  return NextResponse.json({ fluxo: data }, { status: 201 })
}
