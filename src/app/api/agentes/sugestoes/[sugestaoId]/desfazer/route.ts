import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { buscarPerfil } from '@/lib/supabase/perfil'
import { isFlagAtiva } from '@/lib/feature-flags'

// ── POST: criar sugestão de desfazer ação executada pelo agente ─────────────────

export async function POST(
  _request: Request,
  { params }: { params: { sugestaoId: string } },
) {
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'não autenticado' }, { status: 401 })

  const { data: profile } = await buscarPerfil(supabase, user.id)
  if (!profile) return NextResponse.json({ error: 'sem perfil' }, { status: 403 })
  if (profile.perfil === 'atendente') return NextResponse.json({ error: 'sem permissão' }, { status: 403 })

  const sugestaoId = params.sugestaoId

  // Buscar sugestão original
  const { data: sugestao, error: sugErr } = await supabase
    .from('ia_sugestoes')
    .select('*')
    .eq('id', sugestaoId)
    .single()

  if (sugErr || !sugestao) {
    return NextResponse.json({ error: 'sugestão não encontrada' }, { status: 404 })
  }

  if (sugestao.unit_id !== profile.unit_id) {
    return NextResponse.json({ error: 'sem permissão' }, { status: 403 })
  }

  if (sugestao.status !== 'executada') {
    return NextResponse.json({ error: 'só ações executadas podem ser desfeitas' }, { status: 400 })
  }

  const unitId = sugestao.unit_id
  const iaAtiva = await isFlagAtiva('IA_ATIVA', supabase, unitId)
  if (!iaAtiva) {
    return NextResponse.json({ error: 'IA não ativada para esta unidade' }, { status: 403 })
  }

  // Mapear ação original para ação de reversão
  const reversao = mapearReversao(sugestao.acao, sugestao.parametros)
  if (!reversao) {
    return NextResponse.json({ error: 'ação não suporta reversão' }, { status: 400 })
  }

  // Criar sugestão de reversão
  const { data: novaSugestao, error: insertErr } = await supabase
    .from('ia_sugestoes')
    .insert({
      execucao_id: sugestao.execucao_id,
      agente_id: sugestao.agente_id,
      unit_id: unitId,
      lead_id: sugestao.lead_id,
      acao: reversao.acao,
      parametros: reversao.params,
      motivo: `Reversão de "${sugestao.acao}" executada em ${new Date(sugestao.decidido_em).toLocaleString('pt-BR')}`,
      status: 'pendente',
    })
    .select('id')
    .single()

  if (insertErr || !novaSugestao) {
    return NextResponse.json({ error: insertErr?.message ?? 'falha ao criar reversão' }, { status: 500 })
  }

  // Notificar o responsável pelo lead
  const { data: lead } = await supabase
    .from('leads')
    .select('atribuido_para')
    .eq('id', sugestao.lead_id)
    .single()

  if (lead?.atribuido_para) {
    const { data: perfilResp } = await buscarPerfil(supabase, lead.atribuido_para, 'unit_id')
    if (perfilResp.data) {
      await supabase.from('notifications').insert({
        user_id: lead.atribuido_para,
        unit_id: perfilResp.data.unit_id,
        modulo: 'agentes_ia',
        titulo: 'Reversão sugerida pelo Monitor',
        mensagem: `O Monitor sugere desfazer "${sugestao.acao}": ${sugestao.motivo}`,
        link: `/configuracoes/agentes?sugestao=${novaSugestao.id}`,
        lido: false,
      })
    }
  }

  return NextResponse.json({ ok: true, sugestao: novaSugestao })
}

// ── Mapear ação para reversão ───────────────────────────────────────────────────

function mapearReversao(
  acao: string,
  params: Record<string, unknown>,
): { acao: string; params: Record<string, unknown> } | null {
  switch (acao) {
    case 'mover_etapa':
      return { acao: 'mover_etapa', params: { etapa_id: String(params.stage_id_anterior ?? '') } }

    case 'marcar_perdido':
    case 'abrir_perdido':
      return { acao: 'reabrir_lead', params: { stage_id: String(params.stage_id_anterior ?? '') } }

    case 'abrir_ganho':
      return { acao: 'reabrir_lead', params: { stage_id: String(params.stage_id_anterior ?? '') } }

    case 'adicionar_tag':
      return { acao: 'remover_tag', params: { tag: String(params.tag ?? '') } }

    case 'remover_tag':
      return { acao: 'adicionar_tag', params: { tag: String(params.tag ?? '') } }

    case 'atribuir':
      return { acao: 'atribuir', params: { usuario_id: String(params.usuario_id_anterior ?? '') } }

    case 'criar_tarefa':
      return { acao: 'remover_tarefa', params: { tarefa_id: String(params.tarefa_id ?? '') } }

    default:
      return null
  }
}
