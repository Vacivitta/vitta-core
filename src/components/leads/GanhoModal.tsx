'use client'

import { useState } from 'react'
import { lerNumeroBR } from '@/lib/campos'

interface Props {
  /** Texto abaixo do título (ex.: para onde o contato vai) */
  descricao: string
  /** Valor que o negócio já tem (negociado, proposta ou orçamentos), para vir preenchido */
  valorAtual: number | null
  onCancelar: () => void
  /** Grava o ganho; se lançar erro, a mensagem aparece no modal e ele continua aberto */
  onConfirmar: (valor: number | null) => Promise<void>
}

const FORMATO_VALOR = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** Modal de desfecho "Ganho" do kanban: confirma o valor fechado antes de mover. */
export default function GanhoModal({ descricao, valorAtual, onCancelar, onConfirmar }: Props) {
  const [texto,  setTexto]  = useState(valorAtual && valorAtual > 0 ? FORMATO_VALOR.format(valorAtual) : '')
  const [saving, setSaving] = useState(false)
  const [erro,   setErro]   = useState('')
  const valor = texto.trim() === '' ? null : lerNumeroBR(texto)
  const invalido = texto.trim() !== '' && (valor === null || valor < 0)

  async function confirmar() {
    if (invalido || saving) return
    setSaving(true)
    setErro('')
    try {
      await onConfirmar(valor === null ? null : Math.round(valor * 100) / 100)
    } catch (err) {
      setErro((err as { message?: string })?.message ?? 'Erro ao marcar como ganho.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 60, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, background: 'rgba(37,64,44,0.35)' }}>
      <div role="dialog" aria-labelledby="ganho-titulo" style={{ background: '#fff', borderRadius: 18, boxShadow: '0 20px 60px -15px rgba(37,64,44,0.35)', width: '100%', maxWidth: 380, padding: 20 }}>
        <h3 id="ganho-titulo" style={{ fontWeight: 800, color: '#25402C', fontSize: 16, margin: '0 0 2px' }}>Marcar negócio como ganho</h3>
        <p style={{ fontSize: 12, color: '#71856F', marginBottom: 16 }}>{descricao}</p>
        <label htmlFor="ganho-valor" style={{ fontSize: 12, fontWeight: 700, color: '#35543B', display: 'block', marginBottom: 6 }}>Valor fechado (R$)</label>
        <input
          id="ganho-valor"
          autoFocus
          inputMode="decimal"
          value={texto}
          onChange={e => setTexto(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') void confirmar() }}
          placeholder="0,00"
          style={{ width: '100%', borderRadius: 12, border: `1px solid ${invalido ? '#C4534A' : '#EBE7DA'}`, padding: '8px 12px', fontSize: 14, outline: 'none', boxSizing: 'border-box', color: '#25402C' }}
        />
        <p style={{ fontSize: 11, color: invalido ? '#C4534A' : '#9AA79C', margin: '4px 0 0' }}>
          {invalido ? 'Digite um valor em reais, ex.: 1.250,00' : 'Fica como valor negociado do negócio (card e ficha). Pode deixar em branco.'}
        </p>
        {erro && <p style={{ fontSize: 12, color: '#C4534A', margin: '8px 0 0' }}>{erro}</p>}
        <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
          <button onClick={onCancelar} disabled={saving} style={{ flex: 1, padding: '8px', fontSize: 13, border: '1px solid #EBE7DA', borderRadius: 12, background: 'transparent', cursor: 'pointer', color: '#71856F' }}>
            Cancelar
          </button>
          <button
            onClick={() => void confirmar()}
            disabled={invalido || saving}
            style={{ flex: 1, padding: '8px', fontSize: 13, background: '#1D9E75', color: '#fff', borderRadius: 12, border: 'none', cursor: 'pointer', fontWeight: 700, opacity: (invalido || saving) ? 0.5 : 1 }}
          >
            {saving ? 'Salvando...' : 'Marcar ganho'}
          </button>
        </div>
      </div>
    </div>
  )
}
