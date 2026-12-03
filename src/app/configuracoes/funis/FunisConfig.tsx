'use client'

import { useState, useRef, useEffect } from 'react'
import {
  DndContext, DragEndEvent, PointerSensor, useSensor, useSensors, closestCenter,
} from '@dnd-kit/core'
import {
  SortableContext, verticalListSortingStrategy, useSortable, arrayMove,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import type { CampoLead, FunnelConfig, FunnelStage, FunnelWithStages, MotivoPerda, ResultadoEtapa } from '@/types/database'
import { alternarObrigatorio, opcoesObrigatorios, rotuloObrigatorio, type OpcaoObrigatorio } from '@/lib/obrigatorios'
import {
  listFunnels, createFunnel, updateFunnel, deactivateFunnel, deleteFunnel,
  createStage, updateStage, deleteStage, reorderStages,
  createMotivoPerda, updateMotivoPerda, reorderMotivosPerda,
} from '@/lib/funnels'
import { getMotivosPerda } from '@/lib/leads'
import { etapasDeAgendamento } from '@/lib/agendamento'

const PRESET_COLORS = [
  '#94a3b8','#60a5fa','#a78bfa','#f472b6',
  '#fb923c','#fbbf24','#34d399','#f87171',
  '#2dd4bf','#3E9849','#818cf8','#e879f9',
]

interface Props {
  initialFunnels:    FunnelWithStages[]
  /** Leads não perdidos por etapa (número exibido) */
  initialLeadCounts: Record<string, number>
  /** Todos os leads por etapa, inclusive perdidos: só eles bloqueiam a exclusão */
  totalPorEtapa:     Record<string, number>
  /** Campos personalizados da unidade, inclusive desativados */
  camposLead:        CampoLead[]
}

type ConfirmFunnelAction = { id: string; type: 'deactivate' | 'delete' }

export default function FunisConfig({ initialFunnels, initialLeadCounts, totalPorEtapa, camposLead }: Props) {
  const [funnels,    setFunnels]    = useState<FunnelWithStages[]>(initialFunnels)
  const [selectedId, setSelectedId] = useState<string>(initialFunnels[0]?.id ?? '')
  const [leadCounts, setLeadCounts] = useState(initialLeadCounts)
  const [busy,       setBusy]       = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [aviso,       setAviso]       = useState<{ ok: boolean; texto: string } | null>(null)
  const avisoTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  function mostrarAviso(ok: boolean, texto: string) {
    if (avisoTimer.current) clearTimeout(avisoTimer.current)
    setAviso({ ok, texto })
    avisoTimer.current = setTimeout(() => setAviso(null), ok ? 2500 : 6000)
  }

  // Grava a etapa e só atualiza a tela se o banco confirmou; avisa o resultado
  async function salvarEtapa(stage: FunnelStage, updates: Partial<FunnelStage>): Promise<boolean> {
    try {
      await updateStage(stage.id, updates)
    } catch (e: unknown) {
      mostrarAviso(false, (e as { message?: string })?.message ?? 'Não foi possível salvar.')
      return false
    }
    setFunnels(prev => prev.map(f =>
      f.id === stage.funnel_id
        ? { ...f, stages: f.stages.map(s => s.id === stage.id ? { ...s, ...updates } : s) }
        : f
    ))
    mostrarAviso(true, 'Salvo')
    return true
  }

  // Funnel editing
  const [editingFunnelId,  setEditingFunnelId]  = useState<string | null>(null)
  const [editFunnelName,   setEditFunnelName]   = useState('')
  const [newFunnelName,    setNewFunnelName]    = useState('')
  const [showNewFunnel,    setShowNewFunnel]    = useState(false)
  const [confirmAction,    setConfirmAction]    = useState<ConfirmFunnelAction | null>(null)

  // Stage editing
  const [editingStageId,       setEditingStageId]       = useState<string | null>(null)
  const [editStageName,        setEditStageName]        = useState('')
  const [colorPickerStageId,   setColorPickerStageId]   = useState<string | null>(null)
  const [confirmDeleteStageId, setConfirmDeleteStageId] = useState<string | null>(null)
  const [newStageName,         setNewStageName]         = useState('')

  const cpRef = useRef<HTMLDivElement>(null)
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }))

  const selectedFunnel = funnels.find(f => f.id === selectedId)

  // Leads (inclusive perdidos) em todas as etapas do funil: bloqueiam a exclusão
  const funnelLeadCount = (f: FunnelWithStages) =>
    f.stages.reduce((s, st) => s + (totalPorEtapa[st.id] ?? 0), 0)

  async function reload() {
    const fresh = await listFunnels()
    setFunnels(fresh)
  }

  // Close color picker on outside click
  useEffect(() => {
    function handler(e: MouseEvent) {
      if (cpRef.current && !cpRef.current.contains(e.target as Node))
        setColorPickerStageId(null)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [])

  // ── Funnel actions ──────────────────────────────────────────────────────────

  async function handleCreateFunnel() {
    if (!newFunnelName.trim()) return
    setBusy(true)
    try {
      const created = await createFunnel(newFunnelName.trim())
      setNewFunnelName('')
      setShowNewFunnel(false)
      await reload()
      setSelectedId(created.id)
    } finally { setBusy(false) }
  }

  async function handleSaveFunnelName(id: string) {
    if (!editFunnelName.trim()) { setEditingFunnelId(null); return }
    await updateFunnel(id, { nome: editFunnelName.trim() })
    setFunnels(prev => prev.map(f => f.id === id ? { ...f, nome: editFunnelName.trim() } : f))
    setEditingFunnelId(null)
  }

  async function handleDeactivate(id: string) {
    setBusy(true)
    try {
      await deactivateFunnel(id)
      await reload()
      if (selectedId === id) {
        const remaining = funnels.filter(f => f.id !== id && f.ativo)
        setSelectedId(remaining[0]?.id ?? '')
      }
      setConfirmAction(null)
    } finally { setBusy(false) }
  }

  async function handleDeleteFunnel(id: string) {
    setBusy(true)
    setDeleteError(null)
    try {
      const result = await deleteFunnel(id)
      if (!result.ok) {
        setDeleteError(`Este funil tem ${result.leadCount} lead${result.leadCount !== 1 ? 's' : ''} (inclusive perdidos). Mova os leads para outro funil antes de excluir.`)
        return
      }
      await reload()
      const remaining = funnels.filter(f => f.id !== id)
      setSelectedId(remaining[0]?.id ?? '')
      setConfirmAction(null)
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : (e as { message?: string })?.message ?? JSON.stringify(e)
      setDeleteError(msg)
    } finally { setBusy(false) }
  }

  // ── Stage actions ───────────────────────────────────────────────────────────

  async function handleSaveStageName(stage: FunnelStage) {
    if (!editStageName.trim()) { setEditingStageId(null); return }
    if (editStageName.trim() !== stage.nome) await salvarEtapa(stage, { nome: editStageName.trim() })
    setEditingStageId(null)
  }

  async function handleAlertDaysChange(stage: FunnelStage, hours: number | null) {
    await salvarEtapa(stage, { alerta_horas: hours })
  }

  async function handleSlaMensalToggle(stage: FunnelStage) {
    await salvarEtapa(stage, { sla_mensal: !stage.sla_mensal })
  }

  async function handleResultadoChange(stage: FunnelStage, resultado: ResultadoEtapa | null) {
    // Etapa de perda não exige campos (o banco recusa): as exigências saem junto
    const campos_obrigatorios = resultado === 'perdido' ? [] : stage.campos_obrigatorios
    if (resultado === 'perdido' && stage.campos_obrigatorios.length > 0
        && !confirm(`Etapa de perda não exige campos. Tirar as exigências de "${stage.nome}"?`)) return
    // Etapa de resultado não tem SLA: o negócio já terminou, não há prazo a cumprir
    const semSla = resultado ? { alerta_horas: null, sla_mensal: false } : {}
    await salvarEtapa(stage, { resultado, campos_obrigatorios, ...semSla })
  }

  async function handleObrigatoriosChange(stage: FunnelStage, campos_obrigatorios: string[]) {
    await salvarEtapa(stage, { campos_obrigatorios })
  }

  async function handleChangeColor(stage: FunnelStage, cor: string) {
    await salvarEtapa(stage, { cor })
    setColorPickerStageId(null)
  }

  async function handleAddStage() {
    if (!newStageName.trim() || !selectedFunnel) return
    setBusy(true)
    try {
      const lastOrdem = selectedFunnel.stages.at(-1)?.ordem ?? -1
      const created = await createStage(selectedFunnel.id, newStageName.trim(), '#94a3b8', lastOrdem)
      setFunnels(prev => prev.map(f =>
        f.id === selectedFunnel.id ? { ...f, stages: [...f.stages, created] } : f
      ))
      setNewStageName('')
    } finally { setBusy(false) }
  }

  async function handleDeleteStage(stage: FunnelStage) {
    setBusy(true)
    setDeleteError(null)
    try {
      await deleteStage(stage.id)
      setFunnels(prev => prev.map(f =>
        f.id === stage.funnel_id
          ? { ...f, stages: f.stages.filter(s => s.id !== stage.id) }
          : f
      ))
      setConfirmDeleteStageId(null)
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : (e as { message?: string })?.message ?? JSON.stringify(e)
      setDeleteError(msg)
    } finally { setBusy(false) }
  }

  async function handleDragEnd({ active, over }: DragEndEvent) {
    if (!over || active.id === over.id || !selectedFunnel) return
    const stages = selectedFunnel.stages
    const oldIndex = stages.findIndex(s => s.id === active.id)
    const newIndex = stages.findIndex(s => s.id === over.id)
    const reordered = arrayMove(stages, oldIndex, newIndex)
    setFunnels(prev => prev.map(f =>
      f.id === selectedFunnel.id ? { ...f, stages: reordered } : f
    ))
    await reorderStages(reordered.map(s => s.id))
  }

  // ── Render ──────────────────────────────────────────────────────────────────

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, overflow: 'hidden' }}>

      {aviso && (
        <div role="status" aria-live="polite"
          style={{
            position: 'fixed', bottom: 24, right: 24, zIndex: 50, maxWidth: 360,
            padding: '10px 16px', borderRadius: 10, fontSize: 13, fontWeight: 600,
            boxShadow: '0 6px 20px rgba(14,44,61,0.15)',
            background: aviso.ok ? '#E8F7EE' : '#FEF2F2',
            border: `1px solid ${aviso.ok ? '#A7E3C1' : '#FECACA'}`,
            color: aviso.ok ? '#1D7A4F' : '#B91C1C',
          }}>
          {aviso.ok ? '✓ ' : ''}{aviso.texto}
        </div>
      )}

      {/* Page header */}
      <header style={{ background: '#fff', borderBottom: '1px solid #F1EFE5', padding: '18px 28px', flexShrink: 0 }}>
        <h1 style={{ fontSize: 18, fontWeight: 800, color: '#25402C', margin: 0, letterSpacing: '-0.02em' }}>Funis de Venda</h1>
        <p style={{ fontSize: 12, color: '#9AA79C', margin: '3px 0 0' }}>
          Configure etapas personalizadas para cada processo comercial
        </p>
      </header>

      <div style={{ display: 'flex', flex: 1, overflow: 'hidden' }}>

        {/* ── Left: funnel list ── */}
        <aside style={{ width: 280, minWidth: 280, borderRight: '1px solid #F1EFE5', display: 'flex', flexDirection: 'column', background: '#fff', overflow: 'hidden' }}>

          {/* List header */}
          <div style={{ padding: '14px 16px 10px', borderBottom: '1px solid #F1EFE5', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 }}>
            <p style={{ fontSize: 11, fontWeight: 700, color: '#9AA79C', textTransform: 'uppercase', letterSpacing: '0.06em', margin: 0 }}>Funis</p>
            <button
              onClick={() => { setShowNewFunnel(true); setDeleteError(null) }}
              style={{ fontSize: 12, fontWeight: 700, color: '#3E9849', background: 'none', border: 'none', cursor: 'pointer', padding: '2px 6px' }}
            >
              + Novo
            </button>
          </div>

          {/* New funnel form */}
          {showNewFunnel && (
            <div style={{ padding: '12px 14px', borderBottom: '1px solid #E8F4E6', background: '#E8F4E6', flexShrink: 0 }}>
              <input
                autoFocus type="text" value={newFunnelName}
                onChange={e => setNewFunnelName(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') void handleCreateFunnel(); if (e.key === 'Escape') setShowNewFunnel(false) }}
                placeholder="Nome do funil..."
                style={{ width: '100%', fontSize: 13, border: '1px solid #B3DFFF', borderRadius: 8, padding: '7px 10px', outline: 'none', marginBottom: 8, boxSizing: 'border-box', background: '#fff' }}
              />
              <div style={{ display: 'flex', gap: 6 }}>
                <button onClick={() => void handleCreateFunnel()} disabled={busy || !newFunnelName.trim()}
                  style={{ flex: 1, padding: '7px', fontSize: 12, fontWeight: 700, background: '#3E9849', color: '#fff', border: 'none', borderRadius: 8, cursor: 'pointer', opacity: busy ? 0.6 : 1 }}>
                  Criar
                </button>
                <button onClick={() => setShowNewFunnel(false)}
                  style={{ flex: 1, padding: '7px', fontSize: 12, border: '1px solid #EBE7DA', borderRadius: 8, cursor: 'pointer', background: '#fff', color: '#71856F' }}>
                  Cancelar
                </button>
              </div>
            </div>
          )}

          {/* Funnel list */}
          <div style={{ flex: 1, overflowY: 'auto' }}>
            {funnels.map(funnel => {
              const isSelected = funnel.id === selectedId
              const totalLeads = funnelLeadCount(funnel)
              const isConfirming = confirmAction?.id === funnel.id
              return (
                <div key={funnel.id}>
                  <div
                    onClick={() => { setSelectedId(funnel.id); setConfirmAction(null); setDeleteError(null) }}
                    style={{
                      display: 'flex', alignItems: 'center', gap: 10, padding: '10px 16px',
                      cursor: 'pointer', transition: 'background 0.1s',
                      background: isSelected ? '#E8F4E6' : 'transparent',
                      borderLeft: isSelected ? '3px solid #3E9849' : '3px solid transparent',
                    }}
                  >
                    {/* Dot */}
                    <div style={{ width: 8, height: 8, borderRadius: '50%', background: funnel.ativo ? '#1D9E75' : '#D1D5DB', flexShrink: 0 }} />

                    {/* Name / inline edit */}
                    {editingFunnelId === funnel.id ? (
                      <input
                        autoFocus value={editFunnelName}
                        onChange={e => setEditFunnelName(e.target.value)}
                        onBlur={() => void handleSaveFunnelName(funnel.id)}
                        onKeyDown={e => { if (e.key === 'Enter') void handleSaveFunnelName(funnel.id); if (e.key === 'Escape') setEditingFunnelId(null) }}
                        onClick={e => e.stopPropagation()}
                        style={{ flex: 1, fontSize: 13, border: '1px solid #3E9849', borderRadius: 6, padding: '2px 6px', outline: 'none' }}
                      />
                    ) : (
                      <span style={{ flex: 1, fontSize: 13, fontWeight: isSelected ? 700 : 500, color: isSelected ? '#25402C' : '#71856F', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {funnel.nome}
                      </span>
                    )}

                    {/* Meta */}
                    <span style={{ fontSize: 10, color: '#9AA79C', flexShrink: 0 }}>{funnel.stages.length} et.</span>
                    {!funnel.ativo && (
                      <span style={{ fontSize: 9, fontWeight: 700, background: '#F1EFE5', color: '#9AA79C', borderRadius: 99, padding: '2px 6px', flexShrink: 0 }}>INATIVO</span>
                    )}

                    {/* Actions (hover) — use a nested group */}
                    <div className="funnel-actions" style={{ display: 'flex', gap: 2, flexShrink: 0 }} onClick={e => e.stopPropagation()}>
                      <button onClick={() => { setEditingFunnelId(funnel.id); setEditFunnelName(funnel.nome) }} title="Renomear"
                        style={{ padding: 4, background: 'none', border: 'none', cursor: 'pointer', color: '#9AA79C', borderRadius: 6, lineHeight: 0 }}>
                        <svg width="13" height="13" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
                        </svg>
                      </button>
                      {funnel.ativo && (
                        <button onClick={() => { setConfirmAction({ id: funnel.id, type: 'deactivate' }); setDeleteError(null) }} title="Desativar"
                          style={{ padding: 4, background: 'none', border: 'none', cursor: 'pointer', color: '#9AA79C', borderRadius: 6, lineHeight: 0 }}>
                          <svg width="13" height="13" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M18.364 18.364A9 9 0 005.636 5.636m12.728 12.728A9 9 0 015.636 5.636m12.728 12.728L5.636 5.636" />
                          </svg>
                        </button>
                      )}
                      <button onClick={() => { setConfirmAction({ id: funnel.id, type: 'delete' }); setDeleteError(null) }} title="Excluir permanentemente"
                        style={{ padding: 4, background: 'none', border: 'none', cursor: 'pointer', color: '#9AA79C', borderRadius: 6, lineHeight: 0 }}>
                        <svg width="13" height="13" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                        </svg>
                      </button>
                    </div>
                  </div>

                  {/* Confirm panel */}
                  {isConfirming && (
                    <div style={{ margin: '0 12px 8px', padding: '12px 14px', background: confirmAction!.type === 'delete' ? '#FEF2F2' : '#FFFBEB', border: `1px solid ${confirmAction!.type === 'delete' ? '#FECACA' : '#FDE68A'}`, borderRadius: 10, fontSize: 12 }}>
                      {deleteError ? (
                        <p style={{ color: '#DC2626', margin: '0 0 8px', lineHeight: 1.4 }}>{deleteError}</p>
                      ) : confirmAction!.type === 'delete' ? (
                        <>
                          <p style={{ fontWeight: 700, color: '#DC2626', margin: '0 0 2px' }}>Excluir "{funnel.nome}" permanentemente?</p>
                          <p style={{ color: '#EF4444', margin: '0 0 8px', lineHeight: 1.4 }}>
                            {totalLeads > 0
                              ? `Este funil tem ${totalLeads} lead${totalLeads !== 1 ? 's' : ''} (inclusive perdidos) — mova-os antes de excluir.`
                              : 'Todas as etapas serão removidas. Não pode ser desfeito.'}
                          </p>
                        </>
                      ) : (
                        <>
                          <p style={{ fontWeight: 700, color: '#92400E', margin: '0 0 2px' }}>Desativar "{funnel.nome}"?</p>
                          <p style={{ color: '#B45309', margin: '0 0 8px', lineHeight: 1.4 }}>O funil ficará oculto. Leads preservados.</p>
                        </>
                      )}
                      <div style={{ display: 'flex', gap: 6 }}>
                        {!(deleteError) && !(confirmAction!.type === 'delete' && totalLeads > 0) && (
                          <button disabled={busy}
                            onClick={() => confirmAction!.type === 'delete' ? void handleDeleteFunnel(funnel.id) : void handleDeactivate(funnel.id)}
                            style={{ flex: 1, padding: '6px', fontSize: 11, fontWeight: 700, background: confirmAction!.type === 'delete' ? '#EF4444' : '#F59E0B', color: '#fff', border: 'none', borderRadius: 7, cursor: 'pointer', opacity: busy ? 0.6 : 1 }}>
                            {busy ? '...' : confirmAction!.type === 'delete' ? 'Excluir' : 'Desativar'}
                          </button>
                        )}
                        <button onClick={() => { setConfirmAction(null); setDeleteError(null) }}
                          style={{ flex: 1, padding: '6px', fontSize: 11, border: '1px solid #EBE7DA', borderRadius: 7, cursor: 'pointer', background: '#fff', color: '#71856F' }}>
                          Cancelar
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </aside>

        {/* ── Right: stages ── */}
        <main style={{ flex: 1, overflowY: 'auto', padding: 28, background: '#FBFAF4' }}>
          {!selectedFunnel ? (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: '#9AA79C', fontSize: 13 }}>
              Selecione um funil para configurar as etapas
            </div>
          ) : (
            <div style={{ maxWidth: 580 }}>

              {/* Funnel header */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 20 }}>
                <div>
                  <h2 style={{ fontSize: 16, fontWeight: 800, color: '#25402C', margin: 0 }}>{selectedFunnel.nome}</h2>
                  <p style={{ fontSize: 12, color: '#9AA79C', margin: '2px 0 0' }}>
                    {selectedFunnel.stages.length} etapas · arraste para reordenar
                  </p>
                </div>
                <span style={{
                  marginLeft: 'auto', fontSize: 11, fontWeight: 700, padding: '3px 10px', borderRadius: 99,
                  background: selectedFunnel.ativo ? '#E8F7EE' : '#F1EFE5',
                  color:      selectedFunnel.ativo ? '#1D9E75'  : '#9AA79C',
                }}>
                  {selectedFunnel.ativo ? 'Ativo' : 'Inativo'}
                </span>
              </div>

              {/* Stages */}
              <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
                <SortableContext items={selectedFunnel.stages.map(s => s.id)} strategy={verticalListSortingStrategy}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12 }} ref={cpRef}>
                    {selectedFunnel.stages.map(stage => {
                      const leadCount = leadCounts[stage.id] ?? 0
                      return (
                        <SortableStageRow
                          key={stage.id}
                          stage={stage}
                          leadCount={leadCount}
                          bloqueiaExclusao={(totalPorEtapa[stage.id] ?? 0) > 0}
                          isEditingName={editingStageId === stage.id}
                          editNameValue={editStageName}
                          onEditNameChange={setEditStageName}
                          onEditNameStart={() => { setEditingStageId(stage.id); setEditStageName(stage.nome) }}
                          onEditNameSave={() => void handleSaveStageName(stage)}
                          onEditNameCancel={() => setEditingStageId(null)}
                          showColorPicker={colorPickerStageId === stage.id}
                          onColorPickerToggle={() => setColorPickerStageId(colorPickerStageId === stage.id ? null : stage.id)}
                          onColorChange={cor => void handleChangeColor(stage, cor)}
                          onAlertHoursChange={h => void handleAlertDaysChange(stage, h)}
                          onSlaMensalToggle={() => void handleSlaMensalToggle(stage)}
                          onResultadoChange={r => void handleResultadoChange(stage, r)}
                          opcoesObrigatorios={opcoesObrigatorios(camposLead, stage.funnel_id, stage.campos_obrigatorios)}
                          rotuloObrigatorio={chave => rotuloObrigatorio(chave, camposLead)}
                          onObrigatoriosChange={lista => void handleObrigatoriosChange(stage, lista)}
                          onDeleteRequest={() => { setConfirmDeleteStageId(stage.id); setDeleteError(null) }}
                          confirmDelete={confirmDeleteStageId === stage.id}
                          onDeleteConfirm={() => void handleDeleteStage(stage)}
                          onDeleteCancel={() => { setConfirmDeleteStageId(null); setDeleteError(null) }}
                          deleteError={confirmDeleteStageId === stage.id ? deleteError : null}
                          busy={busy}
                        />
                      )
                    })}
                  </div>
                </SortableContext>
              </DndContext>

              {/* Add stage */}
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  type="text" value={newStageName}
                  onChange={e => setNewStageName(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') void handleAddStage() }}
                  placeholder="Nome da nova etapa..."
                  style={{ flex: 1, fontSize: 13, border: '1px solid #EBE7DA', borderRadius: 10, padding: '9px 12px', outline: 'none', background: '#fff' }}
                />
                <button
                  onClick={() => void handleAddStage()}
                  disabled={busy || !newStageName.trim()}
                  style={{ padding: '9px 18px', fontSize: 13, fontWeight: 700, background: '#3E9849', color: '#fff', border: 'none', borderRadius: 10, cursor: 'pointer', opacity: busy || !newStageName.trim() ? 0.5 : 1, transition: 'opacity 0.15s' }}
                >
                  + Adicionar
                </button>
              </div>

              {selectedFunnel.stages.length > 1 && (
                <p style={{ fontSize: 11, color: '#9AA79C', marginTop: 10, display: 'flex', alignItems: 'center', gap: 5 }}>
                  <svg width="12" height="12" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                  Arraste pelo ícone ⠿ para reordenar as etapas
                </p>
              )}
              <p style={{ fontSize: 11, color: '#9AA79C', marginTop: 6, lineHeight: 1.4 }}>
                Resultado: o lead que entrar numa etapa de <b>ganho</b> vira negócio ganho (e cliente); numa de <b>perdido</b>, negócio perdido.
              </p>

              <AgendamentoSection
                key={selectedFunnel.id}
                funnel={selectedFunnel}
                onSaved={config => setFunnels(prev => prev.map(f => f.id === selectedFunnel.id ? { ...f, config } : f))}
                onAviso={mostrarAviso}
              />

              <MotivosPerdaSection key={selectedFunnel.id} funnelId={selectedFunnel.id} />
            </div>
          )}
        </main>
      </div>

      <style>{`
        .funnel-actions { opacity: 0; transition: opacity 0.15s; }
        div:hover > .funnel-actions { opacity: 1; }
      `}</style>
    </div>
  )
}

// ── SortableStageRow ──────────────────────────────────────────────────────────

interface StageRowProps {
  stage:              FunnelStage
  leadCount:          number
  /** Etapa com algum lead, inclusive perdido: não pode ser excluída */
  bloqueiaExclusao:   boolean
  isEditingName:      boolean
  editNameValue:      string
  onEditNameChange:   (v: string) => void
  onEditNameStart:    () => void
  onEditNameSave:     () => void
  onEditNameCancel:   () => void
  showColorPicker:    boolean
  onColorPickerToggle:() => void
  onColorChange:      (cor: string) => void
  onAlertHoursChange: (h: number | null) => void
  onSlaMensalToggle:  () => void
  onResultadoChange:  (r: ResultadoEtapa | null) => void
  opcoesObrigatorios: { fixos: OpcaoObrigatorio[]; personalizados: OpcaoObrigatorio[] }
  rotuloObrigatorio:  (chave: string) => string
  onObrigatoriosChange: (lista: string[]) => void
  onDeleteRequest:    () => void
  confirmDelete:      boolean
  onDeleteConfirm:    () => void
  onDeleteCancel:     () => void
  deleteError:        string | null
  busy:               boolean
}

function SortableStageRow({
  stage, leadCount, bloqueiaExclusao,
  isEditingName, editNameValue, onEditNameChange, onEditNameStart, onEditNameSave, onEditNameCancel,
  showColorPicker, onColorPickerToggle, onColorChange,
  onAlertHoursChange,
  onSlaMensalToggle,
  onResultadoChange,
  opcoesObrigatorios, rotuloObrigatorio, onObrigatoriosChange,
  onDeleteRequest, confirmDelete, onDeleteConfirm, onDeleteCancel,
  deleteError,
  busy,
}: StageRowProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: stage.id })
  const [alertInput, setAlertInput] = useState(stage.alerta_horas?.toString() ?? '')
  // Etapa que virou resultado perde o SLA no banco: o campo acompanha
  const [alertaBase, setAlertaBase] = useState(stage.alerta_horas)
  if (alertaBase !== stage.alerta_horas) {
    setAlertaBase(stage.alerta_horas)
    setAlertInput(stage.alerta_horas?.toString() ?? '')
  }
  const [mostrarExigencias, setMostrarExigencias] = useState(false)
  const exigidos = stage.campos_obrigatorios
  const ehPerda = stage.resultado === 'perdido'

  const style = { transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.5 : 1 }

  return (
    <div ref={setNodeRef} style={style}>
      <div style={{ background: '#fff', border: '1px solid #F1EFE5', borderRadius: 12, padding: '10px 14px', display: 'flex', alignItems: 'center', gap: 10 }}>

        {/* Drag handle */}
        <button {...attributes} {...listeners} tabIndex={-1}
          style={{ background: 'none', border: 'none', cursor: 'grab', color: '#D1D5DB', padding: 0, lineHeight: 0, flexShrink: 0, touchAction: 'none' }}>
          <svg width="14" height="14" fill="currentColor" viewBox="0 0 24 24">
            <path d="M8 6a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm0 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm0 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm8-16a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm0 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm0 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4z" />
          </svg>
        </button>

        {/* Color swatch */}
        <div style={{ position: 'relative', flexShrink: 0 }}>
          <button onClick={onColorPickerToggle} title="Mudar cor"
            style={{ width: 22, height: 22, borderRadius: '50%', background: stage.cor, border: '2px solid #fff', boxShadow: '0 0 0 1px #EBE7DA', cursor: 'pointer', transition: 'transform 0.15s' }}
          />
          {showColorPicker && (
            <div style={{ position: 'absolute', left: 0, top: 28, zIndex: 20, background: '#fff', borderRadius: 12, boxShadow: '0 4px 20px rgba(0,0,0,0.12)', border: '1px solid #F1EFE5', padding: 10, display: 'grid', gridTemplateColumns: 'repeat(6,1fr)', gap: 6, width: 172 }}>
              {PRESET_COLORS.map(cor => (
                <button key={cor} onClick={() => onColorChange(cor)}
                  style={{ width: 22, height: 22, borderRadius: '50%', background: cor, border: stage.cor === cor ? '2px solid #3E9849' : '2px solid #fff', boxShadow: '0 0 0 1px #EBE7DA', cursor: 'pointer', transition: 'transform 0.1s' }}
                />
              ))}
            </div>
          )}
        </div>

        {/* Name */}
        {isEditingName ? (
          <input autoFocus value={editNameValue} onChange={e => onEditNameChange(e.target.value)}
            onBlur={onEditNameSave}
            onKeyDown={e => { if (e.key === 'Enter') onEditNameSave(); if (e.key === 'Escape') onEditNameCancel() }}
            style={{ flex: 1, fontSize: 13, border: '1px solid #3E9849', borderRadius: 7, padding: '3px 8px', outline: 'none' }}
          />
        ) : (
          <button onClick={onEditNameStart} title="Renomear"
            style={{ flex: 1, textAlign: 'left', fontSize: 13, fontWeight: 600, color: '#25402C', background: 'none', border: 'none', cursor: 'pointer', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {stage.nome}
          </button>
        )}

        {/* Lead count badge */}
        {leadCount > 0 && (
          <span style={{ fontSize: 10, fontWeight: 600, background: '#F1EFE5', color: '#71856F', borderRadius: 99, padding: '2px 8px', flexShrink: 0 }}>
            {leadCount} lead{leadCount !== 1 ? 's' : ''}
          </span>
        )}

        {/* Etapa de resultado não tem SLA (o negócio já terminou) */}
        {!stage.resultado && (<>
        {/* SLA — alert hours */}
        <div style={{
          display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0,
          padding: '3px 8px', borderRadius: 8,
          background: stage.alerta_horas ? '#FEF2F2' : '#F9FAFB',
          border: `1px solid ${stage.alerta_horas ? '#FECACA' : '#EBE7DA'}`,
        }} title="SLA: após esse tempo na etapa, o card fica vermelho no funil">
          <svg width="12" height="12" fill="none" stroke={stage.alerta_horas ? '#EF4444' : '#D1D5DB'} viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
          <input type="number" min="1" value={alertInput} placeholder="—"
            onChange={e => setAlertInput(e.target.value)}
            onBlur={() => {
              const h = alertInput.trim() ? parseInt(alertInput, 10) : null
              const valid = h && h > 0 ? h : null
              if (valid !== stage.alerta_horas) onAlertHoursChange(valid)
              setAlertInput(valid?.toString() ?? '')
            }}
            style={{ width: 48, textAlign: 'center', fontSize: 11, fontWeight: 600, border: 'none', borderRadius: 4, padding: '2px 2px', outline: 'none', background: 'transparent', color: stage.alerta_horas ? '#DC2626' : '#71856F' }}
          />
          <span style={{ fontSize: 10, fontWeight: 500, color: stage.alerta_horas ? '#DC2626' : '#9CA3AF', whiteSpace: 'nowrap' }}>
            horas
          </span>
        </div>

        {/* SLA mensal toggle */}
        <button
          onClick={onSlaMensalToggle}
          title="SLA mensal: card fica vermelho ao virar o mês"
          style={{
            display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0,
            padding: '3px 8px', borderRadius: 8,
            background: stage.sla_mensal ? '#FEF2F2' : '#F9FAFB',
            border: `1px solid ${stage.sla_mensal ? '#FECACA' : '#EBE7DA'}`,
            cursor: 'pointer', fontSize: 10, fontWeight: 600,
            color: stage.sla_mensal ? '#DC2626' : '#9CA3AF',
          }}
        >
          <svg width="12" height="12" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
          </svg>
          Mensal
        </button>
        </>)}

        <button
          type="button"
          onClick={() => setMostrarExigencias(v => !v)}
          disabled={ehPerda}
          aria-expanded={mostrarExigencias && !ehPerda}
          title={ehPerda ? 'Etapa de perda não exige campos' : 'Campos que o lead precisa ter para entrar nesta etapa'}
          style={{
            flexShrink: 0, fontSize: 10, fontWeight: 600, padding: '3px 8px', borderRadius: 8,
            cursor: ehPerda ? 'not-allowed' : 'pointer', opacity: ehPerda ? 0.5 : 1,
            background: exigidos.length ? '#EEF2FF' : '#F9FAFB',
            border: `1px solid ${exigidos.length ? '#C7D2FE' : '#EBE7DA'}`,
            color: exigidos.length ? '#4F46E5' : '#9CA3AF',
          }}
        >
          Exigir{exigidos.length ? ` · ${exigidos.length}` : ''}
        </button>

        <select
          value={stage.resultado ?? ''}
          onChange={e => onResultadoChange(e.target.value === 'ganho' || e.target.value === 'perdido' ? e.target.value : null)}
          title="Resultado: entrar nesta etapa marca o negócio como ganho ou perdido"
          aria-label={`Resultado da etapa ${stage.nome}`}
          style={{
            flexShrink: 0, fontSize: 10, fontWeight: 600, padding: '3px 4px', borderRadius: 8, outline: 'none', cursor: 'pointer',
            background: stage.resultado === 'ganho' ? '#E8F7EE' : stage.resultado === 'perdido' ? '#FEF2F2' : '#F9FAFB',
            border: `1px solid ${stage.resultado === 'ganho' ? '#A7E3C1' : stage.resultado === 'perdido' ? '#FECACA' : '#EBE7DA'}`,
            color: stage.resultado === 'ganho' ? '#1D9E75' : stage.resultado === 'perdido' ? '#DC2626' : '#9CA3AF',
          }}
        >
          <option value="">Sem resultado</option>
          <option value="ganho">Ganho</option>
          <option value="perdido">Perdido</option>
        </select>

        {/* Delete */}
        {bloqueiaExclusao ? (
          <span title="Mova os leads (inclusive os perdidos) antes de excluir" style={{ padding: 4, color: '#EBE7DA', lineHeight: 0, flexShrink: 0, cursor: 'not-allowed' }}>
            <svg width="14" height="14" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
            </svg>
          </span>
        ) : (
          <button onClick={onDeleteRequest} title="Excluir etapa"
            style={{ padding: 4, background: 'none', border: 'none', cursor: 'pointer', color: '#D1D5DB', borderRadius: 6, lineHeight: 0, flexShrink: 0, transition: 'color 0.15s' }}
            onMouseEnter={e => (e.currentTarget.style.color = '#EF4444')}
            onMouseLeave={e => (e.currentTarget.style.color = '#D1D5DB')}
          >
            <svg width="14" height="14" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
            </svg>
          </button>
        )}
      </div>

      {mostrarExigencias && !ehPerda && (
        <div style={{ margin: '4px 0 0', padding: '10px 14px', background: '#fff', border: '1px solid #F1EFE5', borderRadius: 10, fontSize: 12 }}>
          <p style={{ fontWeight: 700, color: '#25402C', margin: '0 0 2px' }}>Exigir para entrar em &ldquo;{stage.nome}&rdquo;</p>
          <p style={{ color: '#9AA79C', margin: '0 0 8px', lineHeight: 1.4 }}>
            Quem mover um lead para cá precisa preencher estes campos. Automações e o WhatsApp movem sem exigir.
          </p>
          {exigidos.length > 0 && (
            <p style={{ color: '#4F46E5', margin: '0 0 8px', lineHeight: 1.4 }}>
              {exigidos.map(rotuloObrigatorio).join(', ')}
            </p>
          )}
          {([['Campos do lead', opcoesObrigatorios.fixos], ['Campos personalizados', opcoesObrigatorios.personalizados]] as const)
            .map(([titulo, opcoes]) => (
              <fieldset key={titulo} style={{ border: 'none', padding: 0, margin: '0 0 8px' }}>
                <legend style={{ fontSize: 11, fontWeight: 700, color: '#71856F', marginBottom: 4 }}>{titulo}</legend>
                {opcoes.length === 0 ? (
                  <p style={{ color: '#9AA79C', margin: 0 }}>Nenhum campo personalizado para este funil.</p>
                ) : (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 14px' }}>
                    {opcoes.map(o => (
                      <label key={o.chave} style={{ display: 'flex', alignItems: 'center', gap: 5, color: '#25402C', cursor: busy ? 'default' : 'pointer' }}>
                        <input type="checkbox" checked={exigidos.includes(o.chave)} disabled={busy}
                          onChange={() => onObrigatoriosChange(alternarObrigatorio(exigidos, o.chave))} />
                        {o.rotulo}{o.desativado && <span style={{ color: '#9AA79C' }}> (desativado)</span>}
                      </label>
                    ))}
                  </div>
                )}
              </fieldset>
            ))}
        </div>
      )}

      {/* Delete confirm */}
      {confirmDelete && (
        <div style={{ margin: '4px 0 0', padding: '10px 14px', background: '#FEF2F2', border: '1px solid #FECACA', borderRadius: 10, fontSize: 12 }}>
          {deleteError ? (
            <>
              <p style={{ color: '#DC2626', margin: '0 0 8px', lineHeight: 1.4 }}>{deleteError}</p>
              <button onClick={onDeleteCancel}
                style={{ width: '100%', padding: '6px', fontSize: 11, border: '1px solid #EBE7DA', borderRadius: 7, cursor: 'pointer', background: '#fff', color: '#71856F' }}>
                Fechar
              </button>
            </>
          ) : (
            <>
              <p style={{ fontWeight: 700, color: '#DC2626', margin: '0 0 2px' }}>Excluir etapa &ldquo;{stage.nome}&rdquo;?</p>
              <p style={{ color: '#EF4444', margin: '0 0 8px' }}>Esta ação não pode ser desfeita.</p>
              <div style={{ display: 'flex', gap: 6 }}>
                <button onClick={onDeleteConfirm} disabled={busy}
                  style={{ flex: 1, padding: '6px', fontSize: 11, fontWeight: 700, background: '#EF4444', color: '#fff', border: 'none', borderRadius: 7, cursor: 'pointer', opacity: busy ? 0.6 : 1 }}>
                  {busy ? '...' : 'Excluir'}
                </button>
                <button onClick={onDeleteCancel}
                  style={{ flex: 1, padding: '6px', fontSize: 11, border: '1px solid #EBE7DA', borderRadius: 7, cursor: 'pointer', background: '#fff', color: '#71856F' }}>
                  Cancelar
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}

function MotivosPerdaSection({ funnelId }: { funnelId: string }) {
  const [motivos,    setMotivos]    = useState<MotivoPerda[] | null>(null)
  const [erro,       setErro]       = useState<string | null>(null)
  const [novoNome,   setNovoNome]   = useState('')
  const [editandoId, setEditandoId] = useState<string | null>(null)
  const [editNome,   setEditNome]   = useState('')
  const [salvando,   setSalvando]   = useState(false)

  useEffect(() => {
    getMotivosPerda(funnelId, false)
      .then(setMotivos)
      .catch(() => { setMotivos([]); setErro('Não foi possível carregar os motivos de perda.') })
  }, [funnelId])

  async function executar(acao: () => Promise<void>) {
    setSalvando(true)
    setErro(null)
    try {
      await acao()
    } catch (e: unknown) {
      const code = (e as { code?: string })?.code
      setErro(code === '23505' ? 'Já existe um motivo com esse nome neste funil.' : 'Não foi possível salvar o motivo.')
    } finally {
      setSalvando(false)
    }
  }

  function handleCriar() {
    const nome = novoNome.trim()
    if (!nome || !motivos) return
    void executar(async () => {
      const criado = await createMotivoPerda(funnelId, nome, (motivos.at(-1)?.ordem ?? 0) + 1)
      setMotivos([...motivos, criado])
      setNovoNome('')
    })
  }

  function handleRenomear(m: MotivoPerda) {
    const nome = editNome.trim()
    setEditandoId(null)
    if (!nome || nome === m.nome) return
    void executar(async () => {
      await updateMotivoPerda(m.id, { nome })
      setMotivos(prev => prev?.map(x => x.id === m.id ? { ...x, nome } : x) ?? null)
    })
  }

  function handleAtivo(m: MotivoPerda) {
    void executar(async () => {
      await updateMotivoPerda(m.id, { ativo: !m.ativo })
      setMotivos(prev => prev?.map(x => x.id === m.id ? { ...x, ativo: !m.ativo } : x) ?? null)
    })
  }

  function handleMover(index: number, delta: -1 | 1) {
    if (!motivos) return
    const alvo = index + delta
    if (alvo < 0 || alvo >= motivos.length) return
    const reordenados = arrayMove(motivos, index, alvo).map((m, i) => ({ ...m, ordem: i + 1 }))
    void executar(async () => {
      setMotivos(reordenados)
      await reorderMotivosPerda(reordenados.map(m => m.id))
    })
  }

  const botaoSeta = { padding: 2, background: 'none', border: 'none', cursor: 'pointer', color: '#9AA79C', lineHeight: 0 }

  return (
    <section style={{ marginTop: 28 }}>
      <h3 style={{ fontSize: 14, fontWeight: 800, color: '#25402C', margin: 0 }}>Motivos de perda</h3>
      <p style={{ fontSize: 12, color: '#9AA79C', margin: '2px 0 12px' }}>
        Lista que aparece ao marcar um negócio deste funil como perdido. &ldquo;Outro&rdquo; pede uma descrição.
        Desative o motivo que não quiser mais oferecer: os leads que já o usam continuam com ele.
      </p>

      {erro && <p style={{ fontSize: 12, color: '#DC2626', margin: '0 0 8px' }}>{erro}</p>}
      {motivos === null ? (
        <p style={{ fontSize: 12, color: '#9AA79C' }}>Carregando...</p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 10 }}>
          {motivos.length === 0 && <p style={{ fontSize: 12, color: '#9AA79C', margin: 0 }}>Nenhum motivo cadastrado.</p>}
          {motivos.map((m, i) => (
            <div key={m.id} style={{ background: '#fff', border: '1px solid #F1EFE5', borderRadius: 10, padding: '7px 12px', display: 'flex', alignItems: 'center', gap: 8, opacity: m.ativo ? 1 : 0.6 }}>
              <div style={{ display: 'flex', flexDirection: 'column', flexShrink: 0 }}>
                <button onClick={() => handleMover(i, -1)} disabled={salvando || i === 0} title="Subir" aria-label={`Subir ${m.nome}`} style={botaoSeta}>
                  <svg width="12" height="12" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 15l7-7 7 7" /></svg>
                </button>
                <button onClick={() => handleMover(i, 1)} disabled={salvando || i === motivos.length - 1} title="Descer" aria-label={`Descer ${m.nome}`} style={botaoSeta}>
                  <svg width="12" height="12" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" /></svg>
                </button>
              </div>
              {editandoId === m.id ? (
                <input
                  autoFocus value={editNome}
                  onChange={e => setEditNome(e.target.value)}
                  onBlur={() => handleRenomear(m)}
                  onKeyDown={e => { if (e.key === 'Enter') handleRenomear(m); if (e.key === 'Escape') setEditandoId(null) }}
                  style={{ flex: 1, fontSize: 13, border: '1px solid #3E9849', borderRadius: 7, padding: '3px 8px', outline: 'none' }}
                />
              ) : (
                <button onClick={() => { setEditandoId(m.id); setEditNome(m.nome) }} title="Renomear"
                  style={{ flex: 1, textAlign: 'left', fontSize: 13, fontWeight: 600, color: '#25402C', background: 'none', border: 'none', cursor: 'pointer', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {m.nome}
                </button>
              )}
              <button onClick={() => handleAtivo(m)} disabled={salvando}
                style={{
                  flexShrink: 0, fontSize: 10, fontWeight: 700, padding: '3px 10px', borderRadius: 99, cursor: 'pointer',
                  border: `1px solid ${m.ativo ? '#A7E3C1' : '#EBE7DA'}`,
                  background: m.ativo ? '#E8F7EE' : '#F9FAFB', color: m.ativo ? '#1D9E75' : '#9CA3AF',
                }}>
                {m.ativo ? 'Ativo' : 'Inativo'}
              </button>
            </div>
          ))}
        </div>
      )}

      <div style={{ display: 'flex', gap: 8 }}>
        <input
          type="text" value={novoNome}
          onChange={e => setNovoNome(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') handleCriar() }}
          placeholder="Novo motivo de perda..."
          style={{ flex: 1, fontSize: 13, border: '1px solid #EBE7DA', borderRadius: 10, padding: '9px 12px', outline: 'none', background: '#fff' }}
        />
        <button
          onClick={handleCriar}
          disabled={salvando || !novoNome.trim() || motivos === null}
          style={{ padding: '9px 18px', fontSize: 13, fontWeight: 700, background: '#3E9849', color: '#fff', border: 'none', borderRadius: 10, cursor: 'pointer', opacity: salvando || !novoNome.trim() ? 0.5 : 1 }}
        >
          + Adicionar
        </button>
      </div>
    </section>
  )
}

// ── Agendamento (migração 157) ────────────────────────────────────────────────

/**
 * Como este funil agenda e acompanha o comparecimento. A data e hora do
 * agendamento morem no negócio (colunas do banco); o que o gestor escolhe aqui
 * é o nome que aparece, a etapa em que o negócio fica agendado e para onde
 * volta quando o paciente não compareceu.
 */
function AgendamentoSection({ funnel, onSaved, onAviso }: {
  funnel:   FunnelWithStages
  onSaved:  (config: FunnelConfig) => void
  onAviso:  (ok: boolean, texto: string) => void
}) {
  const [config,   setConfig]   = useState<FunnelConfig>(funnel.config ?? {})
  const [salvando, setSalvando] = useState(false)

  // Etapas de resultado (ganho/perdido) não recebem negócio agendado
  const etapas = etapasDeAgendamento(funnel.stages)

  async function salvar(novo: FunnelConfig) {
    setSalvando(true)
    try {
      await updateFunnel(funnel.id, { config: novo })
      setConfig(novo)
      onSaved(novo)
      onAviso(true, 'Salvo')
    } catch (e: unknown) {
      onAviso(false, (e as { message?: string })?.message ?? 'Não foi possível salvar a configuração.')
    } finally {
      setSalvando(false)
    }
  }

  const campo = { width: '100%', fontSize: 13, border: '1px solid #EBE7DA', borderRadius: 10, padding: '9px 12px', outline: 'none', background: '#fff', boxSizing: 'border-box' as const }
  const rotulo = { display: 'block', fontSize: 12, fontWeight: 700, color: '#25402C', marginBottom: 4 }

  function etapaDe(id: string | undefined): string {
    return id ?? ''
  }

  return (
    <section style={{ marginTop: 28 }}>
      <h3 style={{ fontSize: 14, fontWeight: 800, color: '#25402C', margin: 0 }}>Agendamento</h3>
      <p style={{ fontSize: 12, color: '#9AA79C', margin: '2px 0 12px' }}>
        Data e hora que o atendente marca no atendimento, a etapa em que o negócio fica agendado
        e o que acontece quando o paciente não compareceu.
      </p>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, background: '#fff', border: '1px solid #F1EFE5', borderRadius: 12, padding: 14 }}>
        <div>
          <label style={rotulo} htmlFor="cfg-rotulo-agendamento">Nome que aparece</label>
          <input
            id="cfg-rotulo-agendamento" type="text" defaultValue={config.rotulo_agendamento ?? 'Agendado para'}
            disabled={salvando}
            onBlur={e => {
              const rotulo = e.target.value.trim()
              if (rotulo === (config.rotulo_agendamento ?? 'Agendado para')) return
              void salvar({ ...config, rotulo_agendamento: rotulo })
            }}
            style={campo}
          />
        </div>

        <div>
          <label style={rotulo} htmlFor="cfg-etapa-agendamento">Etapa do negócio agendado</label>
          <select
            id="cfg-etapa-agendamento" value={etapaDe(config.etapa_agendamento)} disabled={salvando}
            onChange={e => void salvar({ ...config, etapa_agendamento: e.target.value || undefined })}
            style={campo}
          >
            <option value="">— Não mover o card —</option>
            {etapas.map(s => <option key={s.id} value={s.id}>{s.nome}</option>)}
          </select>
        </div>

        <div>
          <label style={rotulo} htmlFor="cfg-etapa-retorno">Etapa quando o paciente não compareceu</label>
          <select
            id="cfg-etapa-retorno" value={etapaDe(config.etapa_retorno)} disabled={salvando}
            onChange={e => void salvar({ ...config, etapa_retorno: e.target.value || undefined })}
            style={campo}
          >
            <option value="">— Deixar onde está —</option>
            {etapas.map(s => <option key={s.id} value={s.id}>{s.nome}</option>)}
          </select>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <input
            id="cfg-comparecimento" type="checkbox" checked={config.comparecimento_obrigatorio ?? false} disabled={salvando}
            onChange={e => void salvar({ ...config, comparecimento_obrigatorio: e.target.checked })}
          />
          <label htmlFor="cfg-comparecimento" style={{ fontSize: 13, color: '#25402C' }}>
            Comparecimento obrigatório (o ganho exige responder se o paciente compareceu)
          </label>
        </div>

        <div>
          <label style={rotulo} htmlFor="cfg-antecedencia">Lembrete (dias antes)</label>
          <input
            id="cfg-antecedencia" type="number" min={0} max={30} disabled={salvando}
            value={config.antecedencia_dias ?? 1}
            onChange={e => {
              const n = Number(e.target.value)
              setConfig({ ...config, antecedencia_dias: Number.isFinite(n) ? Math.min(Math.max(n, 0), 30) : 0 })
            }}
            onBlur={() => void salvar({ ...config, antecedencia_dias: config.antecedencia_dias ?? 1 })}
            style={{ ...campo, width: 120 }}
          />
          <span style={{ fontSize: 12, color: '#9AA79C', marginLeft: 8 }}>1 = um dia antes do agendamento</span>
        </div>
      </div>
    </section>
  )
}
