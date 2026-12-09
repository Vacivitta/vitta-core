/**
 * GET/POST /api/cron/agentes-monitor
 *
 * Cron do Monitor de IA. Roda a cada N minutos (configurado no pg_cron ou
 * Infra — ver docs/migracao-vps/runbook.md):
 *
 *   1. Busca agentes do tipo `monitor`, aprovados, com flag IA_ATIVA ligada.
 *   2. Para cada agente, busca conversas sem análise recente (sem mensagem
 *      há mais de 30 minutos, ou nunca analisadas).
 *   3. Chama `analisarConversa` para cada conversa elegível.
 *   4. Registra o resumo no log.
 *
 * Autenticação: header Authorization: Bearer <CRON_SECRET>.
 */
import { NextRequest, NextResponse } from 'next/server'
import { cronAutorizado } from '@/lib/auth/cron'
import { createAdminClient } from '@/lib/supabase/admin'
import { isFlagAtiva } from '@/lib/feature-flags'
import { analisarConversa } from '@/lib/agentes/monitor/executar'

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
    erros: [] as string[],
  }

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

      // 2. Intervalo de monitoramento: default 30min, configurável em funcionamento.intervalo_minutos
      const intervaloMin = (agente.funcionamento as { intervalo_minutos?: number } | null)?.intervalo_minutos ?? 30
      const limite = new Date(Date.now() - intervaloMin * 60 * 1000).toISOString()

      // 3. Buscar conversas abertas sem mensagem recente
      const { data: conversas } = await supabase
        .from('wa_conversations')
        .select('id, lead_id, last_message_at')
        .eq('unit_id', unitId)
        .neq('status', 'resolved')
        .lt('last_message_at', limite)
        .limit(10)

      const conversasFiltradas = (conversas ?? []).filter(c => c.lead_id)

      for (const conversa of conversasFiltradas) {
        resumo.conversas++
        try {
          const resultado = await analisarConversa(supabase, agente.id, conversa.lead_id!, conversa.id)
          if (resultado.sucesso) {
            resumo.analises++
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
