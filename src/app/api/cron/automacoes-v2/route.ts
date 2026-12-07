/**
 * GET/POST /api/cron/automacoes-v2
 *
 * Cron do motor de automação V2.0. Roda a cada minuto (job do pg_cron, passo
 * manual do Infra — ver docs/migracao-vps/runbook.md):
 *
 *   1. limpa as travas vencidas (automacao_locks);
 *   2. roda os fluxos de data: `data_chegou` (o dia do agendamento chegou) e
 *      `data_dia_anterior` (falta um dia — ou os dias que o funil configurou);
 *   3. roda os fluxos de verificação periódica (`lead_verificado`): lead
 *      parado na etapa, sem resposta do paciente ou do atendente, sem tarefa
 *      pendente — quem decide é a condição de cada fluxo;
 *   4. volta a rodar os fluxos que pediram "aguardar" e já deu o tempo.
 *
 * O dia é o da unidade (units.fuso, migração 141), nunca o do servidor: um
 * negócio agendado às 22h de Brasília é amanhã no fuso e hoje no UTC.
 *
 * Só as unidades com a flag AUTOMACAO_V2_ATIVA ligada entram: com a flag
 * desligada, o motor atual continua tratando o que é dele.
 *
 * Autenticação: header Authorization: Bearer <CRON_SECRET>.
 */
import { NextRequest, NextResponse } from 'next/server'
import { cronAutorizado } from '@/lib/auth/cron'
import { createAdminClient } from '@/lib/supabase/admin'
import { despacharEvento, executarFluxo, limparLocksExpirados, montarContexto } from '@/lib/automacoes-v2'
import { isFlagAtiva } from '@/lib/feature-flags'
import { faixaDoDia, antecedenciaDoFunil } from '@/lib/agendamento'
import { FUSO_BR } from '@/lib/datas-br'
import type { AutomacaoFluxo, TriggerAutomacao } from '@/lib/automacoes-v2'
import type { FunnelConfig } from '@/types/database'

export const maxDuration = 60

type Admin = ReturnType<typeof createAdminClient>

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
    locks_limpos: 0,
    fluxos_executados: 0,
    leads_processados: [] as string[],
    aguardamentos_retomados: 0,
  }

  // 1. Travas vencidas
  resumo.locks_limpos = await limparLocksExpirados(supabase)

  // 2 e 3. Fluxos de data e de verificação periódica
  const { data: fluxos } = await supabase
    .from('automacao_fluxos')
    .select('*')
    .eq('ativo', true)
    .in('gatilho', ['data_chegou', 'data_dia_anterior', 'lead_verificado'])

  const lista = (fluxos ?? []) as unknown as AutomacaoFluxo[]
  const unidades = [...new Set(lista.map(fluxo => fluxo.unit_id))]

  for (const unitId of unidades) {
    const motorAtivo = await isFlagAtiva('AUTOMACAO_V2_ATIVA', supabase, unitId)
    if (!motorAtivo) continue

    const daUnidade = lista.filter(fluxo => fluxo.unit_id === unitId)

    // Fluxos de data: o dia do agendamento chegou, ou falta um dia. Cada
    // fluxo é olhado por conta própria: o dia depende da antecedência do
    // funil dele, e dois funis podem ter antecedências diferentes.
    for (const fluxo of daUnidade) {
      if (fluxo.gatilho !== 'data_chegou' && fluxo.gatilho !== 'data_dia_anterior') continue

      const dias = fluxo.gatilho === 'data_chegou'
        ? 0
        : await antecedenciaDoFluxo(supabase, fluxo)

      for (const lead of await leadsAgendados(supabase, unitId, dias)) {
        await executarParaLead(supabase, unitId, lead, fluxo, resumo)
      }
    }

    // Fluxos de verificação periódica
    const deVerificacao = daUnidade.filter(fluxo => fluxo.gatilho === 'lead_verificado')
    if (deVerificacao.length > 0) {
      const candidatos = await candidatosDaVerificacao(supabase, unitId, deVerificacao)
      for (const lead of candidatos) {
        await despachar(supabase, unitId, lead, 'lead_verificado', resumo)
      }
    }
  }

  // 4. Fluxos que pediram para esperar e já deu
  resumo.aguardamentos_retomados = await retomarAguardamentos(supabase, resumo)

  return NextResponse.json(resumo)
}

async function despachar(
  supabase: Admin,
  unitId: string,
  leadId: string,
  gatilho: TriggerAutomacao,
  resumo: { fluxos_executados: number; leads_processados: string[] },
): Promise<void> {
  const resultado = await despacharEvento(supabase, { gatilho, unit_id: unitId, lead_id: leadId })
  if (resultado.execucoes.length === 0) return

  resumo.fluxos_executados += resultado.execucoes.length
  if (!resumo.leads_processados.includes(leadId)) resumo.leads_processados.push(leadId)
}

/** Roda um fluxo para um lead (usado quando o cron decide quem é o alvo). */
async function executarParaLead(
  supabase: Admin,
  unitId: string,
  leadId: string,
  fluxo: AutomacaoFluxo,
  resumo: { fluxos_executados: number; leads_processados: string[] },
): Promise<void> {
  const contexto = await montarContexto(supabase, unitId, leadId)
  const resultado = await executarFluxo(supabase, fluxo, contexto, fluxo.gatilho)

  resumo.fluxos_executados++
  if (!resumo.leads_processados.includes(leadId)) resumo.leads_processados.push(leadId)

  if (!resultado.ok) {
    console.error('[automacao-v2] fluxo não rodou:', fluxo.nome, resultado.motivo)
  }
}

/**
 * Os leads agendados para o dia que interessa (0 = hoje, N = daqui a N dias).
 * O dia é o da unidade: um negócio agendado às 22h de Brasília é amanhã no
 * fuso e hoje no UTC.
 */
async function leadsAgendados(
  supabase: Admin,
  unitId: string,
  dias: number,
): Promise<string[]> {
  const fuso = await fusoDaUnidade(supabase, unitId)
  const { inicio, fim } = faixaDoDia(fuso, dias)

  const { data } = await supabase
    .from('leads')
    .select('id')
    .eq('unit_id', unitId)
    .eq('status', 'aberto')
    .eq('arquivado', false)
    .is('compareceu', null)
    .gte('agendado_para', inicio.toISOString())
    .lt('agendado_para', fim.toISOString())

  return (data ?? []).map(lead => lead.id as string)
}

/**
 * Quantos dias antes este fluxo avisa: o que o funil do fluxo configurou
 * (`funnels.config.antecedencia_dias`, a mesma regra do motor atual). Fluxo
 * sem funil avisa um dia antes.
 */
async function antecedenciaDoFluxo(supabase: Admin, fluxo: AutomacaoFluxo): Promise<number> {
  const condicoes = fluxo.definicao?.condicoes ?? []
  const funil = condicoes.find(c => c.tipo === 'funil_eq')
  if (!funil) return 1

  const { data } = await supabase
    .from('funnels')
    .select('config')
    .eq('id', String(funil.valor))
    .maybeSingle()

  return antecedenciaDoFunil(data?.config as FunnelConfig | null | undefined)
}

/**
 * Quem a verificação periódica olha.
 *
 * O cron não sabe o que cada fluxo quer: ele junta os candidatos de cada
 * família de condição que aparece nos fluxos da unidade (com o menor prazo de
 * cada uma) e deixa cada fluxo decidir, pela sua condição, se aquele lead é
 * dele.
 */
async function candidatosDaVerificacao(
  supabase: Admin,
  unitId: string,
  fluxos: AutomacaoFluxo[],
): Promise<string[]> {
  const condicoes = fluxos.flatMap(fluxo => fluxo.definicao?.condicoes ?? [])
  const candidatos = new Set<string>()

  // Lead parado na etapa
  const dias = condicoes
    .filter(c => c.tipo === 'tempo_parado_dias')
    .map(c => Number(c.valor))
    .filter(valor => Number.isFinite(valor))
  if (dias.length > 0) {
    const limite = new Date(Date.now() - Math.min(...dias) * 24 * 60 * 60 * 1000).toISOString()
    const { data } = await supabase
      .from('leads')
      .select('id')
      .eq('unit_id', unitId)
      .eq('status', 'aberto')
      .eq('arquivado', false)
      .lt('stage_changed_at', limite)
    for (const lead of data ?? []) candidatos.add(lead.id as string)
  }

  // Conversas sem resposta de cada lado. A direção da última mensagem diz de
  // quem é o silêncio: 'outbound' = o paciente não respondeu (a última foi
  // nossa); 'inbound' = o atendente não respondeu (a última foi do paciente,
  // ainda sem leitura).
  for (const [direcao, tipo, semLeitura] of [
    ['outbound', 'sem_resposta_paciente_horas', false],
    ['inbound', 'sem_resposta_atendente_horas', true],
  ] as const) {
    const horas = condicoes
      .filter(c => c.tipo === tipo)
      .map(c => Number(c.valor))
      .filter(valor => Number.isFinite(valor))
    if (horas.length === 0) continue

    const limite = new Date(Date.now() - Math.min(...horas) * 60 * 60 * 1000).toISOString()
    let consulta = supabase
      .from('wa_conversations')
      .select('lead_id')
      .eq('unit_id', unitId)
      .eq('last_message_direction', direcao)
      .lt('last_message_at', limite)
      .neq('status', 'resolved')
      .not('lead_id', 'is', null)

    if (semLeitura) consulta = consulta.gt('unread_count', 0)

    const { data } = await consulta

    for (const conversa of data ?? []) {
      if (conversa.lead_id) candidatos.add(conversa.lead_id as string)
    }
  }

  // Lead sem tarefa pendente
  if (condicoes.some(c => c.tipo === 'sem_tarefa_pendente')) {
    const { data: leads } = await supabase
      .from('leads')
      .select('id')
      .eq('unit_id', unitId)
      .eq('status', 'aberto')
      .eq('arquivado', false)

    const { data: pendentes } = await supabase
      .from('lead_tasks')
      .select('lead_id')
      .eq('unit_id', unitId)
      .eq('concluida', false)

    const comTarefa = new Set((pendentes ?? []).map(t => t.lead_id as string))
    for (const lead of leads ?? []) {
      if (!comTarefa.has(lead.id as string)) candidatos.add(lead.id as string)
    }
  }

  return [...candidatos]
}

/**
 * As execuções "aguardando" guardam a hora de volta e onde o fluxo parou.
 * Quando a hora chega, o fluxo continua de onde parou — com a mesma linha de
 * rastro, que vira o resultado final.
 */
async function retomarAguardamentos(
  supabase: Admin,
  resumo: { fluxos_executados: number; leads_processados: string[] },
): Promise<number> {
  const { data: execucoes } = await supabase
    .from('automacao_execucoes')
    .select('id, fluxo_id, unit_id, lead_id, gatilho, contexto')
    .eq('resultado', 'aguardando')
    .not('fluxo_id', 'is', null)
    .not('lead_id', 'is', null)

  // A hora de volta fica no contexto da execução (jsonb). A comparação é feita
  // aqui: a coluna é texto e o filtro do PostgREST sobre jsonb é frágil.
  const vencidas = (execucoes ?? []).filter((execucao) => {
    const reavaliarEm = (execucao.contexto as { reavaliar_em?: string } | null)?.reavaliar_em
    if (!reavaliarEm) return false
    return new Date(reavaliarEm).getTime() <= Date.now()
  })

  let retomados = 0

  for (const execucao of vencidas) {
    const motorAtivo = await isFlagAtiva('AUTOMACAO_V2_ATIVA', supabase, execucao.unit_id)
    if (!motorAtivo) continue

    const { data: fluxo } = await supabase
      .from('automacao_fluxos')
      .select('*')
      .eq('id', execucao.fluxo_id)
      .eq('ativo', true)
      .maybeSingle()
    if (!fluxo) continue

    // Onde o fluxo parou: a próxima ação e o que já tinha rodado.
    const contextoDaEspera = (execucao.contexto ?? {}) as {
      proxima_acao?: number
      acoes?: string[]
      pulados?: string[]
    }

    const contexto = await montarContexto(supabase, execucao.unit_id, execucao.lead_id)
    const resultado = await executarFluxo(
      supabase,
      fluxo as unknown as AutomacaoFluxo,
      contexto,
      execucao.gatilho,
      {
        execucaoId: execucao.id,
        retomarDoIndice: contextoDaEspera.proxima_acao ?? 0,
        acoesAnteriores: contextoDaEspera.acoes ?? [],
        pulados: contextoDaEspera.pulados ?? [],
      },
    )

    retomados++
    resumo.fluxos_executados++
    if (!resumo.leads_processados.includes(execucao.lead_id)) {
      resumo.leads_processados.push(execucao.lead_id)
    }

    if (!resultado.ok) {
      console.error('[automacao-v2] retomada falhou:', execucao.id, resultado.motivo)
    }
  }

  return retomados
}

/** Fuso da unidade (migração 141); Brasília quando a unidade não tem um. */
async function fusoDaUnidade(supabase: Admin, unitId: string): Promise<string> {
  const { data } = await supabase.from('units').select('fuso').eq('id', unitId).maybeSingle<{ fuso: string | null }>()
  return data?.fuso || FUSO_BR
}
