'use client'

import { useCallback } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'

export default function AutomacoesLandingPage() {
  const router = useRouter()

  const handleCriarFluxo = useCallback(() => {
    router.push('/configuracoes/automacoes/criar-fluxo')
  }, [router])

  return (
    <div style={{
      minHeight: '100vh',
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      padding: 40,
      background: '#F5F3EC',
    }}>
      <div style={{ textAlign: 'center', marginBottom: 36 }}>
        <div style={{
          width: 52, height: 52, borderRadius: 16, background: '#E8F7EE',
          display: 'inline-flex', alignItems: 'center', justifyContent: 'center', marginBottom: 14,
        }}>
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#25402C" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>
        </svg>
        </div>
        <h1 style={{ fontSize: 24, fontWeight: 800, color: '#25402C', margin: '0 0 6px', letterSpacing: '-0.02em' }}>
          Automações
        </h1>
        <p style={{ fontSize: 13, color: '#71856F', margin: 0 }}>
          Escolha como quer configurar
        </p>
      </div>

      <div style={{ display: 'flex', gap: 20, flexWrap: 'wrap', justifyContent: 'center' }}>
        {/* Criar fluxo */}
        <button onClick={handleCriarFluxo} style={{
          width: 260, padding: '26px 22px', borderRadius: 16, border: '1px solid #F1EFE5',
          background: '#fff', cursor: 'pointer', textAlign: 'left', transition: 'all 0.15s',
          boxShadow: '0 1px 3px rgba(0,0,0,0.04)',
        }}
        onMouseEnter={e => { (e.target as HTMLElement).style.boxShadow = '0 4px 12px rgba(0,0,0,0.08)'; (e.target as HTMLElement).style.transform = 'translateY(-2px)' }}
        onMouseLeave={e => { (e.target as HTMLElement).style.boxShadow = '0 1px 3px rgba(0,0,0,0.04)'; (e.target as HTMLElement).style.transform = 'none' }}
        >
          <div style={{
            width: 40, height: 40, borderRadius: 12, background: '#F0FDF4',
            display: 'flex', alignItems: 'center', justifyContent: 'center', marginBottom: 14,
          }}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#1D9E75" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 5v14M5 12h14"/>
            </svg>
          </div>
          <p style={{ fontSize: 15, fontWeight: 700, color: '#25402C', margin: '0 0 6px' }}>
            Criar um fluxo
          </p>
          <p style={{ fontSize: 12, color: '#9AA79C', margin: 0, lineHeight: 1.5 }}>
            Monte automações visuais com gatilhos, condições e ações. Ideal para regras customizadas.
          </p>
        </button>

        {/* Configurar automações */}
        <Link href="/configuracoes/automacoes/configurar" style={{ textDecoration: 'none', width: 260 }}>
          <div style={{
            padding: '26px 22px', borderRadius: 16, border: '1px solid #F1EFE5',
            background: '#fff', cursor: 'pointer', textAlign: 'left', transition: 'all 0.15s',
            boxShadow: '0 1px 3px rgba(0,0,0,0.04)',
          }}
          onMouseEnter={e => { (e.target as HTMLElement).style.boxShadow = '0 4px 12px rgba(0,0,0,0.08)'; (e.target as HTMLElement).style.transform = 'translateY(-2px)' }}
          onMouseLeave={e => { (e.target as HTMLElement).style.boxShadow = '0 1px 3px rgba(0,0,0,0.04)'; (e.target as HTMLElement).style.transform = 'none' }}
          >
            <div style={{
              width: 40, height: 40, borderRadius: 12, background: '#F1F4FF',
              display: 'flex', alignItems: 'center', justifyContent: 'center', marginBottom: 14,
            }}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#4F46E5" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="3"/>
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>
              </svg>
            </div>
            <p style={{ fontSize: 15, fontWeight: 700, color: '#25402C', margin: '0 0 6px' }}>
              Configurar automações
            </p>
            <p style={{ fontSize: 12, color: '#9AA79C', margin: 0, lineHeight: 1.5 }}>
              Acesse a configuração atual: automações de orçamento, WhatsApp, temporizadas e o histórico de execuções.
            </p>
          </div>
        </Link>
      </div>
    </div>
  )
}
