import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  configDoAgente, dentroDaJanela, estadoAntes, extrairJson, inicioDoDiaNoFuso, montarHistorico,
  nivelEfetivo, reversaoDe, semNome, validarAnalise, validarParametros,
} from '../src/lib/agentes/monitor/regras.ts'
import { criarCifra } from '../src/lib/cifra.ts'

const U = '11111111-1111-4111-8111-111111111111'

test('agente: parâmetros conferidos por tipo; desconhecidos caem fora', () => {
  assert.deepStrictEqual(validarParametros('mover_etapa', { etapa_id: U, lixo: 'x' }), { ok: true, params: { etapa_id: U } })
  assert.strictEqual(validarParametros('mover_etapa', { etapa_id: 'etapa-2' }).ok, false)
  assert.strictEqual(validarParametros('mover_etapa', {}).ok, false, 'etapa_id obrigatório')
  assert.strictEqual(validarParametros('webhook', { url: 'http://x' }).ok, false, 'webhook não é ação de agente')
  assert.strictEqual(validarParametros('abrir_ganho', { valor: -5 }).ok, false)
  assert.deepStrictEqual(validarParametros('notificar', { titulo: '  Atenção ', corpo: 'x'.repeat(900) }).params.corpo.length, 500)
})

test('agente: ação com o paciente nunca é executada direto', () => {
  assert.strictEqual(nivelEfetivo('enviar_modelo', 'executar'), 'sugerir')
  assert.strictEqual(nivelEfetivo('executar_fluxo', 'executar'), 'sugerir')
  assert.strictEqual(nivelEfetivo('adicionar_tag', 'executar'), 'executar')
})

test('agente: a saída do LLM é validada e o nível vem da configuração', () => {
  const permitidas = new Map([['adicionar_tag', 'executar'], ['enviar_modelo', 'executar'], ['mover_etapa', 'sugerir']])
  const a = validarAnalise({
    pontuacao: 14,
    flags: [{ regra: 'demora', gravidade: 'grave', motivo: 'm' }],
    resumo: 'ok',
    acoesPropostas: [
      { acao: 'adicionar_tag', nivel: 'observar', parametros: { tag: 'vip' }, motivo: 'm1' },
      { acao: 'enviar_modelo', parametros: { template_id: U }, motivo: 'm2' },
      { acao: 'mover_etapa', parametros: { etapa_id: 'outra-unidade' }, motivo: 'm3' },
      { acao: 'marcar_perdido', parametros: {}, motivo: 'm4' },
    ],
  }, permitidas)
  assert.strictEqual(a.pontuacao, 10)
  assert.strictEqual(a.flags[0].gravidade, 'media')
  assert.deepStrictEqual(a.acoes.map(x => [x.acao, x.nivel]), [['adicionar_tag', 'executar'], ['enviar_modelo', 'sugerir']])
  assert.deepStrictEqual(a.descartadas.map(d => d.acao), ['mover_etapa', 'marcar_perdido'])
  assert.throws(() => validarAnalise({ resumo: 'sem pontuação' }, permitidas))
  assert.throws(() => validarAnalise([], permitidas))
})

test('agente: JSON dentro de markdown', () => {
  assert.deepStrictEqual(extrairJson('Segue:\n```json\n{"pontuacao": 7}\n```'), { pontuacao: 7 })
  assert.throws(() => extrairJson('sem json'))
})

test('agente: configuração com padrões seguros', () => {
  assert.deepStrictEqual(configDoAgente({}), { provedor: 'openai', modelo: 'gpt-4o-mini', limiteDiarioUsd: 5, intervaloMinutos: 30, janela: null })
  const c = configDoAgente({ provedor: 'anthropic', limite_custo_diario: 9999, intervalo_minutos: 1, janela: { inicio: '08:00', fim: '25:00' } })
  assert.strictEqual(c.modelo, null, 'provedor sem modelo configurado não chama')
  assert.strictEqual(c.limiteDiarioUsd, 100)
  assert.strictEqual(c.intervaloMinutos, 30)
  assert.strictEqual(c.janela, null)
  assert.strictEqual(configDoAgente({ modelo: 'gpt-4o; drop' }).modelo, 'gpt-4o-mini')
})

test('agente: janela de horário e início do dia no fuso da unidade', () => {
  const meioDiaSP = new Date('2026-12-11T15:00:00Z') // 12:00 em São Paulo
  assert.strictEqual(dentroDaJanela({ inicio: '08:00', fim: '20:00' }, meioDiaSP, 'America/Sao_Paulo'), true)
  assert.strictEqual(dentroDaJanela({ inicio: '13:00', fim: '20:00' }, meioDiaSP, 'America/Sao_Paulo'), false)
  assert.strictEqual(dentroDaJanela({ inicio: '22:00', fim: '06:00' }, new Date('2026-12-12T02:00:00Z'), 'America/Sao_Paulo'), true)
  assert.strictEqual(dentroDaJanela(null, meioDiaSP, 'America/Sao_Paulo'), true)
  // 01:30 UTC do dia 12 ainda é dia 11 em São Paulo
  assert.strictEqual(inicioDoDiaNoFuso(new Date('2026-12-12T01:30:00Z'), 'America/Sao_Paulo').toISOString(), '2026-12-11T03:00:00.000Z')
  assert.strictEqual(inicioDoDiaNoFuso(new Date('2026-12-11T15:00:00Z'), 'America/Manaus').toISOString(), '2026-12-11T04:00:00.000Z')
})

test('agente: o histórico vai sem nome e sem contato', () => {
  const h = montarHistorico([
    { direction: 'inbound', content: 'Oi, sou a Maria Souza, meu cel é (11) 98765-4321', type: 'text' },
    { direction: 'outbound', content: 'Olá Maria! Mande seu email', type: 'text' },
    { direction: 'inbound', content: 'maria@exemplo.com', type: 'text' },
    { direction: 'inbound', content: '', type: 'image' },
  ], 'Maria Souza')
  assert.ok(!/Maria|Souza|98765|maria@/i.test(h), h)
  assert.deepStrictEqual(h.split('\n').map(l => l.split(':')[0]), ['Paciente', 'Atendente', 'Paciente'])
  assert.strictEqual(semNome('Marina e Ana', 'Ana'), 'Marina e [PACIENTE]', 'nome só como palavra inteira')
})

test('agente: desfazer usa o estado gravado e só o que tem volta segura', () => {
  const lead = { stage_id: U, responsavel_id: null }
  assert.deepStrictEqual(estadoAntes('mover_etapa', lead), { stage_id_anterior: U })
  assert.deepStrictEqual(reversaoDe('mover_etapa', { etapa_id: 'x', stage_id_anterior: U }), { acao: 'mover_etapa', params: { etapa_id: U } })
  assert.strictEqual(reversaoDe('mover_etapa', {}), null)
  assert.strictEqual(reversaoDe('atribuir', { usuario_id: U, usuario_id_anterior: null }), null, 'sem responsável antes: sem volta')
  assert.deepStrictEqual(reversaoDe('adicionar_tag', { tag: 'vip' }), { acao: 'remover_tag', params: { tag: 'vip' } })
  assert.strictEqual(reversaoDe('criar_tarefa', { titulo: 't' }), null)
  assert.strictEqual(reversaoDe('notificar', { titulo: 't' }), null)
})

test('cifra: cada segredo com a sua variável de ambiente', () => {
  const ia = criarCifra('TESTE_CIFRA_IA')
  assert.strictEqual(ia.disponivel(), false)
  process.env.TESTE_CIFRA_IA = 'c'.repeat(64)
  const gravado = ia.cifrar('sk-chave-secreta-123456')
  assert.ok(gravado.startsWith('v1:') && !gravado.includes('sk-chave'))
  assert.strictEqual(ia.decifrar(gravado), 'sk-chave-secreta-123456')
  assert.strictEqual(criarCifra('OUTRA_VARIAVEL').decifrar(gravado), null)
  delete process.env.TESTE_CIFRA_IA
})
