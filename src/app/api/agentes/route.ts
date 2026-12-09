import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { buscarPerfil } from '@/lib/supabase/perfil'
import type { IaAgente, IaAgenteConhecimento, IaAgenteAcao, IaModelo, IaSugestao, IaAgenteTipo } from '@/types/database'

// ── GET: lista agentes da unidade ─────────────────────────────────────────────

export async function GET() {
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'não autenticado' }, { status: 401 })

  const { data: profile } = await buscarPerfil(supabase, user.id)
  if (!profile) return NextResponse.json({ error: 'sem perfil' }, { status: 403 })
  if (profile.perfil === 'atendente') return NextResponse.json({ error: 'sem permissão' }, { status: 403 })

  const unitId = profile.unit_id ?? ''

  const { data: agentes } = await supabase
    .from('ia_agentes')
    .select('*')
    .eq('unit_id', unitId)
    .order('criado_em', { ascending: false })

  return NextResponse.json({ agentes: agentes ?? [] })
}

// ── POST: cria agente ─────────────────────────────────────────────────────────

export async function POST(request: Request) {
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'não autenticado' }, { status: 401 })

  const { data: profile } = await buscarPerfil(supabase, user.id)
  if (!profile) return NextResponse.json({ error: 'sem perfil' }, { status: 403 })
  if (profile.perfil === 'atendente') return NextResponse.json({ error: 'sem permissão' }, { status: 403 })

  const body = await request.json()
  const { nome, tipo, instrucoes, funcionamento } = body as {
    nome: string
    tipo: IaAgenteTipo
    instrucoes: string
    funcionamento: Record<string, unknown>
  }

  if (!nome || !tipo) {
    return NextResponse.json({ error: 'nome e tipo são obrigatórios' }, { status: 400 })
  }

  const unitId = profile.unit_id ?? ''

  const { data: agente, error } = await supabase
    .from('ia_agentes')
    .insert({
      unit_id: unitId,
      tipo,
      nome,
      instrucoes: instrucoes ?? '',
      funcionamento: funcionamento ?? {},
      status: 'rascunho',
      versao: 1,
      criado_por: user.id,
    })
    .select()
    .single()

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  return NextResponse.json({ agente }, { status: 201 })
}
