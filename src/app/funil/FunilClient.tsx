'use client'

import { Fragment, useState, useMemo, useEffect, useRef, useCallback } from 'react'
import type { CampoLead, Lead, LeadKanban, FunnelStage, FunnelWithStages, Profile } from '@/types/database'
import {
  camposFiltraveis, opcoesDoFiltro, passaFiltroCampos, totalFiltrosCampos, type FiltroCampos,
} from '@/lib/funil/filtro-campos'
import KanbanBoard from '@/components/kanban/KanbanBoard'
import { KANBAN_SORT_OPTIONS, DEFAULT_KANBAN_SORT, COOKIE_ORDENACAO_FUNIL, type KanbanSortMode } from '@/components/kanban/sort'
import {
  montarResumoConversas, montarTagsDosLeads, unirEtiquetas, SELECT_CONVERSAS_FUNIL, SELECT_TAGS_DOS_LEADS,
  type ConversaFunil, type EtiquetaCard, type ResumoConversas, type TagDoLeadFunil,
} from '@/lib/funil/resumo-conversas'
import LeadModal from '@/components/leads/LeadModal'
import QuickLeadForm from '@/components/leads/QuickLeadForm'
import ArquivadosPanel from '@/components/leads/ArquivadosPanel'
import { createClient } from '@/lib/supabase/client'
import { fetchAll } from '@/lib/supabase/fetch-all'
import NewConversationModal from '@/components/whatsapp/NewConversationModal'
import Link from 'next/link'
import { isPerfilGestor } from '@/lib/auth/access'
import { urlExportacao } from '@/lib/exportacao'
import { agruparPorTipo } from '@/lib/tags'
import { ganhoForaDoQuadro } from '@/lib/negocios'

interface Props {
  initialLeads: LeadKanban[]
  funnels: FunnelWithStages[]
  profiles: Profile[]
  currentUser: Profile
  /** Date.now() da renderização no servidor — ponto de partida do relógio dos cards */
  agoraServidor: number
  /** Etapas cujo alerta conta o cliente sem resposta (destinos das automações de mensagem) */
  etapasAtendimento: string[]
  /** Dados das conversas por lead já calculados no servidor (1ª tela sem "pulo") */
  resumoInicial: ResumoConversas
  /** Tags aplicadas no próprio lead (lead_tags), por lead */
  tagsDosLeadsIniciais: Record<string, EtiquetaCard[]>
  /** Ordenação salva no cookie; null = ainda não salva (lê a preferência antiga do localStorage) */
  ordenacaoInicial: KanbanSortMode | null
  /** Leads arquivados da unidade (contador do botão Arquivados) */
  totalArquivadosInicial: number
  /** Lead do link /funil?lead=<id> (notificações), já conferido no servidor */
  leadDoLink: { lead: LeadKanban; aba: string | null } | null
  /** Campos personalizados ativos da unidade (filtro por campo) */
  camposLead: CampoLead[]
}

function MultiCheckFilter({ label, selected, options, onChange }: {
  label: string
  selected: string[]
  /** grupo: título exibido antes da primeira opção de cada grupo (opções já em ordem de grupo) */
  options: { id: string; label: string; color?: string; grupo?: string }[]
  onChange: (ids: string[]) => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    function onClickOutside(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onClickOutside)
    return () => document.removeEventListener('mousedown', onClickOutside)
  }, [open])

  function toggle(id: string) {
    onChange(selected.includes(id) ? selected.filter(x => x !== id) : [...selected, id])
  }

  const btnLabel = selected.length === 0
    ? label
    : selected.length === 1
      ? options.find(o => o.id === selected[0])?.label ?? label
      : `${label} (${selected.length})`

  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button
        onClick={() => setOpen(v => !v)}
        style={{
          fontSize: 12, fontWeight: selected.length ? 700 : 500,
          background: selected.length ? '#E8F4E6' : '#fff',
          border: `1px solid ${selected.length ? '#3E9849' : '#E5E7EB'}`,
          borderRadius: 999, padding: '5px 12px', color: selected.length ? '#3E9849' : '#71856F',
          cursor: 'pointer', whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', gap: 5,
        }}
      >
        {btnLabel}
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
          <polyline points={open ? '18 15 12 9 6 15' : '6 9 12 15 18 9'} />
        </svg>
      </button>
      {open && (
        <div style={{
          position: 'absolute', top: 'calc(100% + 6px)', left: 0, zIndex: 200,
          background: '#fff', border: '1px solid #E5E7EB',
          borderRadius: 12, boxShadow: '0 8px 24px rgba(0,0,0,0.12)',
          minWidth: 190, maxHeight: 260, overflowY: 'auto', padding: '6px 0',
        }}>
          {options.map((opt, i) => {
            const checked = selected.includes(opt.id)
            const abreGrupo = opt.grupo && opt.grupo !== options[i - 1]?.grupo
            return (
              <Fragment key={opt.id}>
              {abreGrupo && (
                <div style={{ padding: '8px 14px 4px', fontSize: 10, fontWeight: 800, color: '#9AA79C', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                  {opt.grupo}
                </div>
              )}
              <label
                style={{
                  display: 'flex', alignItems: 'center', gap: 8, padding: '7px 14px',
                  cursor: 'pointer', fontSize: 12, color: '#25402C',
                }}
                onMouseEnter={e => { e.currentTarget.style.background = '#F3F4F6' }}
                onMouseLeave={e => { e.currentTarget.style.background = 'transparent' }}
              >
                <div style={{
                  width: 16, height: 16, borderRadius: 4, flexShrink: 0,
                  border: checked ? 'none' : '1.5px solid #CCC8BA',
                  background: checked ? '#3E9849' : 'transparent',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                }}>
                  {checked && (
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="20 6 9 17 4 12" />
                    </svg>
                  )}
                </div>
                {opt.color && <span style={{ width: 8, height: 8, borderRadius: '50%', background: opt.color, flexShrink: 0 }} />}
                <input type="checkbox" checked={checked} onChange={() => toggle(opt.id)} style={{ display: 'none' }} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{opt.label}</span>
              </label>
              </Fragment>
            )
          })}
        </div>
      )}
    </div>
  )
}

interface Filters {
  search: string
  responsavel_ids: string[]
  cidade: string
  stage_ids: string[]
  tag_ids: string[]
  campos: FiltroCampos
}

const FILTROS_VAZIOS: Filters = { search: '', responsavel_ids: [], cidade: '', stage_ids: [], tag_ids: [], campos: {} }

/** Grava a ordenação no cookie (1 ano) e no localStorage. */
function salvarOrdenacao(mode: string) {
  document.cookie = `${COOKIE_ORDENACAO_FUNIL}=${mode}; path=/; max-age=31536000; samesite=lax`
  try { localStorage.setItem(COOKIE_ORDENACAO_FUNIL, mode) } catch { /* ignora */ }
}

export default function FunilClient({ initialLeads, funnels, profiles, currentUser, agoraServidor, etapasAtendimento, resumoInicial, tagsDosLeadsIniciais, ordenacaoInicial, totalArquivadosInicial, leadDoLink, camposLead }: Props) {
  const supabase = createClient()

  // Lead de outro funil: troca o funil exibido (funil inativo fica no atual, a ficha abre igual)
  const funilDoLink = (link: Props['leadDoLink']) =>
    funnels.some(f => f.id === link?.lead.funnel_id) ? link!.lead.funnel_id : null

  const [leads, setLeads]                 = useState<LeadKanban[]>(initialLeads)
  const [selectedFunnelId, setSelectedFunnelId] = useState<string>(funilDoLink(leadDoLink) ?? funnels[0]?.id ?? '')
  const [modalLead, setModalLead]         = useState<LeadKanban | null | undefined>(leadDoLink?.lead)
  const [abaDoLink, setAbaDoLink]         = useState<string | null>(leadDoLink?.aba ?? null)

  // Notificação clicada com o funil já aberto: o servidor manda outro leadDoLink
  // para o mesmo componente (ajuste de estado na renderização, sem efeito)
  const [linkVisto, setLinkVisto] = useState(leadDoLink)
  if (leadDoLink !== linkVisto) {
    setLinkVisto(leadDoLink)
    if (leadDoLink) {
      const f = funilDoLink(leadDoLink)
      if (f) setSelectedFunnelId(f)
      setAbaDoLink(leadDoLink.aba)
      setModalLead(leadDoLink.lead)
    }
  }

  // Tira ?lead= da barra: recarregar a página não reabre a ficha
  useEffect(() => {
    if (leadDoLink && window.location.search) window.history.replaceState(null, '', window.location.pathname)
  }, [leadDoLink])

  const [quickFormStage, setQuickFormStage] = useState<FunnelStage | null>(null)
  const [showArquivados, setShowArquivados] = useState(false)
  const [totalArquivados, setTotalArquivados] = useState(totalArquivadosInicial)
  const [newConvOpen, setNewConvOpen]     = useState(false)
  const [filters, setFilters]             = useState<Filters>(FILTROS_VAZIOS)
  const [showFilters, setShowFilters]     = useState(false)
  const [unitTags, setUnitTags]           = useState<EtiquetaCard[]>([])
  const [unreadByLead, setUnreadByLead]         = useState<Record<string, number>>(resumoInicial.unreadByLead)
  const [lastMsgByLead, setLastMsgByLead]       = useState<Record<string, string>>(resumoInicial.lastMsgByLead)
  const [lastDirByLead, setLastDirByLead]       = useState<Record<string, 'inbound' | 'outbound'>>(resumoInicial.lastDirByLead)
  const [sortMode, setSortMode]                 = useState<KanbanSortMode>(ordenacaoInicial ?? DEFAULT_KANBAN_SORT)
  const [convIdByLead, setConvIdByLead]         = useState<Record<string, string>>(resumoInicial.convIdByLead)
  const [tagsConversasByLead, setTagsConversasByLead] = useState<Record<string, EtiquetaCard[]>>(resumoInicial.tagsByLead)
  const [tagsDosLeads, setTagsDosLeads]         = useState<Record<string, EtiquetaCard[]>>(tagsDosLeadsIniciais)
  const tagsByLead = useMemo(() => unirEtiquetas(tagsDosLeads, tagsConversasByLead), [tagsDosLeads, tagsConversasByLead])
  const [contactNamesByLead, setContactNamesByLead] = useState<Record<string, string>>({})
  const [msgMatchLeadIds, setMsgMatchLeadIds] = useState<Set<string> | null>(null)
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Ordenação escolhida fica salva por usuário neste navegador, num cookie lido pelo
  // servidor (a 1ª tela já vem ordenada). Quem salvou antes no localStorage migra uma vez.
  useEffect(() => {
    if (ordenacaoInicial) return
    try {
      const saved = localStorage.getItem(COOKIE_ORDENACAO_FUNIL)
      if (saved && KANBAN_SORT_OPTIONS.some(o => o.value === saved)) {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setSortMode(saved as KanbanSortMode)
        salvarOrdenacao(saved)
      }
    } catch { /* storage indisponível — mantém o padrão */ }
  }, [ordenacaoInicial])

  function changeSortMode(mode: KanbanSortMode) {
    setSortMode(mode)
    salvarOrdenacao(mode)
  }

  const searchMessages = useCallback(async (q: string) => {
    if (!q || q.length < 3) { setMsgMatchLeadIds(null); return }
    const { data } = await supabase
      .from('wa_messages')
      .select('conversation_id, conversation:wa_conversations!inner(lead_id)')
      .ilike('content', `%${q}%`)
      .not('conversation.lead_id', 'is', null)
      .limit(200)
    if (!data) { setMsgMatchLeadIds(new Set()); return }
    const ids = new Set<string>()
    for (const row of data) {
      const conv = row.conversation as unknown as { lead_id: string | null }
      if (conv?.lead_id) ids.add(conv.lead_id)
    }
    setMsgMatchLeadIds(ids)
  }, [supabase])

  useEffect(() => {
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current)
    searchTimerRef.current = setTimeout(() => searchMessages(filters.search), 400)
    return () => { if (searchTimerRef.current) clearTimeout(searchTimerRef.current) }
  }, [filters.search, searchMessages])

  // Carrega conversas (unread + last_message_at + id + tags) e assina atualizações em tempo real
  useEffect(() => {
    // Paginado: com mais de 1000 conversas o Supabase cortava a lista e os leads
    // de fora ficavam sem última mensagem (iam para o fim em "Atividade recente")
    void fetchAll((from, to) => supabase.from('wa_conversations')
      .select(SELECT_CONVERSAS_FUNIL)
      .eq('unit_id', currentUser.unit_id)
      .not('lead_id', 'is', null)
      .order('id')
      .range(from, to))
      .then(({ data }) => {
        if (!data.length) return
        const r = montarResumoConversas(data as ConversaFunil[])
        setUnreadByLead(r.unreadByLead)
        setLastMsgByLead(r.lastMsgByLead)
        setLastDirByLead(r.lastDirByLead)
        setConvIdByLead(r.convIdByLead)
        setTagsConversasByLead(r.tagsByLead)
      })

    function handleConvChange(payload: { new: Record<string, unknown> }) {
      const conv = payload.new as { id: string; lead_id: string | null; unread_count: number; last_message_at: string | null; last_message_direction: 'inbound' | 'outbound' | null }
      if (!conv.lead_id) return
      setConvIdByLead(prev => ({ ...prev, [conv.lead_id!]: conv.id }))
      setUnreadByLead(prev => {
        const next = { ...prev }
        if (conv.unread_count > 0) next[conv.lead_id!] = conv.unread_count
        else delete next[conv.lead_id!]
        return next
      })
      if (conv.last_message_at) {
        setLastMsgByLead(prev => ({ ...prev, [conv.lead_id!]: conv.last_message_at! }))
      }
      if (conv.last_message_direction) {
        setLastDirByLead(prev => ({ ...prev, [conv.lead_id!]: conv.last_message_direction! }))
      }
    }

    // Só a unidade ativa — sem filtro, admins globais recebiam mudanças de todas as unidades
    const unitFilter = `unit_id=eq.${currentUser.unit_id}`
    const ch = supabase.channel('funil_wa_unread')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'wa_conversations', filter: unitFilter }, handleConvChange)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'wa_conversations', filter: unitFilter }, handleConvChange)
      .subscribe()

    // Agrupa mudanças próximas (ex.: automação + atribuição na mesma mensagem) numa só recarga
    let reloadTimer: ReturnType<typeof setTimeout> | null = null
    const scheduleReload = () => {
      if (reloadTimer) clearTimeout(reloadTimer)
      reloadTimer = setTimeout(() => { void reloadLeads() }, 400)
    }
    const chLeads = supabase.channel('funil_leads_sync')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'leads', filter: unitFilter }, scheduleReload)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'leads', filter: unitFilter }, scheduleReload)
      // DELETE não aceita filtro por coluna no Realtime
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'leads' }, scheduleReload)
      .subscribe()

    // O Realtime só entrega eventos de linhas que o usuário ainda enxerga: um lead
    // transferido para outra unidade não gera evento aqui. Recarrega ao voltar para a
    // aba e periodicamente enquanto visível (também cobre quedas de conexão).
    const onVisible = () => { if (document.visibilityState === 'visible') scheduleReload() }
    document.addEventListener('visibilitychange', onVisible)
    const periodic = setInterval(onVisible, 120_000)

    return () => {
      if (reloadTimer) clearTimeout(reloadTimer)
      document.removeEventListener('visibilitychange', onVisible)
      clearInterval(periodic)
      void supabase.removeChannel(ch); void supabase.removeChannel(chLeads)
    }
  }, [supabase])

  // Sem o filtro de unidade, o admin global via as tags de todas
  useEffect(() => {
    void supabase.from('wa_tags').select('id,name,color,tipo').eq('unit_id', currentUser.unit_id).order('name')
      .then(({ data }) => { if (data) setUnitTags(data as EtiquetaCard[]) })
  }, [supabase, currentUser.unit_id])

  // Carrega nomes dos contatos vinculados (dependentes/pacientes) para busca
  useEffect(() => {
    void supabase.from('lead_contacts').select('lead_id, nome').then(({ data }) => {
      if (!data) return
      const map: Record<string, string> = {}
      for (const c of data) {
        map[c.lead_id] = map[c.lead_id] ? `${map[c.lead_id]} ${c.nome}` : c.nome
      }
      setContactNamesByLead(map)
    })
  }, [supabase])

  const selectedFunnel = funnels.find(f => f.id === selectedFunnelId) ?? funnels[0]
  const camposDoFiltro = useMemo(() => camposFiltraveis(camposLead, selectedFunnelId), [camposLead, selectedFunnelId])

  const filteredLeads = useMemo(() => {
    return leads.filter(l => {
      if (l.funnel_id !== selectedFunnelId) return false
      if (ganhoForaDoQuadro(l, agoraServidor)) return false
      if (filters.search) {
        const q = filters.search.toLowerCase()
        const fullName = `${l.nome} ${l.sobrenome ?? ''}`.toLowerCase()
        const contacts = (contactNamesByLead[l.id] ?? '').toLowerCase()
        const phoneDigits = l.telefone?.replace(/\D/g, '') ?? ''
        const qDigits = q.replace(/\D/g, '')
        const phoneMatch = phoneDigits && qDigits.length >= 3 && phoneDigits.includes(qDigits)
        const localMatch = fullName.includes(q) || l.profissao?.toLowerCase().includes(q) || l.cidade?.toLowerCase().includes(q) || contacts.includes(q) || phoneMatch
        const msgMatch = msgMatchLeadIds?.has(l.id) ?? false
        if (!localMatch && !msgMatch) return false
      }
      if (filters.responsavel_ids.length && !filters.responsavel_ids.includes(l.responsavel_id ?? '')) return false
      if (filters.cidade && !l.cidade?.toLowerCase().includes(filters.cidade.toLowerCase())) return false
      if (filters.stage_ids.length && !filters.stage_ids.includes(l.stage_id)) return false
      if (filters.tag_ids.length) {
        const lt = tagsByLead[l.id]
        if (!lt || !filters.tag_ids.some(tid => lt.some(t => t.id === tid))) return false
      }
      if (!passaFiltroCampos(l.campos, filters.campos, camposDoFiltro)) return false
      return true
    })
  }, [leads, selectedFunnelId, filters, contactNamesByLead, tagsByLead, msgMatchLeadIds, camposDoFiltro, agoraServidor])

  const activeFiltersCount = (filters.search ? 1 : 0) + (filters.cidade ? 1 : 0) + filters.responsavel_ids.length + filters.stage_ids.length + filters.tag_ids.length
    + totalFiltrosCampos(filters.campos, camposDoFiltro)

  // Os perdidos da coluna de perda (migração 131) não estão em acompanhamento
  const totalLeads    = leads.filter(l => l.funnel_id === selectedFunnelId && l.status !== 'perdido').length

  // Tags do lead mudam na ficha; sem Realtime em lead_tags, recarrega junto com os leads
  async function carregarTagsDosLeads() {
    const { data, error } = await fetchAll((from, to) => supabase
      .from('lead_tags')
      .select(SELECT_TAGS_DOS_LEADS)
      .eq('unit_id', currentUser.unit_id)
      .order('lead_id')
      .order('tag_id')
      .range(from, to))
    if (!error) setTagsDosLeads(montarTagsDosLeads(data as TagDoLeadFunil[]))
  }

  async function contarArquivados() {
    const { count, error } = await supabase.from('leads').select('id', { count: 'exact', head: true })
      .eq('unit_id', currentUser.unit_id).eq('arquivado', true)
    if (!error && count !== null) setTotalArquivados(count)
  }

  async function reloadLeads() {
    void carregarTagsDosLeads()
    void contarArquivados()
    const { data, error } = await fetchAll((from, to) => supabase
      .from('leads_kanban')
      .select('*')
      .eq('unit_id', currentUser.unit_id)
      .order('stage_ordem')
      .order('ordem')
      .order('created_at')
      .order('id')
      .range(from, to))
    // Em erro, mantém o quadro atual em vez de substituir por uma lista parcial
    if (!error) {
      const fresh = data as LeadKanban[]
      setLeads(fresh)
      // Atualiza o modal com os dados frescos sem fechar
      setModalLead(prev => prev ? (fresh.find(l => l.id === prev.id) ?? prev) : prev)
    }
  }

  function handleLeadClick(lead: LeadKanban) {
    setModalLead(lead)
  }

  function handleAddLead(stage: FunnelStage) {
    setQuickFormStage(stage)
  }

  async function handleStartConversation(phone: string, unitId: string, templateName: string, language: string, components: object[], registerOptin: boolean, bodyText = '', contactName?: string) {
    const res = await fetch('/api/whatsapp/start-conversation', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone, unit_id: unitId, template_name: templateName, language, components, register_optin: registerOptin, body_text: bodyText, contact_name: contactName }),
    })
    const data = await res.json() as { conversation_id?: string; error?: string }
    if (!res.ok || !data.conversation_id) throw new Error(data.error ?? 'Erro ao iniciar conversa')
    setNewConvOpen(false)
    await reloadLeads()
  }

  async function handleQuickCreated(lead: Lead, openFull: boolean) {
    await reloadLeads()
    setQuickFormStage(null)
    if (openFull) {
      const { data } = await supabase
        .from('leads_kanban')
        .select('*')
        .eq('id', lead.id)
        .single()
      if (data) setModalLead(data as LeadKanban)
    }
  }

  if (!selectedFunnel) {
    return (
      <div className="flex items-center justify-center flex-1 text-gray-500 text-sm">
        Nenhum funil ativo. Configure funis no painel do Supabase.
      </div>
    )
  }

  return (
    <div className="flex flex-col flex-1 overflow-hidden">
      {/* Top bar */}
      <header style={{ background: '#fff', padding: '16px 28px', borderBottom: '1px solid #E5E7EB' }} className="flex items-center justify-between shrink-0">
        <div className="flex items-center gap-3">
          {funnels.length > 1 ? (
            <div className="flex items-center gap-1" style={{ background: '#F3F4F6', borderRadius: 999, padding: 3 }}>
              {funnels.map(f => (
                <button
                  key={f.id}
                  onClick={() => setSelectedFunnelId(f.id)}
                  style={{
                    fontSize: 12, padding: '4px 12px', borderRadius: 999, border: 'none', cursor: 'pointer', fontWeight: 700,
                    background: f.id === selectedFunnelId ? '#fff' : 'transparent',
                    color: f.id === selectedFunnelId ? '#25402C' : '#9AA79C',
                    boxShadow: f.id === selectedFunnelId ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
                  }}
                >
                  {f.nome}
                </button>
              ))}
            </div>
          ) : (
            <span style={{ fontSize: 20, fontWeight: 900, color: '#25402C' }}>Funil da clínica</span>
          )}
          <span className="hidden sm:block" style={{ fontSize: 12, fontWeight: 700, color: '#9AA79C' }}>{totalLeads} famílias em acompanhamento</span>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative">
            <svg className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5" style={{ color: '#9AA79C' }} fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
            </svg>
            <input
              type="text"
              placeholder="Buscar..."
              value={filters.search}
              onChange={e => setFilters(f => ({ ...f, search: e.target.value }))}
              style={{ paddingLeft: 32, paddingRight: 12, paddingBlock: 6, fontSize: 13, background: '#F9FAFB', border: '1px solid #E5E7EB', borderRadius: 999, color: '#25402C', outline: 'none', width: 160 }}
            />
          </div>

          <label className="flex items-center gap-1.5" title="Ordem dos cards em cada etapa"
            style={{ fontSize: 13, padding: '0 6px 0 12px', borderRadius: 999, border: sortMode !== DEFAULT_KANBAN_SORT ? '1px solid #3E9849' : '1px solid #E5E7EB', background: sortMode !== DEFAULT_KANBAN_SORT ? '#E8F4E6' : '#F9FAFB', color: sortMode !== DEFAULT_KANBAN_SORT ? '#3E9849' : '#71856F', fontWeight: 700 }}>
            <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 7h12M3 12h8m-8 5h4m10-9v12m0 0l-3-3m3 3l3-3" />
            </svg>
            <span className="hidden lg:inline">Ordenar:</span>
            <select
              value={sortMode}
              onChange={e => changeSortMode(e.target.value as KanbanSortMode)}
              aria-label="Ordenar cards por"
              style={{ fontSize: 13, fontWeight: 700, background: 'transparent', border: 'none', outline: 'none', color: 'inherit', paddingBlock: 6, cursor: 'pointer', maxWidth: 190 }}
            >
              {KANBAN_SORT_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>

          <button
            onClick={() => setShowFilters(v => !v)}
            className="flex items-center gap-1.5"
            style={{ fontSize: 13, padding: '6px 14px', borderRadius: 999, border: activeFiltersCount > 0 ? '1px solid #3E9849' : '1px solid #E5E7EB', background: activeFiltersCount > 0 ? '#E8F4E6' : '#F9FAFB', color: activeFiltersCount > 0 ? '#3E9849' : '#71856F', cursor: 'pointer', fontWeight: 700 }}
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 4h18M7 12h10M11 20h2" />
            </svg>
            Filtros
            {activeFiltersCount > 0 && (
              <span style={{ background: '#3E9849', color: '#fff', fontSize: 10, fontWeight: 800, width: 16, height: 16, borderRadius: 99, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                {activeFiltersCount}
              </span>
            )}
          </button>

          <button
            onClick={() => setShowArquivados(true)}
            className="flex items-center gap-1.5"
            style={{ fontSize: 13, padding: '6px 14px', borderRadius: 999, border: '1px solid #E5E7EB', background: '#F9FAFB', color: '#71856F', cursor: 'pointer', fontWeight: 700 }}
            title="Ver contatos arquivados (fora do funil)"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 8h14M5 8a2 2 0 110-4h14a2 2 0 110 4M5 8v10a2 2 0 002 2h10a2 2 0 002-2V8m-9 4h4" />
            </svg>
            <span className="hidden sm:inline">Arquivados</span>
            {totalArquivados > 0 && (
              <span style={{ background: '#E5E7EB', color: '#71856F', fontSize: 10, fontWeight: 800, minWidth: 16, height: 16, padding: '0 4px', borderRadius: 99, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                {totalArquivados}
              </span>
            )}
          </button>

          {isPerfilGestor(currentUser.perfil) && (
            <>
              <a
                href={urlExportacao({
                  funnel_id: selectedFunnelId, stage_ids: filters.stage_ids, responsavel_ids: filters.responsavel_ids,
                  tag_ids: filters.tag_ids, cidade: filters.cidade, status: 'nao_perdido',
                })}
                download
                className="flex items-center gap-1.5"
                style={{ fontSize: 13, padding: '6px 14px', borderRadius: 999, border: '1px solid #E5E7EB', background: '#F9FAFB', color: '#71856F', fontWeight: 700 }}
                title="Baixar em CSV os contatos deste funil com os filtros aplicados (a busca por texto e os filtros por campo personalizado não entram)"
              >
                <span className="hidden sm:inline">Exportar</span>
                <span className="sm:hidden">CSV</span>
              </a>
              <Link
                href="/clientes/importar"
                className="hidden sm:flex items-center gap-1.5"
                style={{ fontSize: 13, padding: '6px 14px', borderRadius: 999, border: '1px solid #E5E7EB', background: '#F9FAFB', color: '#71856F', fontWeight: 700 }}
                title="Importar contatos de uma planilha CSV"
              >
                Importar
              </Link>
            </>
          )}

          <button
            onClick={() => setNewConvOpen(true)}
            className="flex items-center gap-1.5 text-white"
            style={{ fontSize: 13, padding: '6px 16px', borderRadius: 999, border: 'none', background: '#3E9849', cursor: 'pointer', fontWeight: 900, boxShadow: '0 5px 14px -6px rgba(62,152,73,0.55)' }}
            title="Iniciar conversa via WhatsApp"
          >
            <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor">
              <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347z"/>
              <path d="M12 2C6.477 2 2 6.477 2 12c0 1.89.525 3.66 1.438 5.168L2 22l4.832-1.438A9.955 9.955 0 0012 22c5.523 0 10-4.477 10-10S17.523 2 12 2zm0 18a7.96 7.96 0 01-4.106-1.138l-.294-.176-2.866.852.852-2.866-.176-.294A7.96 7.96 0 014 12c0-4.411 3.589-8 8-8s8 3.589 8 8-3.589 8-8 8z"/>
            </svg>
            Iniciar conversa
          </button>

          <button
            onClick={() => handleAddLead(selectedFunnel.stages[0])}
            className="flex items-center gap-1.5 text-white"
            style={{ fontSize: 13, padding: '6px 16px', borderRadius: 999, border: 'none', background: '#3E9849', cursor: 'pointer', fontWeight: 900, boxShadow: '0 5px 14px -6px rgba(62,152,73,0.55)' }}
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
            </svg>
            Novo contato
          </button>
        </div>
      </header>

      {/* Barra de filtros */}
      {showFilters && (
        <div style={{ background: '#F9FAFB', padding: '8px 28px', borderTop: '1px solid #E5E7EB' }} className="flex items-center gap-3 shrink-0 flex-wrap">
          <MultiCheckFilter
            label="Responsável"
            selected={filters.responsavel_ids}
            options={profiles.map(p => ({ id: p.id, label: p.full_name }))}
            onChange={ids => setFilters(f => ({ ...f, responsavel_ids: ids }))}
          />

          <input
            type="text"
            placeholder="Cidade..."
            value={filters.cidade}
            onChange={e => setFilters(f => ({ ...f, cidade: e.target.value }))}
            style={{ fontSize: 12, background: '#fff', border: '1px solid #E5E7EB', borderRadius: 999, padding: '5px 12px', color: '#25402C', outline: 'none', width: 120 }}
          />

          <MultiCheckFilter
            label="Etapa"
            selected={filters.stage_ids}
            options={selectedFunnel.stages.map(s => ({ id: s.id, label: s.nome, color: s.cor }))}
            onChange={ids => setFilters(f => ({ ...f, stage_ids: ids }))}
          />

          {camposDoFiltro.map(c => (
            <MultiCheckFilter
              key={c.id}
              label={c.rotulo}
              selected={filters.campos[c.chave] ?? []}
              options={opcoesDoFiltro(c)}
              onChange={ids => setFilters(f => ({ ...f, campos: { ...f.campos, [c.chave]: ids } }))}
            />
          ))}

          {unitTags.length > 0 && (
            <MultiCheckFilter
              label="Tag"
              selected={filters.tag_ids}
              options={agruparPorTipo(unitTags).flatMap(g => g.tags.map(t => ({ id: t.id, label: t.name, color: t.color, grupo: g.rotulo })))}
              onChange={ids => setFilters(f => ({ ...f, tag_ids: ids }))}
            />
          )}

          {activeFiltersCount > 0 && (
            <button
              onClick={() => setFilters(FILTROS_VAZIOS)}
              style={{ fontSize: 11, color: '#C87F1B', background: 'none', border: 'none', cursor: 'pointer', fontWeight: 700 }}
            >
              Limpar filtros
            </button>
          )}
        </div>
      )}

      {/* Kanban */}
      <main className="flex-1 overflow-auto" style={{ background: '#F5F5F5', padding: 16 }}>
        <KanbanBoard
          agoraServidor={agoraServidor}
          etapasAtendimento={etapasAtendimento}
          initialLeads={filteredLeads}
          stages={selectedFunnel.stages}
          onLeadClick={handleLeadClick}
          onAddLead={handleAddLead}
          unreadByLead={unreadByLead}
          lastMsgByLead={lastMsgByLead}
          lastDirByLead={lastDirByLead}
          sortMode={sortMode}
          tagsByLead={tagsByLead}
          onArquivado={() => void reloadLeads()}
          onMarkUnread={leadId => {
            const convId = convIdByLead[leadId]
            if (!convId) return
            void fetch('/api/whatsapp/mark-read', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conversation_id: convId, unread: true }) })
            setUnreadByLead(prev => ({ ...prev, [leadId]: 1 }))
          }}
        />
      </main>

      {showArquivados && (
        <ArquivadosPanel
          funnels={funnels}
          selectedFunnelId={selectedFunnelId}
          unitId={currentUser.unit_id}
          podeDesarquivar={currentUser.perfil !== 'atendente'}
          onOpenLead={lead => { setShowArquivados(false); setModalLead(lead) }}
          onChanged={() => void reloadLeads()}
          onClose={() => setShowArquivados(false)}
        />
      )}

      {/* Nova conversa modal */}
      {newConvOpen && (
        <NewConversationModal
          unitId={currentUser.unit_id ?? ''}
          onStart={handleStartConversation}
          onClose={() => setNewConvOpen(false)}
        />
      )}

      {/* Quick lead form */}
      {quickFormStage && (
        <QuickLeadForm
          defaultStage={quickFormStage}
          funnels={funnels}
          profiles={profiles}
          currentUser={currentUser}
          onClose={() => setQuickFormStage(null)}
          onCreated={handleQuickCreated}
        />
      )}

      {/* Lead modal (existing leads) */}
      {modalLead !== undefined && (
        <LeadModal
          key={modalLead?.id ?? 'novo'}
          lead={modalLead}
          abaInicial={abaDoLink ?? undefined}
          defaultStageId={selectedFunnel.stages[0]?.id}
          funnel={selectedFunnel}
          allFunnels={funnels}
          profiles={profiles}
          currentUser={currentUser}
          onClose={() => { setModalLead(undefined); setAbaDoLink(null); void carregarTagsDosLeads() }}
          onSaved={reloadLeads}
        />
      )}
    </div>
  )
}
