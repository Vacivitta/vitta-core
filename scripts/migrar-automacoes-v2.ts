#!/usr/bin/env node
/**
 * Script: migra as regras do motor atual para fluxos do motor V2.0.
 *
 * Lê as regras de onde elas vivem hoje e escreve o fluxo equivalente em
 * `automacao_fluxos`:
 *
 *   wa_timed_automations (regra por tempo)
 *     lead_stuck_stage      → lead_verificado + tempo_parado_dias
 *     no_patient_reply      → lead_verificado + sem_resposta_paciente_horas
 *     no_agent_reply        → lead_verificado + sem_resposta_atendente_horas
 *     lead_no_task          → lead_verificado + sem_tarefa_pendente
 *     agendado_amanha       → data_dia_anterior
 *
 *   quote_automations (regra por evento de orçamento)
 *     quote_status          → orcamento_criado/enviado/visualizado/aceito/
 *                             recusado/em_negociacao/expirado
 *                             (o modelo da regra é um campo à parte: ele sai
 *                             junto com a ação escolhida)
 *
 * Rodar de novo atualiza o fluxo da mesma regra (o fluxo guarda de onde veio),
 * então o script pode ser rodado quantas vezes for preciso.
 *
 * Uma diferença em relação ao motor atual: a regra "lead sem tarefa" olha só
 * as tarefas com prazo ainda por vir; o motor novo conta qualquer tarefa não
 * concluída. Um negócio com tarefa vencida e não concluída deixa de receber o
 * aviso de "sem tarefa" — que é o comportamento esperado, mas muda em relação
 * ao motor atual.
 *
 * Uso:
 *   node --env-file=.env.ambiente-teste.local scripts/migrar-automacoes-v2.ts [--dry-run]
 *
 * Com --dry-run, nada é gravado: o script só mostra o que faria.
 */

import { createClient } from '@supabase/supabase-js'

const DRY_RUN = process.argv.includes('--dry-run')

// O script também é importado pelos testes (para testar a conversão das
// regras): só conversa com o banco quando roda como programa.
const EXECUTADO_DIRETO = (process.argv[1] ?? '').replace(/\\/g, '/').endsWith('migrar-automacoes-v2.ts')

let supabase: ReturnType<typeof createClient> | null = null

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function log(msg: string) {
  console.log(`[migrar-automacoes] ${msg}`)
}

function aviso(msg: string) {
  console.warn(`[migrar-automacoes] ⚠️  ${msg}`)
}

interface DefinicaoFluxo {
  trigger: string
  condicoes: Record<string, unknown>[]
  acoes: Record<string, unknown>[]
  config: { loop_max: number; paralelo: boolean }
}

interface FluxoMigrado {
  nome: string
  definicao: DefinicaoFluxo
  origem: 'wa_timed_automations' | 'quote_automations'
  origem_id: string
}

/** O gatilho de cada condição de tempo do motor atual. */
const GATILHO_POR_CONDICAO: Record<string, { trigger: string; tipo: string }> = {
  lead_stuck_stage:     { trigger: 'lead_verificado',      tipo: 'tempo_parado_dias' },
  no_patient_reply:     { trigger: 'lead_verificado',      tipo: 'sem_resposta_paciente_horas' },
  no_agent_reply:       { trigger: 'lead_verificado',      tipo: 'sem_resposta_atendente_horas' },
  lead_no_task:         { trigger: 'lead_verificado',      tipo: 'sem_tarefa_pendente' },
  agendado_amanha:      { trigger: 'data_dia_anterior',    tipo: '' },
}

/** O gatilho de cada status de orçamento. */
const GATILHO_POR_STATUS_ORCAMENTO: Record<string, string> = {
  criado:         'orcamento_criado',
  enviado:        'orcamento_enviado',
  visualizado:    'orcamento_visualizado',
  aceito:         'orcamento_aceito',
  recusado:       'orcamento_recusado',
  em_negociacao:  'orcamento_em_negociacao',
  expirado:       'orcamento_expirado',
}

/** Uma regra por tempo do motor atual (linha de `wa_timed_automations`). */
interface RegraTempo {
  id: string
  unit_id: string
  nome?: string | null
  ativo: boolean
  condition: string
  threshold_hours?: number | null
  action: string
  template_id?: string | null
  action_stage_id?: string | null
  filter_stage_id?: string | null
  filter_funnel_id?: string | null
  motivo_perda_id?: string | null
}

/** Uma regra por evento de orçamento (linha de `quote_automations`). */
interface RegraOrcamento {
  id: string
  unit_id: string
  ativo: boolean
  quote_status: string
  action: string
  stage_id?: string | null
  template_id?: string | null
}

/**
 * Converte uma regra por tempo no fluxo equivalente.
 * Devolve null quando a regra não tem equivalente (e diz por quê).
 */
function migrarRegraPorTempo(regra: RegraTempo): { fluxo: FluxoMigrado | null; motivo?: string } {
  const condicao = regra.condition as string
  const mapeamento = GATILHO_POR_CONDICAO[condicao]
  if (!mapeamento) return { fluxo: null, motivo: `condição "${condicao}" sem equivalente no motor V2.0` }

  const condicoes: Record<string, unknown>[] = []
  const dias = Number(regra.threshold_hours ?? 0) / 24

  if (mapeamento.tipo === 'tempo_parado_dias') {
    // A regra antiga só age em lead parado numa etapa: sem a etapa, ela não
    // faz nada (o motor atual também não).
    if (!regra.filter_stage_id) {
      return { fluxo: null, motivo: 'regra de lead parado sem etapa: no motor atual ela não age em ninguém' }
    }
    condicoes.push({
      tipo: 'tempo_parado_dias',
      valor: Math.round(dias * 100) / 100,
      etapa_id: regra.filter_stage_id,
    })
  } else if (mapeamento.tipo === 'sem_resposta_paciente_horas'
          || mapeamento.tipo === 'sem_resposta_atendente_horas') {
    condicoes.push({ tipo: mapeamento.tipo, valor: Number(regra.threshold_hours ?? 0) })
  } else if (mapeamento.tipo === 'sem_tarefa_pendente') {
    condicoes.push({ tipo: 'sem_tarefa_pendente', valor: 0 })
  }

  // Os filtros da regra viram condições: a etapa e o funil que ela exige.
  if (mapeamento.tipo !== 'tempo_parado_dias' && regra.filter_stage_id) {
    condicoes.push({ tipo: 'etapa_eq', valor: regra.filter_stage_id })
  }
  if (regra.filter_funnel_id) {
    condicoes.push({ tipo: 'funil_eq', valor: regra.filter_funnel_id })
  }

  const acoes: Record<string, unknown>[] = []
  if (regra.action === 'send_template' && regra.template_id) {
    acoes.push({ tipo: 'enviar_modelo', params: { template_id: regra.template_id } })
  }
  if (regra.action === 'move_stage' && regra.action_stage_id) {
    acoes.push({ tipo: 'mover_etapa', params: { etapa_id: regra.action_stage_id } })
  }
  if (regra.action === 'mark_lost') {
    if (!regra.motivo_perda_id) {
      return { fluxo: null, motivo: 'regra de marcar perdido sem motivo escolhido' }
    }
    acoes.push({ tipo: 'marcar_perdido', params: { motivo_id: regra.motivo_perda_id } })
  }

  if (acoes.length === 0) {
    return { fluxo: null, motivo: `regra sem ação configurada (action="${regra.action}")` }
  }

  return {
    fluxo: {
      nome: regra.nome || `Regra por tempo #${regra.id}`,
      definicao: {
        trigger: mapeamento.trigger,
        condicoes,
        acoes,
        config: { loop_max: 10, paralelo: false },
      },
      origem: 'wa_timed_automations',
      origem_id: regra.id,
    },
  }
}

/** Converte uma regra de orçamento no fluxo equivalente. */
function migrarRegraDeOrcamento(regra: RegraOrcamento): { fluxo: FluxoMigrado | null; motivo?: string } {
  const trigger = GATILHO_POR_STATUS_ORCAMENTO[regra.quote_status as string]
  if (!trigger) return { fluxo: null, motivo: `status de orçamento "${regra.quote_status}" sem equivalente` }

  const acoes: Record<string, unknown>[] = []
  if (regra.action === 'move_stage' && regra.stage_id) {
    acoes.push({ tipo: 'mover_etapa', params: { etapa_id: regra.stage_id } })
  }
  if (regra.action === 'archive') {
    // No motor atual, "archive" na regra de orçamento marca o negócio como
    // perdido (migração 131) com o motivo em texto.
    acoes.push({
      tipo: 'marcar_perdido',
      params: { motivo: regra.quote_status === 'recusado' ? 'Orçamento recusado' : 'Perdido por automação de orçamento' },
    })
  }
  // O modelo da regra de orçamento é um campo à parte (template_id), não uma
  // ação: ele sai junto com a ação escolhida, se houver.
  if (regra.template_id) {
    acoes.push({ tipo: 'enviar_modelo', params: { template_id: regra.template_id } })
  }

  if (acoes.length === 0) {
    return { fluxo: null, motivo: `regra sem ação configurada (action="${regra.action}")` }
  }

  return {
    fluxo: {
      // A regra de orçamento não tem nome: ela é identificada pelo status.
      nome: `Regra de orçamento: ${regra.quote_status}`,
      definicao: {
        trigger,
        condicoes: [{ tipo: 'orcamento_status', valor: regra.quote_status }],
        acoes,
        config: { loop_max: 10, paralelo: false },
      },
      origem: 'quote_automations',
      origem_id: regra.id,
    },
  }
}

/**
 * Grava o fluxo. Se já existe um fluxo vindo da mesma regra, atualiza (por
 * isso o script pode rodar de novo sem duplicar nada).
 */
async function gravarFluxo(unitId: string, migrado: FluxoMigrado): Promise<'criado' | 'atualizado' | 'erro'> {
  if (!supabase) throw new Error('o script precisa de um cliente Supabase')

  // O script fala com o banco fora do app: as tabelas do motor V2.0 ainda não
  // estão no tipo gerado do cliente, então a consulta vem sem tipo.
  const { data: existentes, error: buscaErr } = await supabase
    .from('automacao_fluxos')
    .select('id')
    .eq('unit_id', unitId)
    .eq('origem', migrado.origem)
    .eq('origem_id', migrado.origem_id)
    .maybeSingle() as { data: { id: string } | null; error: { message: string } | null }

  if (buscaErr) {
    aviso(`Erro ao buscar o fluxo da regra ${migrado.origem_id}: ${buscaErr.message}`)
    return 'erro'
  }

  const valores = {
    unit_id: unitId,
    nome: migrado.nome,
    ativo: true,
    definicao: migrado.definicao,
    origem: migrado.origem,
    origem_id: migrado.origem_id,
    versao: 1,
  }

  if (existentes?.id) {
    const { error } = await supabase
      .from('automacao_fluxos')
      .update({ ...valores, versao: 2 } as never)
      .eq('id', existentes.id)
    if (error) {
      aviso(`Erro ao atualizar o fluxo da regra ${migrado.origem_id}: ${error.message}`)
      return 'erro'
    }
    return 'atualizado'
  }

  const { error } = await supabase.from('automacao_fluxos').insert(valores as never)
  if (error) {
    aviso(`Erro ao gravar o fluxo da regra ${migrado.origem_id}: ${error.message}`)
    return 'erro'
  }
  return 'criado'
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY

  if (!url || !key) {
    console.error('[migrar-automacoes] Erro: configure NEXT_PUBLIC_SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY')
    process.exit(1)
  }

  supabase = createClient(url, key)

  log('Migrando as regras do motor atual para fluxos do motor V2.0' + (DRY_RUN ? ' (dry-run)' : ''))

  // A tabela dos fluxos precisa existir (migração 159)
  const { error: tabelaErr } = await supabase.from('automacao_fluxos').select('id').limit(1) as
    { error: { message: string } | null }
  if (tabelaErr) {
    console.error('[migrar-automacoes] A tabela automacao_fluxos não existe: aplique a migração 159 antes.')
    process.exit(1)
  }

  let criados = 0
  let atualizados = 0
  let erros = 0
  let semEquivalente = 0
  const unidades = new Set<string>()

  // 1. Regras por tempo
  log('Lendo as regras por tempo (wa_timed_automations)...')
  const { data: porTempo, error: tempoErr } = await supabase
    .from('wa_timed_automations')
    .select('id, unit_id, nome, ativo, condition, threshold_hours, action, template_id, action_stage_id, filter_stage_id, filter_funnel_id, motivo_perda_id') as
    { data: RegraTempo[] | null; error: { message: string } | null }

  if (tempoErr) {
    aviso(`Erro ao ler as regras por tempo: ${tempoErr.message}`)
  } else {
    for (const regra of porTempo ?? []) {
      if (!regra.ativo) continue
      const { fluxo, motivo } = migrarRegraPorTempo(regra)
      if (!fluxo) {
        aviso(`Regra por tempo ${regra.id} (${regra.nome ?? ''}) não migrada: ${motivo}`)
        semEquivalente++
        continue
      }

      if (DRY_RUN) {
        log(`[dry-run] fluxo: ${fluxo.nome} — gatilho ${fluxo.definicao.trigger}, ${fluxo.definicao.acoes.length} ação(ões)`)
        continue
      }

      const resultado = await gravarFluxo(regra.unit_id, fluxo)
      unidades.add(regra.unit_id)
      if (resultado === 'criado') {
        log(`✓ Criado: ${fluxo.nome} (regra ${regra.id})`)
        criados++
      } else if (resultado === 'atualizado') {
        log(`↻ Atualizado: ${fluxo.nome} (regra ${regra.id})`)
        atualizados++
      } else {
        erros++
      }
    }
  }

  // 2. Regras de orçamento
  log('Lendo as regras de orçamento (quote_automations)...')
  const { data: deOrcamento, error: orcamentoErr } = await supabase
    .from('quote_automations')
    .select('id, unit_id, ativo, quote_status, action, stage_id, template_id') as
    { data: RegraOrcamento[] | null; error: { message: string } | null }

  if (orcamentoErr) {
    aviso(`Erro ao ler as regras de orçamento: ${orcamentoErr.message}`)
  } else {
    for (const regra of deOrcamento ?? []) {
      if (!regra.ativo) continue
      const { fluxo, motivo } = migrarRegraDeOrcamento(regra)
      if (!fluxo) {
        aviso(`Regra de orçamento ${regra.id} não migrada: ${motivo}`)
        semEquivalente++
        continue
      }

      if (DRY_RUN) {
        log(`[dry-run] fluxo: ${fluxo.nome} — gatilho ${fluxo.definicao.trigger}, ${fluxo.definicao.acoes.length} ação(ões)`)
        continue
      }

      const resultado = await gravarFluxo(regra.unit_id, fluxo)
      unidades.add(regra.unit_id)
      if (resultado === 'criado') {
        log(`✓ Criado: ${fluxo.nome} (regra ${regra.id})`)
        criados++
      } else if (resultado === 'atualizado') {
        log(`↻ Atualizado: ${fluxo.nome} (regra ${regra.id})`)
        atualizados++
      } else {
        erros++
      }
    }
  }

  // 3. Arquivamento: não há regra de arquivamento no motor atual (o
  // arquivamento é um botão da ficha do lead). O gatilho lead_arquivado fica
  // para o gestor montar o fluxo na tela.
  log('Arquivamento: o motor atual não tem regra de arquivamento — nada a migrar.')

  console.log('')
  log('=== Resumo ===')
  if (DRY_RUN) {
    log('(dry-run) nada foi gravado')
  } else {
    log(`Fluxos criados: ${criados} · atualizados: ${atualizados}`)
  }
  log(`Regras sem equivalente no motor V2.0: ${semEquivalente}`)
  if (erros > 0) log(`Erros: ${erros}`)
  if (!DRY_RUN) {
    await relatarFlag(unidades)
  }
}

/**
 * A flag decide quem trata dos eventos: com ela desligada o motor atual segue
 * no comando. O script não liga a flag (quem liga é o Infra, depois), então
 * reporta o estado real de cada unidade tocada — em vez de afirmar que a flag
 * continua desligada sem olhar.
 */
async function relatarFlag(unidades: Set<string>): Promise<void> {
  if (unidades.size === 0) return

  const { data } = await supabase!
    .from('unit_features')
    .select('unit_id, ativo')
    .eq('flag', 'AUTOMACAO_V2_ATIVA')
    .in('unit_id', [...unidades]) as
    { data: { unit_id: string; ativo: boolean }[] | null; error: { message: string } | null }

  if (data === null) {
    aviso('Não consegui ler as flags das unidades — o estado da flag AUTOMACAO_V2_ATIVA ficou sem conferir.')
    return
  }

  const ligadas = new Set(data.filter(f => f.ativo).map(f => f.unit_id))

  for (const unitId of unidades) {
    log(
      ligadas.has(unitId)
        ? `Unidade ${unitId}: a flag AUTOMACAO_V2_ATIVA está ligada — o motor novo roda com estes fluxos.`
        : `Unidade ${unitId}: a flag AUTOMACAO_V2_ATIVA está desligada — o motor atual segue no comando.`,
    )
  }
}

if (EXECUTADO_DIRETO) {
  main().catch((erro) => {
    console.error('[migrar-automacoes] erro fatal:', erro)
    process.exit(1)
  })
}

export { migrarRegraPorTempo, migrarRegraDeOrcamento }
