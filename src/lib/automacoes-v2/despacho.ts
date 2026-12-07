import type { SupabaseClient } from '@supabase/supabase-js'
import { isFlagAtiva } from '@/lib/feature-flags'
import { montarContexto } from './contexto'
import { executarFluxo } from './engine'
import type { AutomacaoFluxo, TriggerAutomacao } from './tipos'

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
  execucoes: {
    fluxo_id: string
    fluxo_nome: string
    resultado: 'sucesso' | 'pulado' | 'falhou'
    motivo: string | null
  }[]
}

export async function despacharEvento(
  supabase: SupabaseClient,
  evento: EventoAutomacao,
): Promise<ResultadoDespacho> {
  const motorAtivo = await isFlagAtiva('AUTOMACAO_V2_ATIVA', supabase, evento.unit_id)
  if (!motorAtivo) return { motor_ativo: false, execucoes: [] }

  const { data: fluxos, error } = await supabase
    .from('automacao_fluxos')
    .select('*')
    .eq('unit_id', evento.unit_id)
    .eq('ativo', true)
    .eq('gatilho', evento.gatilho)

  if (error) {
    console.error('[automacao-v2] não deu para buscar os fluxos:', error.message)
    return { motor_ativo: true, execucoes: [] }
  }

  const lista = (fluxos ?? []) as unknown as AutomacaoFluxo[]
  if (lista.length === 0) return { motor_ativo: true, execucoes: [] }

  const contexto = await montarContexto(supabase, evento.unit_id, evento.lead_id, {
    conversation_id: evento.conversation_id ?? null,
    dados_extras: evento.dados_extras ?? {},
  })

  const resultados = await Promise.allSettled(
    lista.map((fluxo) => executarFluxo(supabase, fluxo, contexto, evento.gatilho)),
  )

  const execucoes = resultados.map((resultado, indice) => {
    const fluxo = lista[indice]
    if (resultado.status === 'rejected') {
      return {
        fluxo_id: fluxo.id,
        fluxo_nome: fluxo.nome,
        resultado: 'falhou' as const,
        motivo: (resultado.reason as Error)?.message ?? 'erro desconhecido',
      }
    }
    const valor = resultado.value
    return {
      fluxo_id: fluxo.id,
      fluxo_nome: fluxo.nome,
      resultado: valor.ok ? ('sucesso' as const) : ('pulado' as const),
      motivo: valor.ok ? null : valor.motivo,
    }
  })

  return { motor_ativo: true, execucoes }
}
