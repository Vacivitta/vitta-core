import { test } from 'node:test'
import assert from 'node:assert/strict'

import { migrarRegraPorTempo, migrarRegraDeOrcamento } from '../../scripts/migrar-automacoes-v2.ts'

// ---------------------------------------------------------------------------
// A conversão das regras do motor atual para fluxos do motor V2.0
// ---------------------------------------------------------------------------

test('migração: lead parado na etapa vira verificação periódica com prazo em dias', () => {
  const { fluxo } = migrarRegraPorTempo({
    id: 'r-1',
    unit_id: 'unit-1',
    nome: 'Lead parado há 36h',
    ativo: true,
    condition: 'lead_stuck_stage',
    threshold_hours: 36,
    action: 'send_template',
    template_id: 'modelo-1',
    filter_stage_id: 'etapa-1',
  })

  assert.ok(fluxo, 'a regra virou fluxo')
  assert.strictEqual(fluxo.definicao.trigger, 'lead_verificado')
  assert.strictEqual(fluxo.definicao.condicoes.length, 1)
  assert.strictEqual(fluxo.definicao.condicoes[0].tipo, 'tempo_parado_dias')
  assert.strictEqual(fluxo.definicao.condicoes[0].valor, 1.5, '36 horas viram 1,5 dia')
  assert.strictEqual(fluxo.definicao.condicoes[0].etapa_id, 'etapa-1')
  assert.deepStrictEqual(fluxo.definicao.acoes, [
    { tipo: 'enviar_modelo', params: { template_id: 'modelo-1' } },
  ])
  assert.strictEqual(fluxo.origem, 'wa_timed_automations')
  assert.strictEqual(fluxo.origem_id, 'r-1')
})

test('migração: lead parado sem etapa não vira fluxo (no motor atual também não age)', () => {
  const { fluxo, motivo } = migrarRegraPorTempo({
    id: 'r-2',
    condition: 'lead_stuck_stage',
    threshold_hours: 24,
    action: 'send_template',
    template_id: 'modelo-1',
  })

  assert.strictEqual(fluxo, null)
  assert.match(motivo, /sem etapa/)
})

test('migração: sem resposta do paciente vira condição de horas', () => {
  const { fluxo } = migrarRegraPorTempo({
    id: 'r-3',
    condition: 'no_patient_reply',
    threshold_hours: 48,
    action: 'send_template',
    template_id: 'modelo-2',
    filter_funnel_id: 'funil-1',
  })

  assert.strictEqual(fluxo.definicao.trigger, 'lead_verificado')
  assert.strictEqual(fluxo.definicao.condicoes[0].tipo, 'sem_resposta_paciente_horas')
  assert.strictEqual(fluxo.definicao.condicoes[0].valor, 48)
  assert.strictEqual(fluxo.definicao.condicoes[1].tipo, 'funil_eq')
  assert.strictEqual(fluxo.definicao.condicoes[1].valor, 'funil-1')
})

test('migração: sem resposta do atendente e lead sem tarefa', () => {
  const atendente = migrarRegraPorTempo({
    id: 'r-4', condition: 'no_agent_reply', threshold_hours: 6, action: 'send_template', template_id: 'm',
  })
  assert.strictEqual(atendente.fluxo.definicao.condicoes[0].tipo, 'sem_resposta_atendente_horas')

  const semTarefa = migrarRegraPorTempo({
    id: 'r-5', condition: 'lead_no_task', threshold_hours: 0, action: 'send_template', template_id: 'm',
  })
  assert.strictEqual(semTarefa.fluxo.definicao.condicoes[0].tipo, 'sem_tarefa_pendente')
})

test('migração: agendado para amanhã vira o gatilho do dia anterior', () => {
  const { fluxo } = migrarRegraPorTempo({
    id: 'r-6', condition: 'agendado_amanha', threshold_hours: 0, action: 'send_template', template_id: 'm',
  })

  assert.strictEqual(fluxo.definicao.trigger, 'data_dia_anterior')
  assert.strictEqual(fluxo.definicao.condicoes.length, 0)
})

test('migração: marcar perdido usa o motivo escolhido', () => {
  const { fluxo } = migrarRegraPorTempo({
    id: 'r-7',
    condition: 'lead_stuck_stage',
    threshold_hours: 168,
    action: 'mark_lost',
    motivo_perda_id: 'motivo-1',
    filter_stage_id: 'etapa-1',
  })

  assert.deepStrictEqual(fluxo.definicao.acoes, [
    { tipo: 'marcar_perdido', params: { motivo_id: 'motivo-1' } },
  ])
})

test('migração: marcar perdido sem motivo não vira fluxo', () => {
  const { fluxo, motivo } = migrarRegraPorTempo({
    id: 'r-8', condition: 'lead_stuck_stage', threshold_hours: 168, action: 'mark_lost', filter_stage_id: 'etapa-1',
  })

  assert.strictEqual(fluxo, null)
  assert.match(motivo, /motivo/)
})

test('migração: condição desconhecida não vira fluxo', () => {
  const { fluxo, motivo } = migrarRegraPorTempo({
    id: 'r-9', condition: 'quando_o_mundo_acabar', threshold_hours: 1, action: 'send_template', template_id: 'm',
  })

  assert.strictEqual(fluxo, null)
  assert.match(motivo, /sem equivalente/)
})

test('migração: regra de orçamento vira o gatilho do status, com a condição do status', () => {
  const { fluxo } = migrarRegraDeOrcamento({
    id: 'q-1',
    unit_id: 'unit-1',
    ativo: true,
    quote_status: 'aceito',
    action: 'move_stage',
    stage_id: 'etapa-2',
  })

  assert.strictEqual(fluxo.definicao.trigger, 'orcamento_aceito')
  assert.deepStrictEqual(fluxo.definicao.condicoes, [{ tipo: 'orcamento_status', valor: 'aceito' }])
  assert.deepStrictEqual(fluxo.definicao.acoes, [
    { tipo: 'mover_etapa', params: { etapa_id: 'etapa-2' } },
  ])
  assert.strictEqual(fluxo.origem, 'quote_automations')
})

test('migração: "archive" da regra de orçamento marca o negócio como perdido', () => {
  const { fluxo } = migrarRegraDeOrcamento({
    id: 'q-2', unit_id: 'unit-1', ativo: true, quote_status: 'recusado', action: 'archive',
  })

  assert.strictEqual(fluxo.definicao.trigger, 'orcamento_recusado')
  assert.strictEqual(fluxo.definicao.acoes[0].tipo, 'marcar_perdido')
  assert.ok(fluxo.definicao.acoes[0].params.motivo, 'o motivo vai em texto')
})

test('migração: regra de orçamento sem ação não vira fluxo', () => {
  const { fluxo, motivo } = migrarRegraDeOrcamento({
    id: 'q-3', unit_id: 'unit-1', ativo: true, quote_status: 'aceito', action: 'none',
  })

  assert.strictEqual(fluxo, null)
  assert.match(motivo, /sem ação/)
})

test('migração: o modelo da regra de orçamento sai junto com a ação', () => {
  // No app, a regra de orçamento guarda o modelo em template_id (à parte da
  // ação): o modelo é enviado junto com o que a regra faz.
  const { fluxo } = migrarRegraDeOrcamento({
    id: 'q-4', unit_id: 'unit-1', ativo: true, quote_status: 'enviado',
    action: 'move_stage', stage_id: 'etapa-3', template_id: 'modelo-9',
  })

  assert.deepStrictEqual(fluxo.definicao.acoes, [
    { tipo: 'mover_etapa', params: { etapa_id: 'etapa-3' } },
    { tipo: 'enviar_modelo', params: { template_id: 'modelo-9' } },
  ])
})

test('migração: regra de orçamento só com modelo vira fluxo de envio', () => {
  const { fluxo } = migrarRegraDeOrcamento({
    id: 'q-5', unit_id: 'unit-1', ativo: true, quote_status: 'enviado',
    action: 'none', template_id: 'modelo-10',
  })

  assert.deepStrictEqual(fluxo.definicao.acoes, [
    { tipo: 'enviar_modelo', params: { template_id: 'modelo-10' } },
  ])
})

test('migração: todos os status de orçamento têm gatilho', () => {
  const status = ['criado', 'enviado', 'visualizado', 'aceito', 'recusado', 'em_negociacao', 'expirado']

  for (const um of status) {
    const { fluxo, motivo } = migrarRegraDeOrcamento({
      id: `q-${um}`, unit_id: 'unit-1', ativo: true, quote_status: um, action: 'move_stage', stage_id: 'e',
    })
    assert.ok(fluxo, `${um} sem equivalente: ${motivo}`)
    assert.ok(fluxo.definicao.trigger.startsWith('orcamento_'))
  }
})
