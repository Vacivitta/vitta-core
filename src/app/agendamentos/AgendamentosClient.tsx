'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { format } from 'date-fns'
import { ptBR } from 'date-fns/locale'
import type { FunnelConfig, FunnelStage } from '@/types/database'
import {
  agendarLead, marcarCompareceu, marcarGanho, moveLeadStage, salvarValorNegociado,
} from '@/lib/leads'
import { etapaDoRetorno, instanteNoDia, partesNaUnidade, rotuloDoAgendamento } from '@/lib/agendamento'
import { paraHorarioBR } from '@/lib/datas-br'
import GanhoModal from '@/components/leads/GanhoModal'

interface Agendamento {
  id: string
  nome: string
  sobrenome: string | null
  telefone: string | null
  agendado_para: string | null
  compareceu: boolean | null
  stage_id: string
  funnel_id: string
  status: string
}

interface Funil { id: string; nome: string; config: FunnelConfig | null }

interface Props {
  agendamentos: Agendamento[]
  /** Conversa mais recente de cada negócio, para abrir o atendimento */
  conversas: Record<string, string>
  funis: Funil[]
  etapas: FunnelStage[]
  fuso: string
}

export default function AgendamentosClient({ agendamentos, conversas, funis, etapas, fuso }: Props) {
  const [lista, setLista] = useState<Agendamento[]>(agendamentos)
  const [salvando, setSalvando] = useState<string | null>(null)
  const [erro, setErro] = useState<string | null>(null)
  const [comparecendo, setComparecendo] = useState<Agendamento | null>(null)
  const [ganho, setGanho] = useState<Agendamento | null>(null)

  const agora = new Date()
  const hoje = partesNaUnidade(agora, fuso)

  const configDe = (lead: Agendamento): FunnelConfig | null =>
    (funis.find(f => f.id === lead.funnel_id)?.config ?? null)

  const grupos = useMemo(() => {
    const deHoje: Agendamento[] = []
    const deAmanha: Agendamento[] = []
    for (const a of lista) {
      if (!a.agendado_para) continue
      const p = partesNaUnidade(new Date(a.agendado_para), fuso)
      const diff = Math.round(
        (Date.UTC(p.ano, p.mes - 1, p.dia) - Date.UTC(hoje.ano, hoje.mes - 1, hoje.dia)) / 86400000,
      )
      if (diff <= 0) deHoje.push(a)
      else deAmanha.push(a)
    }
    return { deHoje, deAmanha }
  }, [lista, fuso, hoje.ano, hoje.mes, hoje.dia])

  async function moverPara(lead: Agendamento, dias: number) {
    if (!lead.agendado_para) return
    setSalvando(lead.id)
    setErro(null)
    try {
      const novo = instanteNoDia(fuso, lead.agendado_para, dias)
      await agendarLead(lead.id, novo)
      setLista(prev => prev.map(a => a.id === lead.id ? { ...a, agendado_para: novo } : a))
    } catch (e: unknown) {
      setErro((e as { message?: string })?.message ?? 'Não foi possível mudar a data.')
    } finally {
      setSalvando(null)
    }
  }

  async function responder(lead: Agendamento, compareceu: boolean) {
    setComparecendo(null)
    setSalvando(lead.id)
    setErro(null)
    try {
      if (compareceu) {
        setGanho(lead)
        return
      }
      await marcarCompareceu(lead.id, false)
      const etapa = etapaDoRetorno(configDe(lead), etapas, lead.stage_id)
      if (etapa) await moveLeadStage(lead.id, etapa.id, etapa.ordem, lead.stage_id, 'agendamentos')
      setLista(prev => prev.map(a => a.id === lead.id ? { ...a, compareceu: false } : a))
    } catch (e: unknown) {
      setErro((e as { message?: string })?.message ?? 'Não foi possível registrar o comparecimento.')
    } finally {
      setSalvando(null)
    }
  }

  async function confirmarGanho(valor: number | null) {
    if (!ganho) return
    if (valor != null) await salvarValorNegociado(ganho.id, valor)
    await marcarCompareceu(ganho.id, true)
    await marcarGanho(ganho.id)
    setLista(prev => prev.map(a => a.id === ganho.id ? { ...a, compareceu: true } : a))
    setGanho(null)
  }

  const cartao: React.CSSProperties = {
    background: '#fff', border: '1px solid #EBE7DA', borderRadius: 16, padding: 14,
    display: 'flex', flexDirection: 'column', gap: 10,
  }
  const botao: React.CSSProperties = {
    padding: '8px 12px', fontSize: 12, fontWeight: 700, borderRadius: 12, cursor: 'pointer',
    border: '1px solid #E9E5D8', background: '#fff', color: '#71856F', fontFamily: 'inherit',
  }
  const botaoPrincipal: React.CSSProperties = {
    ...botao, background: '#3E9849', border: '1px solid #3E9849', color: '#fff',
  }

  function item(a: Agendamento, dia: 'hoje' | 'amanha') {
    const conversa = conversas[a.id]
    const rotulo = rotuloDoAgendamento(configDe(a))
    const hora = a.agendado_para
      ? format(paraHorarioBR(new Date(a.agendado_para)), "d MMM 'às' HH:mm", { locale: ptBR })
      : '—'
    return (
      <div style={cartao}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 14, fontWeight: 800, color: '#25402C' }}>
            {a.nome}{a.sobrenome ? ` ${a.sobrenome}` : ''}
          </span>
          {a.telefone && <span style={{ fontSize: 12, color: '#9AA79C' }}>{a.telefone}</span>}
          <span style={{
            marginLeft: 'auto', fontSize: 12, fontWeight: 800, color: '#25402C',
            background: '#E8F4E6', borderRadius: 999, padding: '3px 10px',
          }}>
            {hora}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 11, fontWeight: 700, color: '#9AA79C' }}>{rotulo}</span>
          {a.compareceu === true && <span style={{ fontSize: 11, fontWeight: 800, color: '#1D9E75' }}>Compareceu</span>}
          {a.compareceu === false && <span style={{ fontSize: 11, fontWeight: 800, color: '#C4534A' }}>Não compareceu</span>}
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {conversa ? (
            <Link href={`/atendimento?conversa=${conversa}`} style={{ ...botao, textDecoration: 'none' }}>
              Responder agora
            </Link>
          ) : (
            <span style={{ ...botao, opacity: 0.5, cursor: 'default' }}>Responder agora</span>
          )}
          {dia === 'amanha' && (
            <button onClick={() => void moverPara(a, -1)} disabled={salvando === a.id} style={botao}>
              Retornar hoje
            </button>
          )}
          {dia === 'hoje' && (
            <button onClick={() => void moverPara(a, 1)} disabled={salvando === a.id} style={botao}>
              Confirmar amanhã
            </button>
          )}
          <button onClick={() => setComparecendo(a)} disabled={salvando === a.id} style={botaoPrincipal}>
            Compareceu?
          </button>
        </div>
      </div>
    )
  }

  return (
    <div style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 20, maxWidth: 720, margin: '0 auto' }}>
      <div>
        <h1 style={{ fontSize: 20, fontWeight: 900, color: '#25402C', margin: 0 }}>Agendamentos</h1>
        <p style={{ fontSize: 13, color: '#9AA79C', margin: '4px 0 0' }}>
          Retornos de hoje e de amanhã. O horário é o de {fuso === 'America/Sao_Paulo' ? 'Brasília' : fuso}.
        </p>
      </div>

      {erro && (
        <p style={{ fontSize: 12, color: '#C4534A', background: '#FEF2F2', borderRadius: 10, padding: '8px 12px', margin: 0 }}>
          {erro}
        </p>
      )}

      {lista.length === 0 && (
        <div style={{ ...cartao, alignItems: 'center', textAlign: 'center', padding: 28 }}>
          <p style={{ fontSize: 13, color: '#9AA79C', margin: 0 }}>
            Nenhum retorno agendado para hoje nem para amanhã.
          </p>
        </div>
      )}

      {grupos.deHoje.length > 0 && (
        <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <h2 style={{ fontSize: 13, fontWeight: 800, color: '#25402C', margin: 0 }}>Hoje</h2>
          {grupos.deHoje.map(a => <div key={a.id}>{item(a, 'hoje')}</div>)}
        </section>
      )}

      {grupos.deAmanha.length > 0 && (
        <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <h2 style={{ fontSize: 13, fontWeight: 800, color: '#25402C', margin: 0 }}>Amanhã</h2>
          {grupos.deAmanha.map(a => <div key={a.id}>{item(a, 'amanha')}</div>)}
        </section>
      )}

      {comparecendo && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 60, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, background: 'rgba(37,64,44,0.35)' }}>
          <div role="dialog" aria-labelledby="cmp-titulo" style={{ background: '#fff', borderRadius: 18, boxShadow: '0 20px 60px -15px rgba(37,64,44,0.35)', width: '100%', maxWidth: 380, padding: 20 }}>
            <h3 id="cmp-titulo" style={{ fontWeight: 800, color: '#25402C', fontSize: 16, margin: '0 0 2px' }}>
              {comparecendo.nome} compareceu?
            </h3>
            <p style={{ fontSize: 12, color: '#71856F', marginBottom: 16 }}>
              Responda o comparecimento do retorno.
            </p>
            <div style={{ display: 'flex', gap: 8 }}>
              <button onClick={() => void responder(comparecendo, false)} style={{ ...botao, flex: 1 }}>
                Não compareceu
              </button>
              <button onClick={() => void responder(comparecendo, true)} style={{ ...botaoPrincipal, flex: 1 }}>
                Compareceu
              </button>
            </div>
            <button onClick={() => setComparecendo(null)}
              style={{ width: '100%', marginTop: 8, padding: 8, fontSize: 12, background: 'transparent', border: 'none', cursor: 'pointer', color: '#9AA79C' }}>
              Cancelar
            </button>
          </div>
        </div>
      )}

      {ganho && (
        <GanhoModal
          descricao={`${ganho.nome} compareceu e o negócio vai para ganho.`}
          valorAtual={null}
          onCancelar={() => setGanho(null)}
          onConfirmar={confirmarGanho}
        />
      )}
    </div>
  )
}
