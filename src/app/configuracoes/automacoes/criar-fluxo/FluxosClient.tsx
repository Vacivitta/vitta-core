'use client'

import { useState, useEffect, useCallback } from 'react'
import type { Profile, FunnelStage } from '@/types/database'
import type { AutomacaoFluxo, TriggerAutomacao, CondicaoAutomacao } from '@/lib/automacoes-v2'

// ── Data shapes for the editor (looser than DB types for form state) ─────────

interface EditorCondicao {
  id: string
  tipo: string
  valor: string
  logica: 'AND' | 'OR'
  campo?: string
  etapa_id?: string
}

interface EditorAcao {
  id: string
  tipo: string
  params: Record<string, unknown>
}

interface EditorDefinicao {
  trigger: TriggerAutomacao | ''
  condicoes: EditorCondicao[]
  acoes: EditorAcao[]
  config: { loop_max: number; paralelo: boolean }
}

const TRIGGER_LABELS: Record<string, string> = {
  mensagem_recebida: 'Mensagem recebida',
  mensagem_enviada: 'Mensagem enviada',
  etapa_movida: 'Etapa movida',
  orcamento_criado: 'Orçamento criado',
  orcamento_enviado: 'Orçamento enviado',
  orcamento_visualizado: 'Orçamento visualizado',
  orcamento_aceito: 'Orçamento aceito',
  orcamento_recusado: 'Orçamento recusado',
  orcamento_expirado: 'Orçamento expirado',
  orcamento_em_negociacao: 'Orçamento em negociação',
  data_chegou: 'Data chegou',
  data_dia_anterior: 'Dia anterior à data',
  lead_criado: 'Lead criado',
  lead_ganho: 'Lead ganho',
  lead_perdido: 'Lead perdido',
  lead_reaberto: 'Lead reaberto',
  lead_arquivado: 'Lead arquivado',
  lead_desarquivado: 'Lead desarquivado',
  lead_verificado: 'Verificação periódica',
  compareceu_sim: 'Compareceu',
  compareceu_nao: 'Não compareceu',
  tarefa_criada: 'Tarefa criada',
  tarefa_concluida: 'Tarefa concluída',
  tarefa_reaberta: 'Tarefa reaberta',
}

const CONDICAO_OPCOES: { valor: string; label: string; precisaValor: boolean; precisaEtapa?: boolean; tipoInput?: 'number' | 'select' | 'text'; marcaFunil?: boolean }[] = [
  { valor: 'etapa_eq', label: 'Etapa é', precisaValor: true, precisaEtapa: true },
  { valor: 'etapa_in', label: 'Etapa está em', precisaValor: true, precisaEtapa: true },
  { valor: 'funil_eq', label: 'Funil é', precisaValor: true, precisaEtapa: true },
  { valor: 'valor_gt', label: 'Valor maior que', precisaValor: true, tipoInput: 'number' },
  { valor: 'valor_lt', label: 'Valor menor que', precisaValor: true, tipoInput: 'number' },
  { valor: 'campo_eq', label: 'Campo é', precisaValor: true, marcaFunil: true },
  { valor: 'campo_gt', label: 'Campo maior que', precisaValor: true, tipoInput: 'number', marcaFunil: true },
  { valor: 'campo_lt', label: 'Campo menor que', precisaValor: true, tipoInput: 'number', marcaFunil: true },
  { valor: 'tempo_parado_dias', label: 'Parado na etapa há (dias)', precisaValor: true, tipoInput: 'number' },
  { valor: 'sem_resposta_paciente_horas', label: 'Sem resposta do paciente (horas)', precisaValor: true, tipoInput: 'number' },
  { valor: 'sem_resposta_atendente_horas', label: 'Sem resposta do atendente (horas)', precisaValor: true, tipoInput: 'number' },
  { valor: 'sem_tarefa_pendente', label: 'Sem tarefa pendente', precisaValor: false },
  { valor: 'orcamento_status', label: 'Status do orçamento', precisaValor: true },
  { valor: 'campanha_eq', label: 'Campanha é', precisaValor: true },
  { valor: 'usuario_eq', label: 'Responsável é', precisaValor: true },
  { valor: 'tag_presente', label: 'Tem tag', precisaValor: true },
]

const ACAO_OPCOES: { valor: string; label: string; paramsObrigatorios: string[] }[] = [
  { valor: 'mover_etapa', label: 'Mover etapa', paramsObrigatorios: ['etapa_id'] },
  { valor: 'marcar_perdido', label: 'Marcar como perdido', paramsObrigatorios: ['motivo_id'] },
  { valor: 'enviar_modelo', label: 'Enviar template', paramsObrigatorios: ['template_id'] },
  { valor: 'adicionar_tag', label: 'Adicionar tag', paramsObrigatorios: ['tag'] },
  { valor: 'remover_tag', label: 'Remover tag', paramsObrigatorios: ['tag'] },
  { valor: 'atribuir', label: 'Atribuir atendente', paramsObrigatorios: ['usuario_id'] },
  { valor: 'notificar', label: 'Notificar', paramsObrigatorios: ['titulo'] },
  { valor: 'abrir_ganho', label: 'Abrir como ganho', paramsObrigatorios: [] },
  { valor: 'abrir_perdido', label: 'Abrir como perdido', paramsObrigatorios: [] },
  { valor: 'criar_tarefa', label: 'Criar tarefa', paramsObrigatorios: ['titulo'] },
  { valor: 'aguardar', label: 'Aguardar', paramsObrigatorios: ['horas'] },
  { valor: 'ramificar', label: 'Ramificar', paramsObrigatorios: [] },
  { valor: 'executar_fluxo', label: 'Executar outro fluxo', paramsObrigatorios: ['fluxo_id'] },
  { valor: 'webhook', label: 'Chamar webhook (HTTP)', paramsObrigatorios: ['url'] },
]

// ── Helpers ──────────────────────────────────────────────────────────────────

function novoId(): string {
  return Math.random().toString(36).slice(2, 9)
}

function definicaoVazia(): EditorDefinicao {
  return {
    trigger: '',
    condicoes: [],
    acoes: [],
    config: { loop_max: 10, paralelo: false },
  }
}

// ── Component ────────────────────────────────────────────────────────────────

export default function FluxosClient({
  currentUser,
  stages,
  funnels,
  templates,
  usuarios,
}: {
  currentUser: Profile
  stages: FunnelStage[]
  funnels: { id: string; nome: string }[]
  templates: { id: string; name: string }[]
  usuarios: { id: string; nome: string }[]
}) {
  const [fluxos, setFluxos] = useState<AutomacaoFluxo[]>([])
  const [carregando, setCarregando] = useState(true)
  const [salvando, setSalvando] = useState(false)
  const [erro, setErro] = useState('')
  const [salvo, setSalvo] = useState(false)
  const [editandoId, setEditandoId] = useState<string | null>(null)
  const [definicao, setDefinicao] = useState<EditorDefinicao>(definicaoVazia())
  const [nomeFluxo, setNomeFluxo] = useState('')
  const [ativo, setAtivo] = useState(true)
  const [sujo, setSujo] = useState(false)
  const [webhookToken, setWebhookToken] = useState<string | null>(null)
  const [execDialogOpen, setExecDialogOpen] = useState(false)
  const [execLeadId, setExecLeadId] = useState('')
  const [executando, setExecutando] = useState(false)
  const [execResultado, setExecResultado] = useState<string | null>(null)

  // ── Load flows ─────────────────────────────────────────────────────────────
  // carregando nasce true; as recargas depois de salvar não piscam a lista
  const carregarFluxos = useCallback(async () => {
    const res = await fetch('/api/automacoes-v2/fluxos')
    const json = await res.json()
    if (res.ok) setFluxos(json.fluxos)
    setCarregando(false)
  }, [])

  // eslint-disable-next-line react-hooks/set-state-in-effect -- busca na API; o estado só muda depois do await
  useEffect(() => { carregarFluxos() }, [carregarFluxos])

  // ── CRUD ───────────────────────────────────────────────────────────────────
  function novoFluxo() {
    if (sujo && !confirm('Descarta alterações não salvas?')) return
    setEditandoId('__new__')
    setNomeFluxo('')
    setAtivo(true)
    setDefinicao(definicaoVazia())
    setSalvo(false)
    setErro('')
    setSujo(false)
  }

  function editarFluxo(fluxo: AutomacaoFluxo) {
    if (sujo && !confirm('Descarta alterações não salvas?')) return
    setEditandoId(fluxo.id)
    setNomeFluxo(fluxo.nome)
    setAtivo(fluxo.ativo)
    setWebhookToken(fluxo.webhook_token ?? null)
    setDefinicao({
      trigger: fluxo.definicao.trigger,
      condicoes: (fluxo.definicao.condicoes ?? []).map((c, i) => ({
        id: `c_${i}_${Date.now()}`,
        tipo: c.tipo,
        valor: String(c.valor ?? ''),
        logica: c.logica ?? 'AND',
        campo: c.campo,
        etapa_id: c.etapa_id,
      })),
      acoes: (fluxo.definicao.acoes ?? []).map((a, i) => ({
        id: `a_${i}_${Date.now()}`,
        tipo: a.tipo,
        params: { ...a.params },
      })),
      config: {
        loop_max: fluxo.definicao.config?.loop_max ?? 10,
        paralelo: fluxo.definicao.config?.paralelo ?? false,
      },
    })
    setSalvo(false)
    setErro('')
    setSujo(false)
  }

  async function salvar() {
    // Validações
    if (!nomeFluxo.trim()) {
      setErro('Nome do fluxo é obrigatório')
      return
    }
    if (!definicao.trigger) {
      setErro('Selecione um gatilho')
      return
    }

    // Validar condições preenchidas
    const condVazia = definicao.condicoes.find(c => {
      if (c.tipo === 'etapa_eq' || c.tipo === 'etapa_in' || c.tipo === 'funil_eq') return !c.etapa_id
      return !c.valor.trim()
    })
    if (condVazia) {
      setErro('Preencha todos os campos das condições')
      return
    }

    // Validar ações preenchidas
    const acaoVazia = definicao.acoes.find(a => {
      if (a.tipo === 'mover_etapa') return !a.params.etapa_id
      if (a.tipo === 'enviar_modelo') return !a.params.template_id
      return false
    })
    if (acaoVazia) {
      setErro('Preencha todos os campos das ações')
      return
    }

    setSalvando(true)
    setErro('')
    setSalvo(false)

    const payload = {
      nome: nomeFluxo.trim(),
      ativo,
      definicao: {
        trigger: definicao.trigger,
        condicoes: definicao.condicoes.map(c => ({
          tipo: c.tipo,
          valor: c.valor,
          ...(c.logica ? { logica: c.logica } : {}),
          ...(c.campo ? { campo: c.campo } : {}),
          ...(c.etapa_id ? { etapa_id: c.etapa_id } : {}),
        })),
        acoes: definicao.acoes.map(a => ({
          tipo: a.tipo,
          params: a.params,
        })),
        config: definicao.config,
      },
    }

    let res: Response
    if (editandoId && editandoId !== '__new__') {
      res = await fetch(`/api/automacoes-v2/fluxos/${editandoId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
    } else {
      res = await fetch('/api/automacoes-v2/fluxos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
    }

    const json = await res.json()
    if (!res.ok) {
      setErro(json.error ?? 'Erro ao salvar')
    } else {
      setSalvo(true)
      setSujo(false)
      await carregarFluxos()
      if (editandoId === '__new__' && json.fluxo?.id) {
        setEditandoId(json.fluxo.id)
      }
    }

    setSalvando(false)
  }

  async function excluir(id: string) {
    if (!confirm('Excluir este fluxo?')) return
    const res = await fetch(`/api/automacoes-v2/fluxos/${id}`, { method: 'DELETE' })
    if (res.ok) {
      novoFluxo()
      await carregarFluxos()
    }
  }

  async function executarManual() {
    if (!execLeadId.trim() || !editandoId || editandoId === '__new__') return
    setExecutando(true)
    setExecResultado(null)
    try {
      const res = await fetch('/api/automacoes-v2/executar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          gatilho: definicao.trigger,
          lead_id: execLeadId.trim(),
          unit_id: currentUser.unit_id,
          dados_extras: { origem: 'manual', fluxo_id: editandoId },
        }),
      })
      const json = await res.json()
      if (res.ok) {
        const acoes = json.execucoes?.flatMap((e: { acoes?: string[] }) => e.acoes ?? []) ?? []
        setExecResultado(acoes.length > 0 ? `Executado: ${acoes.join(', ')}` : 'Executado (sem ações)')
      } else {
        setExecResultado(`Erro: ${json.error ?? 'falhou'}`)
      }
    } catch {
      setExecResultado('Erro de conexão')
    } finally {
      setExecutando(false)
    }
  }

  async function toggleAtivo(fluxo: AutomacaoFluxo) {
    await fetch(`/api/automacoes-v2/fluxos/${fluxo.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ativo: !fluxo.ativo }),
    })
    await carregarFluxos()
  }

  // ── Render ──────────────────────────────────────────────────────────────────
  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, overflow: 'hidden' }}>
      <header style={{ background: '#fff', borderBottom: '1px solid #F1EFE5', padding: '18px 28px', flexShrink: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div>
            <h1 style={{ fontSize: 18, fontWeight: 800, color: '#25402C', margin: 0, letterSpacing: '-0.02em' }}>Fluxos de Automação V2</h1>
            <p style={{ fontSize: 12, color: '#9AA79C', margin: '3px 0 0' }}>Crie e gerencie fluxos de automação com gatilhos, condições e ações</p>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            {(editandoId && editandoId !== '__new__') && (
              <button onClick={novoFluxo} style={{
                padding: '8px 16px', fontSize: 12, fontWeight: 700, borderRadius: 12, border: '1px solid #EBE7DA',
                background: '#fff', color: '#71856F', cursor: 'pointer',
              }}>+ Novo fluxo</button>
            )}
          </div>
        </div>
      </header>

      <main style={{ flex: 1, overflowY: 'auto', padding: '28px 28px' }}>
        <div style={{ maxWidth: 1200, margin: '0 auto', display: 'flex', gap: 24, minHeight: '100%' }}>

          {/* ── Sidebar: list of flows ───────────────────────────── */}
          <aside style={{ width: 280, flexShrink: 0 }}>
            <div style={{
              background: '#fff', border: '1px solid #F1EFE5', borderRadius: 16, overflow: 'hidden',
            }}>
              <div style={{ padding: '14px 16px', borderBottom: '1px solid #FBFAF4' }}>
                <p style={{ fontSize: 12, fontWeight: 700, color: '#71856F', margin: 0, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                  Meus fluxos ({fluxos.length})
                </p>
              </div>

              <div style={{ maxHeight: 'calc(100vh - 200px)', overflowY: 'auto' }}>
                {carregando ? (
                  <p style={{ padding: 16, fontSize: 12, color: '#9AA79C', textAlign: 'center' }}>Carregando...</p>
                ) : fluxos.length === 0 ? (
                  <p style={{ padding: 16, fontSize: 12, color: '#9AA79C', textAlign: 'center' }}>Nenhum fluxo ainda</p>
                ) : (
                  fluxos.map(f => (
                    <button
                      key={f.id}
                      onClick={() => editarFluxo(f)}
                      style={{
                        display: 'flex', alignItems: 'flex-start', gap: 10, width: '100%', padding: '12px 16px',
                        border: 'none', borderBottom: '1px solid #FBFAF4', cursor: 'pointer', textAlign: 'left',
                        background: editandoId === f.id ? '#F0FDF4' : '#fff',
                        transition: 'background 0.15s',
                      }}
                    >
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <p style={{ fontSize: 13, fontWeight: 600, color: '#25402C', margin: '0 0 3px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {f.nome}
                        </p>
                        <p style={{ fontSize: 11, color: '#9AA79C', margin: 0 }}>
                          {TRIGGER_LABELS[f.gatilho] ?? f.gatilho}
                        </p>
                      </div>
                      <button
                        onClick={(e) => { e.stopPropagation(); toggleAtivo(f) }}
                        style={{
                          width: 36, height: 20, borderRadius: 10, border: 'none', cursor: 'pointer',
                          position: 'relative', flexShrink: 0, marginTop: 2,
                          background: f.ativo ? '#3E9849' : '#D1D5DB',
                        }}
                      >
                        <div style={{
                          width: 16, height: 16, borderRadius: '50%', background: '#fff',
                          position: 'absolute', top: 2, left: f.ativo ? 18 : 2,
                          transition: 'left 0.2s', boxShadow: '0 1px 3px rgba(0,0,0,0.15)',
                        }} />
                      </button>
                    </button>
                  ))
                )}
              </div>
            </div>
          </aside>

          {/* ── Editor area ───────────────────────────────────── */}
          {editandoId ? (
            <FlowEditor
              definicao={definicao}
              nomeFluxo={nomeFluxo}
              ativo={ativo}
              salvando={salvando}
              erro={erro}
              salvo={salvo}
              sujo={sujo}
              stages={stages}
              funnels={funnels}
              templates={templates}
              usuarios={usuarios}
              webhookToken={webhookToken}
              onNomeChange={(v) => { setSujo(true); setNomeFluxo(v) }}
              onAtivoChange={(v) => { setSujo(true); setAtivo(v) }}
              onDefinicaoChange={(d) => { setSujo(true); setDefinicao(d) }}
              onSalvar={salvar}
              onExcluir={() => excluir(editandoId!)}
              onCancelar={novoFluxo}
              podeExecutar={!!editandoId && editandoId !== '__new__'}
              onExecutar={() => setExecDialogOpen(true)}
              onDirty={() => setSujo(true)}
            />
          ) : (
            <EmptyState onNovo={novoFluxo} fluxos={fluxos} onEditar={editarFluxo} />
          )}
        </div>
      </main>

      {execDialogOpen && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}>
          <div style={{ background: '#fff', borderRadius: 16, padding: 24, width: 420, maxWidth: '90vw', boxShadow: '0 20px 25px -5px rgba(0,0,0,0.1), 0 8px 10px -6px rgba(0,0,0,0.1)' }}>
            <h3 style={{ margin: '0 0 16px', fontSize: 16, fontWeight: 700, color: '#25402C' }}>Executar fluxo manualmente</h3>
            <p style={{ margin: '0 0 12px', fontSize: 12, color: '#9AA79C' }}>Selecione um lead para testar este fluxo.</p>

            <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#71856F', marginBottom: 4 }}>
              Lead
              <select
                value={execLeadId}
                onChange={e => setExecLeadId(e.target.value)}
                style={{ width: '100%', marginTop: 4, padding: '8px 10px', fontSize: 13, borderRadius: 11, border: '1px solid #EBE7DA', background: '#FBFAF4', color: '#25402C' }}
              >
                <option value="">Selecione um lead...</option>
                {usuarios.map(u => (
                  <option key={u.id} value={u.id}>{u.nome}</option>
                ))}
              </select>
            </label>

            {execResultado && (
              <div style={{
                marginTop: 12, padding: '8px 12px', borderRadius: 11, fontSize: 12,
                background: execResultado.startsWith('Erro') ? '#FDF2EF' : '#EDF7F0',
                color: execResultado.startsWith('Erro') ? '#C05B3A' : '#3E9849',
                border: `1px solid ${execResultado.startsWith('Erro') ? '#F5C4B8' : '#B8DFC9'}`,
              }}>
                {execResultado}
              </div>
            )}

            <div style={{ display: 'flex', gap: 8, marginTop: 20, justifyContent: 'flex-end' }}>
              <button onClick={() => { setExecDialogOpen(false); setExecResultado(null) }} style={{
                padding: '8px 16px', fontSize: 13, fontWeight: 600, borderRadius: 12, border: '1px solid #EBE7DA', background: '#fff', color: '#71856F', cursor: 'pointer',
              }}>
                Fechar
              </button>
              <button onClick={executarManual} disabled={!execLeadId || executando} style={{
                padding: '8px 16px', fontSize: 13, fontWeight: 700, borderRadius: 12, border: 'none',
                background: (!execLeadId || executando) ? '#9AA79C' : '#3E9849', color: '#fff', cursor: (!execLeadId || executando) ? 'wait' : 'pointer', boxShadow: '0 5px 14px -6px rgba(62,152,73,0.55)',
                opacity: (!execLeadId || executando) ? 0.7 : 1,
              }}>
                {executando ? 'Executando...' : 'Executar'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function EmptyState({ onNovo, fluxos, onEditar }: {
  onNovo: () => void
  fluxos: AutomacaoFluxo[]
  onEditar: (f: AutomacaoFluxo) => void
}) {
  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 16, padding: 40 }}>
      <div style={{
        width: 56, height: 56, borderRadius: 16, background: '#F0FDF4',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      }}>
        <svg width="28" height="28" fill="none" stroke="#3E9849" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
        </svg>
      </div>
      <div style={{ textAlign: 'center' }}>
        <p style={{ fontSize: 16, fontWeight: 700, color: '#25402C', margin: '0 0 6px' }}>
          {fluxos.length === 0 ? 'Nenhum fluxo configurado' : 'Selecione um fluxo'}
        </p>
        <p style={{ fontSize: 13, color: '#9AA79C', margin: 0, maxWidth: 400 }}>
          {fluxos.length === 0
            ? 'Crie fluxos de automação que rodam quando um evento acontece: mensagem recebida, etapa movida, data agendada e muito mais.'
            : 'Escolha um fluxo na lista ao lado para editar, ou crie um novo.'}
        </p>
      </div>
      <button onClick={onNovo} style={{
        padding: '10px 24px', fontSize: 13, fontWeight: 700, borderRadius: 12, border: 'none',
        background: '#3E9849', color: '#fff', cursor: 'pointer', boxShadow: '0 5px 14px -6px rgba(62,152,73,0.55)',
      }}>
        {fluxos.length === 0 ? 'Criar primeiro fluxo' : '+ Novo fluxo'}
      </button>
    </div>
  )
}

// ── Flow Editor ──────────────────────────────────────────────────────────────

function FlowEditor({
  definicao, nomeFluxo, ativo, salvando, erro, salvo, sujo,
  stages, funnels, templates, usuarios, webhookToken,
  onNomeChange, onAtivoChange, onDefinicaoChange,
  onSalvar, onExcluir, onCancelar,
  podeExecutar, onExecutar, onDirty,
}: {
  definicao: EditorDefinicao
  nomeFluxo: string
  ativo: boolean
  salvando: boolean
  erro: string
  salvo: boolean
  sujo: boolean
  stages: FunnelStage[]
  funnels: { id: string; nome: string }[]
  templates: { id: string; name: string }[]
  usuarios: { id: string; nome: string }[]
  webhookToken: string | null
  onNomeChange: (v: string) => void
  onAtivoChange: (v: boolean) => void
  onDefinicaoChange: (d: EditorDefinicao) => void
  onSalvar: () => void
  onExcluir: () => void
  onCancelar: () => void
  podeExecutar: boolean
  onExecutar: () => void
  onDirty: () => void
}) {
  function updateTrigger(trigger: TriggerAutomacao) {
    onDirty()
    onDefinicaoChange({ ...definicao, trigger })
  }

  function addCondicao() {
    onDirty()
    const nova: EditorCondicao = {
      id: novoId(),
      tipo: 'etapa_eq',
      valor: '',
      logica: definicao.condicoes.length > 0 ? 'AND' : 'AND',
    }
    onDefinicaoChange({ ...definicao, condicoes: [...definicao.condicoes, nova] })
  }

  function updateCondicao(id: string, patch: Partial<EditorCondicao>) {
    onDirty()
    onDefinicaoChange({
      ...definicao,
      condicoes: definicao.condicoes.map(c => c.id === id ? { ...c, ...patch } : c),
    })
  }

  function removeCondicao(id: string) {
    onDirty()
    onDefinicaoChange({
      ...definicao,
      condicoes: definicao.condicoes.filter(c => c.id !== id),
    })
  }

  function addAcao() {
    onDirty()
    const nova: EditorAcao = {
      id: novoId(),
      tipo: 'mover_etapa',
      params: {},
    }
    onDefinicaoChange({ ...definicao, acoes: [...definicao.acoes, nova] })
  }

  function updateAcao(id: string, patch: Partial<EditorAcao>) {
    onDirty()
    onDefinicaoChange({
      ...definicao,
      acoes: definicao.acoes.map(a => a.id === id ? { ...a, ...patch } : a),
    })
  }

  function removeAcao(id: string) {
    onDirty()
    onDefinicaoChange({
      ...definicao,
      acoes: definicao.acoes.filter(a => a.id !== id),
    })
  }

  const stagesByFunnel = stages.reduce<Record<string, { funnel: string; stages: FunnelStage[] }>>((acc, s) => {
    const fn = s.funnel_id
    if (!acc[fn]) acc[fn] = { funnel: funnels.find(f => f.id === fn)?.nome ?? 'Funil', stages: [] }
    acc[fn].stages.push(s)
    return acc
  }, {})

  return (
    <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* ── Header ──────────────────────────────────────────── */}
      <div style={{
        background: '#fff', border: '1px solid #F1EFE5', borderRadius: 16, padding: 18,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12 }}>
          <input
            value={nomeFluxo}
            onChange={e => onNomeChange(e.target.value)}
            placeholder="Nome do fluxo (ex: Follow-up 48h)"
            style={{
              flex: 1, fontSize: 16, fontWeight: 700, padding: '8px 12px', borderRadius: 11,
              border: '1px solid #EBE7DA', background: '#FBFAF4', outline: 'none', color: '#25402C',
            }}
          />
          {sujo && (
            <span style={{
              fontSize: 11, fontWeight: 600, color: '#C87F1B', background: '#FEF3C7',
              padding: '3px 10px', borderRadius: 6, whiteSpace: 'nowrap',
            }}>
              Não salvo
            </span>
          )}
          <button onClick={() => onAtivoChange(!ativo)} style={{
            padding: '6px 14px', fontSize: 12, fontWeight: 600, borderRadius: 11,
            border: '1px solid', cursor: 'pointer', transition: 'all 0.15s',
            background: ativo ? '#EDF7F0' : '#F1EFE5',
            color: ativo ? '#3E9849' : '#71856F',
            borderColor: ativo ? '#3E9849' : '#EBE7DA',
          }}>
            {ativo ? 'Ativo' : 'Inativo'}
          </button>
        </div>

        {/* ── Trigger ──────────────────────────────────────── */}
        <div>
          <label style={{ fontSize: 11, fontWeight: 700, color: '#9AA79C', textTransform: 'uppercase', letterSpacing: '0.06em', display: 'block', marginBottom: 6 }}>
            Gatilho
          </label>
          <select value={definicao.trigger} onChange={e => updateTrigger(e.target.value as TriggerAutomacao)} style={{
            width: '100%', fontSize: 13, padding: '8px 12px', borderRadius: 11,
            border: `1px solid ${definicao.trigger ? '#3E9849' : '#EBE7DA'}`, background: '#FBFAF4', outline: 'none', color: '#25402C', cursor: 'pointer',
          }}>
            <option value="">Selecione um gatilho...</option>
            {Object.entries(TRIGGER_LABELS).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>

          {definicao.trigger === 'webhook' && (
            <div style={{
              marginTop: 8, padding: '8px 12px', background: '#EDF7F0', border: '1px solid #B8DFC9',
              borderRadius: 10, fontSize: 11, color: '#25402C',
            }}>
              <strong>URL do Webhook:</strong>
              <code style={{
                display: 'block', marginTop: 4, padding: '6px 8px', background: '#fff',
                borderRadius: 6, fontSize: 10, wordBreak: 'break-all', color: '#25402C',
              }}>
                {typeof window !== 'undefined' ? window.location.origin : ''}/api/automacoes-v2/webhook
              </code>
              {webhookToken && (
                <p style={{ margin: '4px 0 0', fontSize: 10, color: '#9AA79C' }}>
                  Token: <code>{webhookToken}</code>
                </p>
              )}
              <p style={{ margin: '4px 0 0', fontSize: 10, color: '#9AA79C' }}>
                POST com <code>{`{ "webhook_token": "..." }`}</code> no body. O token é gerado ao salvar.
              </p>
            </div>
          )}
        </div>
      </div>

      {/* ── Conditions ────────────────────────────────────── */}
      <div style={{
        background: '#fff', border: '1px solid #F1EFE5', borderRadius: 16, padding: 18,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
          <div>
            <h3 style={{ fontSize: 14, fontWeight: 700, color: '#25402C', margin: 0 }}>Condições</h3>
            <p style={{ fontSize: 11, color: '#9AA79C', margin: '2px 0 0' }}>Filtros que determinam quando o fluxo roda</p>
          </div>
          <button onClick={addCondicao} style={{
            padding: '5px 12px', fontSize: 11, fontWeight: 700, borderRadius: 7, border: '1px solid #EBE7DA',
            background: '#fff', color: '#71856F', cursor: 'pointer',
          }}>+ Condição</button>
        </div>

        {definicao.condicoes.length === 0 ? (
          <p style={{ fontSize: 12, color: '#9AA79C', fontStyle: 'italic' }}>O fluxo roda sempre quando o gatilho dispara. Adicione condições para filtrar.</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {definicao.condicoes.map((cond, idx) => (
              <div key={cond.id} style={{
                background: '#FBFAF4', border: '1px solid #EBE7DA', borderRadius: 10, padding: '10px 12px',
                borderLeft: `3px solid ${idx === 0 ? '#3E9849' : (cond.logica === 'OR' ? '#C87F1B' : '#3E9849')}`,
              }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  {/* Logic connector (not on first item) */}
                  {idx > 0 && (
                    <select
                      value={cond.logica}
                      onChange={e => updateCondicao(cond.id, { logica: e.target.value as 'AND' | 'OR' })}
                      style={{
                        fontSize: 11, fontWeight: 700, padding: '3px 8px', borderRadius: 6,
                        border: '1px solid #EBE7DA', background: '#fff', color: cond.logica === 'OR' ? '#C87F1B' : '#3E9849',
                        cursor: 'pointer',
                      }}
                    >
                      <option value="AND">E</option>
                      <option value="OR">OU</option>
                    </select>
                  )}

                  <select
                    value={cond.tipo}
                    onChange={e => {
                      const opt = CONDICAO_OPCOES.find(o => o.valor === e.target.value)
                      updateCondicao(cond.id, {
                        tipo: e.target.value,
                        valor: opt?.precisaValor ? cond.valor : '',
                        etapa_id: opt?.precisaEtapa ? (cond.etapa_id ?? '') : undefined,
                        campo: opt?.marcaFunil ? (cond.campo ?? '') : undefined,
                      })
                    }}
                    style={{ fontSize: 12, padding: '4px 8px', borderRadius: 6, border: '1px solid #EBE7DA', background: '#fff', color: '#25402C', cursor: 'pointer' }}
                  >
                    {CONDICAO_OPCOES.map(o => <option key={o.valor} value={o.valor}>{o.label}</option>)}
                  </select>

                  {/* Value input */}
                  {(() => {
                    const opt = CONDICAO_OPCOES.find(o => o.valor === cond.tipo)
                    if (!opt?.precisaValor) return <span style={{ fontSize: 11, color: '#9AA79C' }}>(sempre que o evento acontecer)</span>

                    if (opt.precisaEtapa) {
                      if (opt.valor === 'funil_eq') {
                        return (
                          <select
                            value={cond.campo ?? ''}
                            onChange={e => updateCondicao(cond.id, { campo: e.target.value, etapa_id: '' })}
                            style={{ fontSize: 12, padding: '4px 8px', borderRadius: 6, border: '1px solid #EBE7DA', background: '#fff', color: '#25402C', cursor: 'pointer' }}
                          >
                            <option value="">Selecione o funil...</option>
                            {funnels.map(f => <option key={f.id} value={f.id}>{f.nome}</option>)}
                          </select>
                        )
                      }
                      if (opt.valor === 'etapa_eq' || opt.valor === 'etapa_in') {
                        const funnelId = cond.campo
                        const stagesForFunnel = funnelId ? stages.filter(s => s.funnel_id === funnelId) : stages
                        return (
                          <select
                            value={cond.etapa_id ?? ''}
                            onChange={e => updateCondicao(cond.id, { etapa_id: e.target.value })}
                            style={{ fontSize: 12, padding: '4px 8px', borderRadius: 6, border: '1px solid #EBE7DA', background: '#fff', color: '#25402C', cursor: 'pointer', minWidth: 160 }}
                          >
                            <option value="">Selecione a etapa...</option>
                            {Object.values(stagesByFunnel).map(({ funnel, stages: fs }) => (
                              <optgroup key={funnel} label={funnel}>
                                {fs.map(s => <option key={s.id} value={s.id}>{s.nome}</option>)}
                              </optgroup>
                            ))}
                          </select>
                        )
                      }
                      return null
                    }

                    if (cond.tipo === 'orcamento_status') {
                      return (
                        <select
                          value={cond.valor}
                          onChange={e => updateCondicao(cond.id, { valor: e.target.value })}
                          style={{ fontSize: 12, padding: '4px 8px', borderRadius: 6, border: '1px solid #EBE7DA', background: '#fff', color: '#25402C', cursor: 'pointer' }}
                        >
                          <option value="">Status...</option>
                          <option value="pendente">Pendente</option>
                          <option value="aprovado">Aprovado</option>
                          <option value="rejeitado">Rejeitado</option>
                          <option value="expirado">Expirado</option>
                        </select>
                      )
                    }

                    if (cond.tipo === 'campanha_eq' || cond.tipo === 'tag_presente') {
                      return (
                        <input
                          value={cond.valor}
                          onChange={e => updateCondicao(cond.id, { valor: e.target.value })}
                          placeholder="Valor"
                          style={{ fontSize: 12, padding: '4px 8px', borderRadius: 6, border: '1px solid #EBE7DA', background: '#fff', color: '#25402C', width: 120 }}
                        />
                      )
                    }

                    if (cond.tipo === 'usuario_eq') {
                      return (
                        <select
                          value={cond.valor}
                          onChange={e => updateCondicao(cond.id, { valor: e.target.value })}
                          style={{ fontSize: 12, padding: '4px 8px', borderRadius: 6, border: '1px solid #EBE7DA', background: '#fff', color: '#25402C', cursor: 'pointer' }}
                        >
                          <option value="">Atendente...</option>
                          {usuarios.map(u => <option key={u.id} value={u.id}>{u.nome}</option>)}
                        </select>
                      )
                    }

                    return (
                      <input
                        type={opt.tipoInput === 'number' ? 'number' : 'text'}
                        value={cond.valor}
                        onChange={e => updateCondicao(cond.id, { valor: e.target.value })}
                        placeholder="Valor"
                        min={opt.tipoInput === 'number' ? 1 : undefined}
                        style={{ fontSize: 12, padding: '4px 8px', borderRadius: 6, border: '1px solid #EBE7DA', background: '#fff', color: '#25402C', width: 100 }}
                      />
                    )
                  })()}

                  <button onClick={() => removeCondicao(cond.id)} style={{
                    background: 'none', border: 'none', cursor: 'pointer', color: '#D1D5DB', padding: 2,
                  }}>
                    <svg width="14" height="14" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ── Actions ───────────────────────────────────────── */}
      <div style={{
        background: '#fff', border: '1px solid #F1EFE5', borderRadius: 16, padding: 18,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
          <div>
            <h3 style={{ fontSize: 14, fontWeight: 700, color: '#25402C', margin: 0 }}>Ações</h3>
            <p style={{ fontSize: 11, color: '#9AA79C', margin: '2px 0 0' }}>Executadas na ordem quando as condições forem atendidas</p>
          </div>
          <button onClick={addAcao} style={{
            padding: '5px 12px', fontSize: 11, fontWeight: 700, borderRadius: 7, border: '1px solid #EBE7DA',
            background: '#fff', color: '#71856F', cursor: 'pointer',
          }}>+ Ação</button>
        </div>

        {definicao.acoes.length === 0 ? (
          <p style={{ fontSize: 12, color: '#9AA79C', fontStyle: 'italic' }}>Nenhuma ação. Adicione para que o fluxo faça algo quando disparar.</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {definicao.acoes.map((acao, idx) => (
              <div key={acao.id} style={{
                background: '#FBFAF4', border: '1px solid #EBE7DA', borderRadius: 10, padding: '10px 12px',
                borderLeft: `3px solid #3E9849`,
              }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start', flexWrap: 'wrap' }}>
                  <span style={{
                    fontSize: 10, fontWeight: 700, color: '#9AA79C', padding: '3px 6px', borderRadius: 4,
                    background: '#F1EFE5', flexShrink: 0, marginTop: 3,
                  }}>#{idx + 1}</span>

                  <select
                    value={acao.tipo}
                    onChange={e => {
                      const opt = ACAO_OPCOES.find(a => a.valor === e.target.value)
                      const paramsDefault: Record<string, unknown> = {}
                      opt?.paramsObrigatorios.forEach(p => { paramsDefault[p] = '' })
                      updateAcao(acao.id, { tipo: e.target.value, params: paramsDefault })
                    }}
                    style={{ fontSize: 12, padding: '4px 8px', borderRadius: 6, border: '1px solid #EBE7DA', background: '#fff', color: '#25402C', cursor: 'pointer' }}
                  >
                    {ACAO_OPCOES.map(a => <option key={a.valor} value={a.valor}>{a.label}</option>)}
                  </select>

                  {/* Action-specific params */}
                  {acao.tipo === 'mover_etapa' && (
                    <select
                      value={String(acao.params.etapa_id ?? '')}
                      onChange={e => updateAcao(acao.id, { params: { ...acao.params, etapa_id: e.target.value } })}
                      style={{ fontSize: 12, padding: '4px 8px', borderRadius: 6, border: '1px solid #EBE7DA', background: '#fff', color: '#25402C', cursor: 'pointer', minWidth: 160 }}
                    >
                      <option value="">Etapa destino...</option>
                      {Object.values(stagesByFunnel).map(({ funnel, stages: fs }) => (
                        <optgroup key={funnel} label={funnel}>
                          {fs.map(s => <option key={s.id} value={s.id}>{s.nome}</option>)}
                        </optgroup>
                      ))}
                    </select>
                  )}

                  {(acao.tipo === 'marcar_perdido' || acao.tipo === 'enviar_modelo' || acao.tipo === 'criar_tarefa') && (
                    <input
                      value={String(acao.params.motivo_texto ?? acao.params.titulo ?? acao.params.template_id ?? '')}
                      onChange={e => {
                        const key = acao.tipo === 'enviar_modelo' ? 'template_id' : acao.tipo === 'criar_tarefa' ? 'titulo' : 'motivo_texto'
                        updateAcao(acao.id, { params: { ...acao.params, [key]: e.target.value } })
                      }}
                      placeholder={acao.tipo === 'enviar_modelo' ? 'Template...' : acao.tipo === 'criar_tarefa' ? 'Título da tarefa...' : 'Motivo...'}
                      style={{ fontSize: 12, padding: '4px 8px', borderRadius: 6, border: '1px solid #EBE7DA', background: '#fff', color: '#25402C', width: 160 }}
                    />
                  )}

                  {(acao.tipo === 'adicionar_tag' || acao.tipo === 'remover_tag') && (
                    <input
                      value={String(acao.params.tag ?? '')}
                      onChange={e => updateAcao(acao.id, { params: { ...acao.params, tag: e.target.value } })}
                      placeholder="Nome da tag"
                      style={{ fontSize: 12, padding: '4px 8px', borderRadius: 6, border: '1px solid #EBE7DA', background: '#fff', color: '#25402C', width: 120 }}
                    />
                  )}

                  {acao.tipo === 'atribuir' && (
                    <select
                      value={String(acao.params.usuario_id ?? '')}
                      onChange={e => updateAcao(acao.id, { params: { ...acao.params, usuario_id: e.target.value } })}
                      style={{ fontSize: 12, padding: '4px 8px', borderRadius: 6, border: '1px solid #EBE7DA', background: '#fff', color: '#25402C', cursor: 'pointer' }}
                    >
                      <option value="">Atendente...</option>
                      {usuarios.map(u => <option key={u.id} value={u.id}>{u.nome}</option>)}
                    </select>
                  )}

                  {acao.tipo === 'notificar' && (
                    <>
                      <input
                        value={String(acao.params.titulo ?? '')}
                        onChange={e => updateAcao(acao.id, { params: { ...acao.params, titulo: e.target.value } })}
                        placeholder="Título"
                        style={{ fontSize: 12, padding: '4px 8px', borderRadius: 6, border: '1px solid #EBE7DA', background: '#fff', color: '#25402C', width: 120 }}
                      />
                      <input
                        value={String(acao.params.corpo ?? '')}
                        onChange={e => updateAcao(acao.id, { params: { ...acao.params, corpo: e.target.value } })}
                        placeholder="Mensagem"
                        style={{ fontSize: 12, padding: '4px 8px', borderRadius: 6, border: '1px solid #EBE7DA', background: '#fff', color: '#25402C', width: 200 }}
                      />
                    </>
                  )}

                  {acao.tipo === 'aguardar' && (
                    <>
                      <input
                        type="number"
                        min={1}
                        value={Number(acao.params.horas ?? 24)}
                        onChange={e => updateAcao(acao.id, { params: { ...acao.params, horas: Number(e.target.value) } })}
                        style={{ fontSize: 12, padding: '4px 8px', borderRadius: 6, border: '1px solid #EBE7DA', background: '#fff', color: '#25402C', width: 80 }}
                      />
                      <span style={{ fontSize: 11, color: '#9AA79C' }}>horas</span>
                    </>
                  )}

                  {acao.tipo === 'executar_fluxo' && (
                    <select
                      value={String(acao.params.fluxo_id ?? '')}
                      onChange={e => updateAcao(acao.id, { params: { ...acao.params, fluxo_id: e.target.value } })}
                      style={{ fontSize: 12, padding: '4px 8px', borderRadius: 6, border: '1px solid #EBE7DA', background: '#fff', color: '#25402C', cursor: 'pointer' }}
                    >
                      <option value="">Fluxo...</option>
                    </select>
                  )}

                  {(acao.tipo === 'ramificar' || acao.tipo === 'webhook') && (
                    <span style={{ fontSize: 11, color: '#9AA79C', padding: '4px 0' }}>
                      {acao.tipo === 'ramificar' ? 'O fluxo continua em paralelo' : 'Dispara um HTTP POST para a URL'}
                    </span>
                  )}

                  {acao.tipo === 'webhook' && (
                    <input
                      value={String(acao.params.url ?? '')}
                      onChange={e => updateAcao(acao.id, { params: { ...acao.params, url: e.target.value } })}
                      placeholder="https://..."
                      style={{ fontSize: 12, padding: '4px 8px', borderRadius: 6, border: '1px solid #EBE7DA', background: '#fff', color: '#25402C', width: 240 }}
                    />
                  )}

                  <button onClick={() => removeAcao(acao.id)} style={{
                    background: 'none', border: 'none', cursor: 'pointer', color: '#D1D5DB', padding: 2, marginLeft: 'auto',
                  }}>
                    <svg width="14" height="14" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ── Config ───────────────────────────────────────── */}
      <div style={{
        background: '#fff', border: '1px solid #F1EFE5', borderRadius: 16, padding: 18,
      }}>
        <h3 style={{ fontSize: 14, fontWeight: 700, color: '#25402C', margin: '0 0 12px' }}>Configuração</h3>
        <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={definicao.config.paralelo}
              onChange={e => onDefinicaoChange({ ...definicao, config: { ...definicao.config, paralelo: e.target.checked } })}
            />
            <span style={{ fontSize: 13, color: '#25402C' }}>Permitir execução paralela</span>
            <span style={{ fontSize: 11, color: '#9AA79C' }}>(sem trava de lock)</span>
          </label>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 13, color: '#25402C' }}>Limite de repetições/hora:</span>
            <input
              type="number"
              min={1}
              max={100}
              value={definicao.config.loop_max}
              onChange={e => onDefinicaoChange({ ...definicao, config: { ...definicao.config, loop_max: Number(e.target.value) || 10 } })}
              style={{ width: 60, fontSize: 13, padding: '4px 8px', borderRadius: 6, border: '1px solid #EBE7DA', background: '#FBFAF4', color: '#25402C', textAlign: 'center' }}
            />
          </div>
        </div>
      </div>

      {/* ── Actions bar ──────────────────────────────────── */}
      {erro && (
        <div style={{ background: '#FDF2EF', border: '1px solid #F5C4B8', borderRadius: 10, padding: '10px 14px', fontSize: 13, color: '#C05B3A' }}>
          {erro}
        </div>
      )}
      {salvo && (
        <div style={{ background: '#EDF7F0', border: '1px solid #B8DFC9', borderRadius: 10, padding: '10px 14px', fontSize: 13, color: '#3E9849' }}>
          Salvo com sucesso!
        </div>
      )}

      <div style={{ display: 'flex', gap: 8, paddingTop: 8 }}>
        {podeExecutar && (
          <button onClick={onExecutar} style={{
            padding: '10px 20px', fontSize: 13, fontWeight: 700, borderRadius: 12, border: 'none',
            background: '#3E9849', color: '#fff', cursor: 'pointer', boxShadow: '0 5px 14px -6px rgba(62,152,73,0.55)',
          }}>
            ▶ Executar
          </button>
        )}
        <button onClick={onSalvar} disabled={salvando} style={{
          padding: '10px 24px', fontSize: 13, fontWeight: 700, borderRadius: 12, border: 'none',
          background: salvando ? '#9AA79C' : '#3E9849', color: '#fff', cursor: salvando ? 'wait' : 'pointer', boxShadow: '0 5px 14px -6px rgba(62,152,73,0.55)',
          opacity: salvando ? 0.7 : 1,
        }}>
          {salvando ? 'Salvando...' : salvo ? 'Salvo!' : 'Salvar fluxo'}
        </button>
        <button onClick={onCancelar} style={{
          padding: '10px 20px', fontSize: 13, fontWeight: 600, borderRadius: 12,
          border: '1px solid #EBE7DA', background: '#fff', color: '#71856F', cursor: 'pointer',
        }}>
          Cancelar
        </button>
        <button onClick={onExcluir} style={{
          padding: '10px 20px', fontSize: 13, fontWeight: 600, borderRadius: 12,
          border: '1px solid #F5C4B8', background: '#FDF2EF', color: '#C05B3A', cursor: 'pointer', marginLeft: 'auto',
        }}>
          Excluir
        </button>
      </div>
    </div>
  )
}
