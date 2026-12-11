'use client'

import { useState, useEffect, useRef, useMemo } from 'react'
import { useRouter } from 'next/navigation'
import { format, isToday, isYesterday } from 'date-fns'
import { ptBR } from 'date-fns/locale'
import DateTimePicker from '@/components/ui/DateTimePicker'
import MediaContent from '@/components/whatsapp/MediaContent'
import ChatInputComponent from '@/components/whatsapp/ChatInput'
import type { WaTemplate, WaQuickReply, InputMode, ConvTag, TagCatalogo } from '@/components/whatsapp/wa-types'
import type { WaMessage as SharedWaMessage } from '@/components/whatsapp/wa-types'
import TagsBar from '@/components/whatsapp/TagsBar'
import type {
  LeadKanban, FunnelWithStages,
  LeadContact, LeadNote, LeadTask, LeadResponsibleHistory, Profile, ContactRole,
  QuoteStatus, LeadStageHistory, StatusLead, MotivoArquivamento, LeadEvento,
} from '@/types/database'
import {
  CONTACT_ROLE_LABELS, ORIGEM_OPTIONS, STATUS_LEAD_LABELS, MOTIVOS_ARQUIVAMENTO,
  QUOTE_STATUS_LABELS, QUOTE_STATUS_COLORS, displayName,
} from '@/types/database'
import { createClient } from '@/lib/supabase/client'
import { updateLead, marcarGanho, marcarPerdido, reabrir, arquivar, desarquivar } from '@/lib/leads'
import { motivoArquivamento, rotuloMotivoPerda } from '@/lib/status-lead'
import { primeiraLetra } from '@/lib/texto'
import { inputBRParaISO, paraHorarioBR } from '@/lib/datas-br'
import NovoOrcamentoRapido from '@/components/orcamento/NovoOrcamentoRapido'
import { useRolagemNoFim } from '@/components/whatsapp/useRolagemNoFim'
import EnviarOrcamentoDialog from '@/components/orcamento/EnviarOrcamentoDialog'
import { avisoTelefone, normalizarTelefone, telefoneParaGravar, variantesTelefone } from '@/lib/telefone'
import { isViolacaoUnica } from '@/lib/supabase/erros'
import { isPerfilGestor } from '@/lib/auth/access'
import LeadAnexos, { useLeadAnexos } from '@/components/leads/LeadAnexos'
import CamposLead, { useCamposLead } from '@/components/leads/CamposLead'
import PreencherObrigatorios, { type Preenchido } from '@/components/leads/PreencherObrigatorios'
import MotivoPerdaModal from '@/components/leads/MotivoPerdaModal'
import { camposDoFunil } from '@/lib/campos'
import { tagsDoTipo } from '@/lib/tags'
import { faltandoDoErro, type ValoresFixos } from '@/lib/obrigatorios'
import { comPessoaDoContato, dependentesDoContato, separarPessoaENegocio } from '@/lib/contatos'
import { gravarPessoa } from '@/lib/contatos-gravacao'
import { arquivadoForaDoFunil } from '@/lib/negocios'
import type { Contato } from '@/types/database'
import Link from 'next/link'
import { linkDoOrcamento } from '@/lib/orcamento/link'

interface Props {
  lead: LeadKanban | null
  defaultStageId: string
  funnel: FunnelWithStages
  allFunnels: FunnelWithStages[]
  profiles: Profile[]
  currentUser: Profile
  onClose: () => void
  onSaved: () => void
  onLeadPatched?: (patch: Partial<LeadKanban>) => void
  /** Aba aberta ao montar (ex.: link de notificação de menção abre Anotações) */
  abaInicial?: string
}

type Tab = 'Histórico' | 'Anotações' | 'Tarefas' | 'Atendimento' | 'Orçamentos' | 'Anexos' | 'Informações'
// Informações só no celular: no desktop os campos ficam no painel esquerdo
const TABS: Tab[] = ['Atendimento', 'Informações', 'Histórico', 'Anotações', 'Tarefas', 'Orçamentos', 'Anexos']
const DISABLED_TABS = new Set<Tab>([])

interface WaConversation {
  id:           string
  wa_phone:     string
  status:       string
  unread_count: number
  assigned_to:  string | null
}

type WaMessage = SharedWaMessage

interface LeadQuote {
  id:              string
  numero:          number | null
  status:          QuoteStatus
  total_calculado: number | null
  criado_em:       string
  token_publico:   string
  codigo:          string | null
  paciente_nome:   string | null
}

interface LeadStageHistoryWithDetails extends LeadStageHistory {
  de_stage:   { nome: string; cor: string } | null
  para_stage: { nome: string; cor: string } | null
  movido_por_profile: { full_name: string } | null
}

type TimelineItem =
  | { kind: 'note';  id: string; ts: string; note: LeadNote }
  | { kind: 'task';  id: string; ts: string; task: LeadTask }
  | { kind: 'resp';  id: string; ts: string; history: LeadResponsibleHistory }
  | { kind: 'stage'; id: string; ts: string; stageHistory: LeadStageHistoryWithDetails }
  | { kind: 'evento'; id: string; ts: string; evento: LeadEvento }

const COLUNAS_DO_FORM = ['email', 'telefone', 'sobrenome', 'profissao', 'cidade', 'estado', 'origem', 'responsavel_id'] as const

function formComFixos<F extends Record<(typeof COLUNAS_DO_FORM)[number], string>>(form: F, fixos: ValoresFixos): F {
  const novo = { ...form }
  for (const k of COLUNAS_DO_FORM) {
    const v = fixos[k]
    if (v !== undefined) novo[k] = (v ?? '') as F[typeof k]
  }
  return novo
}

// Wrapper — never violates hook rules
export default function LeadModal(props: Props) {
  if (!props.lead) return null
  return <LeadDrawer {...props} lead={props.lead} />
}

function LeadDrawer({
  lead, funnel, allFunnels, profiles, currentUser, onClose, onSaved, onLeadPatched, abaInicial,
}: Props & { lead: LeadKanban }) {
  const [statusAtual, setStatusAtual] = useState<StatusLead>(lead.status)
  const isPerdido  = statusAtual === 'perdido'
  const supabase   = createClient()
  const router     = useRouter()

  // ── Animation ──────────────────────────────────────────────────────────────
  const [visible, setVisible] = useState(false)
  useEffect(() => { requestAnimationFrame(() => setVisible(true)) }, [])

  function handleClose() {
    setVisible(false)
    setTimeout(onClose, 280)
  }

  // ── Edit mode ──────────────────────────────────────────────────────────────
  const [editing, setEditing] = useState(false)
  const [saving,  setSaving]  = useState(false)
  // O contato chega depois de abrir: não sobrescreve o formulário que já está em edição
  const editingRef = useRef(false)
  useEffect(() => { editingRef.current = editing }, [editing])

  const [contato, setContato] = useState<Contato | null>(null)
  const pessoa = useMemo(() => comPessoaDoContato(lead, contato), [lead, contato])

  const [form, setForm] = useState({
    nome:           lead.nome           ?? '',
    sobrenome:      lead.sobrenome      ?? '',
    profissao:      lead.profissao      ?? '',
    cidade:         lead.cidade         ?? '',
    estado:         lead.estado         ?? '',
    pais:           lead.pais           ?? 'Brasil',
    instagram:      lead.instagram      ?? '',
    site:           lead.site           ?? '',
    email:          lead.email          ?? '',
    telefone:       lead.telefone       ?? '',
    origem:         lead.origem         ?? '',
    funnel_id:      lead.funnel_id,
    stage_id:       lead.stage_id,
    responsavel_id: lead.responsavel_id ?? currentUser.id,
  })

  const [negotiation, setNegotiation] = useState({
    valor_proposta:  lead.valor_proposta?.toString()  ?? '',
    modelo:          lead.modelo                      ?? '',
    valor_negociado: lead.valor_negociado?.toString() ?? '',
  })

  const phoneWarning = useMemo(() => avisoTelefone(form.telefone), [form.telefone])

  const activeFunnel = allFunnels.find(f => f.id === form.funnel_id) ?? funnel
  const activeStages = activeFunnel.stages

  function handleFunnelChange(funnelId: string) {
    const f = allFunnels.find(x => x.id === funnelId)
    setForm(prev => ({ ...prev, funnel_id: funnelId, stage_id: f?.stages[0]?.id ?? prev.stage_id }))
  }

  // ── Consentimento WhatsApp ─────────────────────────────────────────────────
  const [waOptinAt,  setWaOptinAt]  = useState<string | null>(lead.wa_optin_at  ?? null)
  const [waOptoutAt, setWaOptoutAt] = useState<string | null>(lead.wa_optout_at ?? null)

  async function handleRegisterOptin() {
    const { createClient } = await import('@/lib/supabase/client')
    const supabase = createClient()
    const now = new Date().toISOString()
    // Consentimento é da pessoa: grava no contato (149), que leva aos negócios dela
    const { error } = contato
      ? await supabase.from('contatos').update({ wa_optin_at: now }).eq('id', contato.id)
      : await supabase.from('leads').update({ wa_optin_at: now }).eq('id', lead.id)
    if (!error) {
      setWaOptinAt(now)
      onLeadPatched?.({ wa_optin_at: now })
    }
  }

  // ── Tab ────────────────────────────────────────────────────────────────────
  const [tab, setTab] = useState<Tab>(TABS.find(t => t === abaInicial) ?? 'Atendimento')
  const anexos = useLeadAnexos(lead.id)
  const camposLead = useCamposLead({ leadId: lead.id }, lead.unit_id)
  const temCampos = camposDoFunil(camposLead.definicoes, lead.funnel_id).length > 0

  // ── WhatsApp chat ──────────────────────────────────────────────────────────
  const [waConversation, setWaConversation] = useState<WaConversation | null>(null)
  const [waMessages,     setWaMessages]     = useState<WaMessage[]>([])
  const [waInternalNotes, setWaInternalNotes] = useState<{ id: string; content: string; author_id: string; created_at: string }[]>([])
  const [waLoaded,       setWaLoaded]       = useState(false)
  const [waInput,        setWaInput]        = useState('')
  const [waSending,      setWaSending]      = useState(false)
  const [waInputMode,    setWaInputMode]    = useState<InputMode>('text')
  const [waReplyTo,      setWaReplyTo]      = useState<WaMessage | null>(null)
  const isAtendente = currentUser.perfil === 'atendente'
  const [waSignature,    setWaSignature]    = useState(() =>
    isAtendente || (typeof window !== 'undefined' && localStorage.getItem('wa_signature') === '1')
  )
  const [waHoveredMsgId, setWaHoveredMsgId] = useState<string | null>(null)
  const [waShowAgentPicker, setWaShowAgentPicker] = useState(false)
  const [waTemplates,    setWaTemplates]    = useState<WaTemplate[]>([])
  const [waQuickReplies, setWaQuickReplies] = useState<WaQuickReply[]>([])
  const [waFolders,      setWaFolders]      = useState<import('@/components/whatsapp/wa-types').WaTemplateFolder[]>([])
  const [waConvTags,     setWaConvTags]     = useState<ConvTag[]>([])
  const [waUnitTags,     setWaUnitTags]     = useState<TagCatalogo[]>([])
  const [leadTags,       setLeadTags]       = useState<ConvTag[]>([])
  const tagsDeCliente  = useMemo(() => tagsDoTipo(waUnitTags, 'lead'), [waUnitTags])
  const tagsDeConversa = useMemo(() => tagsDoTipo(waUnitTags, 'conversa'), [waUnitTags])

  // Carrega conversa quando abre a aba Atendimento
  useEffect(() => {
    if (tab !== 'Atendimento' || !pessoa.telefone || waLoaded) return
    setWaLoaded(false)

    const telNorm = normalizarTelefone(pessoa.telefone)

    // Busca por lead_id (link direto) com fallback por telefone
    const findConversation = async () => {
      const { data: byLead } = await supabase
        .from('wa_conversations')
        .select('id, wa_phone, status, unread_count, assigned_to')
        .eq('lead_id', lead.id)
        .eq('unit_id', currentUser.unit_id)
        .maybeSingle()
      if (byLead || !telNorm) return byLead

      const { data: byPhone } = await supabase
        .from('wa_conversations')
        .select('id, wa_phone, status, unread_count, assigned_to')
        .in('wa_phone', variantesTelefone(telNorm))
        .eq('unit_id', currentUser.unit_id)
        .order('last_message_at', { ascending: false, nullsFirst: false })
        .limit(1)
        .maybeSingle()
      return byPhone
    }

    findConversation()
      .then(async (conv) => {
        if (!conv) { setWaLoaded(true); return }
        setWaConversation(conv as WaConversation)

        // Carrega mensagens e notas internas
        const [{ data: msgs }, { data: intNotes }] = await Promise.all([
          supabase.from('wa_messages')
            .select('id, wa_message_id, direction, type, content, media_url, media_mime_type, template_name, status, created_at, sent_by, reply_to_wa_message_id')
            // As mais recentes (o Supabase corta em 1000 linhas; em ordem crescente as novas ficavam de fora)
            .eq('conversation_id', conv.id).order('created_at', { ascending: false }).limit(500),
          supabase.from('wa_internal_notes').select('id, content, author_id, created_at')
            .eq('conversation_id', conv.id).order('created_at', { ascending: true }),
        ])
        if (msgs) setWaMessages((msgs as WaMessage[]).reverse())
        if (intNotes) setWaInternalNotes(intNotes)

        // Carrega templates, quick replies e tags para o ChatInput
        void supabase.from('wa_message_templates').select('id,name,content,category,template_name,language,variable_order,header_image_url,header_type,folder_id').eq('unit_id', currentUser.unit_id).eq('ativo', true).order('name')
          .then(({ data }) => setWaTemplates((data ?? []) as WaTemplate[]))
        void supabase.from('wa_quick_replies').select('id,shortcut,content').eq('unit_id', currentUser.unit_id).eq('ativo', true).order('shortcut')
          .then(({ data }) => setWaQuickReplies((data ?? []) as WaQuickReply[]))
        void fetch('/api/whatsapp/template-folders').then(r => r.json()).then(data => { if (Array.isArray(data)) setWaFolders(data) })
        void supabase.from('wa_conversation_tags').select('tag:wa_tags(id,name,color)').eq('conversation_id', conv.id)
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          .then(({ data }) => setWaConvTags((data ?? []).map((r: any) => r.tag).filter(Boolean)))

        // Zera unread_count via API (admin client garante que o update sempre persiste)
        if (conv.unread_count > 0) {
          void fetch('/api/whatsapp/mark-read', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conversation_id: conv.id }) })
        }

        setWaLoaded(true)
      })
  }, [tab]) // eslint-disable-line react-hooks/exhaustive-deps

  // Realtime: novas mensagens chegam automaticamente
  useEffect(() => {
    if (!waConversation) return

    const channel = supabase
      .channel(`wa-messages-${waConversation.id}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'wa_messages', filter: `conversation_id=eq.${waConversation.id}` },
        (payload) => {
          const msg = payload.new as WaMessage
          setWaMessages(prev => {
            if (prev.some(m => m.id === msg.id)) return prev
            return [...prev, msg]
          })
        }
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'wa_messages', filter: `conversation_id=eq.${waConversation.id}` },
        (payload) => {
          const updated = payload.new as WaMessage
          setWaMessages(prev => prev.map(m => m.id === updated.id ? { ...m, ...updated } : m))
        }
      )
      .subscribe()

    const notesChannel = supabase
      .channel(`wa-notes-modal-${waConversation.id}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'wa_internal_notes', filter: `conversation_id=eq.${waConversation.id}` },
        (payload) => {
          const n = payload.new as { id: string; content: string; author_id: string; created_at: string }
          setWaInternalNotes(prev => prev.some(x => x.id === n.id) ? prev : [...prev, n])
        })
      .subscribe()

    return () => { supabase.removeChannel(channel); supabase.removeChannel(notesChannel) }
  }, [waConversation?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  // Abre a conversa na mensagem mais recente e acompanha mensagens/mídias novas
  const rolagemWaRef = useRolagemNoFim(waLoaded ? waConversation?.id : null, waMessages.length + waInternalNotes.length)

  async function handleWaSend() {
    if (!waInput.trim() || !waConversation || waSending) return
    let text = waInput.trim()
    if (waInputMode === 'text' && waSignature) {
      text = `*${displayName(currentUser)}*: ${text}`
    }
    const replyWaId = waReplyTo?.wa_message_id ?? undefined
    setWaInput(''); setWaReplyTo(null)
    setWaSending(true)
    try {
      if (waInputMode === 'note') {
        await fetch('/api/whatsapp/notes', {
          method:  'POST',
          headers: { 'Content-Type': 'application/json' },
          body:    JSON.stringify({ conversation_id: waConversation.id, content: text }),
        })
      } else {
        await fetch('/api/whatsapp/send', {
          method:  'POST',
          headers: { 'Content-Type': 'application/json' },
          body:    JSON.stringify({ conversation_id: waConversation.id, content: text, context_message_id: replyWaId }),
        })
      }
    } finally {
      setWaSending(false)
    }
  }

  async function handleWaMediaUpload(file: File, caption?: string) {
    if (!waConversation) return
    setWaSending(true)
    try {
      const fd = new FormData()
      fd.append('file', file)
      fd.append('conversation_id', waConversation.id)
      if (caption) fd.append('caption', caption)
      const res = await fetch('/api/whatsapp/send-media', { method: 'POST', body: fd })
      if (!res.ok) {
        const data = await res.json().catch(() => ({})) as { error?: string }
        alert(data.error ?? 'Erro ao enviar mídia')
      }
    } catch {
      alert('Erro ao enviar mídia')
    } finally { setWaSending(false) }
  }

  async function handleWaTemplateSend(t: WaTemplate) {
    if (!waConversation) return
    if (t.category === 'custom') { setWaInput(t.content); return }

    const varCount = (t.content.match(/\{\{\d+\}\}/g) ?? []).length
    let components: object[] | undefined
    let renderedText = t.content
    if (varCount > 0) {
      const clientName = `${pessoa.nome}${pessoa.sobrenome ? ' ' + pessoa.sobrenome : ''}`
      const agentName  = displayName(currentUser)
      const now = new Date()
      const resolveVar = (id: string): string => {
        switch (id) {
          case 'nome_cliente':   return clientName
          case 'nome_atendente': return agentName
          case 'data':           return format(now, 'dd/MM/yyyy')
          case 'horario':        return format(now, 'HH:mm')
          default:                return ''
        }
      }
      const order = t.variable_order && t.variable_order.length === varCount
        ? t.variable_order
        : ['nome_cliente', 'nome_atendente', 'data', 'horario'].slice(0, varCount)
      const values = order.map(resolveVar)
      components = [{ type: 'body', parameters: values.map(v => ({ type: 'text', text: v })) }]
      renderedText = t.content.replace(/\{\{(\d+)\}\}/g, (_, n) => values[parseInt(n, 10) - 1] ?? `{{${n}}}`)
    }

    const hasImageHeader = t.components?.some(c => c.type === 'HEADER' && c.format === 'IMAGE') || t.header_type === 'IMAGE'
    if (hasImageHeader && t.header_image_url) {
      const headerComp = { type: 'header', parameters: [{ type: 'image', image: { link: t.header_image_url } }] }
      components = components ? [headerComp, ...components] : [headerComp]
    }

    setWaSending(true)
    try {
      const res = await fetch('/api/whatsapp/send', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ conversation_id: waConversation.id, type: 'template', template_name: t.template_name ?? t.name, language: t.language ?? 'pt_BR', components, rendered_text: renderedText, header_image_url: (hasImageHeader && t.header_image_url) ? t.header_image_url : undefined }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({})) as { error?: string; details?: { error?: { message?: string } } }
        const metaMsg = data.details?.error?.message
        alert(metaMsg ? `Erro Meta: ${metaMsg}` : (data.error ?? 'Erro ao enviar template'))
      }
    } catch {
      alert('Erro ao enviar template')
    } finally { setWaSending(false) }
  }

  async function handleWaScheduleSend(content: string, scheduledFor: string) {
    if (!waConversation) return
    await fetch('/api/whatsapp/schedule', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ conversation_id: waConversation.id, content, scheduled_for: scheduledFor, type: 'text' }),
    })
  }

  async function handleWaScheduleTemplate(t: WaTemplate, scheduledFor: string) {
    if (!waConversation) return
    // Templates custom são texto livre: agenda como mensagem de texto
    if (t.category === 'custom') {
      await fetch('/api/whatsapp/schedule', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ conversation_id: waConversation.id, content: t.content, scheduled_for: scheduledFor }),
      })
      return
    }
    const varCount = (t.content.match(/\{\{\d+\}\}/g) ?? []).length
    let schedComponents: object[] | undefined
    let schedRendered = t.content
    if (varCount > 0) {
      const clientName = `${pessoa.nome}${pessoa.sobrenome ? ' ' + pessoa.sobrenome : ''}`
      const agentName  = displayName(currentUser)
      const refDate = new Date(scheduledFor)
      const resolveVar = (id: string): string => {
        switch (id) {
          case 'nome_cliente':   return clientName
          case 'nome_atendente': return agentName
          case 'data':           return format(refDate, 'dd/MM/yyyy')
          case 'horario':        return format(refDate, 'HH:mm')
          default:                return ''
        }
      }
      const order = t.variable_order && t.variable_order.length === varCount
        ? t.variable_order
        : ['nome_cliente', 'nome_atendente', 'data', 'horario'].slice(0, varCount)
      const values = order.map(resolveVar)
      schedComponents = [{ type: 'body', parameters: values.map(v => ({ type: 'text', text: v })) }]
      schedRendered = t.content.replace(/\{\{(\d+)\}\}/g, (_, n) => values[parseInt(n, 10) - 1] ?? `{{${n}}}`)
    }
    const hasImgHdr = t.components?.some(c => c.type === 'HEADER' && c.format === 'IMAGE') || t.header_type === 'IMAGE'
    if (hasImgHdr && t.header_image_url) {
      const hc = { type: 'header', parameters: [{ type: 'image', image: { link: t.header_image_url } }] }
      schedComponents = schedComponents ? [hc, ...schedComponents] : [hc]
    }
    await fetch('/api/whatsapp/schedule', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ conversation_id: waConversation.id, type: 'template', template_name: t.template_name ?? t.name, language: t.language ?? 'pt_BR', components: schedComponents, content: schedRendered, scheduled_for: scheduledFor }),
    })
  }

  async function reloadWaTemplates() {
    try {
      const res  = await fetch('/api/whatsapp/meta-templates')
      const data = await res.json() as { templates?: Array<{ name: string; status: string; language: string; components?: Array<{ type: string; text?: string; format?: string }>; variable_order?: string[]; header_image_url?: string | null; folder_id?: string | null }> }
      const meta: WaTemplate[] = (data.templates ?? [])
        .filter(t => t.status === 'APPROVED')
        .map(t => ({ id: t.name, name: t.name, content: t.components?.find(c => c.type === 'BODY')?.text ?? '', category: 'meta_api' as const, template_name: t.name, language: t.language, variable_order: t.variable_order ?? [], header_image_url: t.header_image_url ?? null, folder_id: t.folder_id ?? null, components: t.components }))
      const { data: custom } = await supabase.from('wa_message_templates').select('id,name,content,category,template_name,language,header_image_url,header_type,folder_id').eq('unit_id', currentUser.unit_id).eq('ativo', true).eq('category', 'custom').order('name')
      setWaTemplates([...meta, ...((custom ?? []) as WaTemplate[])])
    } catch {
      const { data } = await supabase.from('wa_message_templates').select('id,name,content,category,template_name,language,variable_order,header_image_url,header_type,folder_id').eq('unit_id', currentUser.unit_id).eq('ativo', true).order('name')
      setWaTemplates((data ?? []) as WaTemplate[])
    }
  }

  // Separadores de data para o chat (mensagens + notas internas mescladas)
  type WaRenderItem = WaMessage | { kind: 'date'; label: string; key: string } | { kind: 'internal_note'; id: string; content: string; author_id: string; created_at: string }
  const waRenderItems = useMemo<WaRenderItem[]>(() => {
    const merged: (WaMessage | { kind: 'internal_note'; id: string; content: string; author_id: string; created_at: string })[] = [
      ...waMessages,
      ...waInternalNotes.map(n => ({ kind: 'internal_note' as const, ...n })),
    ]
    merged.sort((a, b) => a.created_at.localeCompare(b.created_at))

    const result: WaRenderItem[] = []
    let lastDate = ''
    for (const item of merged) {
      const d = new Date(item.created_at)
      const dateKey = format(d, 'yyyy-MM-dd')
      if (dateKey !== lastDate) {
        const label = isToday(d) ? 'Hoje'
          : isYesterday(d) ? 'Ontem'
          : d.getFullYear() === new Date().getFullYear()
            ? format(d, "d 'de' MMM", { locale: ptBR })
            : format(d, 'dd/MM/yyyy')
        result.push({ kind: 'date', label, key: `date-${dateKey}` })
        lastDate = dateKey
      }
      result.push(item)
    }
    return result
  }, [waMessages, waInternalNotes])

  const waMsgByWaId = useMemo(() => {
    const map = new Map<string, WaMessage>()
    for (const m of waMessages) {
      if (m.wa_message_id) map.set(m.wa_message_id, m)
    }
    return map
  }, [waMessages])

  const waReactionsByWaId = useMemo(() => {
    const map = new Map<string, { emoji: string; direction: string }[]>()
    for (const m of waMessages) {
      if (m.type === 'reaction' && m.reply_to_wa_message_id && m.content) {
        const arr = map.get(m.reply_to_wa_message_id) ?? []
        arr.push({ emoji: m.content, direction: m.direction })
        map.set(m.reply_to_wa_message_id, arr)
      }
    }
    return map
  }, [waMessages])

  // isOutside24hWindow para o chat do modal
  const waIsOutside24h = useMemo(() => {
    if (!waMessages.length) return false
    const lastInbound = [...waMessages].reverse().find(m => m.direction === 'inbound')
    if (!lastInbound) return false
    return Date.now() - new Date(lastInbound.created_at).getTime() > 24 * 60 * 60 * 1000
  }, [waMessages])

  useEffect(() => {
    if (tab !== 'Orçamentos' || quotesLoaded) return
    // Busca por lead_id e, se já convertido, também por client_id
    const filter = `lead_id.eq.${lead.id}`
    supabase
      .from('quotes')
      .select('id, numero, status, total_calculado, criado_em, token_publico, codigo, paciente_nome')
      .or(filter)
      .order('criado_em', { ascending: false })
      .then(({ data }) => {
        if (data) setQuotes(data as LeadQuote[])
        setQuotesLoaded(true)
      })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab])

  // ── Remote data ────────────────────────────────────────────────────────────
  const [contacts,      setContacts]      = useState<LeadContact[]>([])
  const [notes,         setNotes]         = useState<LeadNote[]>([])
  const [tasks,         setTasks]         = useState<LeadTask[]>([])
  const [respHistory,   setRespHistory]   = useState<LeadResponsibleHistory[]>([])
  const [stageHistory,  setStageHistory]  = useState<LeadStageHistoryWithDetails[]>([])
  const [eventos,       setEventos]       = useState<LeadEvento[]>([])

  function carregarEventos(id: string) {
    void supabase.from('lead_eventos').select('*').eq('lead_id', id)
      .order('criado_em', { ascending: false })
      .then(({ data }) => { if (data) setEventos(data as LeadEvento[]) })
  }
  const [quotes,      setQuotes]      = useState<LeadQuote[]>([])
  const [quotesLoaded, setQuotesLoaded] = useState(false)
  const [copiedQuoteId, setCopiedQuoteId] = useState<string | null>(null)
  // Envio do PDF do orçamento no WhatsApp a partir da lista da ficha
  const [envioQuote,      setEnvioQuote]      = useState<LeadQuote | null>(null)
  const [enviadoQuoteId,  setEnviadoQuoteId]  = useState<string | null>(null)
  // Formulário de orçamento aberto aqui mesmo, sem ir para a tela de Orçamentos
  const [novoOrcamento, setNovoOrcamento] = useState(false)

  useEffect(() => {
    void supabase.from('lead_tags').select('tag:wa_tags(id,name,color)').eq('lead_id', lead.id)
      .then(({ data }) => setLeadTags(((data ?? []) as unknown as Array<{ tag: ConvTag | null }>)
        .flatMap(r => r.tag ? [r.tag] : [])))
    const unidade = lead.unit_id ?? currentUser.unit_id
    if (unidade) {
      void supabase.from('wa_tags').select('id,name,color,tipo').eq('unit_id', unidade).order('name')
        .then(({ data }) => setWaUnitTags((data ?? []) as TagCatalogo[]))
    }
  }, [lead.id, lead.unit_id, currentUser.unit_id]) // eslint-disable-line react-hooks/exhaustive-deps

  // A pessoa e os dependentes vêm do contato (5b); a gravação ainda vai para o lead e lead_contacts
  useEffect(() => {
    void (async () => {
      // O lead do quadro vem das views, que não trazem contato_id: busca na tabela
      const contatoId = lead.contato_id
        ?? (await supabase.from('leads').select('contato_id').eq('id', lead.id).maybeSingle()).data?.contato_id as string | undefined
      if (!contatoId) return
      const { data } = await supabase.from('contatos').select('*').or(`id.eq.${contatoId},responsavel_id.eq.${contatoId}`)
      const lista = (data ?? []) as Contato[]
      const titular = lista.find(c => c.id === contatoId) ?? null
      setContato(titular)
      setContacts(dependentesDoContato(lista, contatoId, lead.id))
      if (!titular) return
      const p = comPessoaDoContato(lead, titular)
      if (!editingRef.current) {
        setForm(prev => ({
          ...prev,
          nome: p.nome ?? '', sobrenome: p.sobrenome ?? '', profissao: p.profissao ?? '',
          cidade: p.cidade ?? '', estado: p.estado ?? '', pais: p.pais ?? 'Brasil',
          instagram: p.instagram ?? '', site: p.site ?? '', email: p.email ?? '', telefone: p.telefone ?? '',
        }))
      }
      setWaOptinAt(p.wa_optin_at)
      setWaOptoutAt(p.wa_optout_at)
    })()
  }, [lead.id, lead.contato_id]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const id = lead.id
    supabase.from('lead_notes').select('*, autor:profiles(*)').eq('lead_id', id).order('created_at', { ascending: false })
      .then(({ data }) => { if (data) setNotes(data as LeadNote[]) })
    supabase.from('lead_tasks').select('*, responsavel:profiles(*)').eq('lead_id', id)
      .order('concluida').order('data_limite', { nullsFirst: false })
      .then(({ data }) => { if (data) setTasks(data as LeadTask[]) })
    void supabase.from('lead_responsible_history').select('*').eq('lead_id', id)
      .order('created_at', { ascending: false })
      .then(({ data }) => { if (data) setRespHistory(data as LeadResponsibleHistory[]) })
    void supabase
      .from('lead_stage_history')
      .select('*, de_stage:funnel_stages!de_stage_id(nome,cor), para_stage:funnel_stages!para_stage_id(nome,cor), movido_por_profile:profiles!movido_por(full_name)')
      .eq('lead_id', id)
      .order('criado_em', { ascending: false })
      .then(({ data }) => {
        if (data) setStageHistory(data as LeadStageHistoryWithDetails[])
      })
    carregarEventos(id)
    supabase.from('lead_negotiation').select('*').eq('lead_id', id).maybeSingle()
      .then(({ data }) => {
        if (data) setNegotiation({
          valor_proposta:  data.valor_proposta?.toString()  ?? '',
          modelo:          data.modelo                      ?? '',
          valor_negociado: data.valor_negociado?.toString() ?? '',
        })
      })
  }, [lead.id]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── Contact CRUD ───────────────────────────────────────────────────────────
  const emptyContact = { nome: '', telefone: '', email: '', cargo: 'outro' as ContactRole, relacao: 'filho' as ContactRole, data_nascimento: '', observacao: '', unit_id: null }
  const [addingContact,     setAddingContact]     = useState(false)
  const [newContact,        setNewContact]        = useState<Omit<LeadContact, 'id' | 'lead_id' | 'created_at'>>(emptyContact)
  const [editingContactId,  setEditingContactId]  = useState<string | null>(null)
  const [editContactDraft,  setEditContactDraft]  = useState<Partial<LeadContact>>({})
  const [deletingContactId, setDeletingContactId] = useState<string | null>(null)

  async function saveNewContact() {
    if (!newContact.nome.trim()) return
    const payload = {
      lead_id:         lead.id,
      unit_id:         newContact.unit_id,
      nome:            newContact.nome.trim(),
      relacao:         newContact.relacao,   // coluna text — aceita 'filho','filha'...
      cargo:           'outro',              // enum legado — mantém compatibilidade
      data_nascimento: newContact.data_nascimento || null,
      observacao:      newContact.observacao?.trim() || null,
      telefone:        null,
      email:           null,
    }
    const { data, error } = await supabase.from('lead_contacts').insert(payload).select().single()
    if (!error && data) {
      setContacts(prev => [...prev, data as LeadContact])
      setNewContact(emptyContact)
      // mantém o form aberto para adicionar mais
    }
  }
  async function saveContactEdit() {
    if (!editingContactId) return
    const patch: Partial<LeadContact> = {
      ...editContactDraft,
      cargo:           'outro' as ContactRole,  // enum legado — mantém compatibilidade
      data_nascimento: editContactDraft.data_nascimento || null,
      observacao:      editContactDraft.observacao?.trim() || null,
    }
    await supabase.from('lead_contacts').update(patch).eq('id', editingContactId)
    setContacts(prev => prev.map(c => c.id === editingContactId ? { ...c, ...patch } : c))
    setEditingContactId(null)
    setEditContactDraft({})
  }
  async function deleteContact(id: string) {
    await supabase.from('lead_contacts').delete().eq('id', id)
    setContacts(prev => prev.filter(c => c.id !== id))
    setDeletingContactId(null)
  }

  // ── Note CRUD + @Mentions ───────────────────────────────────────────────────
  const [newNote,        setNewNote]        = useState('')
  const [addingNote,     setAddingNote]     = useState(false)
  const [editingNoteId,  setEditingNoteId]  = useState<string | null>(null)
  const [editNoteText,   setEditNoteText]   = useState('')
  const [deletingNoteId, setDeletingNoteId] = useState<string | null>(null)
  const [showMentionPicker, setShowMentionPicker] = useState(false)
  const [mentionFilter, setMentionFilter] = useState('')
  const noteRef = useRef<HTMLTextAreaElement>(null)
  const mentionBtnRef = useRef<HTMLButtonElement>(null)

  const mentionableProfiles = profiles.filter(p => p.id !== currentUser.id && p.ativo !== false)
  const filteredMentionProfiles = mentionFilter
    ? mentionableProfiles.filter(p => displayName(p).toLowerCase().includes(mentionFilter.toLowerCase()) || p.full_name.toLowerCase().includes(mentionFilter.toLowerCase())).slice(0, 8)
    : mentionableProfiles.slice(0, 8)

  function insertMention(p: Profile) {
    const name = displayName(p)
    const textarea = noteRef.current
    const cursorPos = textarea?.selectionStart ?? newNote.length
    const before = newNote.slice(0, cursorPos)
    const after = newNote.slice(cursorPos)
    const needsSpace = before.length > 0 && !before.endsWith(' ') && !before.endsWith('\n')
    const newText = before + (needsSpace ? ' ' : '') + '@' + name + ' ' + after
    setNewNote(newText)
    setShowMentionPicker(false)
    setMentionFilter('')
    requestAnimationFrame(() => {
      const pos = cursorPos + (needsSpace ? 1 : 0) + name.length + 2
      textarea?.focus()
      textarea?.setSelectionRange(pos, pos)
    })
  }

  function extractMentionIds(text: string): string[] {
    const ids: string[] = []
    for (const p of profiles) {
      const name = displayName(p)
      if (text.includes('@' + name)) ids.push(p.id)
    }
    return ids
  }

  async function handleAddNote() {
    if (!newNote.trim()) return
    setAddingNote(true)
    try {
      const mencoes = extractMentionIds(newNote)
      const { data } = await supabase.from('lead_notes')
        .insert({ lead_id: lead.id, conteudo: newNote.trim(), autor_id: currentUser.id, mencoes, unit_id: currentUser.unit_id })
        .select('*, autor:profiles(*)').single()
      if (data) { setNotes(prev => [data as LeadNote, ...prev]); setNewNote('') }
    } finally { setAddingNote(false) }
  }
  async function handleSaveNote(id: string) {
    const { data } = await supabase.from('lead_notes')
      .update({ conteudo: editNoteText.trim(), editado_em: new Date().toISOString() })
      .eq('id', id).select('*, autor:profiles(*)').single()
    if (data) setNotes(prev => prev.map(n => n.id === id ? data as LeadNote : n))
    setEditingNoteId(null)
  }
  async function handleDeleteNote(id: string) {
    await supabase.from('lead_notes').delete().eq('id', id)
    setNotes(prev => prev.filter(n => n.id !== id))
    setDeletingNoteId(null)
  }

  // ── Task CRUD ──────────────────────────────────────────────────────────────
  const [newTask,        setNewTask]        = useState({ titulo: '', data_limite: '', responsavel_id: currentUser.id })
  const [deletingTaskId, setDeletingTaskId] = useState<string | null>(null)

  async function handleAddTask() {
    if (!newTask.titulo.trim()) return
    const { data } = await supabase.from('lead_tasks')
      .insert({ lead_id: lead.id, titulo: newTask.titulo.trim(), responsavel_id: newTask.responsavel_id || currentUser.id, data_limite: newTask.data_limite ? inputBRParaISO(newTask.data_limite) : null })
      .select('*, responsavel:profiles(*)').single()
    if (data) { setTasks(prev => [data as LeadTask, ...prev]); setNewTask({ titulo: '', data_limite: '', responsavel_id: currentUser.id }) }
  }
  async function handleToggleTask(task: LeadTask) {
    const { data } = await supabase.from('lead_tasks')
      .update({ concluida: !task.concluida, updated_at: new Date().toISOString() }).eq('id', task.id)
      .select('*, responsavel:profiles(*)').single()
    if (data) setTasks(prev => prev.map(t => t.id === task.id ? data as LeadTask : t))
  }
  async function handleDeleteTask(id: string) {
    await supabase.from('lead_tasks').delete().eq('id', id)
    setTasks(prev => prev.filter(t => t.id !== id))
    setDeletingTaskId(null)
  }

  const [obrigatorios, setObrigatorios] = useState<{
    etapaId:  string
    funnelId: string
    faltando: string[]
    tentarDeNovo: (valores: Preenchido) => Promise<void>
  } | null>(null)

  /** Abre o modal se o erro for de campos exigidos; devolve false para outros erros. */
  function pedirObrigatorios(err: unknown, funnelId: string, tentarDeNovo: (valores: Preenchido) => Promise<void>): boolean {
    const f = faltandoDoErro(err)
    if (!f) return false
    setObrigatorios({
      ...f, funnelId,
      tentarDeNovo: async valores => {
        setObrigatorios(null)
        camposLead.setValores(valores.campos)
        onLeadPatched?.(valores.fixos)
        await tentarDeNovo(valores)
      },
    })
    return true
  }

  // ── Save ───────────────────────────────────────────────────────────────────
  async function handleSave(formAtual = form) {
    if (!formAtual.nome.trim() || phoneWarning) return
    setSaving(true)
    try {
      const previousStageId = lead.stage_id
      try {
        // A pessoa vai para o contato (149) e o banco copia para os negócios dele; o lead
        // recebe o que é do negócio. Sem contato carregado, tudo vai para o lead (o espelho
        // leva ao contato). A pessoa antes: a etapa nova pode exigir campos dela.
        const { pessoa: dadosPessoa, negocio } = separarPessoaENegocio({
          ...formAtual,
          telefone: telefoneParaGravar(formAtual.telefone),
          responsavel_id: formAtual.responsavel_id || null,
        })
        if (contato) setContato(await gravarPessoa(contato.id, dadosPessoa))
        await updateLead(lead.id, contato ? negocio : { ...negocio, ...dadosPessoa })
      } catch (err) {
        if (isViolacaoUnica(err)) {
          alert('Já existe outro contato com este telefone nesta unidade. Para juntar os dois, use Mesclar na tela Clientes.')
          return
        }
        // O formulário grava tudo junto: o que foi preenchido no modal entra nele antes de tentar de novo
        if (pedirObrigatorios(err, formAtual.funnel_id, async valores => {
          const novo = formComFixos(formAtual, valores.fixos)
          setForm(novo)
          await handleSave(novo)
        })) return
        throw err
      }

      // Registrar mudança de stage via SECURITY DEFINER (bypassa RLS)
      console.log('[modal handleSave] stage check:', { previousStageId, newStageId: formAtual.stage_id })
      if (previousStageId && formAtual.stage_id && previousStageId !== formAtual.stage_id) {
        const { error: rpcErr } = await supabase.rpc('record_stage_history', {
          p_lead_id:    lead.id,
          p_de_stage:   previousStageId,
          p_para_stage: formAtual.stage_id,
          p_movido_por: currentUser.id,
        })
        if (rpcErr) console.error('[modal handleSave] record_stage_history falhou:', rpcErr)
        else        console.log('[modal handleSave] histórico registrado')
      }
      if (negotiation.valor_proposta || negotiation.modelo || negotiation.valor_negociado) {
        await supabase.from('lead_negotiation').upsert({
          lead_id:         lead.id,
          valor_proposta:  negotiation.valor_proposta  ? parseFloat(negotiation.valor_proposta)  : null,
          modelo:          negotiation.modelo          || null,
          valor_negociado: negotiation.valor_negociado ? parseFloat(negotiation.valor_negociado) : null,
        }, { onConflict: 'lead_id' })
      }
      onSaved()
      setEditing(false)
    } finally { setSaving(false) }
  }

  const [isConverted,  setIsConverted]  = useState<boolean>(lead.is_converted)
  const [statusSaving, setStatusSaving] = useState(false)
  const [statusError,  setStatusError]  = useState('')

  async function handleGanho() {
    if (statusAtual === 'ganho' || statusSaving) return
    setStatusSaving(true)
    setStatusError('')
    async function ganhar() {
      const destino = await marcarGanho(lead.id)
      setStatusAtual('ganho')
      setIsConverted(true)
      // Senão um Salvar depois tiraria o lead da etapa de ganho (e reabriria o negócio)
      if (destino) setForm(f => ({ ...f, stage_id: destino }))
      onSaved()
    }
    try {
      await ganhar()
    } catch (err) {
      // A etapa de ganho pode exigir campos (130): preenche e tenta de novo
      if (pedirObrigatorios(err, lead.funnel_id, async () => {
        try {
          await ganhar()
        } catch (e) {
          setStatusError((e as { message?: string })?.message ?? 'Erro ao marcar como ganho. Tente novamente.')
        }
      })) return
      setStatusError((err as { message?: string })?.message ?? 'Erro ao marcar como ganho. Tente novamente.')
    } finally {
      setStatusSaving(false)
    }
  }

  async function handleReabrir() {
    if (statusSaving) return
    setStatusSaving(true)
    setStatusError('')
    try {
      await reabrir(lead.id)
      onSaved()
      handleClose()
    } catch (err) {
      // Reabrir volta para a primeira etapa sem resultado, que também pode exigir campos
      if (pedirObrigatorios(err, lead.funnel_id, async () => {
        try {
          await reabrir(lead.id)
          onSaved()
          handleClose()
        } catch (e) {
          setStatusError((e as { message?: string })?.message ?? 'Erro ao reabrir. Tente novamente.')
        }
      })) return
      setStatusError(err instanceof Error ? err.message : 'Erro ao reabrir. Tente novamente.')
    } finally {
      setStatusSaving(false)
    }
  }

  // ── Transfer ────────────────────────────────────────────────────────────────
  const [transferModal,    setTransferModal]    = useState(false)
  const [transferUnits,    setTransferUnits]    = useState<{ id: string; nome: string }[]>([])
  const [transferFunnels,  setTransferFunnels]  = useState<{ id: string; nome: string }[]>([])
  const [transferUnitId,   setTransferUnitId]   = useState('')
  const [transferFunnelId, setTransferFunnelId] = useState('')
  const [transferObs,      setTransferObs]      = useState('')
  const [transferSaving,   setTransferSaving]   = useState(false)

  /** Carrega unidades disponíveis e abre o modal de transferência entre unidades. */
  async function openTransferModal() {
    const { data: units } = await supabase
      .from('units').select('id, nome').eq('ativo', true).neq('id', currentUser.unit_id).order('nome')
    setTransferUnits(units ?? [])
    setTransferUnitId('')
    setTransferFunnelId('')
    setTransferFunnels([])
    setTransferObs('')
    setTransferModal(true)
  }

  /** Ao trocar a unidade destino, carrega os funis ativos dela. Auto-seleciona se houver apenas um. */
  async function handleTransferUnitChange(unitId: string) {
    setTransferUnitId(unitId)
    setTransferFunnelId('')
    const { data: funnels } = await supabase
      .from('funnels').select('id, nome').eq('objeto', 'negocio').eq('unit_id', unitId).eq('ativo', true).order('ordem')
    setTransferFunnels(funnels ?? [])
    if (funnels && funnels.length === 1) setTransferFunnelId(funnels[0].id)
  }

  /** Envia a requisição de transferência para a API e fecha o modal em caso de sucesso. */
  async function handleTransfer() {
    if (!transferUnitId || !transferFunnelId) return
    setTransferSaving(true)
    try {
      const res = await fetch('/api/leads/transfer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leadId: lead.id,
          targetUnitId: transferUnitId,
          targetFunnelId: transferFunnelId,
          observacao: transferObs,
        }),
      })
      if (!res.ok) {
        const data = await res.json()
        alert(data.error ?? 'Erro ao transferir')
        return
      }
      onSaved()
      handleClose()
    } finally {
      setTransferSaving(false)
    }
  }

  // Mesma regra do antigo Arquivar: atendente não marca perdido pela ficha
  const podeMarcarPerdido = !isAtendente
  const [perdaModal,    setPerdaModal]    = useState(false)

  function openPerdaModal() {
    setPerdaModal(true)
  }

  async function handlePerdido(motivoId: string, detalhe: string | null) {
    await marcarPerdido(lead.id, motivoId, detalhe)
    setPerdaModal(false)
    onSaved()
    handleClose()
  }
  const motivoPerdaAtual = isPerdido ? rotuloMotivoPerda(lead.motivo_perda_nome ?? null, lead.motivo_perda) : null

  // ── Arquivar (migração 132): tira do quadro sem mudar o negócio ───────────
  // Mesma regra do botão Perdido: atendente não arquiva nem desarquiva pela ficha
  const podeArquivar = podeMarcarPerdido
  const [arquivado,     setArquivado]     = useState<boolean>(lead.arquivado)
  const [arqMotivoAtual, setArqMotivoAtual] = useState<string | null>(lead.arquivado_motivo ?? null)
  const [arqModal,      setArqModal]      = useState(false)
  const [arqMotivo,     setArqMotivo]     = useState<MotivoArquivamento | null>(null)
  const [arqDetalhe,    setArqDetalhe]    = useState('')
  const [arqSaving,     setArqSaving]     = useState(false)
  const [arqErro,       setArqErro]       = useState('')
  const arqValidado = motivoArquivamento(arqMotivo, arqDetalhe)

  function openArqModal() {
    setArqModal(true)
    setArqMotivo(null)
    setArqDetalhe('')
    setArqErro('')
  }

  async function handleArquivar() {
    if (!arqValidado.ok || arqSaving) return
    setArqSaving(true)
    setArqErro('')
    try {
      await arquivar(lead.id, arqValidado.texto)
      setArquivado(true)
      setArqMotivoAtual(arqValidado.texto)
      setArqModal(false)
      onSaved()
      handleClose()
    } catch (err) {
      setArqErro(err instanceof Error ? err.message : 'Erro ao arquivar.')
    } finally {
      setArqSaving(false)
    }
  }

  async function handleDesarquivar() {
    if (statusSaving) return
    setStatusSaving(true)
    setStatusError('')
    try {
      await desarquivar(lead.id)
      setArquivado(false)
      setArqMotivoAtual(null)
      carregarEventos(lead.id)
      onSaved()
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Erro ao desarquivar. Tente novamente.')
    } finally {
      setStatusSaving(false)
    }
  }

  // ── Timeline ───────────────────────────────────────────────────────────────
  const timeline: TimelineItem[] = [
    ...notes.map(n  => ({ kind: 'note'  as const, id: n.id, ts: n.created_at,  note: n })),
    ...tasks.filter(t => t.concluida).map(t => ({ kind: 'task' as const, id: t.id, ts: t.updated_at, task: t })),
    ...respHistory.map(h  => ({ kind: 'resp'  as const, id: h.id,  ts: h.created_at,  history: h })),
    ...stageHistory.map(h => ({ kind: 'stage' as const, id: h.id,  ts: h.criado_em,   stageHistory: h })),
    ...eventos.map(e      => ({ kind: 'evento' as const, id: e.id, ts: e.criado_em,   evento: e })),
  ].sort((a, b) => new Date(b.ts).getTime() - new Date(a.ts).getTime())

  // ── Derived ────────────────────────────────────────────────────────────────
  const pendingTasks   = tasks.filter(t => !t.concluida).length
  const fmtCurrency    = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })
  const phone          = normalizarTelefone(form.telefone) ?? ''
  const currentStage   = activeStages.find(s => s.id === form.stage_id)
  const stageNome      = currentStage?.nome      ?? lead.stage_nome
  const stageCor       = currentStage?.cor       ?? lead.stage_cor ?? '#64748b'
  const responsavelNome = profiles.find(p => p.id === form.responsavel_id)?.full_name ?? lead.responsavel_nome

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <>
      {/* Overlay */}
      <div
        className={`fixed inset-0 z-40 transition-opacity duration-300 ${visible ? 'opacity-100' : 'opacity-0'}`}
        style={{ background: 'rgba(37,64,44,0.35)', backdropFilter: 'blur(3px)' }}
        onClick={handleClose}
      />

      {/* Drawer */}
      <div
        className={`fixed right-0 top-0 bottom-0 z-50 flex w-full sm:w-[85%] max-w-5xl transition-transform duration-300 ease-out ${visible ? 'translate-x-0' : 'translate-x-full'}`}
        style={{ borderRadius: '22px 0 0 22px', overflow: 'hidden', boxShadow: '-24px 0 60px -20px rgba(30,51,35,0.5)', background: '#F6F4EC' }}
      >

        {/* ════ LEFT PANEL ════ */}
        <div className="hidden sm:flex flex-col shrink-0" style={{ width: '340px', background: '#FBFAF4', borderRight: '1px solid #E9E5D8', overflowY: 'auto' }}>

          {/* Cover + avatar */}
          <div className="shrink-0" style={{ position: 'relative' }}>
            <div style={{ background: '#25402C', padding: '24px 22px 46px' }}>
              {contato ? <Link href={`/contatos/${contato.id}`} title="Abrir a ficha com todos os negócios deste contato"
                style={{ fontSize: '10.5px', fontWeight: 800, letterSpacing: '1px', color: '#A8C3AB', textTransform: 'uppercase', textDecoration: 'none' }}>
                Ficha do contato ↗
              </Link> : <span style={{ fontSize: '10.5px', fontWeight: 800, letterSpacing: '1px', color: '#A8C3AB', textTransform: 'uppercase' }}>Ficha do contato</span>}
            </div>
            <div style={{
              position: 'absolute', bottom: '-28px', left: '22px',
              width: 62, height: 62, borderRadius: '50%', border: '4px solid #FBFAF4',
              background: '#D6EBD2', display: 'flex', alignItems: 'center', justifyContent: 'center',
            }}>
              <span style={{ fontSize: 21, fontWeight: 900, color: '#35853F' }}>
                {primeiraLetra(pessoa.nome) || '?'}
              </span>
            </div>
          </div>

          {/* Identity */}
          <div style={{ padding: '36px 22px 0' }}>
            <p style={{ fontSize: 19, fontWeight: 900, color: '#25402C', margin: 0 }}>
              {form.nome}{form.sobrenome ? ` ${form.sobrenome}` : ''}
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
              {stageNome && (
                <span style={{ fontSize: '10.5px', fontWeight: 800, padding: '3px 11px', borderRadius: 999, background: '#E8F4E6', color: '#35853F' }}>
                  {stageNome}
                </span>
              )}
              {statusAtual !== 'aberto' && (
                <span style={{
                  fontSize: '10.5px', fontWeight: 800, padding: '3px 11px', borderRadius: 999,
                  background: isPerdido ? '#FDF1F2' : '#25402C', color: isPerdido ? '#C4534A' : '#fff',
                }}>
                  {STATUS_LEAD_LABELS[statusAtual]}
                </span>
              )}
              {isConverted && (
                <span style={{ fontSize: '10.5px', fontWeight: 800, padding: '3px 11px', borderRadius: 999, background: '#FFF7E0', color: '#9A6B00' }}>
                  Cliente
                </span>
              )}
              {arquivado && (
                <span style={{ fontSize: '10.5px', fontWeight: 800, padding: '3px 11px', borderRadius: 999, background: '#EEF0F2', color: '#5B6470' }}>
                  Arquivado
                </span>
              )}
            </div>
            {motivoPerdaAtual && (
              <p style={{ fontSize: 12, fontWeight: 600, color: '#C4534A', margin: '6px 0 0' }}>
                Motivo da perda: {motivoPerdaAtual}
              </p>
            )}
            {arquivado && (
              <p style={{ fontSize: 12, fontWeight: 600, color: '#5B6470', margin: '6px 0 0' }}>
                Arquivado{lead.arquivado_em ? ` em ${format(new Date(lead.arquivado_em), 'd MMM yy', { locale: ptBR })}` : ''}
                {arqMotivoAtual ? `: ${arqMotivoAtual}` : ''}. {arquivadoForaDoFunil({ arquivado: true, arquivado_motivo: arqMotivoAtual })
                  ? 'Fora do funil até desarquivar; mensagens do contato ficam aqui.'
                  : 'Fora do funil até desarquivar ou o contato mandar mensagem.'}
              </p>
            )}
            <p style={{ fontSize: 12, fontWeight: 600, color: '#9AA79C', margin: '6px 0 0' }}>
              {lead.created_at ? `Chegou ${format(new Date(lead.created_at), "d MMM", { locale: ptBR })}` : ''}
              {form.origem ? ` pelo ${form.origem}` : ''}
              {contacts.length === 0 ? ' · ainda sem paciente vinculado' : ` · ${contacts.length} paciente${contacts.length > 1 ? 's' : ''}`}
            </p>
            <TagsBar
              alvo={{ tipo: 'lead', id: lead.id }}
              tags={leadTags}
              unitTags={tagsDeCliente}
              onTagAdded={tag => setLeadTags(prev => [...prev, tag])}
              onTagRemoved={tagId => setLeadTags(prev => prev.filter(t => t.id !== tagId))}
              style={{ marginTop: 10, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}
            />
          </div>

          {/* Actions row */}
          <div style={{ padding: '14px 22px 0', display: 'flex', gap: 8 }}>
            {!editing ? (
              <>
                <button
                  onClick={() => setEditing(true)}
                  style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, border: '1px solid #E9E5D8', borderRadius: 11, padding: 10, fontSize: '13px', fontWeight: 700, color: '#71856F', cursor: 'pointer', background: 'transparent', transition: 'all 0.15s' }}
                  onMouseEnter={e => { e.currentTarget.style.background = '#E8F4E6'; e.currentTarget.style.color = '#35853F'; e.currentTarget.style.borderColor = '#C8D9C4' }}
                  onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = '#71856F'; e.currentTarget.style.borderColor = '#E9E5D8' }}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.1 2.1 0 0 1 3 3L12 15l-4 1 1-4z"/></svg>
                  Editar dados
                </button>
                {!isPerdido && (
                  <button
                      onClick={openTransferModal}
                      title="Transferir para outra unidade"
                      style={{ width: 40, height: 40, borderRadius: 11, border: '1px solid #E9E5D8', background: 'transparent', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#9AA79C', transition: 'all 0.15s', flexShrink: 0 }}
                      onMouseEnter={e => { e.currentTarget.style.color = '#4F46E5'; e.currentTarget.style.borderColor = '#C7D2FE'; e.currentTarget.style.background = '#EEF2FF' }}
                      onMouseLeave={e => { e.currentTarget.style.color = '#9AA79C'; e.currentTarget.style.borderColor = '#E9E5D8'; e.currentTarget.style.background = 'transparent' }}
                    >
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4" /></svg>
                  </button>
                )}
                {statusAtual === 'aberto' && podeMarcarPerdido && (
                    <button
                      onClick={openPerdaModal}
                      title="Marcar negócio como perdido"
                      style={{ width: 40, height: 40, borderRadius: 11, border: '1px solid #E9E5D8', background: 'transparent', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#9AA79C', transition: 'all 0.15s', flexShrink: 0 }}
                      onMouseEnter={e => { e.currentTarget.style.color = '#C4534A'; e.currentTarget.style.borderColor = '#E8B4B0'; e.currentTarget.style.background = '#FDF1F2' }}
                      onMouseLeave={e => { e.currentTarget.style.color = '#9AA79C'; e.currentTarget.style.borderColor = '#E9E5D8'; e.currentTarget.style.background = 'transparent' }}
                    >
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="9"/><path strokeLinecap="round" d="M9 9l6 6m0-6l-6 6"/></svg>
                    </button>
                )}
                {podeArquivar && (
                    <button
                      onClick={arquivado ? () => void handleDesarquivar() : openArqModal}
                      disabled={statusSaving}
                      title={arquivado ? 'Desarquivar: volta para o funil' : 'Arquivar: tira do funil (spam, engano, fornecedor...)'}
                      aria-label={arquivado ? 'Desarquivar' : 'Arquivar'}
                      style={{ width: 40, height: 40, borderRadius: 11, border: '1px solid #E9E5D8', background: arquivado ? '#EEF0F2' : 'transparent', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', color: arquivado ? '#5B6470' : '#9AA79C', transition: 'all 0.15s', flexShrink: 0 }}
                      onMouseEnter={e => { e.currentTarget.style.color = '#5B6470'; e.currentTarget.style.borderColor = '#C9CED4'; e.currentTarget.style.background = '#EEF0F2' }}
                      onMouseLeave={e => { e.currentTarget.style.color = arquivado ? '#5B6470' : '#9AA79C'; e.currentTarget.style.borderColor = '#E9E5D8'; e.currentTarget.style.background = arquivado ? '#EEF0F2' : 'transparent' }}
                    >
                      {arquivado ? (
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 8h14M5 8a2 2 0 110-4h14a2 2 0 110 4M5 8v10a2 2 0 002 2h10a2 2 0 002-2V8m-7 9v-5m0 0l-2 2m2-2l2 2" /></svg>
                      ) : (
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 8h14M5 8a2 2 0 110-4h14a2 2 0 110 4M5 8v10a2 2 0 002 2h10a2 2 0 002-2V8m-9 4h4" /></svg>
                      )}
                    </button>
                )}
              </>
            ) : (
              <>
                <button
                  onClick={() => void handleSave()}
                  disabled={saving || !form.nome.trim()}
                  style={{ flex: 1, padding: 10, fontSize: 13, fontWeight: 800, color: '#fff', background: '#3E9849', border: 'none', borderRadius: 11, cursor: saving ? 'wait' : 'pointer', opacity: saving || !form.nome.trim() ? 0.5 : 1, boxShadow: '0 5px 14px -6px rgba(62,152,73,0.55)' }}
                >
                  {saving ? 'Salvando...' : 'Salvar'}
                </button>
                <button
                  onClick={() => setEditing(false)}
                  style={{ flex: 1, padding: 10, fontSize: 13, fontWeight: 700, color: '#71856F', background: 'transparent', border: '1px solid #E9E5D8', borderRadius: 11, cursor: 'pointer' }}
                >
                  Cancelar
                </button>
              </>
            )}
          </div>

          {/* Scrollable body */}
          <div style={{ padding: '18px 22px', display: 'flex', flexDirection: 'column', gap: '20px' }}>

            {editing ? (
              /* ── Edit mode ── */
              <>
                <LeftSection title="Identificação">
                  <F label="Nome *"    value={form.nome}      onChange={v => setForm(f => ({ ...f, nome: v }))} autoFocus />
                  <F label="Sobrenome" value={form.sobrenome} onChange={v => setForm(f => ({ ...f, sobrenome: v }))} />
                  <F label="Profissão" value={form.profissao} onChange={v => setForm(f => ({ ...f, profissao: v }))} />
                </LeftSection>
                <LeftSection title="Contato">
                  <div>
                    <F label="Telefone"  value={form.telefone}  onChange={v => setForm(f => ({ ...f, telefone: v }))} />
                    {phoneWarning && (
                      <p style={{ color: '#D2432A', fontSize: 11, marginTop: 4, display: 'flex', alignItems: 'center', gap: 4 }}>
                        <span>⚠</span> {phoneWarning}
                      </p>
                    )}
                  </div>
                  <F label="E-mail"    value={form.email}     onChange={v => setForm(f => ({ ...f, email: v }))} type="email" />
                  <F label="Instagram" value={form.instagram} onChange={v => setForm(f => ({ ...f, instagram: v }))} placeholder="@usuario" />
                  <F label="Site"      value={form.site}      onChange={v => setForm(f => ({ ...f, site: v }))} placeholder="https://" />
                </LeftSection>
                <LeftSection title="Localização">
                  <F label="Cidade" value={form.cidade} onChange={v => setForm(f => ({ ...f, cidade: v }))} />
                  <F label="Estado" value={form.estado} onChange={v => setForm(f => ({ ...f, estado: v }))} />
                  <F label="País"   value={form.pais}   onChange={v => setForm(f => ({ ...f, pais: v }))} />
                </LeftSection>
                <LeftSection title="Negócio">
                  <div>
                    <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 700, color: '#71856F', marginBottom: 4 }}>Origem</label>
                    <select value={form.origem} onChange={e => setForm(f => ({ ...f, origem: e.target.value }))} style={{ width: '100%', borderRadius: 11, border: '1px solid #EBE7DA', padding: '6px 10px', fontSize: 12, outline: 'none', background: '#fff', fontFamily: 'inherit', color: '#25402C' }}>
                      <option value="">Selecionar...</option>
                      {ORIGEM_OPTIONS.map(o => <option key={o} value={o}>{o}</option>)}
                    </select>
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 700, color: '#71856F', marginBottom: 4 }}>Funil</label>
                    <select value={form.funnel_id} onChange={e => handleFunnelChange(e.target.value)} style={{ width: '100%', borderRadius: 11, border: '1px solid #EBE7DA', padding: '6px 10px', fontSize: 12, outline: 'none', background: '#fff', fontFamily: 'inherit', color: '#25402C' }}>
                      {allFunnels.map(f => <option key={f.id} value={f.id}>{f.nome}</option>)}
                    </select>
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 700, color: '#71856F', marginBottom: 4 }}>Etapa</label>
                    <select value={form.stage_id} onChange={e => setForm(f => ({ ...f, stage_id: e.target.value }))} style={{ width: '100%', borderRadius: 11, border: '1px solid #EBE7DA', padding: '6px 10px', fontSize: 12, outline: 'none', background: '#fff', fontFamily: 'inherit', color: '#25402C' }}>
                      {activeStages.map(s => <option key={s.id} value={s.id}>{s.nome}</option>)}
                    </select>
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 700, color: '#71856F', marginBottom: 4 }}>Responsável</label>
                    <select value={form.responsavel_id} onChange={e => setForm(f => ({ ...f, responsavel_id: e.target.value }))} style={{ width: '100%', borderRadius: 11, border: '1px solid #EBE7DA', padding: '6px 10px', fontSize: 12, outline: 'none', background: '#fff', fontFamily: 'inherit', color: '#25402C' }}>
                      <option value="">Sem responsável</option>
                      {profiles.map(p => <option key={p.id} value={p.id}>{p.full_name}</option>)}
                    </select>
                  </div>
                </LeftSection>
              </>
            ) : (
              /* ── View mode ── */
              <>
                {/* CONTATO card */}
                <WarmCard title="Contato">
                  {form.telefone ? (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <div style={{ width: 32, height: 32, borderRadius: 10, background: '#E8F4E6', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="#35853F"><path d="M12 2a10 10 0 0 0-8.6 15l-1.4 5 5.1-1.3A10 10 0 1 0 12 2zm5.3 13.9c-.2.6-1.3 1.2-1.8 1.2-.5.1-1 .1-1.7-.1-.4-.1-1-.3-1.6-.6-2.9-1.2-4.7-4-4.9-4.3-.1-.2-1.1-1.5-1.1-2.8s.7-2 .9-2.2c.2-.2.5-.3.6-.3h.5c.2 0 .4 0 .6.5l.7 1.8c.1.2.1.4 0 .5l-.3.5-.4.4c-.1.1-.3.3-.1.5l.8 1.3c.5.7 1.1 1.1 1.7 1.5.2.1.4.1.5-.1l.6-.7c.2-.2.3-.2.5-.1l1.6.8c.3.1.4.2.5.3 0 .2 0 .8-.2 1.3z"/></svg>
                      </div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <p style={{ margin: 0, fontSize: 13, fontWeight: 800, color: '#25402C' }}>{form.telefone}</p>
                        <p style={{ margin: 0, fontSize: 11, color: '#9AA79C' }}>WhatsApp · Brasil</p>
                      </div>
                      {phone && <a href={`https://wa.me/${phone}`} target="_blank" rel="noopener noreferrer"
                        style={{ fontSize: 11, fontWeight: 700, padding: '4px 12px', borderRadius: 99, background: '#E8F4E6', color: '#35853F', textDecoration: 'none', transition: 'background 0.15s' }}
                      >Ligar</a>}
                    </div>
                  ) : (
                    <p style={{ fontSize: 12, color: '#9AA79C', fontStyle: 'italic', margin: 0 }}>Sem contato cadastrado</p>
                  )}
                  {form.email && (
                    <div style={{ marginTop: 8 }}>
                      <InfoRow label="E-mail"><a href={`mailto:${form.email}`} style={{ color: '#3E9849', textDecoration: 'none', fontSize: 12 }}>{form.email}</a></InfoRow>
                    </div>
                  )}
                </WarmCard>

                {/* SOBRE ESTE CONTATO card */}
                <WarmCard title="Sobre este contato">
                  <InfoRow label="Cadastrado">
                    <span>{format(new Date(lead.created_at), "d MMM yyyy", { locale: ptBR })}</span>
                  </InfoRow>
                  {form.origem && (
                    <InfoRow label="Origem">
                      <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 9px', borderRadius: 99, background: '#E8F4E6', color: '#35853F' }}>{form.origem}</span>
                    </InfoRow>
                  )}
                  <InfoRow label="Responsável">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      {lead.responsavel_avatar ? (
                        <img src={lead.responsavel_avatar} alt="" style={{ width: 20, height: 20, borderRadius: '50%', objectFit: 'cover' }} />
                      ) : (
                        <div style={{ width: 20, height: 20, borderRadius: '50%', background: '#D6EBD2', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                          <span style={{ fontSize: 9, fontWeight: 800, color: '#3E6B38' }}>{(responsavelNome ?? '?')[0]?.toUpperCase()}</span>
                        </div>
                      )}
                      <span>{responsavelNome ? responsavelNome.split(' ')[0] : 'Sem responsável'}</span>
                    </div>
                  </InfoRow>
                  {form.profissao && <InfoRow label="Profissão"><span>{form.profissao}</span></InfoRow>}
                  {(form.cidade || form.estado) && (
                    <InfoRow label="Local"><span>{[form.cidade, form.estado].filter(Boolean).join(', ')}</span></InfoRow>
                  )}
                  {lead.campanha_id && (
                    <InfoRow label="Campanha">
                      <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 99, background: '#EDE9FE', color: '#6D28D9' }}>origem: campanha</span>
                    </InfoRow>
                  )}
                  <InfoRow label="WhatsApp">
                    {waOptoutAt ? (
                      <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 99, background: '#FEE2E2', color: '#B91C1C' }}>Bloqueado em {format(new Date(waOptoutAt), "d MMM yyyy", { locale: ptBR })}</span>
                    ) : waOptinAt ? (
                      <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 99, background: '#DCFCE7', color: '#166534' }}>Autorizado desde {format(new Date(waOptinAt), "d MMM yyyy", { locale: ptBR })}</span>
                    ) : (
                      <button onClick={() => void handleRegisterOptin()}
                        style={{ fontSize: 11, color: '#3E9849', background: 'none', border: 'none', cursor: 'pointer', padding: 0, textDecoration: 'underline' }}>
                        Autorizar manualmente
                      </button>
                    )}
                  </InfoRow>
                </WarmCard>

                {temCampos && (
                  <WarmCard title="Informações">
                    <CamposLead funnelId={lead.funnel_id} estado={camposLead} />
                  </WarmCard>
                )}
              </>
            )}

            {/* ── Pacientes vinculados ── */}
            <div style={{ background: '#fff', border: '1px solid #EBE7DA', borderRadius: 16, padding: 14 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                <span style={{ fontSize: '10.5px', fontWeight: 800, letterSpacing: '0.09em', color: '#9AA79C', textTransform: 'uppercase' }}>Pacientes</span>
                {!addingContact && (
                  <button onClick={() => setAddingContact(true)} style={{ fontSize: '11.5px', fontWeight: 800, color: '#3E9849', background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}>+ Adicionar</button>
                )}
              </div>

              {addingContact && (
                <div style={{ border: '1px solid #CDE8CB', borderRadius: 14, padding: 12, background: '#E8F4E6', display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 8 }}>
                  <F label="Nome *" value={newContact.nome} onChange={v => setNewContact(c => ({ ...c, nome: v }))} />
                  <div className="flex gap-2">
                    <div className="flex-1">
                      <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 700, color: '#71856F', marginBottom: 4 }}>Relação</label>
                      <select value={newContact.relacao} onChange={e => setNewContact(c => ({ ...c, relacao: e.target.value as ContactRole }))} style={{ width: '100%', borderRadius: 11, border: '1px solid #EBE7DA', padding: '6px 10px', fontSize: 12, outline: 'none', background: '#fff', fontFamily: 'inherit', color: '#25402C' }}>
                        {Object.entries(CONTACT_ROLE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                      </select>
                    </div>
                    <div className="flex-1">
                      <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 700, color: '#71856F', marginBottom: 4 }}>Data de nascimento</label>
                      <input type="date" value={newContact.data_nascimento ?? ''} onChange={e => setNewContact(c => ({ ...c, data_nascimento: e.target.value }))}
                        style={{ width: '100%', borderRadius: 11, border: '1px solid #EBE7DA', padding: '6px 10px', fontSize: 12, outline: 'none', background: '#fff', fontFamily: 'inherit', color: '#25402C' }} />
                    </div>
                  </div>
                  <F label="Observações (alergias, condições...)" value={newContact.observacao ?? ''} onChange={v => setNewContact(c => ({ ...c, observacao: v }))} />
                  <div className="flex gap-2">
                    <button onClick={saveNewContact} disabled={!newContact.nome.trim()} style={{ flex: 1, padding: '6px', fontSize: 12, background: '#3E9849', color: '#fff', borderRadius: 11, border: 'none', cursor: 'pointer', fontWeight: 700 }}>Salvar</button>
                    <button onClick={() => { setAddingContact(false); setNewContact(emptyContact) }} style={{ flex: 1, padding: '6px', fontSize: 12, border: '1px solid #EBE7DA', borderRadius: 11, background: 'transparent', cursor: 'pointer', color: '#71856F' }}>Cancelar</button>
                  </div>
                </div>
              )}

              {contacts.length === 0 && !addingContact && (
                <p style={{ fontSize: 12, color: '#9AA79C', fontStyle: 'italic', margin: 0 }}>Nenhum paciente vinculado ainda</p>
              )}

              <div className="space-y-2">
                {contacts.map(c => {
                  const relacao = c.relacao ?? c.cargo
                  const relLabel = CONTACT_ROLE_LABELS[relacao as ContactRole] ?? relacao
                  const idade = calcIdade(c.data_nascimento)
                  return (
                    <div key={c.id} style={{ border: '1px solid #EBE7DA', borderRadius: 14, overflow: 'hidden', background: '#fff' }}>
                      {editingContactId === c.id ? (
                        <div style={{ padding: 12, background: '#E8F4E6', display: 'flex', flexDirection: 'column', gap: 8 }}>
                          <F label="Nome *" value={editContactDraft.nome ?? ''} onChange={v => setEditContactDraft(d => ({ ...d, nome: v }))} />
                          <div className="flex gap-2">
                            <div className="flex-1">
                              <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 700, color: '#71856F', marginBottom: 4 }}>Relação</label>
                              <select value={editContactDraft.relacao ?? 'filho'} onChange={e => setEditContactDraft(d => ({ ...d, relacao: e.target.value as ContactRole, cargo: e.target.value as ContactRole }))} style={{ width: '100%', borderRadius: 11, border: '1px solid #EBE7DA', padding: '6px 10px', fontSize: 12, outline: 'none', background: '#fff', fontFamily: 'inherit', color: '#25402C' }}>
                                {Object.entries(CONTACT_ROLE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                              </select>
                            </div>
                            <div className="flex-1">
                              <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 700, color: '#71856F', marginBottom: 4 }}>Data de nascimento</label>
                              <input type="date" value={editContactDraft.data_nascimento ?? ''} onChange={e => setEditContactDraft(d => ({ ...d, data_nascimento: e.target.value }))}
                                style={{ width: '100%', borderRadius: 11, border: '1px solid #EBE7DA', padding: '6px 10px', fontSize: 12, outline: 'none', background: '#fff', fontFamily: 'inherit', color: '#25402C' }} />
                            </div>
                          </div>
                          <F label="Observações" value={editContactDraft.observacao ?? ''} onChange={v => setEditContactDraft(d => ({ ...d, observacao: v }))} />
                          <div className="flex gap-2 pt-1">
                            <button onClick={saveContactEdit} style={{ flex: 1, padding: '4px', fontSize: 12, background: '#3E9849', color: '#fff', borderRadius: 11, border: 'none', cursor: 'pointer', fontWeight: 700 }}>Salvar</button>
                            <button onClick={() => setEditingContactId(null)} style={{ flex: 1, padding: '4px', fontSize: 12, border: '1px solid #EBE7DA', borderRadius: 11, background: 'transparent', cursor: 'pointer', color: '#71856F' }}>Cancelar</button>
                          </div>
                        </div>
                      ) : deletingContactId === c.id ? (
                        <div style={{ padding: 12, background: '#FDF1F2' }}>
                          <p style={{ fontSize: 12, color: '#C05B3A', fontWeight: 700, marginBottom: 8 }}>Excluir "{c.nome}"?</p>
                          <div className="flex gap-2">
                            <button onClick={() => deleteContact(c.id)} style={{ flex: 1, padding: '4px', fontSize: 12, background: '#C05B3A', color: '#fff', borderRadius: 11, border: 'none', cursor: 'pointer', fontWeight: 700 }}>Excluir</button>
                            <button onClick={() => setDeletingContactId(null)} style={{ flex: 1, padding: '4px', fontSize: 12, border: '1px solid #EBE7DA', borderRadius: 11, background: 'transparent', cursor: 'pointer', color: '#71856F' }}>Não</button>
                          </div>
                        </div>
                      ) : (
                        <div className="p-3 group">
                          <div className="flex items-start justify-between gap-1">
                            <div className="min-w-0 flex items-start gap-2">
                              <div>
                                <p style={{ fontSize: 12, fontWeight: 800, color: '#25402C' }}>{c.nome}</p>
                                <p style={{ fontSize: 11, color: '#71856F' }}>
                                  {relLabel}{idade !== null ? ` · ${idade} ano${idade !== 1 ? 's' : ''}` : ''}{c.data_nascimento ? ` (${formatDtNasc(c.data_nascimento)})` : ''}
                                </p>
                                {c.observacao && <p style={{ fontSize: 11, color: '#C87F1B', marginTop: 2, background: '#FCF3E4', borderRadius: 6, padding: '2px 6px', display: 'inline-block' }}>{c.observacao}</p>}
                              </div>
                            </div>
                            <div className="flex gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                              <button
                                onClick={() => { setEditingContactId(c.id); setEditContactDraft({ nome: c.nome, relacao: (c.relacao ?? c.cargo) as ContactRole, cargo: (c.relacao ?? c.cargo) as ContactRole, data_nascimento: c.data_nascimento, observacao: c.observacao }) }}
                                style={{ padding: 4, color: '#9AA79C', cursor: 'pointer', background: 'none', border: 'none' }}
                              >
                                <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" /></svg>
                              </button>
                              <button onClick={() => setDeletingContactId(c.id)} style={{ padding: 4, color: '#9AA79C', cursor: 'pointer', background: 'none', border: 'none' }}>
                                <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                              </button>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          </div>

          <div style={{ marginTop: 'auto', padding: '18px 22px', display: 'flex', flexDirection: 'column', gap: 4 }}>
            {statusAtual === 'aberto' ? (
              <button
                onClick={handleGanho}
                disabled={statusSaving}
                style={{
                  width: '100%', padding: 11, fontSize: 13, fontWeight: 800, color: '#fff',
                  background: '#3E9849', border: 'none', borderRadius: 12, cursor: statusSaving ? 'not-allowed' : 'pointer',
                  opacity: statusSaving ? 0.5 : 1, boxShadow: '0 5px 14px -6px rgba(62,152,73,0.55)', transition: 'background 0.15s',
                }}
                onMouseEnter={e => (e.currentTarget.style.background = '#35853F')}
                onMouseLeave={e => (e.currentTarget.style.background = '#3E9849')}
              >
                {statusSaving ? 'Salvando...' : 'Marcar como ganho'}
              </button>
            ) : (
              <>
                {statusAtual === 'ganho' && (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, padding: '6px 0', fontSize: 12, color: '#35853F', fontWeight: 700 }}>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                    Negócio ganho
                  </div>
                )}
                <button
                  onClick={handleReabrir}
                  disabled={statusSaving}
                  style={{ width: '100%', padding: 11, fontSize: 13, fontWeight: 800, color: '#3E9849', border: '1px solid #C8D9C4', borderRadius: 12, background: 'transparent', cursor: statusSaving ? 'not-allowed' : 'pointer', opacity: statusSaving ? 0.5 : 1, transition: 'background 0.15s' }}
                  onMouseEnter={e => (e.currentTarget.style.background = '#E8F4E6')}
                  onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
                >
                  {statusSaving ? 'Salvando...' : 'Reabrir negócio'}
                </button>
              </>
            )}
            {statusError && <p style={{ fontSize: 11, color: '#C4534A', textAlign: 'center', margin: 0 }}>{statusError}</p>}
          </div>
        </div>

        {/* ════ RIGHT PANEL ════ */}
        <div className="flex-1 flex flex-col min-w-0" style={{ background: '#F2EEE1' }}>

          {/* Header */}
          <div className="shrink-0" style={{ background: '#fff', borderBottom: '1px solid #E9E5D8', padding: '18px 28px 0' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
              <div style={{ minWidth: 0 }}>
                <h2 style={{ fontSize: 17, fontWeight: 900, margin: 0, color: '#25402C', display: 'flex', alignItems: 'center', gap: 8 }}>
                  Conversa com {pessoa.nome}
                  <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#3E9849', flexShrink: 0 }} />
                </h2>
                <p style={{ fontSize: '11.5px', fontWeight: 700, color: '#9AA79C', margin: '2px 0 0' }}>online agora</p>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                {/* Status no celular (o painel esquerdo fica oculto) */}
                <div className="sm:hidden" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  {statusAtual === 'aberto' && (
                    <button onClick={handleGanho} disabled={statusSaving} style={{ fontSize: 12, fontWeight: 600, color: '#35853F', background: 'none', border: 'none', cursor: 'pointer', padding: '4px 8px', borderRadius: 8 }}>
                      Ganho
                    </button>
                  )}
                  {statusAtual === 'aberto' && podeMarcarPerdido && (
                    <button onClick={openPerdaModal} style={{ fontSize: 12, color: '#C4534A', background: 'none', border: 'none', cursor: 'pointer', padding: '4px 8px', borderRadius: 8 }}>
                      Perdido
                    </button>
                  )}
                  {statusAtual !== 'aberto' && (
                    <button onClick={handleReabrir} disabled={statusSaving} style={{ fontSize: 12, fontWeight: 600, color: '#35853F', background: 'none', border: 'none', cursor: 'pointer', padding: '4px 8px', borderRadius: 8 }}>
                      Reabrir
                    </button>
                  )}
                  {podeArquivar && (
                    <button onClick={arquivado ? () => void handleDesarquivar() : openArqModal} disabled={statusSaving} style={{ fontSize: 12, color: '#5B6470', background: 'none', border: 'none', cursor: 'pointer', padding: '4px 8px', borderRadius: 8 }}>
                      {arquivado ? 'Desarquivar' : 'Arquivar'}
                    </button>
                  )}
                </div>
                <button
                  onClick={handleClose}
                  style={{ width: 34, height: 34, borderRadius: '50%', border: '1px solid #E9E5D8', background: 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', color: '#9AA79C', flexShrink: 0, transition: 'all 0.15s' }}
                  onMouseEnter={e => { e.currentTarget.style.color = '#C4534A'; e.currentTarget.style.borderColor = '#E8B4B0'; e.currentTarget.style.background = '#FDF1F2' }}
                  onMouseLeave={e => { e.currentTarget.style.color = '#9AA79C'; e.currentTarget.style.borderColor = '#E9E5D8'; e.currentTarget.style.background = 'transparent' }}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
            </div>

            {/* Tabs */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 22, overflowX: 'auto' }}>
              {TABS.map(t => {
                const disabled = DISABLED_TABS.has(t)
                function handleTabClick() {
                  if (disabled) return
                  setTab(t)
                }
                const isActive = tab === t
                return (
                  <button
                    key={t}
                    className={t === 'Informações' ? 'sm:hidden!' : undefined}
                    onClick={handleTabClick}
                    disabled={disabled}
                    title={disabled ? 'Em breve' : undefined}
                    style={{
                      fontSize: '12.5px', fontWeight: isActive ? 800 : 700, paddingBottom: 12, cursor: disabled ? 'not-allowed' : 'pointer',
                      color: disabled ? '#D4D0C3' : isActive ? '#3E9849' : '#9AA79C',
                      background: 'none', border: 'none', borderBottom: isActive ? '3px solid #3E9849' : '3px solid transparent',
                      display: 'flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap', transition: 'color 0.15s',
                    }}
                  >
                    {t}
                    {t === 'Tarefas' && pendingTasks > 0 && (
                      <span style={{ fontSize: 10, fontWeight: 800, minWidth: 18, textAlign: 'center', padding: '1px 6px', borderRadius: 999, background: '#FEF3E2', color: '#C87F1B' }}>{pendingTasks}</span>
                    )}
                    {t === 'Orçamentos' && quotes.length > 0 && (
                      <span style={{ fontSize: 10, fontWeight: 800, minWidth: 18, textAlign: 'center', padding: '1px 6px', borderRadius: 999, background: '#E8F4E6', color: '#35853F' }}>{quotes.length}</span>
                    )}
                    {t === 'Anotações' && notes.length > 0 && (
                      <span style={{ fontSize: 10, fontWeight: 800, minWidth: 18, textAlign: 'center', padding: '1px 6px', borderRadius: 999, background: '#F0EDE4', color: '#9AA79C' }}>{notes.length}</span>
                    )}
                    {t === 'Anexos' && anexos.anexos.length > 0 && (
                      <span style={{ fontSize: 10, fontWeight: 800, minWidth: 18, textAlign: 'center', padding: '1px 6px', borderRadius: 999, background: '#F0EDE4', color: '#9AA79C' }}>{anexos.anexos.length}</span>
                    )}
                  </button>
                )
              })}
            </div>
          </div>

          {/* Tab body */}
          <div className={`flex-1 ${tab === 'Atendimento' ? 'overflow-hidden flex flex-col' : 'overflow-y-auto'}`} style={{ padding: tab === 'Atendimento' ? 0 : '24px 28px 32px', background: '#F2EEE1' }}>

            {/* ═══ HISTÓRICO ═══ */}
            {tab === 'Histórico' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
                {timeline.length === 0 && (
                  <p style={{ fontSize: '13px', color: '#9AA79C', textAlign: 'center', padding: '48px 0' }}>Nenhuma atividade ainda</p>
                )}
                {timeline.map((item, idx) => {
                  const isLast = idx === timeline.length - 1
                  return (
                    <div key={`${item.kind}-${item.id}`} style={{ display: 'flex', gap: '14px' }}>
                      {/* icon + connector */}
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', flexShrink: 0 }}>
                        <div style={{ width: '34px', height: '34px', flexShrink: 0, borderRadius: '50%', background: '#E8F4E6', color: '#3E9849', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                          {item.kind === 'note' && <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"><path d="M7 8h10M7 12h4m1 8l-4-4H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-3l-4 4z"/></svg>}
                          {item.kind === 'task' && <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"><path d="M5 13l4 4L19 7"/></svg>}
                          {item.kind === 'resp' && <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"><path d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"/></svg>}
                          {item.kind === 'stage' && <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"><path d="M5 12h14M13 6l6 6-6 6"/></svg>}
                          {item.kind === 'evento' && <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"><path d="M20 7H4m16 0l-1 12a2 2 0 01-2 2H7a2 2 0 01-2-2L4 7m16 0V5a1 1 0 00-1-1H5a1 1 0 00-1 1v2m6 5h4"/></svg>}
                        </div>
                        {!isLast && <div style={{ flex: 1, width: '2px', background: '#E9E5D8', marginTop: '4px' }} />}
                      </div>

                      {/* content */}
                      <div style={{ flex: 1, paddingBottom: '4px' }}>
                        <div style={{ background: '#fff', border: '1px solid #EBE7DA', borderRadius: '13px', padding: '14px 16px' }}>
                          {item.kind === 'note' && (
                            <>
                              <p style={{ fontSize: '13.5px', color: '#35543B', marginBottom: '8px' }}>{item.note.autor?.full_name ?? '—'} adicionou uma anotação</p>
                              <p style={{ fontSize: '13.5px', color: '#35543B', whiteSpace: 'pre-wrap', margin: 0 }}>{item.note.conteudo}</p>
                            </>
                          )}
                          {item.kind === 'task' && (
                            <>
                              <p style={{ fontSize: '13.5px', color: '#35543B', marginBottom: '8px' }}>Tarefa concluída</p>
                              <p style={{ fontSize: '13.5px', color: '#9AA79C', textDecoration: 'line-through', margin: 0 }}>{item.task.titulo}</p>
                            </>
                          )}
                          {item.kind === 'resp' && (
                            <p style={{ fontSize: '13.5px', color: '#35543B', margin: 0 }}>
                              Responsável → <span style={{ fontWeight: 700, color: '#25402C' }}>{profiles.find(p => p.id === item.history.novo_responsavel_id)?.full_name ?? 'Nenhum'}</span>
                            </p>
                          )}
                          {item.kind === 'evento' && (() => {
                            const e = item.evento
                            const quem = e.autor_id
                              ? (profiles.find(p => p.id === e.autor_id)?.full_name ?? 'Alguém')
                              : e.tipo === 'desarquivado' ? 'Uma mensagem recebida' : 'O sistema'
                            return (
                              <>
                                <p style={{ fontSize: '13.5px', color: '#35543B', margin: e.detalhe ? '0 0 6px' : 0 }}>
                                  {quem} {e.tipo === 'arquivado' ? 'arquivou o negócio' : 'desarquivou o negócio'}
                                </p>
                                {e.detalhe && (
                                  <p style={{ fontSize: '12.5px', color: '#71856F', margin: 0 }}>
                                    {e.tipo === 'arquivado' ? 'Motivo' : 'Estava arquivado como'}: {e.detalhe}
                                  </p>
                                )}
                              </>
                            )
                          })()}
                          {item.kind === 'stage' && (() => {
                            const h       = item.stageHistory
                            const de      = h.de_stage
                            const para    = h.para_stage
                            const quemStr = h.movido_por_profile?.full_name ?? 'Automação'
                            return (
                              <>
                                <p style={{ fontSize: '13.5px', color: '#35543B', marginBottom: '10px' }}>{quemStr} moveu o contato</p>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '9px' }}>
                                  {de ? (
                                    <span style={{ fontSize: '12px', fontWeight: 700, padding: '3px 11px', borderRadius: '999px', background: '#F1EFE5', color: '#71856F' }}>{de.nome}</span>
                                  ) : (
                                    <span style={{ fontSize: '12px', fontWeight: 700, padding: '3px 11px', borderRadius: '999px', background: '#F1EFE5', color: '#71856F' }}>entrada</span>
                                  )}
                                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#9AA79C" strokeWidth="2.2"><path d="M5 12h14M13 6l6 6-6 6"/></svg>
                                  {para && (
                                    <span style={{ fontSize: '12px', fontWeight: 700, padding: '3px 11px', borderRadius: '999px', background: '#3E9849', color: '#fff' }}>{para.nome}</span>
                                  )}
                                </div>
                              </>
                            )
                          })()}
                        </div>
                        <p style={{ fontSize: '12px', color: '#9AA79C', marginTop: '7px' }}>
                          {format(new Date(item.ts), "d MMM 'às' HH:mm", { locale: ptBR })}
                        </p>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}

            {/* ═══ ANOTAÇÕES ═══ */}
            {tab === 'Anotações' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                {/* New note input with mention button */}
                <div style={{ position: 'relative' }}>
                  <div style={{ display: 'flex', gap: '12px', alignItems: 'stretch' }}>
                    <div style={{ flex: 1, position: 'relative' }}>
                      <textarea
                        ref={noteRef}
                        value={newNote}
                        onChange={e => setNewNote(e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) handleAddNote() }}
                        placeholder="Nova anotação… (Ctrl+Enter para salvar)"
                        rows={2}
                        style={{ width: '100%', border: '1px solid #EBE7DA', borderRadius: '13px', padding: '14px 42px 14px 16px', fontSize: '13.5px', color: '#25402C', resize: 'none', outline: 'none', fontFamily: 'inherit', minHeight: '54px', boxSizing: 'border-box' }}
                      />
                      <button
                        ref={mentionBtnRef}
                        onClick={() => { setShowMentionPicker(v => !v); setMentionFilter('') }}
                        title="Mencionar usuário"
                        style={{ position: 'absolute', right: 10, top: 10, width: 28, height: 28, borderRadius: 8, border: showMentionPicker ? '1px solid #3E9849' : '1px solid #EBE7DA', background: showMentionPicker ? '#E8F4E6' : '#FBFAF4', color: showMentionPicker ? '#3E9849' : '#9AA79C', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 14, fontWeight: 700, padding: 0 }}
                      >
                        @
                      </button>
                    </div>
                    <button
                      onClick={handleAddNote}
                      disabled={!newNote.trim() || addingNote}
                      style={{ alignSelf: 'center', background: '#3E9849', color: '#fff', borderRadius: '11px', padding: '11px 24px', fontSize: '13.5px', fontWeight: 700, border: 'none', cursor: addingNote ? 'wait' : 'pointer', boxShadow: '0 6px 16px -6px rgba(62,152,73,0.55)', opacity: !newNote.trim() || addingNote ? 0.5 : 1, transition: 'background 0.15s', whiteSpace: 'nowrap' }}
                      onMouseEnter={e => { if (newNote.trim() && !addingNote) e.currentTarget.style.background = '#35853F' }}
                      onMouseLeave={e => (e.currentTarget.style.background = '#3E9849')}
                    >
                      {addingNote ? '...' : 'Salvar'}
                    </button>
                  </div>
                  {showMentionPicker && (
                    <div style={{ position: 'absolute', top: '100%', left: 0, marginTop: 4, background: '#fff', border: '1px solid #EBE7DA', borderRadius: 12, boxShadow: '0 4px 16px rgba(0,0,0,0.12)', zIndex: 50, width: 280, overflow: 'hidden' }}>
                      <div style={{ padding: '8px 10px', borderBottom: '1px solid #F3F4F6' }}>
                        <input
                          autoFocus
                          value={mentionFilter}
                          onChange={e => setMentionFilter(e.target.value)}
                          placeholder="Buscar usuário..."
                          style={{ width: '100%', border: '1px solid #EBE7DA', borderRadius: 8, padding: '6px 10px', fontSize: 12, outline: 'none', fontFamily: 'inherit', boxSizing: 'border-box' }}
                        />
                      </div>
                      <div style={{ maxHeight: 200, overflowY: 'auto' }}>
                        {filteredMentionProfiles.length === 0 && (
                          <p style={{ fontSize: 12, color: '#9AA79C', textAlign: 'center', padding: '12px 0' }}>Nenhum usuário encontrado</p>
                        )}
                        {filteredMentionProfiles.map(p => (
                          <button key={p.id} onClick={() => insertMention(p)}
                            style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', border: 'none', background: 'transparent', cursor: 'pointer', textAlign: 'left', transition: 'background 0.1s' }}
                            onMouseEnter={e => (e.currentTarget.style.background = '#E8F4E6')}
                            onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
                          >
                            <div style={{ width: 26, height: 26, borderRadius: '50%', background: '#3E9849', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, fontWeight: 700, flexShrink: 0 }}>
                              {(p.full_name ?? '?')[0].toUpperCase()}
                            </div>
                            <div style={{ minWidth: 0 }}>
                              <span style={{ fontSize: 12.5, fontWeight: 600, color: '#25402C', display: 'block' }}>{displayName(p)}</span>
                              {p.apelido && <span style={{ fontSize: 10, color: '#9AA79C' }}>{p.full_name}</span>}
                            </div>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {notes.length === 0 && <p style={{ fontSize: '13px', color: '#9AA79C', textAlign: 'center', padding: '32px 0' }}>Nenhuma anotação ainda</p>}

                {notes.map(note => {
                  const isEditing  = editingNoteId  === note.id
                  const isDeleting = deletingNoteId === note.id
                  const isOwn      = note.autor_id  === currentUser.id
                  const authorInitial = (note.autor?.full_name ?? '?')[0].toUpperCase()
                  return (
                    <div key={note.id} className="group" style={{ background: '#fff', border: `1px solid ${isEditing ? '#CDE8CB' : '#EBE7DA'}`, borderRadius: '14px', padding: '20px 22px' }}>
                      {isEditing ? (
                        <>
                          <textarea autoFocus value={editNoteText} onChange={e => setEditNoteText(e.target.value)} rows={4} style={{ width: '100%', border: '1px solid #CDE8CB', borderRadius: '11px', padding: '11px 14px', fontSize: '13.5px', color: '#25402C', resize: 'none', outline: 'none', fontFamily: 'inherit', boxSizing: 'border-box', marginBottom: '12px' }} />
                          <div style={{ display: 'flex', gap: '8px' }}>
                            <button onClick={() => handleSaveNote(note.id)} disabled={!editNoteText.trim()} style={{ flex: 1, padding: '9px', fontSize: '13px', fontWeight: 700, background: '#3E9849', color: '#fff', border: 'none', borderRadius: '10px', cursor: 'pointer' }}>Salvar</button>
                            <button onClick={() => setEditingNoteId(null)} style={{ flex: 1, padding: '9px', fontSize: '13px', fontWeight: 600, background: 'transparent', color: '#35543B', border: '1px solid #EBE7DA', borderRadius: '10px', cursor: 'pointer' }}>Cancelar</button>
                          </div>
                        </>
                      ) : isDeleting ? (
                        <>
                          <p style={{ fontSize: '13px', fontWeight: 700, color: '#C05B3A', marginBottom: '12px' }}>Excluir esta anotação?</p>
                          <div style={{ display: 'flex', gap: '8px' }}>
                            <button onClick={() => handleDeleteNote(note.id)} style={{ flex: 1, padding: '9px', fontSize: '13px', fontWeight: 700, background: '#C05B3A', color: '#fff', border: 'none', borderRadius: '10px', cursor: 'pointer' }}>Excluir</button>
                            <button onClick={() => setDeletingNoteId(null)} style={{ flex: 1, padding: '9px', fontSize: '13px', fontWeight: 600, background: 'transparent', color: '#35543B', border: '1px solid #EBE7DA', borderRadius: '10px', cursor: 'pointer' }}>Cancelar</button>
                          </div>
                        </>
                      ) : (
                        <>
                          {/* Author header */}
                          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '12px' }}>
                            <div style={{ width: '28px', height: '28px', borderRadius: '50%', background: '#3E9849', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '11px', fontWeight: 700, flexShrink: 0 }}>
                              {authorInitial}
                            </div>
                            <span style={{ fontSize: '12.5px', fontWeight: 700, color: '#35543B' }}>{note.autor?.full_name ?? '—'}</span>
                            <span style={{ fontSize: '12px', color: '#9AA79C' }}>· {format(new Date(note.created_at), "d MMM 'às' HH:mm", { locale: ptBR })}{note.editado_em ? ' (editado)' : ''}</span>
                          </div>
                          {/* Content with @mention highlights */}
                          <p style={{ fontSize: '13.5px', lineHeight: 1.65, color: '#35543B', margin: 0, whiteSpace: 'pre-wrap' }}>
                            {note.conteudo.split(/(@\S+)/g).map((part, i) =>
                              part.startsWith('@') ? <span key={i} style={{ color: '#1E86C0', fontWeight: 600 }}>{part}</span> : part
                            )}
                          </p>
                          {/* Actions */}
                          {isOwn && (
                            <div className="opacity-0 group-hover:opacity-100 transition-opacity" style={{ display: 'flex', gap: '6px', marginTop: '12px', justifyContent: 'flex-end' }}>
                              <button onClick={() => { setEditingNoteId(note.id); setEditNoteText(note.conteudo) }} style={{ padding: '4px 8px', fontSize: '11.5px', fontWeight: 600, color: '#1E86C0', background: 'transparent', border: '1px solid #EBE7DA', borderRadius: '7px', cursor: 'pointer' }}>Editar</button>
                              <button onClick={() => setDeletingNoteId(note.id)} style={{ padding: '4px 8px', fontSize: '11.5px', fontWeight: 600, color: '#C05B3A', background: 'transparent', border: '1px solid #E8B4B0', borderRadius: '7px', cursor: 'pointer' }}>Excluir</button>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  )
                })}
              </div>
            )}

            {/* ═══ TAREFAS ═══ */}
            {tab === 'Tarefas' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                {/* Add task form */}
                <div style={{ background: '#fff', border: '1px solid #EBE7DA', borderRadius: '14px', padding: '20px 22px' }}>
                  <p style={{ fontSize: '12.5px', fontWeight: 700, color: '#35543B', marginBottom: '8px' }}>Tarefa <span style={{ color: '#C05B3A' }}>*</span></p>
                  <input
                    type="text"
                    value={newTask.titulo}
                    onChange={e => setNewTask(t => ({ ...t, titulo: e.target.value }))}
                    placeholder="Descreva a tarefa…"
                    style={{ width: '100%', border: '1px solid #EBE7DA', borderRadius: '11px', padding: '11px 14px', fontSize: '13.5px', color: '#25402C', outline: 'none', fontFamily: 'inherit', marginBottom: '14px', boxSizing: 'border-box' }}
                  />
                  <div style={{ display: 'flex', gap: '14px', marginBottom: '16px' }}>
                    <div style={{ flex: 1 }}>
                      <DateTimePicker
                        label="Prazo"
                        value={newTask.data_limite}
                        onChange={v => setNewTask(t => ({ ...t, data_limite: v }))}
                      />
                    </div>
                    <div style={{ flex: 1 }}>
                      <p style={{ fontSize: '12.5px', fontWeight: 700, color: '#35543B', marginBottom: '8px' }}>Responsável</p>
                      <select
                        value={newTask.responsavel_id}
                        onChange={e => setNewTask(t => ({ ...t, responsavel_id: e.target.value }))}
                        style={{ width: '100%', border: '1px solid #EBE7DA', borderRadius: '11px', padding: '11px 14px', fontSize: '13.5px', color: '#25402C', outline: 'none', fontFamily: 'inherit', background: '#fff', boxSizing: 'border-box' }}
                      >
                        {profiles.map(p => <option key={p.id} value={p.id}>{p.full_name}</option>)}
                      </select>
                    </div>
                  </div>
                  <button
                    onClick={handleAddTask}
                    disabled={!newTask.titulo.trim()}
                    style={{ width: '100%', padding: '12px', fontSize: '13.5px', fontWeight: 700, color: '#fff', background: '#3E9849', border: 'none', borderRadius: '11px', cursor: !newTask.titulo.trim() ? 'not-allowed' : 'pointer', opacity: !newTask.titulo.trim() ? 0.5 : 1, boxShadow: '0 6px 16px -6px rgba(62,152,73,0.55)', transition: 'background 0.15s' }}
                    onMouseEnter={e => { if (newTask.titulo.trim()) e.currentTarget.style.background = '#35853F' }}
                    onMouseLeave={e => (e.currentTarget.style.background = '#3E9849')}
                  >
                    Adicionar tarefa
                  </button>
                </div>

                {tasks.length === 0 && <p style={{ fontSize: '13px', color: '#9AA79C', textAlign: 'center', padding: '32px 0' }}>Nenhuma tarefa ainda</p>}

                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  {tasks.map((task) => {
                    const overdue = !task.concluida && task.data_limite && new Date(task.data_limite) < new Date()
                    return (
                      <div key={task.id} className="group" style={{ display: 'flex', alignItems: 'flex-start', gap: '13px', background: task.concluida ? '#FBFAF4' : '#fff', border: `1px solid ${task.concluida ? '#E9E5D8' : '#EBE7DA'}`, borderRadius: '13px', padding: '15px 17px' }}>
                        {/* Checkbox */}
                        <button onClick={() => handleToggleTask(task)} style={{ flexShrink: 0, marginTop: '1px', background: 'none', border: 'none', padding: 0, cursor: 'pointer' }}>
                          {task.concluida ? (
                            <div style={{ width: '20px', height: '20px', borderRadius: '6px', background: '#3E9849', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="3"><path d="M5 12l5 5 9-10"/></svg>
                            </div>
                          ) : (
                            <div style={{ width: '20px', height: '20px', borderRadius: '6px', border: '2px solid #C9C3B2' }} />
                          )}
                        </button>

                        {/* Content */}
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <p style={{ fontSize: '14px', fontWeight: 700, color: task.concluida ? '#9AA79C' : '#25402C', textDecoration: task.concluida ? 'line-through' : 'none', margin: 0 }}>{task.titulo}</p>
                          {task.observacao_conclusao && (
                            <p style={{ fontSize: '12px', color: '#71856F', fontStyle: 'italic', margin: '4px 0 0', background: '#FBFAF4', padding: '5px 8px', borderRadius: '6px', borderLeft: '3px solid #CDE8CB' }}>
                              {task.observacao_conclusao}
                            </p>
                          )}
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '5px' }}>
                            {task.data_limite && (
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '12px', fontWeight: overdue ? 700 : 400, color: overdue ? '#C05B3A' : '#9AA79C' }}>
                                {overdue && <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M10.3 3.9L1.8 18a2 2 0 001.7 3h17a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0zM12 9v4M12 17h.01"/></svg>}
                                {format(paraHorarioBR(new Date(task.data_limite)), "d MMM 'às' HH:mm", { locale: ptBR })}
                              </span>
                            )}
                            {task.responsavel && <span style={{ fontSize: '12px', color: '#9AA79C' }}>{task.responsavel.full_name}</span>}
                          </div>
                        </div>

                        {/* Delete */}
                        {deletingTaskId === task.id ? (
                          <div style={{ display: 'flex', gap: '6px', flexShrink: 0 }}>
                            <button onClick={() => handleDeleteTask(task.id)} style={{ fontSize: '11.5px', padding: '4px 10px', background: '#C05B3A', color: '#fff', border: 'none', borderRadius: '7px', cursor: 'pointer', fontWeight: 700 }}>Excluir</button>
                            <button onClick={() => setDeletingTaskId(null)} style={{ fontSize: '11.5px', padding: '4px 10px', background: 'transparent', color: '#35543B', border: '1px solid #EBE7DA', borderRadius: '7px', cursor: 'pointer' }}>Não</button>
                          </div>
                        ) : (
                          (!isAtendente || !task.responsavel_id || task.responsavel_id === currentUser.id) ? (
                            <button onClick={() => setDeletingTaskId(task.id)} className="opacity-0 group-hover:opacity-100 transition-opacity" style={{ flexShrink: 0, background: 'none', border: 'none', padding: '2px', cursor: 'pointer', color: '#C9C3B2' }}
                              onMouseEnter={e => (e.currentTarget.style.color = '#C05B3A')}
                              onMouseLeave={e => (e.currentTarget.style.color = '#C9C3B2')}
                            >
                              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
                            </button>
                          ) : null
                        )}
                      </div>
                    )
                  })}
                </div>
              </div>
            )}

            {/* ═══ ORÇAMENTOS ═══ */}
            {tab === 'Orçamentos' && (() => {
              const fmtBRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })

              async function handleCopyLink(q: LeadQuote) {
                const url = linkDoOrcamento(q)
                if (q.status === 'rascunho') {
                  const r = await fetch('/api/orcamento/respond', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ quote_id: q.id, status: 'enviado' }),
                  })
                  if (r.ok) setQuotes(prev => prev.map(x => x.id === q.id ? { ...x, status: 'enviado' as QuoteStatus } : x))
                }
                await navigator.clipboard.writeText(url)
                setCopiedQuoteId(q.id)
                setTimeout(() => setCopiedQuoteId(null), 2000)
              }

              return (
                <div className="space-y-3">
                  {envioQuote && (
                    <EnviarOrcamentoDialog
                      quote={{ id: envioQuote.id, numero: envioQuote.numero, token_publico: envioQuote.token_publico, codigo: envioQuote.codigo, nome: envioQuote.paciente_nome || lead.nome }}
                      onClose={() => setEnvioQuote(null)}
                      onEnviado={novoStatus => {
                        const id = envioQuote.id
                        setQuotes(prev => prev.map(x => x.id === id ? { ...x, status: novoStatus } : x))
                        setEnvioQuote(null)
                        setEnviadoQuoteId(id)
                        setTimeout(() => setEnviadoQuoteId(null), 3000)
                      }}
                    />
                  )}
                  {/* Botão novo orçamento — pré-seleciona lead ou cliente */}
                  <button
                    onClick={() => setNovoOrcamento(true)}
                    style={{ width: '100%', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', background: '#3E9849', color: '#fff', borderRadius: '12px', padding: '13px', fontSize: '14px', fontWeight: 700, textDecoration: 'none', boxShadow: '0 6px 16px -6px rgba(62,152,73,0.55)', transition: 'background 0.15s' }}
                    onMouseEnter={e => (e.currentTarget.style.background = '#35853F')}
                    onMouseLeave={e => (e.currentTarget.style.background = '#3E9849')}
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4"><path d="M12 5v14M5 12h14"/></svg>
                    Novo orçamento
                  </button>
                  {novoOrcamento && (
                    <NovoOrcamentoRapido
                      leadId={lead.id}
                      onClose={() => setNovoOrcamento(false)}
                      onSaved={q => setQuotes(prev => [q, ...prev])}
                    />
                  )}

                  {!quotesLoaded && (
                    <p style={{ fontSize: 12, color: '#9AA79C', textAlign: 'center', padding: '32px 0' }}>Carregando...</p>
                  )}

                  {quotesLoaded && quotes.length === 0 && (
                    <div className="flex flex-col items-center justify-center py-12 text-center gap-2">
                      <div style={{ width: 40, height: 40, borderRadius: '50%', background: '#F1EFE5', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                        <svg width="20" height="20" fill="none" stroke="#9AA79C" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5}
                            d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                        </svg>
                      </div>
                      <p style={{ fontSize: 13, color: '#9AA79C' }}>Nenhum orçamento ainda</p>
                    </div>
                  )}

                  {quotesLoaded && quotes.map(q => (
                    <div
                      key={q.id}
                      style={{ display: 'flex', alignItems: 'center', gap: '14px', background: '#fff', border: '1px solid #EBE7DA', borderRadius: '14px', padding: '15px 18px', transition: 'border-color 0.15s, box-shadow 0.15s' }}
                      onMouseEnter={e => { e.currentTarget.style.borderColor = '#CDE8CB'; e.currentTarget.style.boxShadow = '0 6px 16px -10px rgba(37,64,44,0.15)' }}
                      onMouseLeave={e => { e.currentTarget.style.borderColor = '#EBE7DA'; e.currentTarget.style.boxShadow = 'none' }}
                    >
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '6px' }}>
                          <span style={{ fontSize: '12.5px', fontWeight: 700, color: '#9AA79C', fontFamily: 'monospace' }}>
                            #{String(q.numero ?? 0).padStart(4, '0')}
                          </span>
                          <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${QUOTE_STATUS_COLORS[q.status]}`} style={{ fontSize: '12px', fontWeight: 700, padding: '3px 12px', borderRadius: '999px' }}>
                            {QUOTE_STATUS_LABELS[q.status]}
                          </span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'baseline', gap: '10px' }}>
                          <span style={{ fontSize: '17px', fontWeight: 800, color: '#25402C' }}>
                            {q.total_calculado != null ? fmtBRL.format(q.total_calculado) : '—'}
                          </span>
                          <span style={{ fontSize: '12.5px', color: '#9AA79C' }}>
                            {new Date(q.criado_em).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' })}
                          </span>
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: '12px', color: '#9AA79C', flexShrink: 0 }}>
                        <button
                          onClick={() => setEnvioQuote(q)}
                          title={enviadoQuoteId === q.id ? 'Enviado no WhatsApp!' : 'Enviar PDF no WhatsApp do cliente'}
                          style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: enviadoQuoteId === q.id ? '#3E9849' : '#9AA79C', transition: 'color 0.15s' }}
                          onMouseEnter={e => (e.currentTarget.style.color = enviadoQuoteId === q.id ? '#3E9849' : '#25D366')}
                          onMouseLeave={e => (e.currentTarget.style.color = enviadoQuoteId === q.id ? '#3E9849' : '#9AA79C')}
                        >
                          {enviadoQuoteId === q.id ? (
                            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M5 13l4 4L19 7"/></svg>
                          ) : (
                            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8"/></svg>
                          )}
                        </button>
                        <button
                          onClick={() => handleCopyLink(q)}
                          title={copiedQuoteId === q.id ? 'Copiado!' : 'Copiar link do paciente'}
                          style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: copiedQuoteId === q.id ? '#3E9849' : '#9AA79C', transition: 'color 0.15s' }}
                          onMouseEnter={e => (e.currentTarget.style.color = copiedQuoteId === q.id ? '#3E9849' : '#35543B')}
                          onMouseLeave={e => (e.currentTarget.style.color = copiedQuoteId === q.id ? '#3E9849' : '#9AA79C')}
                        >
                          {copiedQuoteId === q.id ? (
                            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M5 13l4 4L19 7"/></svg>
                          ) : (
                            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 012-2h10"/></svg>
                          )}
                        </button>
                        <a
                          href={`/orcamento?quote_id=${q.id}`}
                          title="Editar orçamento"
                          style={{ color: '#9AA79C', transition: 'color 0.15s' }}
                          onMouseEnter={e => (e.currentTarget.style.color = '#35543B')}
                          onMouseLeave={e => (e.currentTarget.style.color = '#9AA79C')}
                        >
                          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18.5 2.5a2.1 2.1 0 013 3L12 15l-4 1 1-4z"/><path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"/></svg>
                        </a>
                      </div>
                    </div>
                  ))}
                </div>
              )
            })()}

            {tab === 'Informações' && (
              <div style={{ background: '#fff', border: '1px solid #EBE7DA', borderRadius: 16, padding: 14 }}>
                <CamposLead funnelId={lead.funnel_id} estado={camposLead} />
              </div>
            )}

            {tab === 'Anexos' && (
              <LeadAnexos
                leadId={lead.id}
                estado={anexos}
                currentUserId={currentUser.id}
                isGestor={isPerfilGestor(currentUser.perfil)}
              />
            )}

            {/* ═══ ATENDIMENTO ═══ */}
            {tab === 'Atendimento' && (() => {
              // Sem telefone cadastrado
              if (!pessoa.telefone) return (
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '64px 0', gap: '16px', textAlign: 'center' }}>
                  <div style={{ width: '58px', height: '58px', borderRadius: '16px', background: '#E8F4E6', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#3E9849' }}>
                    <svg width="27" height="27" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M21 11.5a8.5 8.5 0 0 1-12 7.7L3 21l1.8-6A8.5 8.5 0 1 1 21 11.5z"/></svg>
                  </div>
                  <div>
                    <p style={{ fontSize: '15px', fontWeight: 800, color: '#35543B', margin: '0 0 6px' }}>Telefone não cadastrado</p>
                    <p style={{ fontSize: '13px', color: '#9AA79C', margin: 0 }}>Cadastre um telefone para iniciar o atendimento via WhatsApp</p>
                  </div>
                  <button
                    onClick={() => { setTab('Histórico'); setEditing(true) }}
                    style={{ padding: '10px 24px', fontSize: '13.5px', fontWeight: 700, background: '#3E9849', color: '#fff', border: 'none', borderRadius: '11px', cursor: 'pointer', boxShadow: '0 6px 16px -6px rgba(62,152,73,0.55)' }}
                  >
                    Editar dados
                  </button>
                </div>
              )

              // Carregando
              if (!waLoaded) return (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '64px 0', color: '#9AA79C', fontSize: '13px' }}>
                  Carregando conversa…
                </div>
              )

              // Sem conversa ainda
              if (!waConversation) return (
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '64px 0', gap: '16px', textAlign: 'center' }}>
                  <div style={{ width: '58px', height: '58px', borderRadius: '16px', background: '#E8F4E6', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#3E9849' }}>
                    <svg width="27" height="27" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M21 11.5a8.5 8.5 0 0 1-12 7.7L3 21l1.8-6A8.5 8.5 0 1 1 21 11.5z"/></svg>
                  </div>
                  <div>
                    <p style={{ fontSize: '15px', fontWeight: 800, color: '#35543B', margin: '0 0 6px' }}>Nenhuma conversa ainda</p>
                    <p style={{ fontSize: '13px', color: '#9AA79C', margin: 0, maxWidth: '280px' }}>Quando este contato enviar uma mensagem para o WhatsApp, a conversa aparecerá aqui automaticamente.</p>
                  </div>
                </div>
              )

              // Chat
              return (
                <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, overflow: 'hidden' }}>
                  {/* Conv header: status + agent + actions */}
                  {waConversation && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 16px', borderBottom: '1px solid #E5E7EB', background: '#fff', flexShrink: 0 }}>
                      <span style={{
                        fontSize: 10, fontWeight: 700, padding: '2px 8px', borderRadius: 6,
                        background: waConversation.status === 'resolved' ? '#F3F4F6' : waConversation.status === 'pending' ? '#FEF3C7' : '#E8F4E6',
                        color: waConversation.status === 'resolved' ? '#6B7280' : waConversation.status === 'pending' ? '#B45309' : '#2C7233',
                      }}>
                        {waConversation.status === 'resolved' ? 'Resolvido' : waConversation.status === 'pending' ? 'Pendente' : 'Aberto'}
                      </span>

                      {/* Agent picker */}
                      <div style={{ position: 'relative' }}>
                        <button
                          onClick={() => setWaShowAgentPicker(v => !v)}
                          style={{ fontSize: 11, fontWeight: 600, padding: '3px 10px', borderRadius: 99, border: '1px solid #E5E7EB', cursor: 'pointer', background: '#fff', color: '#6B7280', display: 'flex', alignItems: 'center', gap: 4 }}
                        >
                          <svg width="10" height="10" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" /></svg>
                          {profiles.find(p => p.id === waConversation.assigned_to)?.full_name?.split(' ')[0] ?? 'Atribuir'}
                          <svg width="8" height="8" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M19 9l-7 7-7-7" /></svg>
                        </button>
                        {waShowAgentPicker && (
                          <div style={{ position: 'absolute', top: 'calc(100% + 4px)', left: 0, background: '#fff', border: '1px solid #E5E7EB', borderRadius: 10, boxShadow: '0 4px 16px rgba(0,0,0,0.10)', zIndex: 50, minWidth: 170, overflow: 'hidden' }}>
                            <button
                              onClick={async () => {
                                await supabase.from('wa_conversations').update({ assigned_to: null }).eq('id', waConversation.id)
                                if (lead.id) await supabase.from('leads').update({ responsavel_id: null }).eq('id', lead.id)
                                setWaConversation(prev => prev ? { ...prev, assigned_to: null } : prev)
                                onLeadPatched?.({ responsavel_id: null, responsavel_nome: null, responsavel_avatar: null })
                                setWaShowAgentPicker(false)
                              }}
                              style={{ width: '100%', textAlign: 'left', padding: '8px 12px', fontSize: 12, border: 'none', cursor: 'pointer', background: '#fff', color: '#9CA3AF', display: 'block' }}
                            >
                              Sem agente
                            </button>
                            {profiles.map(p => (
                              <button
                                key={p.id}
                                onClick={async () => {
                                  await supabase.from('wa_conversations').update({ assigned_to: p.id }).eq('id', waConversation.id)
                                  if (lead.id) await supabase.from('leads').update({ responsavel_id: p.id }).eq('id', lead.id)
                                  setWaConversation(prev => prev ? { ...prev, assigned_to: p.id } : prev)
                                  onLeadPatched?.({ responsavel_id: p.id, responsavel_nome: p.full_name, responsavel_avatar: p.avatar_url ?? null })
                                  setWaShowAgentPicker(false)
                                }}
                                style={{ width: '100%', textAlign: 'left', padding: '8px 12px', fontSize: 12, fontWeight: waConversation.assigned_to === p.id ? 700 : 400, border: 'none', cursor: 'pointer', background: waConversation.assigned_to === p.id ? '#F3F4F6' : '#fff', color: '#1a1a1a', display: 'block' }}
                              >
                                {p.full_name}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>

                      <div style={{ flex: 1 }} />
                      {waConversation.status === 'resolved' ? (
                        <button
                          onClick={async () => {
                            const { error } = await supabase.from('wa_conversations').update({ status: 'open' }).eq('id', waConversation.id)
                            if (error) { alert('Não foi possível reabrir a conversa'); return }
                            setWaConversation(prev => prev ? { ...prev, status: 'open' } : prev)
                          }}
                          style={{ fontSize: 11, fontWeight: 700, padding: '4px 12px', borderRadius: 8, border: '1px solid #E5E7EB', background: '#fff', cursor: 'pointer', color: '#3E9849', display: 'flex', alignItems: 'center', gap: 4 }}
                        >
                          <svg width="11" height="11" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>
                          Reabrir
                        </button>
                      ) : (
                        <button
                          onClick={async () => {
                            // Passa pelo servidor para disparar a automação "conversa resolvida"
                            const res = await fetch('/api/whatsapp/resolve', {
                              method: 'POST', headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({ conversation_id: waConversation.id }),
                            })
                            if (!res.ok) { alert('Não foi possível resolver a conversa'); return }
                            setWaConversation(prev => prev ? { ...prev, status: 'resolved' } : prev)
                          }}
                          style={{ fontSize: 11, fontWeight: 700, padding: '4px 12px', borderRadius: 8, border: '1px solid #E5E7EB', background: '#fff', cursor: 'pointer', color: '#6B7280', display: 'flex', alignItems: 'center', gap: 4 }}
                        >
                          <svg width="11" height="11" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" /></svg>
                          Resolver
                        </button>
                      )}
                    </div>
                  )}
                  {/* Tags */}
                  {waConversation && (
                    <TagsBar
                      alvo={{ tipo: 'conversa', id: waConversation.id }}
                      tags={waConvTags}
                      unitTags={tagsDeConversa}
                      onTagAdded={tag => setWaConvTags(prev => [...prev, tag])}
                      onTagRemoved={tagId => setWaConvTags(prev => prev.filter(t => t.id !== tagId))}
                    />
                  )}
                  {/* Messages */}
                  <div ref={rolagemWaRef} style={{ flex: 1, overflowY: 'auto', padding: '16px 16px 8px', display: 'flex', flexDirection: 'column', gap: 6, background: '#F2EEE1' }}>
                    {waRenderItems.map(item => {
                      if ('kind' in item && item.kind === 'date') {
                        return (
                          <div key={item.key} style={{ display: 'flex', justifyContent: 'center', margin: '8px 0' }}>
                            <span style={{ fontSize: '10.5px', fontWeight: 800, color: '#9AA79C', background: '#fff', borderRadius: 99, padding: '3px 14px', border: '1px solid #EBE7DA' }}>{item.label}</span>
                          </div>
                        )
                      }
                      if ('kind' in item && item.kind === 'internal_note') {
                        const authorName = profiles.find(p => p.id === item.author_id)?.full_name ?? 'Agente'
                        return (
                          <div key={`note-${item.id}`} style={{ display: 'flex', justifyContent: 'center', margin: '4px 16px' }}>
                            <div style={{ background: '#FBF3D9', border: '1px dashed #E4D194', borderRadius: 12, padding: '8px 14px', maxWidth: '80%' }}>
                              <p style={{ margin: '0 0 2px', fontSize: '10px', fontWeight: 700, color: '#B8981E' }}>{authorName}</p>
                              <p style={{ margin: 0, fontSize: '11.5px', color: '#8A733A', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{item.content}</p>
                              <p style={{ margin: '2px 0 0', fontSize: '9.5px', color: '#C4A93D', textAlign: 'right' }}>{format(new Date(item.created_at), 'HH:mm')}</p>
                            </div>
                          </div>
                        )
                      }
                      const msg = item as WaMessage
                      if (msg.type === 'reaction') return null
                      const isOut = msg.direction === 'outbound'
                      const failed = isOut && msg.status === 'failed'
                      const isNote = msg.type === 'note'
                      if (isNote) {
                        return (
                          <div key={msg.id} style={{ display: 'flex', justifyContent: 'center', margin: '4px 16px' }}>
                            <div style={{ background: '#FBF3D9', border: '1px dashed #E4D194', borderRadius: 12, padding: '8px 14px', maxWidth: '80%' }}>
                              <p style={{ margin: 0, fontSize: '11.5px', color: '#8A733A', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{msg.content}</p>
                            </div>
                          </div>
                        )
                      }
                      return (() => {
                        const quotedMsg = msg.reply_to_wa_message_id ? waMsgByWaId.get(msg.reply_to_wa_message_id) : undefined
                        const hovered = waHoveredMsgId === msg.id
                        return (
                          <div
                            key={msg.id}
                            style={{ display: 'flex', flexDirection: 'column', alignItems: isOut ? 'flex-end' : 'flex-start', position: 'relative' }}
                            onMouseEnter={() => setWaHoveredMsgId(msg.id)}
                            onMouseLeave={() => setWaHoveredMsgId(null)}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexDirection: isOut ? 'row' : 'row-reverse', maxWidth: '75%' }}>
                              {/* Reply button — esconde para mensagens falhadas */}
                              {!failed && (
                              <button
                                onClick={() => setWaReplyTo(msg)}
                                title="Responder"
                                style={{
                                  opacity: hovered ? 1 : 0,
                                  transition: 'opacity 0.15s',
                                  background: 'rgba(255,255,255,0.85)',
                                  border: '1px solid #E9E5D8',
                                  borderRadius: 99,
                                  width: 26, height: 26,
                                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                                  cursor: 'pointer', flexShrink: 0,
                                }}
                              >
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#6B7F6B" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="9 17 4 12 9 7" /><path d="M20 18v-2a4 4 0 0 0-4-4H4" /></svg>
                              </button>
                              )}
                              {/* Bubble */}
                              <div style={{
                                background:   failed ? '#F6DFD5' : isOut ? '#DCF0D3' : '#fff',
                                borderRadius: isOut ? '16px 4px 16px 16px' : '4px 16px 16px 16px',
                                padding:      '8px 12px',
                                boxShadow:    '0 1px 2px rgba(37,64,44,0.07)',
                                border:       failed ? '1px solid #E8B4B0' : isOut ? 'none' : '1px solid #EBE7DA',
                                minWidth: 0, flex: '0 1 auto',
                              }}>
                                {quotedMsg && (
                                  <div style={{
                                    background: isOut ? 'rgba(37,64,44,0.08)' : 'rgba(62,152,73,0.08)',
                                    borderLeft: '3px solid #3E9849',
                                    borderRadius: 6, padding: '5px 10px', marginBottom: 6,
                                  }}>
                                    <span style={{ fontSize: 11, fontWeight: 600, color: '#3E9849' }}>
                                      {quotedMsg.direction === 'outbound' ? 'Você' : (pessoa.nome || 'Contato')}
                                    </span>
                                    <p style={{ margin: '2px 0 0', fontSize: 11.5, color: '#5A6E5A', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 220 }}>
                                      {quotedMsg.content || (quotedMsg.type === 'image' ? '📷 Imagem' : quotedMsg.type === 'audio' ? '🎤 Áudio' : quotedMsg.type === 'document' ? '📎 Documento' : quotedMsg.type === 'video' ? '🎥 Vídeo' : '💬 Mensagem')}
                                    </p>
                                  </div>
                                )}
                                {(msg.type === 'text' || (msg.type === 'template' && !msg.media_url) || (!msg.media_url && msg.content)) ? (
                                  <p style={{ margin: 0, fontSize: 13.5, color: isOut ? '#2C4630' : '#35473A', lineHeight: 1.45, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                                    <MediaContent msg={msg} isOut={isOut} unitId={currentUser.unit_id ?? null} />
                                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, float: 'right', marginLeft: 8, marginTop: 2, height: 0, fontSize: 10, color: failed ? '#C05B3A' : isOut ? '#7FA57F' : '#B4BFB2', whiteSpace: 'nowrap', verticalAlign: 'bottom', lineHeight: '16px' }}>
                                      {format(new Date(msg.created_at), 'HH:mm')}
                                      {isOut && (failed ? <span style={{ color: '#ff6b6b', fontWeight: 700 }}>!</span> : <span style={{ color: msg.status === 'read' ? '#1E86C0' : '#7FA57F' }}>{msg.status === 'read' ? '✓✓' : msg.status === 'delivered' ? '✓✓' : '✓'}</span>)}
                                    </span>
                                  </p>
                                ) : (
                                  <>
                                    <div style={{ fontSize: '13.5px', color: isOut ? '#2C4630' : '#35473A', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                                      <MediaContent msg={msg} isOut={isOut} unitId={currentUser.unit_id ?? null} />
                                    </div>
                                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 3, marginTop: 3 }}>
                                      <span style={{ fontSize: 10, color: failed ? '#C05B3A' : isOut ? '#7FA57F' : '#B4BFB2' }}>
                                        {format(new Date(msg.created_at), 'HH:mm')}
                                      </span>
                                      {isOut && (failed
                                        ? <span style={{ fontSize: 10, color: '#ff6b6b', fontWeight: 700 }}>!</span>
                                        : <span style={{ fontSize: 10, color: msg.status === 'read' ? '#1E86C0' : '#7FA57F' }}>
                                            {msg.status === 'read' ? '✓✓' : msg.status === 'delivered' ? '✓✓' : '✓'}
                                          </span>
                                      )}
                                    </div>
                                  </>
                                )}
                              </div>
                            </div>
                            {(() => {
                              const reactions = msg.wa_message_id ? waReactionsByWaId.get(msg.wa_message_id) : undefined
                              if (!reactions || reactions.length === 0) return null
                              return (
                                <div style={{ display: 'flex', justifyContent: isOut ? 'flex-end' : 'flex-start', marginTop: -4 }}>
                                  <div style={{ display: 'inline-flex', gap: 2, background: '#fff', border: '1px solid #EBE7DA', borderRadius: 99, padding: '1px 6px', boxShadow: '0 1px 3px rgba(0,0,0,0.06)' }}>
                                    {reactions.map((r, i) => (
                                      <span key={i} style={{ fontSize: 14, lineHeight: '20px' }}>{r.emoji}</span>
                                    ))}
                                  </div>
                                </div>
                              )
                            })()}
                            {failed && (
                              <span style={{ fontSize: 10, color: '#C05B3A', marginTop: 3, display: 'flex', alignItems: 'center', gap: 3, justifyContent: 'flex-end' }}>
                                <svg width="10" height="10" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" /></svg>
                                Mensagem não entregue
                              </span>
                            )}
                          </div>
                        )
                      })()
                    })}
                  </div>

                  {/* Reply bar */}
                  {waReplyTo && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 14px', background: '#F7F5EE', borderTop: '1px solid #E9E5D8' }}>
                      <div style={{ flex: 1, borderLeft: '3px solid #3E9849', paddingLeft: 10, overflow: 'hidden' }}>
                        <span style={{ fontSize: 11, fontWeight: 600, color: '#3E9849' }}>
                          {waReplyTo.direction === 'outbound' ? 'Você' : (pessoa.nome || 'Contato')}
                        </span>
                        <p style={{ margin: '2px 0 0', fontSize: 12, color: '#6B7F6B', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {waReplyTo.content || '💬 Mensagem'}
                        </p>
                      </div>
                      <button onClick={() => setWaReplyTo(null)} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 4 }}>
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#9AA79C" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></svg>
                      </button>
                    </div>
                  )}

                  {/* Input completo */}
                  <ChatInputComponent
                    value={waInput}
                    onChange={setWaInput}
                    onSend={() => void handleWaSend()}
                    onMediaUpload={handleWaMediaUpload}
                    onTemplateSend={handleWaTemplateSend}
                    onScheduleSend={handleWaScheduleSend}
                    onScheduleTemplate={handleWaScheduleTemplate}
                    templates={waTemplates}
                    folders={waFolders}
                    quickReplies={waQuickReplies}
                    sending={waSending}
                    mode={waInputMode}
                    onModeChange={setWaInputMode}
                    unitId={currentUser.unit_id ?? ''}
                    onTemplatesReload={reloadWaTemplates}
                    onQuickRepliesReload={() => void supabase.from('wa_quick_replies').select('id,shortcut,content').eq('unit_id', currentUser.unit_id).eq('ativo', true).order('shortcut').then(({ data }) => setWaQuickReplies((data ?? []) as WaQuickReply[]))}
                    isOutside24hWindow={waIsOutside24h}
                    signatureEnabled={waSignature}
                    signatureLocked={isAtendente}
                    onToggleSignature={() => { if (isAtendente) return; setWaSignature(p => { const v = !p; localStorage.setItem('wa_signature', v ? '1' : '0'); return v }); }}
                    signerName={displayName(currentUser)}
                    contactName={[pessoa.nome, pessoa.sobrenome].filter(Boolean).join(' ')}
                    mentionProfiles={profiles}
                    currentUserId={currentUser.id}
                    autoFocus
                  />
                </div>
              )
            })()}
          </div>
        </div>
      </div>

      {perdaModal && (
        <MotivoPerdaModal funnelId={lead.funnel_id} onCancelar={() => setPerdaModal(false)} onConfirmar={handlePerdido} />
      )}
      {arqModal && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 60, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, background: 'rgba(37,64,44,0.35)' }}>
          <div role="dialog" aria-labelledby="arquivar-titulo" style={{ background: '#fff', borderRadius: 18, boxShadow: '0 20px 60px -15px rgba(37,64,44,0.35)', width: '100%', maxWidth: 380, padding: 20 }}>
            <h3 id="arquivar-titulo" style={{ fontWeight: 800, color: '#25402C', fontSize: 16, margin: '0 0 2px' }}>Arquivar contato</h3>
            <p style={{ fontSize: 12, color: '#71856F', marginBottom: 16 }}>Sai do funil e fica no painel Arquivados. O negócio não muda. Se mandar mensagem, volta para o funil.</p>
            <p style={{ fontSize: 12, fontWeight: 700, color: '#35543B', marginBottom: 8 }}>Motivo *</p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12 }}>
              {MOTIVOS_ARQUIVAMENTO.map(m => (
                <label key={m} style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer' }}>
                  <div style={{ width: 16, height: 16, borderRadius: '50%', border: `2px solid ${arqMotivo === m ? '#5B6470' : '#C9C3B2'}`, background: arqMotivo === m ? '#5B6470' : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', transition: 'all 0.15s' }}>
                    {arqMotivo === m && <div style={{ width: 6, height: 6, borderRadius: '50%', background: '#fff' }} />}
                  </div>
                  <input type="radio" name="motivo-arquivamento" value={m} checked={arqMotivo === m} onChange={() => setArqMotivo(m)} style={{ position: 'absolute', opacity: 0, pointerEvents: 'none' }} />
                  <span style={{ fontSize: 13, color: '#35543B' }}>{m}</span>
                </label>
              ))}
            </div>
            {arqMotivo && (
              <textarea
                autoFocus={arqMotivo === 'Outro'}
                value={arqDetalhe}
                onChange={e => setArqDetalhe(e.target.value)}
                placeholder={arqMotivo === 'Outro' ? 'Descreva o motivo *' : 'Detalhe (opcional)'}
                rows={2}
                maxLength={300}
                style={{ width: '100%', borderRadius: 14, border: '1px solid #EBE7DA', padding: '8px 12px', fontSize: 13, outline: 'none', resize: 'none', marginBottom: 12, fontFamily: 'inherit', boxSizing: 'border-box', color: '#25402C' }}
              />
            )}
            {arqErro && <p style={{ fontSize: 12, color: '#C4534A', margin: '0 0 8px' }}>{arqErro}</p>}
            <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
              <button onClick={() => setArqModal(false)} style={{ flex: 1, padding: '8px', fontSize: 13, border: '1px solid #EBE7DA', borderRadius: 12, background: 'transparent', cursor: 'pointer', color: '#71856F', transition: 'background 0.15s' }}>
                Cancelar
              </button>
              <button
                onClick={() => void handleArquivar()}
                disabled={!arqValidado.ok || arqSaving}
                title={arqValidado.ok ? undefined : arqValidado.erro}
                style={{ flex: 1, padding: '8px', fontSize: 13, background: '#5B6470', color: '#fff', borderRadius: 12, border: 'none', cursor: 'pointer', fontWeight: 700, opacity: (!arqValidado.ok || arqSaving) ? 0.5 : 1, transition: 'background 0.15s' }}
              >
                {arqSaving ? 'Salvando...' : 'Arquivar'}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* ── Transfer modal ── */}
      {transferModal && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 60, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, background: 'rgba(37,64,44,0.35)' }}>
          <div style={{ background: '#fff', borderRadius: 18, boxShadow: '0 20px 60px -15px rgba(37,64,44,0.35)', width: '100%', maxWidth: 420, padding: 20 }}>
            <h3 style={{ fontWeight: 800, color: '#25402C', fontSize: 16, margin: '0 0 2px' }}>Transferir para outra unidade</h3>
            <p style={{ fontSize: 12, color: '#71856F', marginBottom: 16 }}>O contato será movido com suas anotações, tarefas e contatos. Orçamentos e conversas WhatsApp permanecem na unidade atual.</p>

            <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#35543B', marginBottom: 6 }}>Unidade destino *</label>
            <select
              value={transferUnitId}
              onChange={e => handleTransferUnitChange(e.target.value)}
              style={{ width: '100%', borderRadius: 11, border: '1px solid #EBE7DA', padding: '8px 10px', fontSize: 13, outline: 'none', background: '#fff', fontFamily: 'inherit', color: '#25402C', marginBottom: 14, boxSizing: 'border-box' }}
            >
              <option value="">Selecione a unidade...</option>
              {transferUnits.map(u => <option key={u.id} value={u.id}>{u.nome}</option>)}
            </select>

            {transferUnitId && (
              <>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#35543B', marginBottom: 6 }}>Funil destino *</label>
                <select
                  value={transferFunnelId}
                  onChange={e => setTransferFunnelId(e.target.value)}
                  style={{ width: '100%', borderRadius: 11, border: '1px solid #EBE7DA', padding: '8px 10px', fontSize: 13, outline: 'none', background: '#fff', fontFamily: 'inherit', color: '#25402C', marginBottom: 14, boxSizing: 'border-box' }}
                >
                  <option value="">Selecione o funil...</option>
                  {transferFunnels.map(f => <option key={f.id} value={f.id}>{f.nome}</option>)}
                </select>
              </>
            )}

            <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#35543B', marginBottom: 6 }}>Observação (contexto para a unidade destino)</label>
            <textarea
              value={transferObs}
              onChange={e => setTransferObs(e.target.value)}
              placeholder="Ex: Cliente quer atendimento na unidade de Salto, já fez orçamento de vacinas..."
              rows={3}
              style={{ width: '100%', borderRadius: 14, border: '1px solid #EBE7DA', padding: '8px 12px', fontSize: 13, outline: 'none', resize: 'none', fontFamily: 'inherit', boxSizing: 'border-box', color: '#25402C', marginBottom: 4 }}
            />

            <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
              <button
                onClick={() => setTransferModal(false)}
                style={{ flex: 1, padding: '8px', fontSize: 13, border: '1px solid #EBE7DA', borderRadius: 12, background: 'transparent', cursor: 'pointer', color: '#71856F', transition: 'background 0.15s' }}
              >
                Cancelar
              </button>
              <button
                onClick={handleTransfer}
                disabled={!transferUnitId || !transferFunnelId || transferSaving}
                style={{ flex: 1, padding: '8px', fontSize: 13, background: '#4F46E5', color: '#fff', borderRadius: 12, border: 'none', cursor: 'pointer', fontWeight: 700, opacity: (!transferUnitId || !transferFunnelId || transferSaving) ? 0.5 : 1, transition: 'background 0.15s' }}
              >
                {transferSaving ? 'Transferindo...' : 'Transferir'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Click-away handler for mention picker */}
      {showMentionPicker && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 40 }} onClick={() => setShowMentionPicker(false)} />
      )}

      {obrigatorios && (
        <PreencherObrigatorios
          leadId={lead.id}
          unitId={lead.unit_id}
          funnelId={obrigatorios.funnelId}
          etapaNome={allFunnels.flatMap(f => f.stages).find(s => s.id === obrigatorios.etapaId)?.nome ?? 'a etapa'}
          faltando={obrigatorios.faltando}
          profiles={profiles}
          onCancelar={() => setObrigatorios(null)}
          onPreenchido={obrigatorios.tentarDeNovo}
        />
      )}
    </>
  )
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function WarmCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div style={{ background: '#fff', border: '1px solid #EBE7DA', borderRadius: 16, padding: 14 }}>
      <p style={{ fontSize: '10.5px', fontWeight: 800, letterSpacing: '0.09em', color: '#9AA79C', marginBottom: 10, textTransform: 'uppercase' }}>{title}</p>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>{children}</div>
    </div>
  )
}

function LeftSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div style={{ background: '#fff', border: '1px solid #EBE7DA', borderRadius: 16, padding: 14 }}>
      <p style={{ fontSize: '10.5px', fontWeight: 800, letterSpacing: '0.09em', color: '#9AA79C', marginBottom: 12, textTransform: 'uppercase' }}>{title}</p>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>{children}</div>
    </div>
  )
}

function InfoRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
      <span style={{ fontSize: 12, fontWeight: 700, color: '#71856F', width: 78, flexShrink: 0 }}>{label}</span>
      <div style={{ fontSize: 12, fontWeight: 800, color: '#25402C', flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>{children}</div>
    </div>
  )
}

function F({
  label, value, onChange, type = 'text', placeholder, autoFocus,
}: {
  label: string; value: string; onChange: (v: string) => void
  type?: string; placeholder?: string; autoFocus?: boolean
}) {
  return (
    <div>
      <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 700, color: '#71856F', marginBottom: 4 }}>{label}</label>
      <input
        type={type}
        value={value}
        autoFocus={autoFocus}
        onChange={e => onChange(e.target.value)}
        placeholder={placeholder}
        style={{ width: '100%', borderRadius: 11, border: '1px solid #EBE7DA', padding: '6px 10px', fontSize: 12, outline: 'none', background: '#fff', fontFamily: 'inherit', boxSizing: 'border-box', color: '#25402C' }}
      />
    </div>
  )
}

function calcIdade(dataNasc: string | null | undefined): number | null {
  if (!dataNasc) return null
  const nasc = new Date(dataNasc)
  if (isNaN(nasc.getTime())) return null
  const hoje = new Date()
  let idade = hoje.getFullYear() - nasc.getFullYear()
  const m = hoje.getMonth() - nasc.getMonth()
  if (m < 0 || (m === 0 && hoje.getDate() < nasc.getDate())) idade--
  return idade < 0 ? 0 : idade
}

function formatDtNasc(dataNasc: string): string {
  const d = new Date(dataNasc + 'T12:00:00') // evita fuso-horário
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' })
}
