'use client'

import { useState, useEffect, useCallback } from 'react'

const COR = {
  tinta:  '#1a1a2e',
  fraco:  '#6b7280',
  medio:  '#374151',
  borda:  '#e5e7eb',
  branco: '#ffffff',
  verde:  '#059669',
  vermelho: '#dc2626',
  azul:   '#2563eb',
  amber:  '#d97706',
  fundo:  '#f9fafb',
  card:   '#ffffff',
}

interface CampanhaDados {
  campanha_id: string
  nome: string
  plataforma: string
  ativa: boolean
  leads: number
  enviados: number
  aceitos: number
  recusados: number
  receita: number
}

interface Props {
  campanhas: { id: string; nome: string; plataforma: string; ativa: boolean }[]
  unitId: string
  periodoInicial: string
}

const PERIODOS = [
  { chave: '7d',  label: '7 dias' },
  { chave: '30d', label: '30 dias' },
  { chave: '90d', label: '90 dias' },
  { chave: 'all', label: 'Todo período' },
]

const PLATAFORMA_LABEL: Record<string, string> = {
  meta: 'Meta', google: 'Google', direto: 'Direto', outro: 'Outro',
}

export default function CampanhasDashboardClient({ campanhas: iniciais, unitId, periodoInicial }: Props) {
  const [dados, setDados] = useState<CampanhaDados[]>([])
  const [periodo, setPeriodo] = useState(periodoInicial)
  const [carregando, setCarregando] = useState(true)

  const fetchDados = useCallback(async (per: string) => {
    setCarregando(true)
    try {
      const res = await fetch(`/api/dashboard/campanhas?periodo=${per}`)
      if (!res.ok) throw new Error()
      const json = await res.json()
      setDados(json.campanhas ?? [])
    } catch {
      // Silencioso: dados podem não existir ainda
    } finally {
      setCarregando(false)
    }
  }, [unitId])

  useEffect(() => {
    fetchDados(periodo)
  }, [periodo, fetchDados])

  // Totais
  const totalLeads = dados.reduce((s, d) => s + d.leads, 0)
  const totalEnviados = dados.reduce((s, d) => s + d.enviados, 0)
  const totalAceitos = dados.reduce((s, d) => s + d.aceitos, 0)
  const totalRecusados = dados.reduce((s, d) => s + d.recusados, 0)
  const totalReceita = dados.reduce((s, d) => s + d.receita, 0)

  const mapaDados = new Map(dados.map(d => [d.campanha_id, d]))

  return (
    <div style={{ padding: '28px 32px', maxWidth: 1200, margin: '0 auto' }}>
      <h1 style={{ fontSize: 22, fontWeight: 800, color: COR.tinta, margin: '0 0 4px' }}>Dashboard de Campanhas</h1>
      <p style={{ fontSize: 12.5, color: COR.fraco, margin: '0 0 18px' }}>Rastreamento de origem e performance por campanha</p>

      {/* Filtro de período */}
      <div style={{ display: 'flex', gap: 6, marginBottom: 20 }}>
        {PERIODOS.map(p => (
          <button key={p.chave} onClick={() => setPeriodo(p.chave)}
            style={{
              padding: '6px 14px', borderRadius: 8, border: 'none', cursor: 'pointer',
              fontSize: 12, fontWeight: periodo === p.chave ? 700 : 500,
              background: periodo === p.chave ? COR.tinta : COR.fundo,
              color: periodo === p.chave ? COR.branco : COR.medio,
            }}>
            {p.label}
          </button>
        ))}
      </div>

      {/* KPIs */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12, marginBottom: 24 }}>
        <Kpi label="Leads" valor={totalLeads} cor={COR.tinta} />
        <Kpi label="Enviados" valor={totalEnviados} cor={COR.azul} />
        <Kpi label="Aceitos" valor={totalAceitos} cor={COR.verde} />
        <Kpi label="Recusados" valor={totalRecusados} cor={COR.vermelho} />
        <Kpi label="Receita" valor={`R$ ${totalReceita.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`} cor={COR.amber} />
      </div>

      {/* Tabela */}
      <div style={{ background: COR.card, border: `1px solid ${COR.borda}`, borderRadius: 12, overflow: 'hidden' }}>
        {carregando ? (
          <div style={{ padding: 40, textAlign: 'center', color: COR.fraco, fontSize: 13 }}>Carregando...</div>
        ) : dados.length === 0 ? (
          <div style={{ padding: 40, textAlign: 'center', color: COR.fraco, fontSize: 13 }}>
            Nenhum dado para este período. Cadastre campanhas em <strong>Configurações → Campanhas</strong>.
          </div>
        ) : (
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
            <thead>
              <tr>
                <th style={thStyle}>Campanha</th>
                <th style={thStyle}>Plataforma</th>
                <th style={{ ...thStyle, textAlign: 'right' }}>Leads</th>
                <th style={{ ...thStyle, textAlign: 'right' }}>Enviados</th>
                <th style={{ ...thStyle, textAlign: 'right' }}>Aceites</th>
                <th style={{ ...thStyle, textAlign: 'right' }}>Recusas</th>
                <th style={{ ...thStyle, textAlign: 'right' }}>Receita</th>
              </tr>
            </thead>
            <tbody>
              {dados.map(d => (
                <tr key={d.campanha_id} style={{ background: d.ativa ? COR.branco : COR.fundo }}>
                  <td style={tdStyle}>
                    <span style={{ fontWeight: 600, color: COR.tinta }}>{d.nome}</span>
                    {!d.ativa && <span style={{ fontSize: 10, color: COR.fraco, marginLeft: 6 }}>(inativa)</span>}
                  </td>
                  <td style={tdStyle}>{PLATAFORMA_LABEL[d.plataforma] ?? d.plataforma}</td>
                  <td style={{ ...tdStyle, textAlign: 'right', fontWeight: 600 }}>{d.leads}</td>
                  <td style={{ ...tdStyle, textAlign: 'right' }}>{d.enviados}</td>
                  <td style={{ ...tdStyle, textAlign: 'right', color: COR.verde, fontWeight: 600 }}>{d.aceitos}</td>
                  <td style={{ ...tdStyle, textAlign: 'right', color: COR.vermelho }}>{d.recusados}</td>
                  <td style={{ ...tdStyle, textAlign: 'right', fontWeight: 600 }}>
                    {d.receita > 0
                      ? `R$ ${d.receita.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`
                      : '—'}
                  </td>
                </tr>
              ))}
              {/* Total */}
              <tr style={{ background: COR.fundo }}>
                <td style={{ ...tdStyle, fontWeight: 800, color: COR.tinta }}>Total</td>
                <td style={tdStyle} />
                <td style={{ ...tdStyle, textAlign: 'right', fontWeight: 800 }}>{totalLeads}</td>
                <td style={{ ...tdStyle, textAlign: 'right', fontWeight: 600 }}>{totalEnviados}</td>
                <td style={{ ...tdStyle, textAlign: 'right', fontWeight: 800, color: COR.verde }}>{totalAceitos}</td>
                <td style={{ ...tdStyle, textAlign: 'right', fontWeight: 600, color: COR.vermelho }}>{totalRecusados}</td>
                <td style={{ ...tdStyle, textAlign: 'right', fontWeight: 800 }}>
                  {totalReceita > 0
                    ? `R$ ${totalReceita.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`
                    : '—'}
                </td>
              </tr>
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}

function Kpi({ label, valor, cor }: { label: string; valor: string | number; cor: string }) {
  return (
    <div style={{ background: COR.card, border: `1px solid ${COR.borda}`, borderRadius: 12, padding: '14px 16px' }}>
      <div style={{ fontSize: 10, fontWeight: 700, color: COR.fraco, textTransform: 'uppercase', letterSpacing: 0.5 }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 800, color: cor, marginTop: 4 }}>{valor}</div>
    </div>
  )
}

const thStyle: React.CSSProperties = {
  textAlign: 'left', padding: '10px 14px', color: COR.fraco, borderBottom: `1px solid ${COR.borda}`, fontWeight: 600,
}

const tdStyle: React.CSSProperties = {
  padding: '10px 14px', borderBottom: `1px solid ${COR.borda}`, color: COR.medio,
}
