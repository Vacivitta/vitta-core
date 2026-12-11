import type { SupabaseClient } from '@supabase/supabase-js'
import { isFlagAtiva } from '../feature-flags.ts'
import { montarContexto } from './contexto.ts'
import { executarFluxo } from './engine.ts'
import type { AutomacaoFluxo, TriggerAutomacao } from './tipos.ts'

// analisarConversa vem de @/lib/agentes/monitor/executar: import lazy para
// evitar dependência circular (despacho → monitor → acoes → mover-etapa → despacho).
// Lazy import acontece só quando o despacho dispara monitores, não na carga.

// ---------------------------------------------------------------------------
// Despacho de evento para o motor V2.0.
//
// O evento chega (mensagem recebida, orçamento aceito, etapa movida...): o
// despacho pergunta à flag se a unidade usa o motor novo, acha os fluxos
// daquele gatilho e roda cada um. Com a flag desligada, nada acontece: o
// motor atual continua dono do evento.
// ---------------------------------------------------------------------------

export interface EventoAutomacao {
  gatilho: TriggerAutomacao
  unit_id: string
  lead_id: string
  conversation_id?: string | null
  dados_extras?: Record<string, unknown>
}

export interface ResultadoDespacho {
  /** A unidade usa o motor V2.0? */
  motor_ativo: boolean
  /** Resultado dos fluxos V2.0 */
  fluxos: {
    fluxo_id: string
    fluxo_nome: string
    resultado: 'sucesso' | 'pulado' | 'falhou'
    motivo: string | null
  }[]
  /** Resultado dos agentes de IA (monitores) */
  agentes: {
    agente_id: string
    agente_nome: string
    resultado: 'sucesso' | 'falhou'
    motivo: string | null
  }[]
}

export async function despacharEvento(
  supabase: SupabaseClient,
  evento: EventoAutomacao,
  /** Override para o check de flag (usado em testes). */
  _verificarFlag: typeof isFlagAtiva = isFlagAtiva,
): Promise<ResultadoDespacho> {
  const motorAtivo = await _verificarFlag('AUTOMACAO_V2_ATIVA', supabase, evento.unit_id)
  if (!motorAtivo) return { motor_ativo: false, fluxos: [], agentes: [] }

  const { data: fluxosData, error: fluxosQueryError } = await supabase
    .from('automacao_fluxos')
    .select('*')
    .eq('unit_id', evento.unit_id)
    .eq('ativo', true)
    .eq('gatilho', evento.gatilho)

  if (fluxosQueryError) {
    console.error('[automacao-v2] não deu para buscar os fluxos:', fluxosQueryError.message)
    return { motor_ativo: true, fluxos: [], agentes: [] }
  }

  const lista = (fluxosData ?? []) as unknown as AutomacaoFluxo[]
  if (lista.length === 0) return { motor_ativo: true, fluxos: [], agentes: [] }

  const contexto = await montarContexto(supabase, evento.unit_id, evento.lead_id, {
    conversation_id: evento.conversation_id ?? null,
    dados_extras: evento.dados_extras ?? {},
  })

  const execucoes = await Promise.allSettled(
    lista.map((fluxo) => executarFluxo(supabase, fluxo, contexto, evento.gatilho)),
  )

  const fluxosResultados = execucoes.map((execucao, indice) => {
    const fluxo = lista[indice]
    if (execucao.status === 'rejected') {
      return {
        fluxo_id: fluxo.id,
        fluxo_nome: fluxo.nome,
        resultado: 'falhou' as const,
        motivo: (execucao.reason as Error)?.message ?? 'erro desconhecido',
      }
    }
    const valor = execucao.value
    return {
      fluxo_id: fluxo.id,
      fluxo_nome: fluxo.nome,
      resultado: valor.ok ? ('sucesso' as const) : ('pulado' as const),
      motivo: valor.ok ? null : valor.motivo,
    }
  })

  // ── Despachar para agentes de IA (monitores) ───────────────────────────────
  let agentesResultados: ResultadoDespacho['agentes'] = []
  try {
    agentesResultados = await executarMonitoresParaEvento(supabase, evento)
  } catch (e) {
    console.error('[agentes] erro ao despachar monitores:', e)
  }

  return { motor_ativo: true, fluxos: fluxosResultados, agentes: agentesResultados }
}

// ---------------------------------------------------------------------------
// Helpers para agentes de IA
// ---------------------------------------------------------------------------

async function executarMonitoresParaEvento(
  supabase: SupabaseClient,
  evento: EventoAutomacao,
): Promise<ResultadoDespacho['agentes']> {
  const iaAtiva = await isFlagAtiva('IA_ATIVA', supabase, evento.unit_id)
  if (!iaAtiva) return []

  const { data: agentes, error: agentesQueryError } = await supabase
    .from('ia_agentes')
    .select('id, nome')
    .eq('unit_id', evento.unit_id)
    .eq('status', 'aprovado')
    .eq('tipo', 'monitor')

  if (agentesQueryError || !agentes?.length) return []

  const resultados = await Promise.allSettled(
    agentes.map(async (agente) => {
      try {
        const { analisarConversa: analisar } = await import('@/lib/agentes/monitor/executar')
        const analise = await analisar(supabase, agente.id, evento.lead_id, evento.conversation_id ?? undefined)
        const sucesso = analise.sucesso && analise.acoes.length > 0
        return {
          agente_id: agente.id,
          agente_nome: agente.nome,
          resultado: sucesso ? ('sucesso' as const) : ('falhou' as const),
          motivo: sucesso ? null : (analise.erro ?? 'nenhuma ação'),
        }
      } catch (e) {
        return { agente_id: agente.id, agente_nome: agente.nome, resultado: 'falhou' as const, motivo: (e as Error).message }
      }
    }),
  )

  return resultados.map((r) => r.status === 'fulfilled' ? r.value : { agente_id: '', agente_nome: '', resultado: 'falhou' as const, motivo: 'erro desconhecido' })
}
