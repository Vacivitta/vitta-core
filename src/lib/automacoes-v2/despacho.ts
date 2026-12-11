import type { SupabaseClient } from '@supabase/supabase-js'
import { isFlagAtiva } from '../feature-flags.ts'
import { enfileirarWebhooks } from '../webhooks/fila.ts'
import { montarContexto } from './contexto.ts'
import { executarFluxo, PROFUNDIDADE_MAXIMA } from './engine.ts'
import type { AutomacaoFluxo, OrigemEvento, TriggerAutomacao } from './tipos.ts'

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
  /**
   * Nível na cascata: 0 é o evento original; um evento causado por uma ação
   * de fluxo chega com o nível do fluxo + 1. Passou de PROFUNDIDADE_MAXIMA,
   * para.
   */
  profundidade?: number
  /** Quem causou o evento (padrão: 'sistema') */
  origem?: OrigemEvento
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
  if (!evento.lead_id || !evento.unit_id) return { motor_ativo: false, fluxos: [], agentes: [] }

  // Webhooks de saída da unidade (V2.0-F1): valem com qualquer motor
  try {
    await enfileirarWebhooks(supabase, evento)
  } catch (err) {
    console.error('[webhooks] falha ao enfileirar:', err instanceof Error ? err.message : String(err))
  }

  const motorAtivo = await _verificarFlag('AUTOMACAO_V2_ATIVA', supabase, evento.unit_id)
  if (!motorAtivo) return { motor_ativo: false, fluxos: [], agentes: [] }

  const profundidade = evento.profundidade ?? 0
  const origem: OrigemEvento = evento.origem ?? 'sistema'
  if (profundidade > PROFUNDIDADE_MAXIMA) {
    console.warn(`[automacao-v2] cascata cortada: ${evento.gatilho} no lead ${evento.lead_id} com profundidade ${profundidade}`)
    return { motor_ativo: true, fluxos: [], agentes: [] }
  }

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

  let fluxosResultados: ResultadoDespacho['fluxos'] = []
  if (lista.length > 0) {
    const contexto = {
      ...await montarContexto(supabase, evento.unit_id, evento.lead_id, {
        conversation_id: evento.conversation_id ?? null,
        dados_extras: evento.dados_extras ?? {},
      }),
      origem,
    }

    const execucoes = await Promise.allSettled(
      lista.map((fluxo) => executarFluxo(supabase, fluxo, contexto, evento.gatilho, { profundidade })),
    )
    fluxosResultados = resumirExecucoes(lista, execucoes)
  }

  // ── Agentes de IA (monitores) ──────────────────────────────────────────────
  // Só olham eventos de origem (alguém agiu, o paciente escreveu): um evento
  // que uma automação ou o próprio agente causou não é motivo para analisar a
  // conversa de novo — senão o monitor reage às próprias ações.
  let agentesResultados: ResultadoDespacho['agentes'] = []
  if (profundidade === 0 && (origem === 'usuario' || origem === 'sistema')) {
    try {
      agentesResultados = await executarMonitoresParaEvento(supabase, evento)
    } catch (e) {
      console.error('[agentes] erro ao despachar monitores:', e)
    }
  }

  return { motor_ativo: true, fluxos: fluxosResultados, agentes: agentesResultados }
}

function resumirExecucoes(
  lista: AutomacaoFluxo[],
  execucoes: PromiseSettledResult<Awaited<ReturnType<typeof executarFluxo>>>[],
): ResultadoDespacho['fluxos'] {

  return execucoes.map((execucao, indice) => {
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
