import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  ACAO_LABELS,
  CONDICAO_LABELS,
  TRIGGER_LABELS,
} from '../../src/lib/automacoes-v2/tipos.ts'

// O rótulo é o que o gestor lê na tela. Se alguém acrescentar um gatilho, uma
// condição ou uma ação e esquecer do rótulo, este teste reclama.

test('tipos: todo gatilho tem rótulo', () => {
  const gatilhos = [
    'mensagem_recebida', 'mensagem_enviada', 'etapa_movida',
    'orcamento_criado', 'orcamento_enviado', 'orcamento_visualizado',
    'orcamento_aceito', 'orcamento_recusado', 'orcamento_expirado',
    'orcamento_em_negociacao', 'data_chegou', 'data_dia_anterior',
    'lead_criado', 'lead_ganho', 'lead_perdido', 'lead_reaberto',
    'lead_arquivado', 'lead_desarquivado', 'lead_verificado',
    'compareceu_sim', 'compareceu_nao',
    'tarefa_criada', 'tarefa_concluida', 'tarefa_reaberta',
    'webhook',
  ]

  for (const gatilho of gatilhos) {
    assert.ok(TRIGGER_LABELS[gatilho], `gatilho sem rótulo: ${gatilho}`)
  }

  assert.deepStrictEqual(
    Object.keys(TRIGGER_LABELS).sort(),
    [...gatilhos].sort(),
    'a lista de rótulos bate com a lista de gatilhos',
  )
})

test('tipos: toda condição tem rótulo', () => {
  const condicoes = [
    'etapa_eq', 'etapa_in', 'funil_eq', 'valor_gt', 'valor_lt', 'campo_eq', 'campo_gt',
    'campo_lt', 'tempo_parado_dias', 'sem_resposta_paciente_horas',
    'sem_resposta_atendente_horas', 'sem_tarefa_pendente', 'orcamento_status',
    'campanha_eq', 'usuario_eq', 'tag_presente',
  ]

  for (const condicao of condicoes) {
    assert.ok(CONDICAO_LABELS[condicao], `condição sem rótulo: ${condicao}`)
  }

  assert.deepStrictEqual(
    Object.keys(CONDICAO_LABELS).sort(),
    [...condicoes].sort(),
    'a lista de rótulos bate com a lista de condições',
  )
})

test('tipos: toda ação tem rótulo', () => {
  const acoes = [
    'mover_etapa', 'marcar_perdido', 'enviar_modelo', 'adicionar_tag', 'remover_tag',
    'atribuir', 'notificar', 'abrir_ganho', 'abrir_perdido', 'reabrir_lead',
    'criar_tarefa', 'remover_tarefa', 'aguardar', 'ramificar', 'executar_fluxo',
    'webhook',
  ]

  for (const acao of acoes) {
    assert.ok(ACAO_LABELS[acao], `ação sem rótulo: ${acao}`)
  }

  assert.deepStrictEqual(
    Object.keys(ACAO_LABELS).sort(),
    [...acoes].sort(),
    'a lista de rótulos bate com a lista de ações',
  )
})
