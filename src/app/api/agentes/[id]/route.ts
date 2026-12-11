import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { buscarPerfil } from '@/lib/supabase/perfil'
import type { IaAgenteStatus } from '@/types/database'

// ── GET: agente específico com conhecimento e ações ───────────────────────────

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

  // Carregar agente com modelo e versão
  const { data: agente, error: agenteErr } = await supabase
    .from('ia_agentes')
    .select('*')
    .eq('id', agenteId)
    .single()

  if (agenteErr || !agente) return NextResponse.json({ error: 'agente não encontrado' }, { status: 404 })

  // Verificar permissão (gestor/unidade ou admin)
  if (profile.perfil !== 'admin' && profile.perfil !== 'gestor_vacivitta' && agente.unit_id !== profile.unit_id) {
    return NextResponse.json({ error: 'sem permissão' }, { status: 403 })
  }

  const { data: conhecimento } = await supabase
    .from('ia_agente_conhecimento')
    .select('*')
    .eq('agente_id', agenteId)
    .order('criado_em', { ascending: false })

  const { data: acoes } = await supabase
    .from('ia_agente_acoes')
    .select('*')
    .eq('agente_id', agenteId)

  return NextResponse.json({
    agente,
    conhecimento: conhecimento ?? [],
    acoes: acoes ?? [],
  })
}

// ── PATCH: atualiza agente ─────────────────────────────────────────────────────

export async function PATCH(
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

  // Verificar que o agente pertence à unidade
  const { data: existente } = await supabase
    .from('ia_agentes')
    .select('unit_id, status, modelo_id, funcionamento')
    .eq('id', agenteId)
    .single()

  if (!existente) return NextResponse.json({ error: 'agente não encontrado' }, { status: 404 })
  if (existente.unit_id !== profile.unit_id) return NextResponse.json({ error: 'sem permissão' }, { status: 403 })

  const body = await request.json().catch(() => null)
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'corpo inválido' }, { status: 400 })
  // aprovado_por e aprovado_em não vêm do navegador: são quem aprovou e quando
  const { nome, identidade, instrucoes, funcionamento, sobreposicoes, status, pausado_motivo } = body as {
    nome?: string
    identidade?: Record<string, unknown>
    instrucoes?: string
    funcionamento?: Record<string, unknown>
    sobreposicoes?: Record<string, unknown>
    status?: IaAgenteStatus
    pausado_motivo?: string
  }

  // Agente adotado de um modelo: identidade e instruções são do modelo (mudam
  // com nova versão dele), e as regras também; a unidade ajusta o resto.
  const adotado = !!existente.modelo_id
  if (adotado && (identidade !== undefined || instrucoes !== undefined)) {
    return NextResponse.json({ error: 'identidade e instruções de agente adotado vêm do modelo' }, { status: 400 })
  }
  if (status !== undefined && !['rascunho', 'aprovado', 'pausado', 'desativado'].includes(status)) {
    return NextResponse.json({ error: 'status inválido' }, { status: 400 })
  }

  const updates: Record<string, unknown> = {
    atualizado_em: new Date().toISOString(),
  }

  if (nome !== undefined) updates.nome = nome
  if (identidade !== undefined) updates.identidade = identidade
  if (instrucoes !== undefined) updates.instrucoes = instrucoes
  if (funcionamento !== undefined) {
    const regrasDoModelo = (existente.funcionamento as Record<string, unknown> | null)?.regras
    updates.funcionamento = adotado ? { ...funcionamento, regras: regrasDoModelo } : funcionamento
  }
  if (sobreposicoes !== undefined) updates.sobreposicoes = sobreposicoes
  if (status !== undefined) {
    updates.status = status
    if (status === 'aprovado') {
      updates.aprovado_por = user.id
      updates.aprovado_em = new Date().toISOString()
    }
    if (status === 'pausado') {
      updates.pausado_em = new Date().toISOString()
      updates.pausado_motivo = pausado_motivo
    }
  }

  const { data: agente, error } = await supabase
    .from('ia_agentes')
    .update(updates)
    .eq('id', agenteId)
    .select()
    .single()

  if (error) {
    console.error('[agentes/id]', error.message)
    return NextResponse.json({ error: 'Não foi possível salvar o agente' }, { status: 500 })
  }

  return NextResponse.json({ agente })
}

// ── DELETE: remove agente (rascunho apenas) ───────────────────────────────────

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'não autenticado' }, { status: 401 })

  const { data: profile } = await buscarPerfil(supabase, user.id)
  if (!profile) return NextResponse.json({ error: 'sem perfil' }, { status: 403 })
  if (profile.perfil === 'atendente') return NextResponse.json({ error: 'sem permissão' }, { status: 403 })

  const { id: agenteId } = await params

  // Verificar que é rascunho
  const { data: existente } = await supabase
    .from('ia_agentes')
    .select('unit_id, status')
    .eq('id', agenteId)
    .single()

  if (!existente) return NextResponse.json({ error: 'agente não encontrado' }, { status: 404 })
  if (existente.unit_id !== profile.unit_id) return NextResponse.json({ error: 'sem permissão' }, { status: 403 })
  if (existente.status !== 'rascunho') {
    return NextResponse.json({ error: 'só é possível excluir agentes em rascunho' }, { status: 400 })
  }

  await supabase.from('ia_agente_acoes').delete().eq('agente_id', agenteId)
  await supabase.from('ia_agente_conhecimento').delete().eq('agente_id', agenteId)
  await supabase.from('ia_agentes').delete().eq('id', agenteId)

  return NextResponse.json({ ok: true })
}
