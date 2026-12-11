import { test } from 'node:test'
import assert from 'node:assert/strict'

import { executarFluxo } from '../../src/lib/automacoes-v2/engine.ts'
import { criarSupabaseFalso } from './fake-supabase.mjs'

const UNIT = 'unit-1'
const LEAD = 'lead-1'

function fluxo(definicao, extras = {}) {
  return {
    id: 'fluxo-1',
    unit_id: UNIT,
    nome: 'Fluxo de teste',
    ativo: true,
    versao: 1,
    criado_por: null,
    criado_em: new Date().toISOString(),
    atualizado_em: new Date().toISOString(),
    origem: null,
    origem_id: null,
    definicao: {
      trigger: 'mensagem_recebida',
      condicoes: [],
      acoes: [],
      config: { loop_max: 10, paralelo: false },
      ...definicao,
    },
    ...extras,
  }
}

const contexto = {
  unit_id: UNIT,
  lead_id: LEAD,
  lead: { id: LEAD, nome: 'Maria', stage_id: 'etapa-1', valor: 1000 },
}

function sem(seed = {}) {
  return criarSupabaseFalso({
    leads: [{ id: LEAD, responsavel_id: null }],
    // user-1 e user-2 são da unidade; user-fora é de outra
    user_units: [
      { id: 'uu-1', user_id: 'user-1', unit_id: UNIT },
      { id: 'uu-2', user_id: 'user-2', unit_id: UNIT },
      { id: 'uu-3', user_id: 'user-fora', unit_id: 'unit-2' },
    ],
    ...seed,
  })
}

test('engine: gatilho diferente do evento — pula e deixa rastro', async () => {
  const supabase = sem()

  const resultado = await executarFluxo(supabase, fluxo({}), contexto, 'orcamento_aceito')

  assert.strictEqual(resultado.ok, false)
  assert.strictEqual(resultado.motivo, 'gatilho_diferente')
  assert.strictEqual(supabase._dados.automacao_execucoes.length, 1)
  assert.strictEqual(supabase._dados.automacao_execucoes[0].resultado, 'pulado')
})

test('engine: condição não satisfeita — pula', async () => {
  const supabase = sem()

  const resultado = await executarFluxo(
    supabase,
    fluxo({ condicoes: [{ tipo: 'etapa_eq', valor: 'outra-etapa' }] }),
    contexto,
    'mensagem_recebida',
  )

  assert.strictEqual(resultado.ok, false)
  assert.strictEqual(resultado.motivo, 'condicoes_nao_satisfeitas')
  assert.strictEqual(supabase._dados.automacao_execucoes[0].resultado, 'pulado')
})

test('engine: ações rodam em ordem e o rastro fecha como sucesso', async () => {
  const supabase = sem()

  const resultado = await executarFluxo(
    supabase,
    fluxo({ acoes: [
      { tipo: 'atribuir', params: { usuario_id: 'user-1' } },
      { tipo: 'atribuir', params: { usuario_id: 'user-2' } },
    ] }),
    contexto,
    'mensagem_recebida',
  )

  assert.strictEqual(resultado.ok, true)
  assert.deepStrictEqual(resultado.acoes_executadas, ['atribuir', 'atribuir'])
  assert.strictEqual(supabase._dados.leads[0].responsavel_id, 'user-2', 'a última ação define o responsável')

  const rastro = supabase._dados.automacao_execucoes[0]
  assert.strictEqual(rastro.resultado, 'sucesso')
  assert.strictEqual(rastro.fluxo_id, 'fluxo-1')
  assert.strictEqual(rastro.lead_id, LEAD)
  assert.deepStrictEqual(rastro.contexto.acoes, ['atribuir', 'atribuir'])
  assert.ok(rastro.finalizado_em, 'o rastro foi fechado')
})

test('engine: ação que falha — o rastro fica como falhou', async () => {
  const supabase = sem()

  const resultado = await executarFluxo(
    supabase,
    fluxo({ acoes: [{ tipo: 'mover_etapa', params: {} }] }), // sem etapa_id
    contexto,
    'mensagem_recebida',
  )

  assert.strictEqual(resultado.ok, false)
  assert.match(resultado.motivo, /etapa_id/)
  assert.strictEqual(supabase._dados.automacao_execucoes[0].resultado, 'falhou')
})

test('engine: dois workers no mesmo lead ao mesmo tempo — só um entra', async () => {
  const supabase = sem()

  const [primeiro, segundo] = await Promise.all([
    executarFluxo(supabase, fluxo({}), contexto, 'mensagem_recebida'),
    executarFluxo(supabase, fluxo({}), contexto, 'mensagem_recebida'),
  ])

  const[p, q] = primeiro.ok ? [primeiro, segundo] : [segundo, primeiro]
  assert.strictEqual(p.ok, true)
  assert.strictEqual(q.ok, false)
  assert.strictEqual(q.motivo, 'trava_ativa')
})

test('engine: a trava é solta no fim', async () => {
  const supabase = sem()

  await executarFluxo(supabase, fluxo({}), contexto, 'mensagem_recebida')

  assert.strictEqual(supabase._dados.automacao_locks.size, 0)
})

test('engine: o mesmo fluxo rodando demais na hora é cortado', async () => {
  // Dentro da janela do loop, com folga: na borda exacta o corte dependia do
  // relógio e o teste oscilava.
  const desde = new Date(Date.now() - 30 * 60 * 1000).toISOString()
  const execucoes = Array.from({ length: 10 }, (_, i) => ({
    id: `exec-${i}`,
    fluxo_id: 'fluxo-1',
    unit_id: UNIT,
    lead_id: LEAD,
    gatilho: 'mensagem_recebida',
    resultado: 'sucesso',
    iniciado_em: desde,
  }))
  const supabase = sem({ automacao_execucoes: execucoes })

  const resultado = await executarFluxo(supabase, fluxo({}), contexto, 'mensagem_recebida')

  assert.strictEqual(resultado.ok, false)
  assert.strictEqual(resultado.motivo, 'loop_detectado')
  const ultima = supabase._dados.automacao_execucoes.at(-1)
  assert.strictEqual(ultima.resultado, 'loop_detectado')
})

test('engine: cascade além do limite é recusada', async () => {
  const supabase = sem()

  const resultado = await executarFluxo(supabase, fluxo({}), contexto, 'mensagem_recebida', {
    profundidade: 4,
  })

  assert.strictEqual(resultado.ok, false)
  assert.strictEqual(resultado.motivo, 'profundidade_maxima')
  assert.strictEqual(supabase._dados.automacao_execucoes.length, 0, 'nem entra no rastro')
})

test('engine: a ação "aguardar" para o fluxo e registra a hora de volta', async () => {
  const supabase = sem()

  const resultado = await executarFluxo(
    supabase,
    fluxo({ acoes: [{ tipo: 'aguardar', params: { horas: 6 } }] }),
    contexto,
    'mensagem_recebida',
  )

  assert.strictEqual(resultado.ok, true)
  assert.ok(resultado.aguardando, 'devolve a hora de volta')
  assert.strictEqual(supabase._dados.automacao_execucoes.length, 1, 'uma linha de rastro só')
  assert.strictEqual(supabase._dados.automacao_execucoes[0].resultado, 'aguardando')
  assert.ok(supabase._dados.automacao_execucoes[0].contexto.reavaliar_em)
  assert.strictEqual(
    supabase._dados.automacao_execucoes[0].contexto.proxima_acao, 1,
    'guarda onde parar, para a retomada não repetir o que já rodou',
  )
  assert.strictEqual(
    supabase._dados.automacao_execucoes[0].finalizado_em, null,
    'a execução que espera não terminou',
  )
})

test('engine: retomar continua de onde parou, sem repetir as ações anteriores', async () => {
  const supabase = sem()

  const comEspera = fluxo({ acoes: [
    { tipo: 'atribuir', params: { usuario_id: 'user-1' } },
    { tipo: 'aguardar', params: { horas: 6 } },
    { tipo: 'atribuir', params: { usuario_id: 'user-2' } },
  ] })

  const primeira = await executarFluxo(supabase, comEspera, contexto, 'mensagem_recebida')
  assert.ok(primeira.aguardando)

  const execucao = supabase._dados.automacao_execucoes[0]
  assert.deepStrictEqual(execucao.contexto.acoes, ['atribuir', 'aguardar'])

  // A retomada: o cron devolve a mesma linha de rastro e de onde parou.
  const retomada = await executarFluxo(supabase, comEspera, contexto, 'mensagem_recebida', {
    execucaoId: execucao.id,
    retomarDoIndice: execucao.contexto.proxima_acao,
    acoesAnteriores: execucao.contexto.acoes,
  })

  assert.strictEqual(retomada.ok, true)
  assert.deepStrictEqual(
    retomada.acoes_executadas, ['atribuir', 'aguardar', 'atribuir'],
    'a retomada só adds o que faltava',
  )
  assert.strictEqual(supabase._dados.leads[0].responsavel_id, 'user-2')
  assert.strictEqual(supabase._dados.automacao_execucoes.length, 1, 'a mesma linha de rastro')
  assert.strictEqual(supabase._dados.automacao_execucoes[0].resultado, 'sucesso')
  assert.ok(supabase._dados.automacao_execucoes[0].finalizado_em)
})

test('engine: execuções puladas por condição não contam como loop', async () => {
  const desde = new Date(Date.now() - 30 * 60 * 1000).toISOString()
  const execucoes = Array.from({ length: 10 }, (_, i) => ({
    id: `exec-${i}`,
    fluxo_id: 'fluxo-1',
    unit_id: UNIT,
    lead_id: LEAD,
    gatilho: 'mensagem_recebida',
    resultado: 'pulado',
    iniciado_em: desde,
  }))
  const supabase = sem({ automacao_execucoes: execucoes })

  const resultado = await executarFluxo(supabase, fluxo({}), contexto, 'mensagem_recebida')

  assert.strictEqual(resultado.ok, true, 'pulou 10 vezes, mas nenhuma fez trabalho')
})

test('engine: o mesmo modelo não é reenviado dentro de 24h', async () => {
  const umaHora = 60 * 60 * 1000
  const supabase = sem({
    wa_conversations: [{
      id: 'conv-1', lead_id: LEAD, wa_phone: '5511999999999', conexao_id: 'conexao-1', status: 'open',
    }],
    wa_message_templates: [{ id: 'modelo-1', template_name: 'lembrete' }],
    // O mesmo modelo já saiu há uma hora:
    wa_messages: [{
      id: 'msg-1', conversation_id: 'conv-1', direction: 'outbound', type: 'template',
      template_name: 'lembrete', created_at: new Date(Date.now() - umaHora).toISOString(),
    }],
  })

  const resultado = await executarFluxo(
    supabase,
    fluxo({ acoes: [{ tipo: 'enviar_modelo', params: { template_id: 'modelo-1' } }] }),
    contexto,
    'mensagem_recebida',
  )

  assert.strictEqual(resultado.ok, true, 'a ação pulada não quebra o fluxo')
  assert.strictEqual(
    supabase._dados.wa_messages.length, 1,
    'nenhuma mensagem nova: o modelo já tinha saído',
  )
  const rastro = supabase._dados.automacao_execucoes[0]
  assert.strictEqual(rastro.resultado, 'sucesso')
  assert.match(rastro.contexto.pulados[0], /24h/)
})

test('engine: lead arquivado não entra em fluxo nenhum', async () => {
  const supabase = sem()

  const resultado = await executarFluxo(
    supabase,
    fluxo({ acoes: [{ tipo: 'atribuir', params: { usuario_id: 'user-1' } }] }),
    { ...contexto, lead: { ...contexto.lead, arquivado: true } },
    'mensagem_recebida',
  )

  assert.strictEqual(resultado.ok, false)
  assert.strictEqual(resultado.motivo, 'arquivado')
  assert.strictEqual(supabase._dados.leads[0].responsavel_id, null, 'nenhuma ação rodou')
  assert.strictEqual(supabase._dados.automacao_execucoes[0].resultado, 'pulado')
})

test('engine: negócio ganho não muda de etapa', async () => {
  const supabase = sem()

  const resultado = await executarFluxo(
    supabase,
    fluxo({ acoes: [{ tipo: 'mover_etapa', params: { etapa_id: 'etapa-9' } }] }),
    { ...contexto, lead: { ...contexto.lead, status: 'ganho' } },
    'mensagem_recebida',
  )

  assert.strictEqual(resultado.ok, false)
  assert.match(resultado.motivo, /ganho/)
  assert.strictEqual(
    supabase._dados.leads[0].stage_id, undefined,
    'o lead não mudou de etapa',
  )
  assert.strictEqual(
    supabase._dados.automacao_execucoes[0].resultado, 'falhou',
    'o rastro diz o que aconteceu',
  )
})

test('engine: fluxo paralelo não trava', async () => {
  const supabase = sem()

  const primeiro = await executarFluxo(
    supabase, fluxo({ config: { loop_max: 10, paralelo: true } }), contexto, 'mensagem_recebida',
  )
  const segundo = await executarFluxo(
    supabase, fluxo({ config: { loop_max: 10, paralelo: true } }), contexto, 'mensagem_recebida',
  )

  assert.strictEqual(primeiro.ok, true)
  assert.strictEqual(segundo.ok, true)
  assert.strictEqual(supabase._dados.automacao_locks.size, 0, 'não gravou trava')
})

test('ações: atribuir a um usuário de outra unidade falha e não mexe no lead', async () => {
  const supabase = sem()

  const resultado = await executarFluxo(
    supabase,
    fluxo({ acoes: [{ tipo: 'atribuir', params: { usuario_id: 'user-fora' } }] }),
    contexto,
    'mensagem_recebida',
  )

  assert.strictEqual(resultado.ok, false)
  assert.strictEqual(supabase._dados.leads[0].responsavel_id, null)
  assert.strictEqual(supabase._dados.automacao_execucoes[0].resultado, 'falhou')
})

test('ações: evento causado por agente não envia modelo nem abre outro fluxo', async () => {
  const supabase = sem()

  const resultado = await executarFluxo(
    supabase,
    fluxo({ acoes: [
      { tipo: 'enviar_modelo', params: { template_id: 'modelo-1' } },
      { tipo: 'executar_fluxo', params: { fluxo_id: 'fluxo-2' } },
      { tipo: 'atribuir', params: { usuario_id: 'user-1' } },
    ] }),
    { ...contexto, origem: 'agente' },
    'mensagem_recebida',
  )

  assert.strictEqual(resultado.ok, true)
  assert.deepStrictEqual(resultado.acoes_executadas, ['atribuir'])
  assert.strictEqual(supabase._dados.automacao_execucoes[0].contexto.pulados.length, 2)
})

test('ações: marcar perdido (só texto) não mexe em negócio ganho', async () => {
  const supabase = sem({ leads: [{ id: LEAD, status: 'ganho', funnel_id: 'funil-1', stage_id: 'etapa-1' }] })

  const resultado = await executarFluxo(
    supabase,
    fluxo({ acoes: [{ tipo: 'marcar_perdido', params: { motivo: 'sem retorno' } }] }),
    contexto,
    'mensagem_recebida',
  )

  assert.strictEqual(resultado.ok, true)
  assert.strictEqual(supabase._dados.leads[0].status, 'ganho')
})

test('engine: no cron, condição que não passa sai sem gravar rastro', async () => {
  const supabase = sem()

  const resultado = await executarFluxo(
    supabase,
    fluxo({ condicoes: [{ tipo: 'etapa_eq', valor: 'outra-etapa' }], acoes: [{ tipo: 'atribuir', params: { usuario_id: 'user-1' } }] }),
    contexto,
    'mensagem_recebida',
    { semRastroSeNaoPassar: true },
  )

  assert.strictEqual(resultado.ok, false)
  assert.strictEqual(resultado.motivo, 'condicoes_nao_satisfeitas')
  assert.strictEqual(supabase._dados.automacao_execucoes.length, 0)
})
