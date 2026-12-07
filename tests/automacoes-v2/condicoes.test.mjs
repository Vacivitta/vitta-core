import { test } from 'node:test'
import assert from 'node:assert/strict'

import { avaliarCondicoes } from '../../src/lib/automacoes-v2/condicoes.ts'

const HORA = 60 * 60 * 1000
const DIA = 24 * HORA

function contexto(lead = {}, dadosExtras = {}) {
  return {
    unit_id: 'unit-1',
    lead_id: 'lead-1',
    lead: { id: 'lead-1', nome: 'Maria', stage_id: 'etapa-1', ...lead },
    dados_extras: dadosExtras,
  }
}

test('condições: sem condições, o fluxo sempre roda', () => {
  assert.strictEqual(avaliarCondicoes([], contexto()), true)
})

test('condições: etapa é / etapa está em', () => {
  assert.strictEqual(avaliarCondicoes([{ tipo: 'etapa_eq', valor: 'etapa-1' }], contexto()), true)
  assert.strictEqual(avaliarCondicoes([{ tipo: 'etapa_eq', valor: 'etapa-2' }], contexto()), false)
  assert.strictEqual(
    avaliarCondicoes([{ tipo: 'etapa_in', valor: ['etapa-1', 'etapa-2'] }], contexto()),
    true,
  )
  assert.strictEqual(
    avaliarCondicoes([{ tipo: 'etapa_in', valor: ['etapa-2'] }], contexto()),
    false,
  )
})

test('condições: funil é', () => {
  assert.strictEqual(
    avaliarCondicoes([{ tipo: 'funil_eq', valor: 'funil-1' }], contexto({ funnel_id: 'funil-1' })),
    true,
  )
  assert.strictEqual(
    avaliarCondicoes([{ tipo: 'funil_eq', valor: 'funil-2' }], contexto({ funnel_id: 'funil-1' })),
    false,
  )
})

test('condições: valor do negócio (negociado, senão proposta, senão orçamentos)', () => {
  assert.strictEqual(avaliarCondicoes([{ tipo: 'valor_gt', valor: 500 }], contexto({ valor: 1000 })), true)
  assert.strictEqual(avaliarCondicoes([{ tipo: 'valor_gt', valor: 500 }], contexto({ valor: 100 })), false)
  assert.strictEqual(avaliarCondicoes([{ tipo: 'valor_lt', valor: 500 }], contexto({ valor: 100 })), true)
})

test('condições: campo do lead (o campo vem em "campo", o valor em "valor")', () => {
  const ctx = contexto({ origem: 'campanha-google', responsavel_id: 'user-1' })

  assert.strictEqual(
    avaliarCondicoes([{ tipo: 'campo_eq', campo: 'origem', valor: 'campanha-google' }], ctx),
    true,
  )
  assert.strictEqual(
    avaliarCondicoes([{ tipo: 'campo_eq', campo: 'origem', valor: 'instagram' }], ctx),
    false,
  )
  assert.strictEqual(
    avaliarCondicoes([{ tipo: 'campo_gt', campo: 'valor', valor: 100 }], contexto({ valor: 1000 })),
    true,
  )
})

test('condições: campanha e responsável', () => {
  const ctx = contexto({ campanha_id: 'campanha-1', responsavel_id: 'user-1' })

  assert.strictEqual(avaliarCondicoes([{ tipo: 'campanha_eq', valor: 'campanha-1' }], ctx), true)
  assert.strictEqual(avaliarCondicoes([{ tipo: 'campanha_eq', valor: 'campanha-2' }], ctx), false)
  assert.strictEqual(avaliarCondicoes([{ tipo: 'usuario_eq', valor: 'user-1' }], ctx), true)
  assert.strictEqual(avaliarCondicoes([{ tipo: 'usuario_eq', valor: 'user-2' }], ctx), false)
})

test('condições: tag presente', () => {
  assert.strictEqual(
    avaliarCondicoes([{ tipo: 'tag_presente', valor: 'vip' }], contexto({ tags: ['vip', 'novo'] })),
    true,
  )
  assert.strictEqual(
    avaliarCondicoes([{ tipo: 'tag_presente', valor: 'vip' }], contexto({ tags: ['novo'] })),
    false,
  )
})

test('condições: lead parado na etapa há N dias (com a etapa, quando vier)', () => {
  const parado = new Date(Date.now() - 10 * DIA).toISOString()
  const ctx = contexto({ stage_changed_at: parado, stage_id: 'etapa-1' })

  assert.strictEqual(avaliarCondicoes([{ tipo: 'tempo_parado_dias', valor: 7 }], ctx), true)
  assert.strictEqual(avaliarCondicoes([{ tipo: 'tempo_parado_dias', valor: 15 }], ctx), false)
  assert.strictEqual(
    avaliarCondicoes([{ tipo: 'tempo_parado_dias', valor: 7, etapa_id: 'etapa-1' }], ctx),
    true,
  )
  assert.strictEqual(
    avaliarCondicoes([{ tipo: 'tempo_parado_dias', valor: 7, etapa_id: 'etapa-9' }], ctx),
    false,
  )
})

test('condições: sem resposta do paciente — quem cala é o paciente', () => {
  // O paciente falou por último há 30h: quem está em silêncio é o atendente.
  const pacienteFalou = contexto({
    ultima_mensagem_paciente_em: new Date(Date.now() - 30 * HORA).toISOString(),
    ultima_mensagem_atendente_em: new Date(Date.now() - 40 * HORA).toISOString(),
  })

  assert.strictEqual(
    avaliarCondicoes([{ tipo: 'sem_resposta_paciente_horas', valor: 24 }], pacienteFalou),
    false,
    'o paciente respondeu, então não é "sem resposta do paciente"',
  )
  assert.strictEqual(
    avaliarCondicoes([{ tipo: 'sem_resposta_atendente_horas', valor: 24 }], pacienteFalou),
    true,
    'o atendente é que não responde há 30h',
  )
})

test('condições: sem resposta do atendente — quem cala é o atendente', () => {
  // A última mensagem foi nossa, há 30h: o paciente não responde há 30h.
  const nosFalamos = contexto({
    ultima_mensagem_paciente_em: new Date(Date.now() - 40 * HORA).toISOString(),
    ultima_mensagem_atendente_em: new Date(Date.now() - 30 * HORA).toISOString(),
  })

  assert.strictEqual(
    avaliarCondicoes([{ tipo: 'sem_resposta_paciente_horas', valor: 24 }], nosFalamos),
    true,
  )
  assert.strictEqual(
    avaliarCondicoes([{ tipo: 'sem_resposta_paciente_horas', valor: 48 }], nosFalamos),
    false,
  )
  assert.strictEqual(
    avaliarCondicoes([{ tipo: 'sem_resposta_atendente_horas', valor: 24 }], nosFalamos),
    false,
  )
})

test('condições: sem resposta do paciente, com quem nunca falou', () => {
  // O paciente nunca falou: a última mensagem é nossa e já é antiga.
  const soNos = contexto({
    ultima_mensagem_paciente_em: null,
    ultima_mensagem_atendente_em: new Date(Date.now() - 30 * HORA).toISOString(),
  })

  assert.strictEqual(
    avaliarCondicoes([{ tipo: 'sem_resposta_paciente_horas', valor: 24 }], soNos),
    true,
  )
})

test('condições: sem tarefa pendente', () => {
  assert.strictEqual(avaliarCondicoes([{ tipo: 'sem_tarefa_pendente', valor: 0 }], contexto({ tarefas_pendentes: 0 })), true)
  assert.strictEqual(avaliarCondicoes([{ tipo: 'sem_tarefa_pendente', valor: 0 }], contexto({ tarefas_pendentes: 2 })), false)
})

test('condições: status do orçamento vem do evento', () => {
  assert.strictEqual(
    avaliarCondicoes([{ tipo: 'orcamento_status', valor: 'aceito' }], contexto({}, { orcamento_status: 'aceito' })),
    true,
  )
  assert.strictEqual(
    avaliarCondicoes([{ tipo: 'orcamento_status', valor: 'recusado' }], contexto({}, { orcamento_status: 'aceito' })),
    false,
  )
})

test('condições: AND — todas precisam valer', () => {
  const condicoes = [
    { tipo: 'etapa_eq', valor: 'etapa-1' },
    { tipo: 'valor_gt', valor: 500 },
  ]

  assert.strictEqual(avaliarCondicoes(condicoes, contexto({ valor: 1000 })), true)
  assert.strictEqual(avaliarCondicoes(condicoes, contexto({ valor: 100 })), false)
})

test('condições: OR — a "logica" da condição diz como ela se junta com a anterior', () => {
  const condicoes = [
    { tipo: 'etapa_eq', valor: 'etapa-1' },
    { tipo: 'valor_gt', valor: 500, logica: 'OR' },
  ]

  assert.strictEqual(avaliarCondicoes(condicoes, contexto({ stage_id: 'etapa-9', valor: 1000 })), true)
  assert.strictEqual(avaliarCondicoes(condicoes, contexto({ stage_id: 'etapa-9', valor: 100 })), false)
})

test('condições: sem lead no contexto, nada é satisfeito', () => {
  assert.strictEqual(
    avaliarCondicoes([{ tipo: 'etapa_eq', valor: 'etapa-1' }], { unit_id: 'unit-1', lead_id: 'lead-1' }),
    false,
  )
})
