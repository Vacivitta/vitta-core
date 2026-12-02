'use client'

import { useState, useRef, useEffect } from 'react'
import { createPortal } from 'react-dom'
import {
  format, startOfMonth, endOfMonth, startOfWeek,
  addDays, addMonths, subMonths, isSameDay, isSameMonth,
} from 'date-fns'
import { ptBR } from 'date-fns/locale'
import { lerHora, HORARIOS_RAPIDOS } from '@/lib/hora'

// ── Utils ─────────────────────────────────────────────────────────────────────

// Parseia "YYYY-MM-DDTHH:mm" como hora LOCAL (sem ambiguidade de timezone)
function parseLocalStr(s: string): Date {
  const [date, time] = s.split('T')
  const [y, mo, d] = date.split('-').map(Number)
  const [h, mi]    = time.split(':').map(Number)
  return new Date(y, mo - 1, d, h, mi, 0, 0)
}

function buildLocalStr(date: Date, h: number, mi: number): string {
  return (
    format(date, 'yyyy-MM-dd') +
    'T' +
    String(h).padStart(2, '0') +
    ':' +
    String(mi).padStart(2, '0')
  )
}

// ── Component ─────────────────────────────────────────────────────────────────

interface Props {
  value:        string              // "YYYY-MM-DDTHH:mm" hora local, ou ""
  onChange:     (v: string) => void // chamado ao confirmar
  placeholder?: string
  minNow?:      boolean             // desabilita datas/horas no passado
  label?:       string
  style?:       React.CSSProperties
}

export default function DateTimePicker({
  value, onChange, placeholder = 'Selecionar data e hora',
  minNow = false, label, style,
}: Props) {
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const [open,       setOpen]      = useState(false)
  const [popoverPos, setPopoverPos] = useState({ top: 0, left: 0 })
  const [mounted,    setMounted]   = useState(false)

  useEffect(() => { setMounted(true) }, [])

  // Estado interno do picker
  const initial = value ? parseLocalStr(value) : null
  const [view,     setView]   = useState<Date>(() => initial ?? new Date())
  const [selDate,  setSelDate] = useState<Date | null>(initial)
  const [hour,     setHour]   = useState<number>(initial?.getHours()   ?? 9)
  const [minute,   setMinute] = useState<number>(initial?.getMinutes() ?? 0)
  const [horaDigitada, setHoraDigitada] = useState('')

  // Sincroniza se value mudar externamente
  useEffect(() => {
    if (value) {
      const p = parseLocalStr(value)
      setSelDate(p); setView(p); setHour(p.getHours()); setMinute(p.getMinutes())
    } else {
      setSelDate(null)
    }
  }, [value])

  function openPicker() {
    if (triggerRef.current) {
      const rect      = triggerRef.current.getBoundingClientRect()
      const popH      = 520  // altura aproximada do popover
      const popW      = 280
      const viewH     = window.innerHeight
      const viewW     = window.innerWidth
      const MARGIN    = 8

      // Abre abaixo; se não couber, abre acima
      let top  = rect.bottom + MARGIN
      if (top + popH > viewH) top = Math.max(MARGIN, rect.top - popH - MARGIN)

      // Alinhado à esquerda do trigger; se ultrapassar a direita, empurra para dentro
      let left = rect.left
      if (left + popW > viewW - MARGIN) left = Math.max(MARGIN, viewW - popW - MARGIN)

      setPopoverPos({ top, left })
    }
    setHoraDigitada('')
    setOpen(v => !v)
  }

  // Fecha ao clicar fora
  useEffect(() => {
    if (!open) return
    function onDown(e: MouseEvent) {
      const t = e.target as Node
      if (
        popoverRef.current && !popoverRef.current.contains(t) &&
        triggerRef.current && !triggerRef.current.contains(t)
      ) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  // Grade do calendário
  const monthStart = startOfMonth(view)
  const monthEnd   = endOfMonth(view)
  const gridStart  = startOfWeek(monthStart, { weekStartsOn: 0 })
  const days: Date[] = []
  let cur = gridStart
  while (cur <= monthEnd || days.length % 7 !== 0) {
    days.push(cur)
    cur = addDays(cur, 1)
    if (days.length >= 42) break
  }

  const now      = new Date()
  const today    = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const minDate  = minNow ? today : null

  function isDisabled(day: Date) {
    return !!(minDate && day < minDate)
  }

  function handleConfirm() {
    if (!selDate) return
    onChange(buildLocalStr(selDate, hour, minute))
    setOpen(false)
  }

  function handleClear() {
    onChange('')
    setSelDate(null)
    setOpen(false)
  }

  const displayLabel = value
    ? format(parseLocalStr(value), "d 'de' MMMM 'às' HH:mm", { locale: ptBR })
    : ''

  const popover = open ? (
    <div
      ref={popoverRef}
      style={{
        position: 'fixed',
        top: popoverPos.top,
        left: popoverPos.left,
        zIndex: 9999,
        background: '#fff', borderRadius: 16,
        boxShadow: '0 12px 40px rgba(14,44,61,0.18), 0 2px 8px rgba(14,44,61,0.08)',
        border: '1px solid #EBE7DA', padding: '16px', width: 280,
      }}
    >
      {/* Navegação do mês */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
        <button type="button" onClick={() => setView(d => subMonths(d, 1))} style={navBtn}>
          <svg width="13" height="13" fill="none" stroke="#71856F" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M15 19l-7-7 7-7" />
          </svg>
        </button>
        <span style={{ fontSize: 13, fontWeight: 700, color: '#25402C', textTransform: 'capitalize' }}>
          {format(view, "MMMM 'de' yyyy", { locale: ptBR })}
        </span>
        <button type="button" onClick={() => setView(d => addMonths(d, 1))} style={navBtn}>
          <svg width="13" height="13" fill="none" stroke="#71856F" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M9 5l7 7-7 7" />
          </svg>
        </button>
      </div>

      {/* Cabeçalho dias */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', marginBottom: 4 }}>
        {['D','S','T','Q','Q','S','S'].map((d, i) => (
          <div key={i} style={{ textAlign: 'center', fontSize: 10, fontWeight: 700, color: '#9AA79C', padding: '2px 0' }}>
            {d}
          </div>
        ))}
      </div>

      {/* Grade de dias */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 2 }}>
        {days.map((day, i) => {
          const sel      = selDate && isSameDay(day, selDate)
          const curMonth = isSameMonth(day, view)
          const isToday  = isSameDay(day, today)
          const disabled = isDisabled(day)
          return (
            <button
              key={i}
              type="button"
              onClick={() => !disabled && setSelDate(day)}
              disabled={disabled}
              style={{
                width: 34, height: 34, borderRadius: 9, border: 'none',
                background: sel ? '#3E9849' : isToday && !sel ? '#E8F4E6' : 'transparent',
                color: sel ? '#fff' : !curMonth ? '#D1D9E0' : isToday ? '#3E9849' : '#25402C',
                fontSize: 12, fontWeight: sel || isToday ? 700 : 400,
                cursor: disabled ? 'default' : 'pointer',
                opacity: disabled ? 0.3 : 1,
                transition: 'background 0.1s',
              }}
              onMouseEnter={e => { if (!sel && !disabled && curMonth) (e.currentTarget as HTMLElement).style.background = '#F1EFE5' }}
              onMouseLeave={e => { if (!sel && !disabled) (e.currentTarget as HTMLElement).style.background = 'transparent' }}
            >
              {format(day, 'd')}
            </button>
          )
        })}
      </div>

      {/* Seletor de hora */}
      <div style={{ borderTop: '1px solid #F1EFE5', marginTop: 14, paddingTop: 14 }}>
        <p style={{ fontSize: 11, fontWeight: 700, color: '#9AA79C', textTransform: 'uppercase', letterSpacing: '0.05em', margin: '0 0 10px' }}>Horário</p>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <TimeSpinner value={hour} min={0} max={23} onChange={v => { setHour(v); setHoraDigitada('') }} label="h" />
          <span style={{ fontSize: 18, fontWeight: 700, color: '#25402C', lineHeight: 1 }}>:</span>
          <TimeSpinner value={minute} min={0} max={55} step={5} onChange={v => { setMinute(v); setHoraDigitada('') }} label="min" />
          <input
            type="text"
            inputMode="numeric"
            aria-label="Digitar horário"
            placeholder="ou digite 16:30"
            value={horaDigitada}
            onChange={e => {
              setHoraDigitada(e.target.value)
              const lida = lerHora(e.target.value)
              if (lida) { setHour(lida.hora); setMinute(lida.minuto) }
            }}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleConfirm() } }}
            style={{
              flex: 1, minWidth: 0, marginLeft: 6, padding: '8px 10px', fontSize: 13,
              border: `1px solid ${horaDigitada && !lerHora(horaDigitada) ? '#E8B4A0' : '#EBE7DA'}`,
              borderRadius: 9, color: '#25402C', outline: 'none',
            }}
          />
        </div>
        <div style={{ display: 'flex', gap: 4, marginTop: 10, flexWrap: 'wrap' }}>
          {HORARIOS_RAPIDOS.map(h => {
            const lida = lerHora(h)!
            const ativo = lida.hora === hour && lida.minuto === minute
            return (
              <button key={h} type="button"
                onClick={() => { setHour(lida.hora); setMinute(lida.minuto); setHoraDigitada('') }}
                style={{
                  flex: 1, padding: '5px 0', fontSize: 11.5, fontWeight: 600, borderRadius: 7, cursor: 'pointer',
                  border: `1px solid ${ativo ? '#3E9849' : '#EBE7DA'}`,
                  background: ativo ? '#E8F4E6' : '#fff', color: ativo ? '#3E9849' : '#71856F',
                }}>
                {h}
              </button>
            )
          })}
        </div>
      </div>

      {/* Botões */}
      <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
        <button type="button" onClick={handleClear}
          style={{ flex: 1, padding: '8px', fontSize: 12, fontWeight: 600, border: '1px solid #EBE7DA', borderRadius: 9, cursor: 'pointer', background: '#fff', color: '#71856F' }}>
          Limpar
        </button>
        <button type="button" onClick={handleConfirm} disabled={!selDate}
          style={{ flex: 2, padding: '8px', fontSize: 12, fontWeight: 700, border: 'none', borderRadius: 9, cursor: selDate ? 'pointer' : 'default', background: selDate ? '#3E9849' : '#EBE7DA', color: selDate ? '#fff' : '#9AA79C' }}>
          Confirmar
        </button>
      </div>
    </div>
  ) : null

  return (
    <div style={{ position: 'relative', ...style }}>
      {label && (
        <p style={{ fontSize: 12, fontWeight: 700, color: '#71856F', marginBottom: 6, marginTop: 0 }}>
          {label}
        </p>
      )}

      {/* Trigger */}
      <button
        ref={triggerRef}
        type="button"
        onClick={openPicker}
        style={{
          width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          padding: '9px 12px', border: `1px solid ${open ? '#3E9849' : '#EBE7DA'}`,
          borderRadius: 11, background: '#fff', cursor: 'pointer', gap: 8,
          boxShadow: open ? '0 0 0 3px rgba(62,152,73,0.12)' : 'none',
          transition: 'border-color 0.15s, box-shadow 0.15s',
        }}
      >
        <span style={{ fontSize: 13, color: displayLabel ? '#25402C' : '#9AA79C' }}>
          {displayLabel || placeholder}
        </span>
        <svg width="15" height="15" fill="none" stroke={open ? '#3E9849' : '#9AA79C'} viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
            d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
        </svg>
      </button>

      {/* Popover via portal — escapa de qualquer overflow:hidden pai */}
      {mounted && popover && createPortal(popover, document.body)}
    </div>
  )
}

// ── TimeSpinner ───────────────────────────────────────────────────────────────

function TimeSpinner({ value, min, max, step = 1, onChange, label }: {
  value: number; min: number; max: number; step?: number
  onChange: (v: number) => void; label: string
}) {
  function inc() { onChange(value + step > max ? min : value + step) }
  function dec() { onChange(value - step < min ? max : value - step) }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
      <button type="button" onClick={inc} style={spinBtn}>
        <svg width="12" height="12" fill="none" stroke="#71856F" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 15l7-7 7 7" />
        </svg>
      </button>
      <div style={{ textAlign: 'center' }}>
        <div style={{ fontSize: 22, fontWeight: 800, color: '#25402C', lineHeight: 1, fontVariantNumeric: 'tabular-nums', minWidth: 36 }}>
          {String(value).padStart(2, '0')}
        </div>
        <div style={{ fontSize: 10, color: '#9AA79C', fontWeight: 600 }}>{label}</div>
      </div>
      <button type="button" onClick={dec} style={spinBtn}>
        <svg width="12" height="12" fill="none" stroke="#71856F" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M19 9l-7 7-7-7" />
        </svg>
      </button>
    </div>
  )
}

// ── Styles compartilhados ─────────────────────────────────────────────────────

const navBtn: React.CSSProperties = {
  background: '#F1EFE5', border: 'none', borderRadius: 8,
  width: 30, height: 30, cursor: 'pointer',
  display: 'flex', alignItems: 'center', justifyContent: 'center',
}

const spinBtn: React.CSSProperties = {
  background: '#F1EFE5', border: 'none', borderRadius: 7,
  width: 28, height: 24, cursor: 'pointer',
  display: 'flex', alignItems: 'center', justifyContent: 'center',
}
