import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { buscarPerfil } from '@/lib/supabase/perfil'
import type { IaAgenteTipo } from '@/types/database'

// ── POST: adota um modelo compartilhado ──────────────────────────────────────

export async function POST(
  request: Request,
  { params }: { params: Promise<{ modeloId: string }> },
) {
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'não autenticado' }, { status: 401 })

  const { data: profile } = await buscarPerfil(supabase, user.id)
  if (!profile) return NextResponse.json({ error: 'sem perfil' }, { status: 403 })
  if (profile.perfil === 'atendente') return NextResponse.json({ error: 'sem permissão' }, { status: 403 })

  const { modeloId } = await params
  const body = await request.json()
  const unitId = body.unitId as string

  // Buscar modelo compartilhado
  const { data: compartilhamento } = await supabase
    .from('ia_modelo_compartilhamentos')
    .select('*')
    .eq('modelo_id', modeloId)
    .eq('unit_id', unitId)
    .single()

  if (!compartilhamento) return NextResponse.json({ error: 'modelo não compartilhado com esta unidade' }, { status: 404 })

  // Buscar modelo
  const { data: modelo } = await supabase
    .from('ia_modelos')
    .select('*')
    .eq('id', modeloId)
    .single()

  if (!modelo) return NextResponse.json({ error: 'modelo não encontrado' }, { status: 404 })

  // Buscar versão adotada
  const { data: versao } = await supabase
    .from('ia_modelo_versoes')
    .select('*')
    .eq('modelo_id', modeloId)
    .eq('versao', compartilhamento.versao_adotada)
    .single()

  // Criar agente aprovado com o modelo
  const { data: agente, error } = await supabase
    .from('ia_agentes')
    .insert({
      unit_id: unitId,
      tipo: modelo.tipo as IaAgenteTipo,
      nome: `${modelo.nome} (licenciado)`,
      identidade: versao?.identidade ?? {},
      instrucoes: versao?.instrucoes ?? modelo.instrucoes,
      funcionamento: modelo.sobreposicoes_permitidas ?? {},
      status: 'aprovado',
      versao: compartilhamento.versao_adotada,
      modelo_id: modelo.id,
      modelo_versao_id: versao?.id ?? null,
      criado_por: user.id,
      aprovado_por: user.id,
      aprovado_em: new Date().toISOString(),
    })
    .select()
    .single()

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  // Buscar ações do modelo
  const { data: modeloAcoes } = await supabase
    .from('ia_modelo_acoes')
    .select('*')
    .eq('modelo_id', modeloId)

  if (modeloAcoes && modeloAcoes.length > 0) {
    const acoesInsert = modeloAcoes.map(a => ({
      agente_id: agente.id,
      acao: a.acao,
      nivel: a.nivel,
    }))

    await supabase.from('ia_agente_acoes').insert(acoesInsert)
  }

  return NextResponse.json({ agente })
}
