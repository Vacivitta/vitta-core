import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { buscarPerfil } from '@/lib/supabase/perfil'
import { executarAcao } from '@/lib/automacoes-v2/acoes'
import type { AcaoAutomacao, ContextoExecucao } from '@/lib/automacoes-v2/tipos'
import type { ContextoAcao } from '@/lib/automacoes-v2/acoes'

// ── POST: aprova sugestão ─────────────────────────────────────────────────────

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ sugestaoId: string }> },
) {
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'não autenticado' }, { status: 401 })

  const { data: profile } = await buscarPerfil(supabase, user.id)
  if (!profile) return NextResponse.json({ error: 'sem perfil' }, { status: 403 })

  const { sugestaoId } = await params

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

  // Executar a ação via motor V2.0-A
  const resultado = await executarAcaoAprovada(supabase, sugestao)

  // Atualizar sugestão com o resultado
  await supabase
    .from('ia_sugestoes')
    .update({
      status: resultado.ok ? 'executada' : 'recusada',
    })
    .eq('id', sugestaoId)

  return NextResponse.json({
    ok: true,
    status: 'aprovada',
    executada: resultado.ok,
    erro: resultado.erro,
  })
}

// ── Executar ação aprovada ───────────────────────────────────────────────────────

async function executarAcaoAprovada(
  supabase: Awaited<ReturnType<typeof createClient>>,
  sugestao: { acao: string; parametros: Record<string, unknown>; lead_id: string; unit_id: string },
): Promise<{ ok: boolean; erro?: string }> {
  const acaoAutomacao: AcaoAutomacao = {
    tipo: sugestao.acao as AcaoAutomacao['tipo'],
    params: sugestao.parametros,
  }

  const contexto: ContextoExecucao = {
    unit_id: sugestao.unit_id,
    lead_id: sugestao.lead_id,
    conversation_id: null,
    // Aprovada por uma pessoa, mas proposta pelo agente: a ação roda, e a
    // cascata dela não manda mensagem ao paciente.
    origem: 'agente_aprovado',
    dados_extras: { origem: 'sugestao_agente' },
  }

  const exec: ContextoAcao = {
    fluxo_id: 'sugestao',
    gatilho: 'mensagem_recebida',
    profundidade: 0,
  }

  try {
    const resultado = await executarAcao(supabase, acaoAutomacao, contexto, exec)
    return { ok: resultado.ok, erro: resultado.erro }
  } catch (err) {
    return { ok: false, erro: err instanceof Error ? err.message : 'erro desconhecido' }
  }
}
