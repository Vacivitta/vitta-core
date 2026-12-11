'use client'

import { useState } from 'react'
import Link from 'next/link'
import { PERIODOS, type LinhaCampanha, type Periodo } from '@/lib/campanhas/contatos'

interface Props {
  periodo: Periodo
  linhas: LinhaCampanha[]
  totalNovos: number
  deCampanha: number
  erro: string | null
}

const PLATAFORMA_LABEL: Record<string, string> = {
  meta: 'Meta', google: 'Google', direto: 'Direto', outro: 'Outro',
}

const VERDE = '#25402C'
const CINZA = '#9AA79C'
const BORDA = '#EBE7DA'

function dataHora(iso: string): string {
  return new Date(iso).toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
  })
}

export default function ContatosPorCampanhaClient({ periodo, linhas, totalNovos, deCampanha, erro }: Props) {
  const [aberta, setAberta] = useState<string | null>(null)
  const semCampanha = Math.max(totalNovos - deCampanha, 0)

  return (
    <div style={{ padding: '28px 32px', maxWidth: 1100, margin: '0 auto' }}>
      <h1 style={{ fontSize: 22, fontWeight: 800, color: VERDE, margin: '0 0 4px' }}>Contatos por campanha</h1>
      <p style={{ fontSize: 12.5, color: CINZA, margin: '0 0 18px' }}>
        Quantos contatos cada campanha de marketing trouxe: anúncios da Meta que abrem conversa e links com UTM.
        Envios em massa ficam em Disparos.
      </p>

      <div style={{ display: 'flex', gap: 6, marginBottom: 20 }}>
        {PERIODOS.map(p => (
          <Link key={p.chave} href={`/dashboard/campanhas?periodo=${p.chave}`} replace
            style={{
              padding: '6px 14px', borderRadius: 999, textDecoration: 'none',
              fontSize: 12, fontWeight: periodo === p.chave ? 700 : 500,
              background: periodo === p.chave ? '#3E9849' : 'transparent',
              color: periodo === p.chave ? '#FFFFFF' : VERDE,
            }}>
            Últimos {p.label}
          </Link>
        ))}
      </div>

      {erro && (
        <div role="alert" style={{ background: '#FDECEA', color: '#C05B3A', borderRadius: 12, padding: '10px 14px', fontSize: 12.5, marginBottom: 16 }}>
          Não foi possível carregar os dados: {erro}
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12, marginBottom: 24 }}>
        <Kpi label="Novos contatos" valor={totalNovos} />
        <Kpi label="Vieram de campanha" valor={deCampanha} destaque />
        <Kpi label="Sem campanha identificada" valor={semCampanha} />
      </div>

      <div style={{ background: '#FFFFFF', border: `1px solid ${BORDA}`, borderRadius: 16, overflow: 'hidden' }}>
        {linhas.length === 0 ? (
          <div style={{ padding: 40, textAlign: 'center', color: CINZA, fontSize: 13 }}>
            Nenhuma campanha ainda. Elas aparecem aqui quando alguém chega por um anúncio, ou quando você as cadastra em
            <strong> Configurações → Campanhas de marketing</strong>.
          </div>
        ) : (
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
            <thead>
              <tr>
                <th style={th}>Campanha</th>
                <th style={th}>Plataforma</th>
                <th style={{ ...th, textAlign: 'right' }}>Contatos recebidos</th>
                <th style={{ ...th, textAlign: 'right' }}>Último contato</th>
              </tr>
            </thead>
            <tbody>
              {linhas.map(({ campanha, contatos, ultimo }) => {
                const expandida = aberta === campanha.id
                return [
                  <tr key={campanha.id}
                    onClick={() => contatos.length && setAberta(expandida ? null : campanha.id)}
                    style={{ cursor: contatos.length ? 'pointer' : 'default', background: campanha.ativa ? '#FFFFFF' : '#F6F4EC' }}>
                    <td style={td}>
                      {contatos.length > 0 && <span aria-hidden style={{ color: CINZA, marginRight: 6 }}>{expandida ? '▾' : '▸'}</span>}
                      <span style={{ fontWeight: 600 }}>{campanha.nome}</span>
                      {!campanha.ativa && <span style={{ fontSize: 10, color: CINZA, marginLeft: 6 }}>(inativa)</span>}
                    </td>
                    <td style={td}>{PLATAFORMA_LABEL[campanha.plataforma] ?? campanha.plataforma}</td>
                    <td style={{ ...td, textAlign: 'right', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{contatos.length}</td>
                    <td style={{ ...td, textAlign: 'right', color: CINZA, fontVariantNumeric: 'tabular-nums' }}>{ultimo ? dataHora(ultimo) : '—'}</td>
                  </tr>,
                  expandida && (
                    <tr key={`${campanha.id}-contatos`}>
                      <td colSpan={4} style={{ padding: '4px 14px 12px 34px', borderBottom: `1px solid ${BORDA}`, background: '#FBFAF6' }}>
                        <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                          {contatos.map(c => (
                            <li key={c.id} style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', borderBottom: `1px dashed ${BORDA}` }}>
                              <Link href={`/funil?lead=${c.id}`} style={{ color: VERDE, fontWeight: 600, textDecoration: 'none' }}>{c.nome}</Link>
                              <span style={{ color: CINZA, fontVariantNumeric: 'tabular-nums' }}>{dataHora(c.created_at)}</span>
                            </li>
                          ))}
                        </ul>
                      </td>
                    </tr>
                  ),
                ]
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}

function Kpi({ label, valor, destaque }: { label: string; valor: number; destaque?: boolean }) {
  return (
    <div style={{ background: '#FFFFFF', border: `1px solid ${BORDA}`, borderRadius: 16, padding: '14px 16px' }}>
      <div style={{ fontSize: 10, fontWeight: 700, color: CINZA, textTransform: 'uppercase', letterSpacing: 0.5 }}>{label}</div>
      <div style={{ fontSize: 24, fontWeight: 800, color: destaque ? '#3E9849' : VERDE, marginTop: 4, fontVariantNumeric: 'tabular-nums' }}>{valor}</div>
    </div>
  )
}

const th: React.CSSProperties = {
  textAlign: 'left', padding: '10px 14px', color: CINZA, borderBottom: `1px solid ${BORDA}`, fontWeight: 600,
}

const td: React.CSSProperties = {
  padding: '10px 14px', borderBottom: `1px solid ${BORDA}`, color: VERDE,
}
