'use client'

import { useState, useEffect, useCallback } from 'react'
import { reversaoDe } from '@/lib/agentes/monitor/regras'
import type {
  IaAgente,
  IaAgenteConhecimento,
  IaAgenteAcao,
  IaSugestao,
  IaAgenteTipo,
  IaAgenteStatus,
  IaConhecimentoTipo,
  IaAcaoNivel,
} from '@/types/database'

interface Compartilhamento {
  id: string
  modelo_id: string
  unit_id: string | null
  licenciado_id: string | null
  versao_adotada: number
  versoes_atraso: number
  compartilhado_em: string
  ia_modelos: { id: string; nome: string; tipo: string; unit_id_origem: string } | null
}

interface AgentesClientProps {
  agentes: IaAgente[]
  iaAtiva: boolean
  compartilhamentos: Compartilhamento[]
  unitId: string
}

type Aba = 'agentes' | 'conhecimento' | 'acoes' | 'modelos' | 'sugestoes'

// ═══════════════════════════════════════════════════════════════════════════════
// Componente principal
// ═══════════════════════════════════════════════════════════════════════════════

export default function AgentesClient({
  agentes: agentesIniciais,
  iaAtiva,
  compartilhamentos,
  unitId,
}: AgentesClientProps) {
  const [agentes, setAgentes] = useState<IaAgente[]>(agentesIniciais)
  const [aba, setAba] = useState<Aba>('agentes')
  const [agenteSelecionado, setAgenteSelecionado] = useState<IaAgente | null>(null)
  const [conhecimento, setConhecimento] = useState<IaAgenteConhecimento[]>([])
  const [acoes, setAcoes] = useState<IaAgenteAcao[]>([])
  const [sugestoes, setSugestoes] = useState<IaSugestao[]>([])
  const [loading, setLoading] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const [showCriar, setShowCriar] = useState(false)
  const [showConhecimento, setShowConhecimento] = useState(false)
  const [iaAtivaLocal, setIaAtivaLocal] = useState(iaAtiva)

  // Carregar dados do agente selecionado
  useEffect(() => {
    if (!agenteSelecionado) return
    ;(async () => {
      setLoading(true)
      setErro(null)

      const [conhecRes, acoesRes, sugestoesRes] = await Promise.all([
        fetch(`/api/agentes/${agenteSelecionado.id}/conhecimento`).then(r => r.json()),
        fetch(`/api/agentes/${agenteSelecionado.id}/acoes`).then(r => r.json()),
        fetch(`/api/agentes/${agenteSelecionado.id}/sugestoes`).then(r => r.json()).catch(() => ({ sugestoes: [] })),
      ])

      if (conhecRes.error) setErro(conhecRes.error)
      else setConhecimento(conhecRes.conhecimento ?? [])

      if (acoesRes.error) setErro(acoesRes.error)
      else setAcoes(acoesRes.acoes ?? [])

      if (sugestoesRes.sugestoes) setSugestoes(sugestoesRes.sugestoes)

      setLoading(false)
    })()
  }, [agenteSelecionado])

  // Alternar feature flag
  const toggleIA = useCallback(async () => {
    setLoading(true)
    const novo = !iaAtivaLocal

    const res = await fetch('/api/agentes/feature', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ativo: novo }),
    }).catch(() => null)

    if (res?.ok) setIaAtivaLocal(novo)
    else alert('Não foi possível mudar a IA desta unidade.')
    setLoading(false)
  }, [iaAtivaLocal])

  // Criar agente
  const criarAgente = useCallback(async (dados: { nome: string; tipo: IaAgenteTipo }) => {
    setLoading(true)
    const res = await fetch('/api/agentes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(dados),
    })

    const json = await res.json()
    if (json.agente) {
      setAgentes(prev => [json.agente, ...prev])
      setShowCriar(false)
    } else {
      setErro(json.error ?? 'Erro ao criar agente')
    }
    setLoading(false)
  }, [])

  // Atualizar agente
  const atualizarAgente = useCallback(async (id: string, dados: Partial<IaAgente>) => {
    setLoading(true)
    const res = await fetch(`/api/agentes/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(dados),
    })

    const json = await res.json()
    if (json.agente) {
      setAgentes(prev => prev.map(a => a.id === id ? json.agente : a))
      if (agenteSelecionado?.id === id) setAgenteSelecionado(json.agente)
    } else {
      setErro(json.error ?? 'Erro ao atualizar')
    }
    setLoading(false)
  }, [agenteSelecionado])

  // Deletar agente
  const deletarAgente = useCallback(async (id: string) => {
    setLoading(true)
    const res = await fetch(`/api/agentes/${id}`, { method: 'DELETE' })
    if (res.ok) {
      setAgentes(prev => prev.filter(a => a.id !== id))
      if (agenteSelecionado?.id === id) {
        setAgenteSelecionado(null)
        setConhecimento([])
        setAcoes([])
      }
    }
    setLoading(false)
  }, [agenteSelecionado])

  // Adicionar conhecimento
  const adicionarConhecimento = useCallback(async (dados: { titulo: string; conteudo: string; tipo: IaConhecimentoTipo }) => {
    if (!agenteSelecionado) return
    setLoading(true)

    const res = await fetch(`/api/agentes/${agenteSelecionado.id}/conhecimento`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(dados),
    })

    const json = await res.json()
    if (json.conhecimento) {
      setConhecimento(prev => [json.conhecimento, ...prev])
      setShowConhecimento(false)
    } else {
      setErro(json.error ?? 'Erro ao adicionar conhecimento')
    }
    setLoading(false)
  }, [agenteSelecionado])

  // Remover conhecimento
  const removerConhecimento = useCallback(async (conhecimentoId: string) => {
    if (!agenteSelecionado) return

    await fetch(`/api/agentes/${agenteSelecionado.id}/conhecimento/${conhecimentoId}`, {
      method: 'DELETE',
    })

    setConhecimento(prev => prev.filter(c => c.id !== conhecimentoId))
  }, [agenteSelecionado])

  // Salvar ações
  const salvarAcoes = useCallback(async (novasAcoes: { acao: string; nivel: IaAcaoNivel }[]) => {
    if (!agenteSelecionado) return
    setLoading(true)

    const res = await fetch(`/api/agentes/${agenteSelecionado.id}/acoes`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ acoes: novasAcoes }),
    })

    const json = await res.json()
    if (json.acoes) {
      setAcoes(json.acoes)
    } else {
      setErro(json.error ?? 'Erro ao salvar ações')
    }
    setLoading(false)
  }, [agenteSelecionado])

  // Aprovar agente
  const aprovarAgente = useCallback(async (agente: IaAgente) => {
    await atualizarAgente(agente.id, {
      status: 'aprovado',
      aprovado_por: undefined,
      aprovado_em: new Date().toISOString(),
    })
  }, [atualizarAgente])

  // Pausar/retomar agente
  const togglePausa = useCallback(async (agente: IaAgente) => {
    const novoStatus = agente.status === 'pausado' ? 'aprovado' : 'pausado'
    await atualizarAgente(agente.id, {
      status: novoStatus,
      pausado_motivo: novoStatus === 'pausado' ? 'Pausado pelo gestor' : null,
    })
  }, [atualizarAgente])

  // Adotar modelo compartilhado
  const adotarModelo = useCallback(async (compartilhamento: Compartilhamento) => {
    setLoading(true)

    const res = await fetch(`/api/agentes/modelos/${compartilhamento.modelo_id}/adotar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ unitId }),
    })

    const json = await res.json()
    if (json.agente) {
      setAgentes(prev => [json.agente, ...prev])
      setAba('agentes')
    } else {
      setErro(json.error ?? 'Erro ao adotar modelo')
    }
    setLoading(false)
  }, [unitId])

  // ── Render ─────────────────────────────────────────────────────────────────

  const agenteAtivo = agenteSelecionado ?? agentes[0] ?? null

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-neutral-900 dark:text-neutral-100">
            Agentes de IA
          </h1>
          <p className="text-sm text-neutral-500 mt-1">
            Configure monitores e assistentes para automatizar o atendimento
          </p>
        </div>
        <div className="flex items-center gap-3">
          <ChaveIA />
          <label className="flex items-center gap-2 cursor-pointer">
            <span className="text-sm text-neutral-600 dark:text-neutral-400">IA ativa</span>
            <div
              className={`w-10 h-6 rounded-full transition-colors ${
                iaAtivaLocal ? 'bg-green-500' : 'bg-neutral-300 dark:bg-neutral-600'
              }`}
              onClick={toggleIA}
            >
              <div
                className={`w-4 h-4 bg-white rounded-full shadow mt-1 transition-transform ${
                  iaAtivaLocal ? 'translate-x-5' : 'translate-x-1'
                }`}
              />
            </div>
          </label>
          {!showCriar ? (
            <button
              onClick={() => setShowCriar(true)}
              className="px-3 py-1.5 bg-blue-600 text-white text-sm rounded-md hover:bg-blue-700 transition"
            >
              + Novo agente
            </button>
          ) : (
            <CriarAgenteModal onCriar={criarAgente} onCancelar={() => setShowCriar(false)} loading={loading} />
          )}
        </div>
      </div>

      {erro && (
        <div className="bg-red-50 border border-red-200 text-red-700 rounded-lg p-3 text-sm">
          {erro}
          <button onClick={() => setErro(null)} className="ml-2 text-red-500 hover:text-red-700">×</button>
        </div>
      )}

      {/* Layout: sidebar + conteúdo */}
      <div className="flex gap-6">
        {/* Sidebar: lista de agentes */}
        <div className="w-64 flex-shrink-0 space-y-2">
          {agentes.map(agente => (
            <button
              key={agente.id}
              onClick={() => setAgenteSelecionado(agente)}
              className={`w-full text-left px-3 py-2 rounded-lg border transition ${
                agenteAtivo?.id === agente.id
                  ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/30'
                  : 'border-neutral-200 dark:border-neutral-700 hover:border-neutral-300'
              }`}
            >
              <div className="flex items-center gap-2">
                <span className="text-lg">{agente.tipo === 'monitor' ? '👁' : '💬'}</span>
                <div className="min-w-0">
                  <div className="text-sm font-medium text-neutral-900 dark:text-neutral-100 truncate">
                    {agente.nome}
                  </div>
                  <div className="flex items-center gap-1.5 mt-0.5">
                    <StatusBadge status={agente.status} />
                    <span className="text-xs text-neutral-500">v{agente.versao}</span>
                  </div>
                </div>
              </div>
            </button>
          ))}

          {agentes.length === 0 && !showCriar && (
            <div className="text-center py-8 text-neutral-500 text-sm">
              Nenhum agente configurado
              <br />
              <button
                onClick={() => setShowCriar(true)}
                className="text-blue-600 hover:underline mt-2"
              >
                Criar primeiro agente
              </button>
            </div>
          )}

          {/* Modelos compartilhados */}
          {compartilhamentos.length > 0 && (
            <div className="pt-4 border-t border-neutral-200 dark:border-neutral-700">
              <h3 className="text-xs font-medium text-neutral-500 uppercase tracking-wider mb-2">
                Modelos para adotar
              </h3>
              {compartilhamentos.map(c => (
                <button
                  key={c.id}
                  onClick={() => adotarModelo(c)}
                  className="w-full text-left px-3 py-2 rounded-lg border border-dashed border-neutral-300 hover:border-blue-400 hover:bg-blue-50 transition text-sm"
                >
                  <div className="font-medium text-neutral-700 dark:text-neutral-300">
                    {c.ia_modelos?.nome ?? 'Modelo'}
                  </div>
                  <div className="text-xs text-neutral-500 mt-0.5">
                    v{c.versao_adotada}
                    {c.versoes_atraso > 0 && (
                      <span className="ml-1 text-orange-600">({c.versoes_atraso} atrasadas)</span>
                    )}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Conteúdo principal */}
        {agenteAtivo ? (
          <div className="flex-1 min-w-0">
            {/* Tabs */}
            <div className="flex gap-1 border-b border-neutral-200 dark:border-neutral-700 mb-4">
              {(['agentes', 'conhecimento', 'acoes', 'modelos', 'sugestoes'] as Aba[]).map(a => (
                <button
                  key={a}
                  onClick={() => setAba(a)}
                  className={`px-3 py-2 text-sm font-medium transition ${
                    aba === a
                      ? 'border-b-2 border-blue-600 text-blue-600'
                      : 'text-neutral-500 hover:text-neutral-700'
                  }`}
                >
                  {a === 'agentes' ? 'Visão geral' : a}
                  {a === 'sugestoes' && sugestoes.filter(s => s.status === 'pendente').length > 0 && (
                    <span className="ml-1.5 px-1.5 py-0.5 bg-orange-100 text-orange-700 rounded-full text-xs">
                      {sugestoes.filter(s => s.status === 'pendente').length}
                    </span>
                  )}
                </button>
              ))}
            </div>

            {/* Conteúdo da aba */}
            {loading ? (
              <div className="flex items-center justify-center py-12">
                <div className="w-6 h-6 border-2 border-blue-600 border-t-transparent rounded-full animate-spin" />
              </div>
            ) : aba === 'agentes' ? (
              <VisaoGeral
                agente={agenteAtivo}
                onAtualizar={atualizarAgente}
                onAprovar={() => aprovarAgente(agenteAtivo)}
                onPausar={() => togglePausa(agenteAtivo)}
                onDeletar={() => deletarAgente(agenteAtivo.id)}
              />
            ) : aba === 'conhecimento' ? (
              <ConhecimentoTab
                agente={agenteAtivo}
                itens={conhecimento}
                onAdicionar={adicionarConhecimento}
                onRemover={removerConhecimento}
                showModal={showConhecimento}
                onToggleModal={() => setShowConhecimento(v => !v)}
              />
            ) : aba === 'acoes' ? (
              <AcoesTab
                agente={agenteAtivo}
                acoes={acoes}
                onSalvar={salvarAcoes}
              />
            ) : aba === 'modelos' ? (
              <ModelosTab agente={agenteAtivo} />
            ) : (
              <SugestoesTab
                sugestoes={sugestoes}
                onAtualizar={async () => {
                  // Recarregar sugestões
                  const res = await fetch(`/api/agentes/${agenteAtivo.id}/sugestoes`).then(r => r.json())
                  if (res.sugestoes) setSugestoes(res.sugestoes)
                }}
              />
            )}
          </div>
        ) : (
          <div className="flex-1 text-center py-12 text-neutral-500">
            Selecione um agente ou crie um novo
          </div>
        )}
      </div>
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════════════════════
// Componentes auxiliares
// ═══════════════════════════════════════════════════════════════════════════════

function StatusBadge({ status }: { status: IaAgenteStatus }) {
  const cores: Record<IaAgenteStatus, string> = {
    rascunho: 'bg-neutral-100 text-neutral-600',
    aprovado: 'bg-green-100 text-green-700',
    pausado: 'bg-yellow-100 text-yellow-700',
    desativado: 'bg-red-100 text-red-700',
  }

  return (
    <span className={`px-1.5 py-0.5 rounded text-xs ${cores[status]}`}>
      {status}
    </span>
  )
}

// ═══════════════════════════════════════════════════════════════════════════════
// Modal: Criar Agente
// ═══════════════════════════════════════════════════════════════════════════════

function CriarAgenteModal({
  onCriar,
  onCancelar,
  loading,
}: {
  onCriar: (dados: { nome: string; tipo: IaAgenteTipo }) => void
  onCancelar: () => void
  loading: boolean
}) {
  const [nome, setNome] = useState('')
  const [tipo, setTipo] = useState<IaAgenteTipo>('monitor')

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
      <div className="bg-white dark:bg-neutral-800 rounded-xl shadow-xl p-6 w-full max-w-md">
        <h2 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100 mb-4">
          Novo Agente
        </h2>
        <div className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-neutral-700 dark:text-neutral-300 mb-1">
              Nome
            </label>
            <input
              value={nome}
              onChange={e => setNome(e.target.value)}
              placeholder="Ex: Monitor de Atendimento"
              className="w-full px-3 py-2 border border-neutral-300 rounded-lg text-sm dark:bg-neutral-700 dark:border-neutral-600 dark:text-neutral-100"
              autoFocus
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-neutral-700 dark:text-neutral-300 mb-1">
              Tipo
            </label>
            <div className="flex gap-3">
              {(['monitor', 'assistente'] as IaAgenteTipo[]).map(t => (
                <button
                  key={t}
                  onClick={() => setTipo(t)}
                  className={`flex-1 px-3 py-2 rounded-lg border text-sm transition ${
                    tipo === t
                      ? 'border-blue-500 bg-blue-50 text-blue-700'
                      : 'border-neutral-200 hover:border-neutral-300'
                  }`}
                >
                  {t === 'monitor' ? '👁 Monitor' : '💬 Assistente'}
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="flex justify-end gap-2 mt-6">
          <button
            onClick={onCancelar}
            disabled={loading}
            className="px-4 py-2 text-sm text-neutral-600 hover:text-neutral-800 disabled:opacity-50"
          >
            Cancelar
          </button>
          <button
            onClick={() => nome.trim() && onCriar({ nome: nome.trim(), tipo })}
            disabled={loading || !nome.trim()}
            className="px-4 py-2 bg-blue-600 text-white text-sm rounded-lg hover:bg-blue-700 disabled:opacity-50"
          >
            Criar
          </button>
        </div>
      </div>
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════════════════════
// Aba: Visão geral
// ═══════════════════════════════════════════════════════════════════════════════

function VisaoGeral({
  agente,
  onAtualizar,
  onAprovar,
  onPausar,
  onDeletar,
}: {
  agente: IaAgente
  onAtualizar: (id: string, dados: Partial<IaAgente>) => void
  onAprovar: () => void
  onPausar: () => void
  onDeletar: () => void
}) {
  const [editando, setEditando] = useState(false)
  const [form, setForm] = useState({
    nome: agente.nome,
    instrucoes: agente.instrucoes,
  })

  const salvar = () => {
    onAtualizar(agente.id, form)
    setEditando(false)
  }

  return (
    <div className="bg-white dark:bg-neutral-800 rounded-xl border border-neutral-200 dark:border-neutral-700 p-6 space-y-6">
      {/* Cabeçalho com ações */}
      <div className="flex items-start justify-between">
        <div className="flex items-center gap-3">
          <span className="text-3xl">{agente.tipo === 'monitor' ? '👁' : '💬'}</span>
          <div>
            {editando ? (
              <input
                value={form.nome}
                onChange={e => setForm({ ...form, nome: e.target.value })}
                className="text-lg font-semibold text-neutral-900 dark:text-neutral-100 border border-blue-500 rounded px-2 py-1"
              />
            ) : (
              <h2 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">
                {agente.nome}
              </h2>
            )}
            <div className="flex items-center gap-2 mt-1">
              <span className="text-sm text-neutral-500">{agente.tipo}</span>
              <span className="text-neutral-300">·</span>
              <span className="text-sm text-neutral-500">v{agente.versao}</span>
            </div>
          </div>
        </div>
        <div className="flex gap-2">
          {agente.status === 'rascunho' && (
            <button
              onClick={onAprovar}
              className="px-3 py-1.5 bg-green-600 text-white text-sm rounded-md hover:bg-green-700"
            >
              Aprovar
            </button>
          )}
          {(agente.status === 'aprovado' || agente.status === 'pausado') && (
            <button
              onClick={onPausar}
              className={`px-3 py-1.5 text-sm rounded-md ${
                agente.status === 'pausado'
                  ? 'bg-green-600 text-white hover:bg-green-700'
                  : 'bg-yellow-600 text-white hover:bg-yellow-700'
              }`}
            >
              {agente.status === 'pausado' ? 'Retomar' : 'Pausar'}
            </button>
          )}
          {agente.status === 'rascunho' && (
            <button
              onClick={onDeletar}
              className="px-3 py-1.5 border border-red-300 text-red-600 text-sm rounded-md hover:bg-red-50"
            >
              Excluir
            </button>
          )}
          <button
            onClick={() => editando ? salvar() : setEditando(true)}
            className="px-3 py-1.5 border border-neutral-300 text-sm rounded-md hover:bg-neutral-50"
          >
            {editando ? 'Salvar' : 'Editar'}
          </button>
        </div>
      </div>

      {/* Instruções */}
      <div>
        <label className="block text-sm font-medium text-neutral-700 dark:text-neutral-300 mb-1">
          Instruções
        </label>
        {editando ? (
          <textarea
            value={form.instrucoes}
            onChange={e => setForm({ ...form, instrucoes: e.target.value })}
            rows={6}
            className="w-full px-3 py-2 border border-blue-500 rounded-lg text-sm dark:bg-neutral-700 dark:border-blue-400 dark:text-neutral-100"
          />
        ) : (
          <p className="text-sm text-neutral-600 dark:text-neutral-400 whitespace-pre-wrap">
            {agente.instrucoes || 'Sem instruções definidas.'}
          </p>
        )}
      </div>

      {/* Identidade */}
      <div>
        <label className="block text-sm font-medium text-neutral-700 dark:text-neutral-300 mb-1">
          Identidade
        </label>
        <IdentidadeEditor
          identidade={agente.identidade}
          onSave={(nova) => onAtualizar(agente.id, { identidade: nova })}
          disabled={agente.status !== 'rascunho'}
        />
      </div>

      {/* Função / regras */}
      <div>
        <label className="block text-sm font-medium text-neutral-700 dark:text-neutral-300 mb-1">
          Regras e comportamento
        </label>
        <p className="text-xs text-neutral-500 mb-2">
          Configure as regras de atuação e condições de funcionamento
        </p>
        <FuncionamentoEditor
          funcionamento={agente.funcionamento}
          onSave={(novo) => onAtualizar(agente.id, { funcionamento: novo })}
          disabled={agente.status !== 'rascunho'}
        />
      </div>

      {/* Metadados */}
      <div className="pt-4 border-t border-neutral-200 dark:border-neutral-700 text-xs text-neutral-500">
        <div className="grid grid-cols-2 gap-2">
          <div>Criado em: {new Date(agente.criado_em).toLocaleString('pt-BR')}</div>
          <div>Atualizado: {new Date(agente.atualizado_em).toLocaleString('pt-BR')}</div>
          {agente.aprovado_em && (
            <div>Aprovado em: {new Date(agente.aprovado_em).toLocaleString('pt-BR')}</div>
          )}
          {agente.pausado_em && (
            <div>Pausado em: {new Date(agente.pausado_em).toLocaleString('pt-BR')}</div>
          )}
        </div>
      </div>
    </div>
  )
}

function IdentidadeEditor({
  identidade,
  onSave,
  disabled,
}: {
  identidade: Record<string, unknown>
  onSave: (nova: Record<string, unknown>) => void
  disabled: boolean
}) {
  const [editando, setEditando] = useState(false)
  const [form, setForm] = useState(identidade)

  if (!editando) {
    const entries = Object.entries(identidade)
    return (
      <div>
        {entries.length === 0 ? (
          <p className="text-sm text-neutral-500 italic">Sem identidade definida</p>
        ) : (
          <div className="space-y-1">
            {entries.map(([k, v]) => (
              <div key={k} className="text-sm">
                <span className="font-medium text-neutral-700 dark:text-neutral-300">{k}:</span>{' '}
                <span className="text-neutral-600 dark:text-neutral-400">
                  {typeof v === 'object' ? JSON.stringify(v) : String(v)}
                </span>
              </div>
            ))}
          </div>
        )}
        {!disabled && (
          <button
            onClick={() => setEditando(true)}
            className="mt-2 text-sm text-blue-600 hover:underline"
          >
            Editar identidade
          </button>
        )}
      </div>
    )
  }

  return (
    <div className="space-y-2">
      <textarea
        value={JSON.stringify(form, null, 2)}
        onChange={e => {
          try {
            setForm(JSON.parse(e.target.value))
          } catch {}
        }}
        rows={6}
        className="w-full px-3 py-2 border border-blue-500 rounded-lg text-xs font-mono dark:bg-neutral-700 dark:border-blue-400 dark:text-neutral-100"
      />
      <div className="flex gap-2">
        <button
          onClick={() => { onSave(form); setEditando(false) }}
          className="px-3 py-1.5 bg-blue-600 text-white text-sm rounded-md hover:bg-blue-700"
        >
          Salvar
        </button>
        <button
          onClick={() => { setForm(identidade); setEditando(false) }}
          className="px-3 py-1.5 border border-neutral-300 text-sm rounded-md hover:bg-neutral-50"
        >
          Cancelar
        </button>
      </div>
    </div>
  )
}

function FuncionamentoEditor({
  funcionamento,
  onSave,
  disabled,
}: {
  funcionamento: Record<string, unknown>
  onSave: (novo: Record<string, unknown>) => void
  disabled: boolean
}) {
  const [editando, setEditando] = useState(false)
  const [form, setForm] = useState(funcionamento)

  if (!editando) {
    const regras = funcionamento.regras as Record<string, unknown>[] | undefined
    const janela = funcionamento.janela_operacao as Record<string, unknown> | undefined

    return (
      <div>
        {janela && (
          <div className="text-sm text-neutral-600 dark:text-neutral-400 mb-2">
            <span className="font-medium">Janela de operação:</span>{' '}
            {JSON.stringify(janela)}
          </div>
        )}
        {regras && regras.length > 0 ? (
          <div className="space-y-1">
            {regras.map((r: Record<string, unknown>, i: number) => (
              <div key={i} className="text-sm flex items-center gap-2">
                <span className={`px-1.5 py-0.5 rounded text-xs ${
                  r.gravidade === 'alta' ? 'bg-red-100 text-red-700' :
                  r.gravidade === 'media' ? 'bg-yellow-100 text-yellow-700' :
                  'bg-blue-100 text-blue-700'
                }`}>
                  {String(r.gravidade)}
                </span>
                <span className="text-neutral-700 dark:text-neutral-300">{String(r.descricao)}</span>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-sm text-neutral-500 italic">Sem regras definidas</p>
        )}
        {!disabled && (
          <button
            onClick={() => setEditando(true)}
            className="mt-2 text-sm text-blue-600 hover:underline"
          >
            Configurar funcionamento
          </button>
        )}
      </div>
    )
  }

  return (
    <div className="space-y-2">
      <textarea
        value={JSON.stringify(form, null, 2)}
        onChange={e => {
          try {
            setForm(JSON.parse(e.target.value))
          } catch {}
        }}
        rows={8}
        className="w-full px-3 py-2 border border-blue-500 rounded-lg text-xs font-mono dark:bg-neutral-700 dark:border-blue-400 dark:text-neutral-100"
      />
      <div className="flex gap-2">
        <button
          onClick={() => { onSave(form); setEditando(false) }}
          className="px-3 py-1.5 bg-blue-600 text-white text-sm rounded-md hover:bg-blue-700"
        >
          Salvar
        </button>
        <button
          onClick={() => { setForm(funcionamento); setEditando(false) }}
          className="px-3 py-1.5 border border-neutral-300 text-sm rounded-md hover:bg-neutral-50"
        >
          Cancelar
        </button>
      </div>
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════════════════════
// Aba: Conhecimento
// ═══════════════════════════════════════════════════════════════════════════════

function ConhecimentoTab({
  agente,
  itens,
  onAdicionar,
  onRemover,
  showModal,
  onToggleModal,
}: {
  agente: IaAgente
  itens: IaAgenteConhecimento[]
  onAdicionar: (dados: { titulo: string; conteudo: string; tipo: IaConhecimentoTipo }) => void
  onRemover: (id: string) => void
  showModal: boolean
  onToggleModal: () => void
}) {
  const [form, setForm] = useState({ titulo: '', conteudo: '', tipo: 'geral' as IaConhecimentoTipo })

  const submit = () => {
    if (!form.titulo.trim() || !form.conteudo.trim()) return
    onAdicionar(form)
    setForm({ titulo: '', conteudo: '', tipo: 'geral' })
  }

  const tipoBadge = (tipo: IaConhecimentoTipo) => {
    const cores: Record<IaConhecimentoTipo, string> = {
      geral: 'bg-neutral-100 text-neutral-700',
      protocolo: 'bg-blue-100 text-blue-700',
      pergunta_frequente: 'bg-green-100 text-green-700',
      politica: 'bg-purple-100 text-purple-700',
    }
    return <span className={`px-2 py-0.5 rounded text-xs ${cores[tipo]}`}>{tipo}</span>
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
          Base de conhecimento ({itens.length})
        </h3>
        {agente.status === 'rascunho' && (
          <button
            onClick={onToggleModal}
            className="px-3 py-1.5 bg-blue-600 text-white text-sm rounded-md hover:bg-blue-700"
          >
            + Adicionar
          </button>
        )}
      </div>

      {itens.length === 0 ? (
        <div className="text-center py-8 text-neutral-500 text-sm border-2 border-dashed border-neutral-200 rounded-lg">
          Nenhum item de conhecimento. Adicione documentos, protocolos ou respostas padrão.
        </div>
      ) : (
        <div className="space-y-3">
          {itens.map(item => (
            <div
              key={item.id}
              className="bg-white dark:bg-neutral-800 rounded-lg border border-neutral-200 dark:border-neutral-700 p-4"
            >
              <div className="flex items-start justify-between">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <h4 className="text-sm font-medium text-neutral-900 dark:text-neutral-100">
                      {item.titulo}
                    </h4>
                    {tipoBadge(item.tipo)}
                    {!item.ativo && (
                      <span className="px-2 py-0.5 bg-red-100 text-red-700 rounded text-xs">
                        inativo
                      </span>
                    )}
                  </div>
                  <p className="text-sm text-neutral-600 dark:text-neutral-400 mt-1 line-clamp-2">
                    {item.conteudo}
                  </p>
                  <div className="text-xs text-neutral-400 mt-2">
                    {new Date(item.criado_em).toLocaleDateString('pt-BR')}
                  </div>
                </div>
                {agente.status === 'rascunho' && (
                  <div className="flex gap-1 ml-3">
                    <button
                      onClick={() => onRemover(item.id)}
                      className="p-1.5 text-red-500 hover:bg-red-50 rounded"
                      title="Remover"
                    >
                      ×
                    </button>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Modal de adicionar conhecimento */}
      {showModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white dark:bg-neutral-800 rounded-xl shadow-xl p-6 w-full max-w-lg">
            <h3 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100 mb-4">
              Adicionar Conhecimento
            </h3>
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                  Título
                </label>
                <input
                  value={form.titulo}
                  onChange={e => setForm({ ...form, titulo: e.target.value })}
                  placeholder="Ex: Protocolo de vacinação"
                  className="w-full px-3 py-2 border border-neutral-300 rounded-lg text-sm dark:bg-neutral-700 dark:border-neutral-600 dark:text-neutral-100"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                  Tipo
                </label>
                <select
                  value={form.tipo}
                  onChange={e => setForm({ ...form, tipo: e.target.value as IaConhecimentoTipo })}
                  className="w-full px-3 py-2 border border-neutral-300 rounded-lg text-sm dark:bg-neutral-700 dark:border-neutral-600 dark:text-neutral-100"
                >
                  <option value="geral">Geral</option>
                  <option value="protocolo">Protocolo</option>
                  <option value="pergunta_frequente">Pergunta frequente</option>
                  <option value="politica">Política</option>
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                  Conteúdo
                </label>
                <textarea
                  value={form.conteudo}
                  onChange={e => setForm({ ...form, conteudo: e.target.value })}
                  rows={5}
                  placeholder="Informação que o agente deve conhecer..."
                  className="w-full px-3 py-2 border border-neutral-300 rounded-lg text-sm dark:bg-neutral-700 dark:border-neutral-600 dark:text-neutral-100"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 mt-6">
              <button
                onClick={onToggleModal}
                className="px-4 py-2 text-sm text-neutral-600 hover:text-neutral-800"
              >
                Cancelar
              </button>
              <button
                onClick={submit}
                disabled={!form.titulo.trim() || !form.conteudo.trim()}
                className="px-4 py-2 bg-blue-600 text-white text-sm rounded-lg hover:bg-blue-700 disabled:opacity-50"
              >
                Adicionar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════════════════════
// Aba: Ações permitidas
// ═══════════════════════════════════════════════════════════════════════════════

function AcoesTab({
  agente,
  acoes,
  onSalvar,
}: {
  agente: IaAgente
  acoes: IaAgenteAcao[]
  onSalvar: (acoes: { acao: string; nivel: IaAcaoNivel }[]) => void
}) {
  const [editando, setEditando] = useState(false)
  const [form, setForm] = useState<{ acao: string; nivel: IaAcaoNivel }[]>([])

  const todasAcoes = [
    { valor: 'mover_etapa', label: 'Mover etapa do funil' },
    { valor: 'marcar_perdido', label: 'Marcar lead como perdido' },
    { valor: 'enviar_modelo', label: 'Enviar modelo/mensagem' },
    { valor: 'adicionar_tag', label: 'Adicionar tag' },
    { valor: 'remover_tag', label: 'Remover tag' },
    { valor: 'atribuir', label: 'Atribuir atendente' },
    { valor: 'notificar', label: 'Notificar equipe' },
    { valor: 'abrir_ganho', label: 'Abrir como ganho' },
    { valor: 'abrir_perdido', label: 'Abrir como perdido' },
    { valor: 'criar_tarefa', label: 'Criar tarefa' },
    { valor: 'aguardar', label: 'Aguardar (cron)' },
    { valor: 'ramificar', label: 'Ramificar fluxo' },
    { valor: 'executar_fluxo', label: 'Executar outro fluxo' },
  ]

  const niveis: { valor: IaAcaoNivel; label: string; cor: string }[] = [
    { valor: 'observar', label: '👁 Observar', cor: 'bg-neutral-100 text-neutral-700' },
    { valor: 'sugerir', label: '💡 Sugerir', cor: 'bg-yellow-100 text-yellow-700' },
    { valor: 'executar', label: '▶ Executar', cor: 'bg-green-100 text-green-700' },
  ]

  const travas: Record<string, IaAcaoNivel[]> = {
    enviar_modelo: ['executar'],
    executar_fluxo: ['executar'],
  }

  const iniciarEdicao = () => {
    setForm(acoes.map(a => ({ acao: a.acao, nivel: a.nivel })))
    setEditando(true)
  }

  const toggleAcao = (acaoValor: string) => {
    const existe = form.find(f => f.acao === acaoValor)
    if (existe) {
      setForm(form.filter(f => f.acao !== acaoValor))
    } else {
      setForm([...form, { acao: acaoValor, nivel: 'observar' }])
    }
  }

  const setNivel = (acaoValor: string, nivel: IaAcaoNivel) => {
    setForm(form.map(f => f.acao === acaoValor ? { ...f, nivel } : f))
  }

  const salvar = () => {
    onSalvar(form)
    setEditando(false)
  }

  const getNivel = (acaoValor: string): IaAcaoNivel => {
    const f = form.find(f => f.acao === acaoValor)
    return f?.nivel ?? 'observar'
  }

  return (
    <div className="bg-white dark:bg-neutral-800 rounded-xl border border-neutral-200 dark:border-neutral-700 p-6">
      <div className="flex items-center justify-between mb-4">
        <div>
          <h3 className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
            Ações permitidas
          </h3>
          <p className="text-xs text-neutral-500 mt-1">
            Defina o que o agente pode fazer e em que nível de autonomia
          </p>
        </div>
        {!editando ? (
          <button
            onClick={iniciarEdicao}
            disabled={agente.status !== 'rascunho'}
            className="px-3 py-1.5 bg-blue-600 text-white text-sm rounded-md hover:bg-blue-700 disabled:opacity-50"
          >
            Configurar
          </button>
        ) : (
          <div className="flex gap-2">
            <button
              onClick={salvar}
              className="px-3 py-1.5 bg-green-600 text-white text-sm rounded-md hover:bg-green-700"
            >
              Salvar
            </button>
            <button
              onClick={() => setEditando(false)}
              className="px-3 py-1.5 border border-neutral-300 text-sm rounded-md hover:bg-neutral-50"
            >
              Cancelar
            </button>
          </div>
        )}
      </div>

      <div className="space-y-2">
        {todasAcoes.map(acao => {
          const selecionada = form.some(f => f.acao === acao.valor) || acoes.some(a => a.acao === acao.valor)
          const nivel = getNivel(acao.valor)

          return (
            <div
              key={acao.valor}
              className={`flex items-center gap-3 p-3 rounded-lg border ${
                selecionada
                  ? 'border-blue-200 bg-blue-50/50 dark:border-blue-800 dark:bg-blue-950/20'
                  : 'border-neutral-100 dark:border-neutral-700'
              }`}
            >
              <input
                type="checkbox"
                checked={selecionada}
                onChange={() => editando && toggleAcao(acao.valor)}
                disabled={!editando}
                className="rounded border-neutral-300"
              />
              <span className="text-sm text-neutral-700 dark:text-neutral-300 flex-1">
                {acao.label}
              </span>
              {selecionada && editando && (
                <div className="flex gap-1">
                  {niveis.map(n => (
                    <button
                      key={n.valor}
                      onClick={() => {
                        if (travas[n.valor]?.includes(n.valor)) return
                        setNivel(acao.valor, n.valor)
                      }}
                      disabled={!!travas[n.valor]?.includes(n.valor)}
                      className={`px-2 py-1 rounded text-xs transition ${
                        nivel === n.valor
                          ? n.cor
                          : 'bg-neutral-100 text-neutral-500 opacity-50'
                      } ${!!travas[n.valor]?.includes(n.valor) ? 'opacity-30 cursor-not-allowed' : ''}`}
                      title={travas[n.valor]?.includes(n.valor) ? 'Não permitido (ação com paciente)' : ''}
                    >
                      {n.label}
                    </button>
                  ))}
                </div>
              )}
              {selecionada && !editando && (
                <span className={`px-2 py-0.5 rounded text-xs ${
                  nivel === 'executar' ? 'bg-green-100 text-green-700' :
                  nivel === 'sugerir' ? 'bg-yellow-100 text-yellow-700' :
                  'bg-neutral-100 text-neutral-600'
                }`}>
                  {nivel}
                </span>
              )}
            </div>
          )
        })}
      </div>

      {editando && (
        <p className="text-xs text-neutral-500 mt-3">
          Ações marcadas com trava não podem ter nível executar porque envolvem comunicação direta com o paciente.
        </p>
      )}
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════════════════════
// Aba: Modelos
// ═══════════════════════════════════════════════════════════════════════════════

function ModelosTab({ agente }: { agente: IaAgente }) {
  const modelo = agente.modelo_id ? {
    id: agente.modelo_id,
    nome: agente.nome,
    versao: agente.modelo_versao_id ? 'v?' : '—',
  } : null

  return (
    <div className="bg-white dark:bg-neutral-800 rounded-xl border border-neutral-200 dark:border-neutral-700 p-6">
      <h3 className="text-sm font-medium text-neutral-700 dark:text-neutral-300 mb-4">
        Modelo adotado
      </h3>
      {modelo ? (
        <div className="flex items-center gap-3 p-4 bg-blue-50 dark:bg-blue-950/20 rounded-lg">
          <span className="text-2xl">📋</span>
          <div>
            <div className="font-medium text-neutral-900 dark:text-neutral-100">
              {modelo.nome}
            </div>
            <div className="text-sm text-neutral-500">
              Versão adotada: {modelo.versao}
            </div>
          </div>
        </div>
      ) : (
        <p className="text-sm text-neutral-500 italic">
          Este agente não adotou nenhum modelo. Ele é independente.
        </p>
      )}
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════════════════════
// Aba: Sugestões
// ═══════════════════════════════════════════════════════════════════════════════

function SugestoesTab({
  sugestoes,
  onAtualizar,
}: {
  sugestoes: IaSugestao[]
  onAtualizar: () => void
}) {
  const [aprovando, setAprovando] = useState<string | null>(null)
  const [recusando, setRecusando] = useState<string | null>(null)

  const [desfazendo, setDesfazendo] = useState<string | null>(null)

  // A rota devolve { error } quando não roda (já decidida, vencida, sem volta)
  const decidir = async (id: string, acao: 'aprovar' | 'recusar' | 'desfazer') => {
    const res = await fetch(`/api/agentes/sugestoes/${id}/${acao}`, { method: 'POST' }).catch(() => null)
    const json = await res?.json().catch(() => null) as { error?: string; executada?: boolean; erro?: string } | null
    if (!res?.ok) alert(json?.error ?? 'Não foi possível concluir.')
    else if (acao === 'aprovar' && json?.executada === false) alert(`Aprovada, mas a ação não rodou: ${json.erro ?? 'erro'}`)
    onAtualizar()
  }

  const aprovar = async (id: string) => {
    setAprovando(id)
    await decidir(id, 'aprovar')
    setAprovando(null)
  }

  const recusar = async (id: string) => {
    setRecusando(id)
    await decidir(id, 'recusar')
    setRecusando(null)
  }

  const desfazer = async (id: string) => {
    if (!confirm('Desfazer esta ação do agente?')) return
    setDesfazendo(id)
    await decidir(id, 'desfazer')
    setDesfazendo(null)
  }

  const pendentes = sugestoes.filter(s => s.status === 'pendente')
  const outras = sugestoes.filter(s => s.status !== 'pendente')

  const statusBadge = (status: IaSugestao['status']) => {
    const cores: Record<IaSugestao['status'], string> = {
      pendente: 'bg-orange-100 text-orange-700',
      aprovada: 'bg-green-100 text-green-700',
      recusada: 'bg-red-100 text-red-700',
      expirada: 'bg-neutral-100 text-neutral-600',
      executada: 'bg-blue-100 text-blue-700',
    }
    return <span className={`px-2 py-0.5 rounded text-xs ${cores[status]}`}>{status}</span>
  }

  return (
    <div className="space-y-4">
      {/* Pendentes */}
      <div>
        <h3 className="text-sm font-medium text-neutral-700 dark:text-neutral-300 mb-3">
          Sugestões pendentes ({pendentes.length})
        </h3>
        {pendentes.length === 0 ? (
          <p className="text-sm text-neutral-500 italic py-4 text-center border-2 border-dashed border-neutral-200 rounded-lg">
            Nenhuma sugestão pendente. O monitor criará sugestões conforme analisa as conversas.
          </p>
        ) : (
          <div className="space-y-3">
            {pendentes.map(s => (
              <div
                key={s.id}
                className="bg-white dark:bg-neutral-800 rounded-lg border border-orange-200 dark:border-orange-800 p-4"
              >
                <div className="flex items-start justify-between">
                  <div className="flex-1">
                    <div className="flex items-center gap-2 mb-1">
                      <span className="text-sm font-medium text-neutral-900 dark:text-neutral-100">
                        {s.acao.replace(/_/g, ' ')}
                      </span>
                      {statusBadge(s.status)}
                    </div>
                    <p className="text-sm text-neutral-600 dark:text-neutral-400">
                      {s.motivo}
                    </p>
                    <p className="text-xs text-neutral-400 mt-1">
                      {new Date(s.criado_em).toLocaleString('pt-BR')}
                      {s.expira_em && (
                        <span className="ml-2 text-orange-600">
                          Expira: {new Date(s.expira_em).toLocaleString('pt-BR')}
                        </span>
                      )}
                    </p>
                  </div>
                  <div className="flex gap-2 ml-3">
                    <button
                      onClick={() => aprovar(s.id)}
                      disabled={aprovando === s.id}
                      className="px-3 py-1.5 bg-green-600 text-white text-sm rounded-md hover:bg-green-700 disabled:opacity-50"
                    >
                      {aprovando === s.id ? '...' : 'Aprovar'}
                    </button>
                    <button
                      onClick={() => recusar(s.id)}
                      disabled={recusando === s.id}
                      className="px-3 py-1.5 border border-red-300 text-red-600 text-sm rounded-md hover:bg-red-50 disabled:opacity-50"
                    >
                      {recusando === s.id ? '...' : 'Recusar'}
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Histórico */}
      {outras.length > 0 && (
        <div>
          <h3 className="text-sm font-medium text-neutral-700 dark:text-neutral-300 mb-3">
            Histórico
          </h3>
          <div className="space-y-2">
            {outras.map(s => (
              <div
                key={s.id}
                className="bg-neutral-50 dark:bg-neutral-800/50 rounded-lg p-3 flex items-center justify-between"
              >
                <div>
                  <span className="text-sm text-neutral-700 dark:text-neutral-300">
                    {s.acao.replace(/_/g, ' ')}
                  </span>
                  {statusBadge(s.status)}
                  <span className="text-xs text-neutral-400 ml-2">
                    {new Date(s.criado_em).toLocaleDateString('pt-BR')}
                  </span>
                </div>
                {s.status === 'executada' && !('desfaz' in (s.parametros ?? {})) && reversaoDe(s.acao, s.parametros ?? {}) && (
                  <button
                    onClick={() => desfazer(s.id)}
                    disabled={desfazendo === s.id}
                    className="px-2.5 py-1 border border-neutral-300 text-neutral-600 text-xs rounded-md hover:bg-neutral-100 disabled:opacity-50"
                  >
                    {desfazendo === s.id ? '...' : 'Desfazer'}
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════════════════════
// Chave de IA da unidade (gravada cifrada pelo servidor; nunca volta à tela)
// ═══════════════════════════════════════════════════════════════════════════════

function ChaveIA() {
  const [estado, setEstado] = useState<{ configurada: boolean; pode_gravar: boolean } | null>(null)
  const [aberto, setAberto] = useState(false)
  const [valor, setValor] = useState('')
  const [salvando, setSalvando] = useState(false)

  useEffect(() => {
    fetch('/api/agentes/chave').then(r => r.ok ? r.json() : null).then(setEstado).catch(() => setEstado(null))
  }, [])

  const salvar = async (chave: string | null) => {
    setSalvando(true)
    const res = await fetch('/api/agentes/chave', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chave }),
    }).catch(() => null)
    const json = await res?.json().catch(() => null) as { error?: string; configurada?: boolean } | null
    if (!res?.ok) alert(json?.error ?? 'Não foi possível salvar a chave.')
    else {
      setEstado(e => e ? { ...e, configurada: !!json?.configurada } : e)
      setValor('')
      setAberto(false)
    }
    setSalvando(false)
  }

  if (!estado) return null
  return (
    <div className="relative">
      <button
        onClick={() => setAberto(a => !a)}
        className="px-3 py-1.5 border border-neutral-300 dark:border-neutral-600 text-sm rounded-md text-neutral-700 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-neutral-800"
      >
        {estado.configurada ? 'Chave de IA configurada' : 'Configurar chave de IA'}
      </button>
      {aberto && (
        <div className="absolute right-0 mt-2 w-80 z-10 bg-white dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 rounded-lg shadow-lg p-3 space-y-2">
          {!estado.pode_gravar && (
            <p className="text-xs text-orange-700">O servidor ainda não tem a chave de cifra (IA_TOKEN_CHAVE). Fale com a Infra.</p>
          )}
          <input
            type="password"
            autoComplete="off"
            value={valor}
            onChange={e => setValor(e.target.value)}
            placeholder={estado.configurada ? 'Nova chave (substitui a atual)' : 'Chave do provedor de IA'}
            className="w-full px-2 py-1.5 text-sm border border-neutral-300 dark:border-neutral-600 rounded-md bg-transparent"
          />
          <div className="flex justify-between gap-2">
            {estado.configurada ? (
              <button onClick={() => salvar(null)} disabled={salvando} className="text-xs text-red-600 hover:underline disabled:opacity-50">
                Remover chave
              </button>
            ) : <span />}
            <button
              onClick={() => salvar(valor)}
              disabled={salvando || !valor.trim() || !estado.pode_gravar}
              className="px-3 py-1 bg-blue-600 text-white text-sm rounded-md hover:bg-blue-700 disabled:opacity-50"
            >
              {salvando ? 'Salvando...' : 'Salvar'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
