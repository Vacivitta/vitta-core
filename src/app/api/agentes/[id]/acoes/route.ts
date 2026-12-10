import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { buscarPerfil } from '@/lib/supabase/perfil'
import type { IaAcaoNivel } from '@/types/database'

// ── GET: ações permitidas do agente ───────────────────────────────────────────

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

  const { data: agente } = await supabase
    .from('ia_agentes')
    .select('unit_id')
    .eq('id', agenteId)
    .single()

  if (!agente || agente.unit_id !== profile.unit_id) {
    return NextResponse.json({ error: 'sem permissão' }, { status: 403 })
  }

  const { data: acoes } = await supabase
    .from('ia_agente_acoes')
    .select('*')
    .eq('agente_id', agenteId)
    .order('acao')

  return NextResponse.json({ acoes: acoes ?? [] })
}

// ── PUT: substitui ações permitidas ──────────────────────────────────────────

export async function PUT(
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

  const { data: agente } = await supabase
    .from('ia_agentes')
    .select('unit_id')
    .eq('id', agenteId)
    .single()

  if (!agente || agente.unit_id !== profile.unit_id) {
    return NextResponse.json({ error: 'sem permissão' }, { status: 403 })
  }

  const body = await request.json()
  const acoes = body.acoes as { acao: string; nivel: IaAcaoNivel }[]

  if (!Array.isArray(acoes)) {
    return NextResponse.json({ error: 'acoes deve ser um array' }, { status: 400 })
  }

  // Validar ações e níveis
  const ACOES_VALIDAS = [
    'mover_etapa', 'marcar_perdido', 'enviar_modelo', 'adicionar_tag',
    'remover_tag', 'atribuir', 'notificar', 'abrir_ganho', 'abrir_perdido',
    'criar_tarefa', 'aguardar', 'ramificar', 'executar_fluxo',
  ]
  const NIVEIS_VALIDOS: IaAcaoNivel[] = ['observar', 'sugerir', 'executar']

  for (const a of acoes) {
    if (!ACOES_VALIDAS.includes(a.acao)) {
      return NextResponse.json({ error: `ação inválida: ${a.acao}` }, { status: 400 })
    }
    if (!NIVEIS_VALIDOS.includes(a.nivel)) {
      return NextResponse.json({ error: `nível inválido: ${a.nivel}` }, { status: 400 })
    }
    // Travas: ações que falam com o paciente nunca são executáveis
    if (a.acao === 'enviar_modelo' && a.nivel === 'executar') {
      return NextResponse.json({ error: 'enviar_modelo não pode ter nível executar' }, { status: 400 })
    }
    if (a.acao === 'executar_fluxo' && a.nivel === 'executar') {
      return NextResponse.json({ error: 'executar_fluxo não pode ter nível executar' }, { status: 400 })
    }
  }

  // Remover ações antigas e inserir novas
  await supabase.from('ia_agente_acoes').delete().eq('agente_id', agenteId)

  const inserts = acoes.map(a => ({
    agente_id: agenteId,
    acao: a.acao,
    nivel: a.nivel,
  }))

  const { data, error } = await supabase
    .from('ia_agente_acoes')
    .insert(inserts)
    .select()

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  return NextResponse.json({ acoes: data ?? [] })
}
