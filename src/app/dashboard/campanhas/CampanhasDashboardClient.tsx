'use client'

import { useState, useEffect, useCallback } from 'react'


interface CampanhaDados {
  campanha_id: string
  nome: string
  plataforma: string
  ativa: boolean
  leads: number
  enviados: number
  aceitos: number
  recusados: number
  /** null: o usuário não é gestor e não vê receita */
  receita: number | null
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
  const [verReceita, setVerReceita] = useState(false)

  // carregando nasce true e é ligado no clique do período (não no efeito)
  const fetchDados = useCallback(async (per: string) => {
    try {
      const res = await fetch(`/api/dashboard/campanhas?periodo=${per}`)
      if (!res.ok) throw new Error()
      const json = await res.json()
      setDados(json.campanhas ?? [])
      setVerReceita(json.ver_receita === true)
    } catch {
      // Silencioso: dados podem não existir ainda
    } finally {
      setCarregando(false)
    }
  }, [unitId])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- busca na API; o estado só muda depois do await
    fetchDados(periodo)
  }, [periodo, fetchDados])

  // Totais
  const totalLeads = dados.reduce((s, d) => s + d.leads, 0)
  const totalEnviados = dados.reduce((s, d) => s + d.enviados, 0)
  const totalAceitos = dados.reduce((s, d) => s + d.aceitos, 0)
  const totalRecusados = dados.reduce((s, d) => s + d.recusados, 0)
  const totalReceita = dados.reduce((s, d) => s + (d.receita ?? 0), 0)

  const mapaDados = new Map(dados.map(d => [d.campanha_id, d]))

  return (
    <div style={{ padding: '28px 32px', maxWidth: 1200, margin: '0 auto' }}>
      <h1 style={{ fontSize: 22, fontWeight: 800, color: '#25402C', margin: '0 0 4px' }}>Dashboard de Campanhas</h1>
      <p style={{ fontSize: 12.5, color: '#9AA79C', margin: '0 0 18px' }}>Rastreamento de origem e performance por campanha</p>

      {/* Filtro de período */}
      <div style={{ display: 'flex', gap: 6, marginBottom: 20 }}>
        {PERIODOS.map(p => (
          <button key={p.chave} onClick={() => { if (p.chave !== periodo) { setCarregando(true); setPeriodo(p.chave) } }}
            style={{
              padding: '6px 14px', borderRadius: 999, border: 'none', cursor: 'pointer',
              fontSize: 12, fontWeight: periodo === p.chave ? 700 : 500,
              background: periodo === p.chave ? '#3E9849' : 'transparent',
              color: periodo === p.chave ? '#FFFFFF' : '#25402C',
            }}>
            {p.label}
          </button>
        ))}
      </div>

      {/* KPIs */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12, marginBottom: 24 }}>
        <Kpi label="Leads" valor={totalLeads} cor={'#25402C'} />
        <Kpi label="Enviados" valor={totalEnviados} cor={'#3E9849'} />
        <Kpi label="Aceitos" valor={totalAceitos} cor={'#3E9849'} />
        <Kpi label="Recusados" valor={totalRecusados} cor={'#C05B3A'} />
        {verReceita && (
          <Kpi label="Receita" valor={`R$ ${totalReceita.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`} cor={'#C87F1B'} />
        )}
      </div>

      {/* Tabela */}
      <div style={{ background: '#FFFFFF', border: `1px solid ${'#EBE7DA'}`, borderRadius: 16, overflow: 'hidden' }}>
        {carregando ? (
          <div style={{ padding: 40, textAlign: 'center', color: '#9AA79C', fontSize: 13 }}>Carregando...</div>
        ) : dados.length === 0 ? (
          <div style={{ padding: 40, textAlign: 'center', color: '#9AA79C', fontSize: 13 }}>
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
                {verReceita && <th style={{ ...thStyle, textAlign: 'right' }}>Receita</th>}
              </tr>
            </thead>
            <tbody>
              {dados.map(d => (
                <tr key={d.campanha_id} style={{ background: d.ativa ? '#FFFFFF' : '#F6F4EC' }}>
                  <td style={tdStyle}>
                    <span style={{ fontWeight: 600, color: '#25402C' }}>{d.nome}</span>
                    {!d.ativa && <span style={{ fontSize: 10, color: '#9AA79C', marginLeft: 6 }}>(inativa)</span>}
                  </td>
                  <td style={tdStyle}>{PLATAFORMA_LABEL[d.plataforma] ?? d.plataforma}</td>
                  <td style={{ ...tdStyle, textAlign: 'right', fontWeight: 600 }}>{d.leads}</td>
                  <td style={{ ...tdStyle, textAlign: 'right' }}>{d.enviados}</td>
                  <td style={{ ...tdStyle, textAlign: 'right', color: '#3E9849', fontWeight: 600 }}>{d.aceitos}</td>
                  <td style={{ ...tdStyle, textAlign: 'right', color: '#C05B3A' }}>{d.recusados}</td>
                  {verReceita && (
                    <td style={{ ...tdStyle, textAlign: 'right', fontWeight: 600 }}>
                      {d.receita
                        ? `R$ ${d.receita.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`
                        : '—'}
                    </td>
                  )}
                </tr>
              ))}
              {/* Total */}
              <tr style={{ background: '#F6F4EC' }}>
                <td style={{ ...tdStyle, fontWeight: 800, color: '#25402C' }}>Total</td>
                <td style={tdStyle} />
                <td style={{ ...tdStyle, textAlign: 'right', fontWeight: 800 }}>{totalLeads}</td>
                <td style={{ ...tdStyle, textAlign: 'right', fontWeight: 600 }}>{totalEnviados}</td>
                <td style={{ ...tdStyle, textAlign: 'right', fontWeight: 800, color: '#3E9849' }}>{totalAceitos}</td>
                <td style={{ ...tdStyle, textAlign: 'right', fontWeight: 600, color: '#C05B3A' }}>{totalRecusados}</td>
                {verReceita && (
                  <td style={{ ...tdStyle, textAlign: 'right', fontWeight: 800 }}>
                    {totalReceita > 0
                      ? `R$ ${totalReceita.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`
                      : '—'}
                  </td>
                )}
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
    <div style={{ background: '#FFFFFF', border: `1px solid ${'#EBE7DA'}`, borderRadius: 16, padding: '14px 16px' }}>
      <div style={{ fontSize: 10, fontWeight: 700, color: '#9AA79C', textTransform: 'uppercase', letterSpacing: 0.5 }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 800, color: cor, marginTop: 4 }}>{valor}</div>
    </div>
  )
}

const thStyle: React.CSSProperties = {
  textAlign: 'left', padding: '10px 14px', color: '#9AA79C', borderBottom: `1px solid ${'#EBE7DA'}`, fontWeight: 600,
}

const tdStyle: React.CSSProperties = {
  padding: '10px 14px', borderBottom: `1px solid ${'#EBE7DA'}`, color: '#25402C',
}
