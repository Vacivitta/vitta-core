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
import { executarFluxo, limparLocksExpirados, montarContexto } from '@/lib/automacoes-v2'
import { isFlagAtiva } from '@/lib/feature-flags'
import { faixaDoDia, antecedenciaDoFunil } from '@/lib/agendamento'
import { FUSO_BR } from '@/lib/datas-br'
import type { AutomacaoFluxo } from '@/lib/automacoes-v2'
import type { FunnelConfig } from '@/types/database'

export const maxDuration = 60

/**
 * Quantos leads cada fluxo processa por rodada. O cron roda a cada minuto: o
 * que passar do limite fica para a próxima rodada, e a rodada não estoura o
 * maxDuration numa unidade com milhares de candidatos.
 */
const LIMITE_POR_FLUXO = 100

/** Resultados que contam como "este fluxo já agiu neste lead". */
const JA_AGIU = ['sucesso', 'aguardando', 'executando', 'falhou']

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
    //
    // Uma vez por dia: o cron passa a cada minuto pelo mesmo lead enquanto
    // ele estiver na faixa do dia, e o aviso não pode sair a cada minuto.
    const inicioDoDia = faixaDoDia(await fusoDaUnidade(supabase, unitId), 0).inicio.toISOString()
    for (const fluxo of daUnidade) {
      if (fluxo.gatilho !== 'data_chegou' && fluxo.gatilho !== 'data_dia_anterior') continue

      const dias = fluxo.gatilho === 'data_chegou'
        ? 0
        : await antecedenciaDoFluxo(supabase, fluxo)

      const candidatos = await leadsAgendados(supabase, unitId, dias)
      const marcos = new Map(candidatos.map(lead => [lead, inicioDoDia]))
      for (const lead of await aindaNaoAgiu(supabase, fluxo.id, marcos)) {
        await executarParaLead(supabase, unitId, lead, fluxo, resumo)
      }
    }

    // Fluxos de verificação periódica
    //
    // Uma vez por ocorrência: o fluxo age no lead parado (ou sem resposta, ou
    // sem tarefa) uma vez, e só volta a agir depois que algo mudou — o lead
    // trocou de etapa ou a conversa teve mensagem nova. Sem isso, o cron
    // repetiria a ação a cada minuto até o corte de loop.
    const deVerificacao = daUnidade.filter(fluxo => fluxo.gatilho === 'lead_verificado')
    if (deVerificacao.length > 0) {
      const candidatos = await candidatosDaVerificacao(supabase, unitId, deVerificacao)
      const marcos = await marcosDosLeads(supabase, candidatos)
      for (const fluxo of deVerificacao) {
        for (const lead of await aindaNaoAgiu(supabase, fluxo.id, marcos)) {
          await executarParaLead(supabase, unitId, lead, fluxo, resumo)
        }
      }
    }
  }

  // 4. Fluxos que pediram para esperar e já deu
  resumo.aguardamentos_retomados = await retomarAguardamentos(supabase, resumo)

  return NextResponse.json(resumo)
}

/** Em lotes, para a lista de ids caber na URL do PostgREST. */
function emLotes<T>(lista: T[], tamanho = 150): T[][] {
  const lotes: T[][] = []
  for (let i = 0; i < lista.length; i += tamanho) lotes.push(lista.slice(i, i + tamanho))
  return lotes
}

/**
 * Desde quando conta a ocorrência de cada lead: a última vez que ele mudou de
 * etapa, que a conversa dele teve mensagem ou que uma tarefa dele mudou. Uma execução do fluxo depois
 * desse marco quer dizer que o fluxo já agiu nesta ocorrência.
 */
async function marcosDosLeads(supabase: Admin, leadIds: string[]): Promise<Map<string, string>> {
  const marcos = new Map<string, string>()
  const maisRecente = (lead: string, quando: string | null | undefined) => {
    if (!quando) return
    const atual = marcos.get(lead)
    if (!atual || new Date(quando) > new Date(atual)) marcos.set(lead, quando)
  }

  for (const lote of emLotes(leadIds)) {
    const [{ data: leads }, { data: conversas }, { data: tarefas }] = await Promise.all([
      supabase.from('leads').select('id, stage_changed_at, created_at').in('id', lote),
      supabase.from('wa_conversations').select('lead_id, last_message_at').in('lead_id', lote),
      supabase.from('lead_tasks').select('lead_id, updated_at').in('lead_id', lote),
    ])
    for (const lead of leads ?? []) {
      maisRecente(lead.id as string, lead.created_at as string)
      maisRecente(lead.id as string, lead.stage_changed_at as string | null)
    }
    for (const conversa of conversas ?? []) {
      maisRecente(conversa.lead_id as string, conversa.last_message_at as string | null)
    }
    for (const tarefa of tarefas ?? []) {
      maisRecente(tarefa.lead_id as string, tarefa.updated_at as string | null)
    }
  }
  return marcos
}

/**
 * Os leads em que este fluxo ainda não agiu desde o marco de cada um, até
 * LIMITE_POR_FLUXO. Uma consulta por lote, não uma por lead.
 */
async function aindaNaoAgiu(supabase: Admin, fluxoId: string, marcos: Map<string, string>): Promise<string[]> {
  const leads = [...marcos.keys()]
  if (leads.length === 0) return []
  const menorMarco = [...marcos.values()].reduce((a, b) => (new Date(a) < new Date(b) ? a : b))

  const jaAgiu = new Set<string>()
  for (const lote of emLotes(leads)) {
    const { data } = await supabase
      .from('automacao_execucoes')
      .select('lead_id, iniciado_em')
      .eq('fluxo_id', fluxoId)
      .in('lead_id', lote)
      .in('resultado', JA_AGIU)
      .gte('iniciado_em', menorMarco)
    for (const execucao of data ?? []) {
      const lead = execucao.lead_id as string
      if (new Date(execucao.iniciado_em as string) >= new Date(marcos.get(lead) ?? 0)) jaAgiu.add(lead)
    }
  }

  return leads.filter(lead => !jaAgiu.has(lead)).slice(0, LIMITE_POR_FLUXO)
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
  const resultado = await executarFluxo(supabase, fluxo, contexto, fluxo.gatilho, { semRastroSeNaoPassar: true })
  if (!resultado.ok && (resultado.motivo === 'condicoes_nao_satisfeitas' || resultado.motivo === 'arquivado')) return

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

    // Toma a espera para si: duas rodadas do cron (uma demorou mais de um
    // minuto) nunca retomam a mesma linha. Quem não conseguiu mudar
    // 'aguardando' para 'executando' deixa para a outra.
    const { data: tomada } = await supabase
      .from('automacao_execucoes')
      .update({ resultado: 'executando' })
      .eq('id', execucao.id)
      .eq('resultado', 'aguardando')
      .select('id')
      .maybeSingle()
    if (!tomada) continue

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
      // O motor saiu antes de tocar a linha: devolve a espera (trava de outro
      // worker) ou fecha (corte de loop), para ela não ficar 'executando'.
      if (resultado.motivo === 'trava_ativa') {
        await supabase.from('automacao_execucoes').update({ resultado: 'aguardando' }).eq('id', execucao.id).eq('resultado', 'executando')
      } else if (resultado.motivo === 'loop_detectado' || resultado.motivo === 'profundidade_maxima') {
        await supabase.from('automacao_execucoes')
          .update({ resultado: 'falhou', erro: resultado.motivo, finalizado_em: new Date().toISOString() })
          .eq('id', execucao.id).eq('resultado', 'executando')
      }
    }
  }

  return retomados
}

/** Fuso da unidade (migração 141); Brasília quando a unidade não tem um. */
async function fusoDaUnidade(supabase: Admin, unitId: string): Promise<string> {
  const { data } = await supabase.from('units').select('fuso').eq('id', unitId).maybeSingle<{ fuso: string | null }>()
  return data?.fuso || FUSO_BR
}
