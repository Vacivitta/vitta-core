/**
 * GET/POST /api/cron/agentes-monitor
 *
 * Cron do Monitor de IA. Roda a cada N minutos (configurado no pg_cron ou
 * Infra — ver docs/migracao-vps/runbook.md):
 *
 *   1. Vence as sugestões pendentes fora do prazo (expira_em).
 *   2. Busca agentes do tipo `monitor`, aprovados, com flag IA_ATIVA ligada.
 *   3. Para cada agente, as conversas paradas há mais que o intervalo dele
 *      (funcionamento.intervalo_minutos) e com mensagem nova desde a última
 *      análise desse agente (automacao_execucoes): sem mensagem nova, a
 *      conversa não é analisada de novo. As mais recentes primeiro.
 *   4. Chama `analisarConversa`; para a unidade quando o limite do dia acaba.
 *
 * Autenticação: header Authorization: Bearer <CRON_SECRET>.
 */
import { NextRequest, NextResponse } from 'next/server'
import { cronAutorizado } from '@/lib/auth/cron'
import { createAdminClient } from '@/lib/supabase/admin'
import { isFlagAtiva } from '@/lib/feature-flags'
import { analisarConversa } from '@/lib/agentes/monitor/executar'
import { configDoAgente } from '@/lib/agentes/monitor/regras'

const POR_AGENTE = 10
/** Conversa parada há mais de 7 dias não é mais monitorada */
const JANELA_DIAS = 7

export const maxDuration = 120

export async function GET(req: NextRequest) {
  return handler(req)
}

export async function POST(req: NextRequest) {
  return handler(req)
}

async function handler(req: NextRequest) {
  if (!cronAutorizado(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const supabase = createAdminClient()
  const resumo = {
    unidades: 0,
    agentes: 0,
    conversas: 0,
    analises: 0,
    sugestoes_vencidas: 0,
    erros: [] as string[],
  }

  const { data: vencidas } = await supabase
    .from('ia_sugestoes')
    .update({ status: 'expirada', decidido_em: new Date().toISOString() })
    .eq('status', 'pendente')
    .lt('expira_em', new Date().toISOString())
    .select('id')
  resumo.sugestoes_vencidas = vencidas?.length ?? 0

  // 1. Buscar agentes monitor aprovados
  const { data: agentes } = await supabase
    .from('ia_agentes')
    .select('id, unit_id, nome, funcionamento')
    .eq('tipo', 'monitor')
    .eq('status', 'aprovado')

  if (!agentes?.length) {
    return NextResponse.json({ ...resumo, msg: 'nenhum agente monitor ativo' })
  }

  // Agrupar por unidade
  const porUnidade = new Map<string, typeof agentes>()
  for (const agente of agentes) {
    const lista = porUnidade.get(agente.unit_id) ?? []
    lista.push(agente)
    porUnidade.set(agente.unit_id, lista)
  }

  for (const [unitId, agentesUnidade] of porUnidade) {
    const iaAtiva = await isFlagAtiva('IA_ATIVA', supabase, unitId)
    if (!iaAtiva) continue

    resumo.unidades++

    for (const agente of agentesUnidade) {
      resumo.agentes++

      const { intervaloMinutos } = configDoAgente(agente.funcionamento)
      const ate = new Date(Date.now() - intervaloMinutos * 60_000).toISOString()
      const desde = new Date(Date.now() - JANELA_DIAS * 86_400_000).toISOString()

      const { data: conversas } = await supabase
        .from('wa_conversations')
        .select('id, lead_id, last_message_at')
        .eq('unit_id', unitId)
        .neq('status', 'resolved')
        .not('lead_id', 'is', null)
        .lt('last_message_at', ate)
        .gt('last_message_at', desde)
        .order('last_message_at', { ascending: false })
        .limit(50)
      const lista = (conversas ?? []) as { id: string; lead_id: string; last_message_at: string }[]
      if (!lista.length) continue

      // Última análise deste agente em cada conversa
      const { data: analises } = await supabase
        .from('automacao_execucoes')
        .select('conversation_id, iniciado_em')
        .eq('tipo_agente', 'monitor')
        .eq('contexto->>agente_id', agente.id)
        .in('conversation_id', lista.map(c => c.id))
        .gte('iniciado_em', desde)
      const ultima = new Map<string, string>()
      for (const a of (analises ?? []) as { conversation_id: string; iniciado_em: string }[]) {
        if (!ultima.has(a.conversation_id) || ultima.get(a.conversation_id)! < a.iniciado_em) ultima.set(a.conversation_id, a.iniciado_em)
      }
      const elegiveis = lista
        .filter(c => !ultima.has(c.id) || new Date(ultima.get(c.id)!) < new Date(c.last_message_at))
        .slice(0, POR_AGENTE)

      for (const conversa of elegiveis) {
        resumo.conversas++
        try {
          const resultado = await analisarConversa(supabase, agente.id, conversa.lead_id, conversa.id)
          if (resultado.sucesso) {
            resumo.analises++
          } else if (resultado.erro?.startsWith('limite diário') || resultado.erro?.startsWith('fora da janela')) {
            break
          }
        } catch (err) {
          const msg = `${agente.nome}/${conversa.id}: ${err instanceof Error ? err.message : 'erro'}`
          resumo.erros.push(msg)
        }
      }
    }
  }

  return NextResponse.json(resumo)
}
