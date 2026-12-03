import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  antecedenciaDoFunil, etapaDoAgendamento, etapaDoRetorno, etapasDeAgendamento,
  faixaDoDia, instanteNoDia, rotuloDoAgendamento,
} from '../src/lib/agendamento.ts'

function etapa(id, extra = {}) {
  return {
    id, funnel_id: 'f', nome: id, cor: '#000', ordem: 1,
    alerta_horas: null, sla_mensal: false, resultado: null,
    campos_obrigatorios: [], unit_id: 'u', created_at: '', ...extra,
  }
}

const etapas = [
  etapa('novo',    { ordem: 0 }),
  etapa('aceito', { ordem: 1 }),
  etapa('agendado', { ordem: 2 }),
  etapa('ganho',  { ordem: 3, resultado: 'ganho' }),
  etapa('perdido', { ordem: 4, resultado: 'perdido' }),
]

test('etapas de agendamento são as sem resultado', () => {
  assert.deepEqual(etapasDeAgendamento(etapas).map(e => e.id), ['novo', 'aceito', 'agendado'])
})

test('rotuloDoAgendamento usa o nome do gestor e tem padrão', () => {
  assert.equal(rotuloDoAgendamento({ rotulo_agendamento: 'Próxima dose' }), 'Próxima dose')
  assert.equal(rotuloDoAgendamento({ rotulo_agendamento: '   ' }), 'Agendado para')
  assert.equal(rotuloDoAgendamento({}), 'Agendado para')
  assert.equal(rotuloDoAgendamento(null), 'Agendado para')
})

test('agendar move para a etapa configurada', () => {
  const config = { etapa_agendamento: 'agendado' }
  assert.equal(etapaDoAgendamento(config, etapas, 'aceito')?.id, 'agendado')
})

test('funil sem etapa de agendamento não move o card', () => {
  assert.equal(etapaDoAgendamento({}, etapas, 'aceito'), null)
  assert.equal(etapaDoAgendamento({ etapa_agendamento: 'inexistente' }, etapas, 'aceito'), null)
})

test('card já na etapa de agendamento não é movido', () => {
  assert.equal(etapaDoAgendamento({ etapa_agendamento: 'agendado' }, etapas, 'agendado'), null)
})

test('etapa de resultado não recebe negócio agendado', () => {
  assert.equal(etapaDoAgendamento({ etapa_agendamento: 'ganho' }, etapas, 'aceito'), null)
  assert.equal(etapaDoRetorno({ etapa_retorno: 'perdido' }, etapas, 'agendado'), null)
})

test('não compareceu devolve para a etapa de retorno', () => {
  assert.equal(etapaDoRetorno({ etapa_retorno: 'aceito' }, etapas, 'agendado')?.id, 'aceito')
  assert.equal(etapaDoRetorno({}, etapas, 'agendado'), null)
  assert.equal(etapaDoRetorno({ etapa_retorno: 'aceito' }, etapas, 'aceito'), null)
})

// ── Dia no fuso da unidade ───────────────────────────────────────────────────

test('faixaDoDia pega o dia inteiro no fuso da unidade', () => {
  const agora = new Date('2026-12-04T12:00:00Z')
  const sp = faixaDoDia('America/Sao_Paulo', 0, agora)
  assert.equal(sp.inicio.toISOString(), '2026-12-04T03:00:00.000Z') // meia-noite de Brasília (UTC-3)
  assert.equal(sp.fim.toISOString(), '2026-12-05T03:00:00.000Z')
  const manaus = faixaDoDia('America/Manaus', 0, agora)
  assert.equal(manaus.inicio.toISOString(), '2026-12-04T04:00:00.000Z') // Manaus (UTC-4)
})

test('faixaDoDia conta os dias à frente', () => {
  const agora = new Date('2026-12-04T12:00:00Z')
  const amanha = faixaDoDia('America/Sao_Paulo', 1, agora)
  assert.equal(amanha.inicio.toISOString(), '2026-12-05T03:00:00.000Z')
  assert.equal(amanha.fim.toISOString(), '2026-12-06T03:00:00.000Z')
})

test('faixaDoDia vira o mês e o ano', () => {
  const agora = new Date('2026-12-31T12:00:00Z')
  const amanha = faixaDoDia('America/Sao_Paulo', 1, agora)
  assert.equal(amanha.inicio.toISOString(), '2027-01-01T03:00:00.000Z')
})

test('instanteNoDia mantém a hora e muda o dia', () => {
  assert.equal(
    instanteNoDia('America/Sao_Paulo', '2026-12-04T17:00:00.000Z', 1),
    '2026-12-05T17:00:00.000Z',
  )
  assert.equal(
    instanteNoDia('America/Sao_Paulo', '2026-12-04T17:00:00.000Z', -1),
    '2026-12-03T17:00:00.000Z',
  )
})

test('antecedenciaDoFunil usa o que o gestor configurou', () => {
  assert.equal(antecedenciaDoFunil({ antecedencia_dias: 3 }), 3)
  assert.equal(antecedenciaDoFunil({ antecedencia_dias: 0 }), 0)
  assert.equal(antecedenciaDoFunil({}), 1)
  assert.equal(antecedenciaDoFunil(null), 1)
  assert.equal(antecedenciaDoFunil({ antecedencia_dias: 99 }), 30)
})
