'use client'

import { useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Campanha, CampanhaPlataforma } from '@/types/database'
import { CAMPANHA_COLUNAS, idsDeAnuncio } from '@/lib/campanhas/anuncio'

// ── Constantes ────────────────────────────────────────────────────────────────


const PLATAFORMA_LABEL: Record<CampanhaPlataforma, string> = {
  meta: 'Meta (Facebook/Instagram)',
  google: 'Google Ads',
  direto: 'Direto',
  outro: 'Outro',
}

interface Props {
  campanhas: Campanha[]
  unitId: string
  isGestor: boolean
}

interface FormData {
  nome: string
  plataforma: CampanhaPlataforma
  utm_source: string
  utm_medium: string
  utm_campaign: string
  utm_content: string
  utm_term: string
  pixel_id: string
  gasto_diario: string
  /** Ids de anúncio da Meta, um por linha (173) */
  meta_ad_ids: string
}

const FORM_INICIAL: FormData = {
  nome: '',
  plataforma: 'meta',
  utm_source: '',
  utm_medium: '',
  utm_campaign: '',
  utm_content: '',
  utm_term: '',
  pixel_id: '',
  gasto_diario: '',
  meta_ad_ids: '',
}

export default function CampanhasClient({ campanhas: iniciais, unitId, isGestor }: Props) {
  const supabase = createClient()
  const [campanhas, setCampanhas] = useState<Campanha[]>(iniciais)
  const [mostrarForm, setMostrarForm] = useState(false)
  const [editando, setEditando] = useState<string | null>(null)
  const [form, setForm] = useState<FormData>(FORM_INICIAL)
  const [salvando, setSalvando] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  // Alguma campanha com pixel e token preenchidos (conexão Meta ativa)
  const metaConectada = campanhas.some(c => c.meta_conectada)

  function abrirForm() {
    setForm(FORM_INICIAL)
    setEditando(null)
    setMostrarForm(true)
  }

  function abrirEdicao(c: Campanha) {
    setForm({
      nome: c.nome,
      plataforma: c.plataforma,
      utm_source: c.utm_source ?? '',
      utm_medium: c.utm_medium ?? '',
      utm_campaign: c.utm_campaign ?? '',
      utm_content: c.utm_content ?? '',
      utm_term: c.utm_term ?? '',
      pixel_id: c.pixel_id ?? '',
      gasto_diario: c.gasto_diario?.toString() ?? '',
      meta_ad_ids: (c.meta_ad_ids ?? []).join('\n'),
    })
    setEditando(c.id)
    setMostrarForm(true)
  }

  function fecharForm() {
    setMostrarForm(false)
    setEditando(null)
    setForm(FORM_INICIAL)
  }

  async function salvar(e: React.FormEvent) {
    e.preventDefault()
    setSalvando(true)
    setErro(null)

    // A unidade só vai na criação: editar não muda a unidade (sem privilégio na coluna, 173)
    const payload = {
      nome: form.nome.trim(),
      plataforma: form.plataforma,
      utm_source: form.utm_source.trim() || null,
      utm_medium: form.utm_medium.trim() || null,
      utm_campaign: form.utm_campaign.trim() || null,
      utm_content: form.utm_content.trim() || null,
      utm_term: form.utm_term.trim() || null,
      pixel_id: form.pixel_id.trim() || null,
      gasto_diario: form.gasto_diario ? parseFloat(form.gasto_diario) : null,
      meta_ad_ids: idsDeAnuncio(form.meta_ad_ids),
      ativa: true,
    }

    let result
    if (editando) {
      result = await supabase.from('campanhas').update(payload).eq('id', editando).select(CAMPANHA_COLUNAS).maybeSingle()
    } else {
      result = await supabase.from('campanhas').insert({ ...payload, unit_id: unitId }).select(CAMPANHA_COLUNAS).maybeSingle()
    }

    setSalvando(false)

    if (result.error) {
      setErro(result.error.message)
      return
    }

    if (editando) {
      setCampanhas(prev => prev.map(c => c.id === editando ? { ...c, ...(result.data as unknown as Campanha) } : c))
    } else {
      setCampanhas(prev => [...prev, result.data as unknown as Campanha])
    }

    fecharForm()
  }

  async function toggleAtiva(c: Campanha) {
    const { error } = await supabase
      .from('campanhas')
      .update({ ativa: !c.ativa })
      .eq('id', c.id)

    if (!error) {
      setCampanhas(prev => prev.map(x => x.id === c.id ? { ...x, ativa: !x.ativa } : x))
    }
  }

  if (!isGestor) {
    return (
      <div style={{ padding: '28px 32px', maxWidth: 980, margin: '0 auto' }}>
        <h1 style={{ fontSize: 22, fontWeight: 800, color: '#25402C' }}>Campanhas de marketing</h1>
        <p style={{ color: '#9AA79C', marginTop: 8, fontSize: 13 }}>Sem permissão para gerenciar campanhas.</p>
      </div>
    )
  }

  return (
    <div style={{ padding: '28px 32px', maxWidth: 1100, margin: '0 auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
        <div>
          <h1 style={{ fontSize: 22, fontWeight: 800, color: '#25402C', margin: 0 }}>Campanhas de marketing</h1>
          <p style={{ fontSize: 12.5, color: '#9AA79C', margin: '4px 0 0' }}>
            De onde vêm os pacientes: anúncios da Meta que abrem conversa no WhatsApp, links com UTM e Conversions API.
            O envio em massa pelo WhatsApp fica em Disparos.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          {metaConectada ? (
            <span style={{ fontSize: 11, color: '#3E9849', display: 'flex', alignItems: 'center', gap: 4 }}>
              <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#3E9849', display: 'inline-block' }} />
              Meta conectado
            </span>
          ) : (
            <span style={{ fontSize: 11, color: '#9AA79C' }}>Meta não configurado</span>
          )}
          <button
            onClick={abrirForm}
            style={{
              padding: '8px 16px', background: '#3E9849', color: '#FFFFFF', border: 'none',
              borderRadius: 12, fontSize: 12.5, fontWeight: 600, cursor: 'pointer',
              boxShadow: '0 5px 14px -6px rgba(62,152,73,0.55)',
            }}
          >
            + Nova campanha
          </button>
        </div>
      </div>

      {erro && (
        <div role="alert" style={{ padding: '10px 14px', background: '#FEF2F2', border: `1px solid #FECACA`, borderRadius: 9, marginBottom: 16, fontSize: 12.5, color: '#C05B3A' }}>
          {erro}
        </div>
      )}

      {/* Formulário */}
      {mostrarForm && (
        <form onSubmit={salvar} style={{
          background: '#FFFFFF', border: `1px solid ${'#EBE7DA'}`, borderRadius: 16,
          padding: 20, marginBottom: 20,
        }}>
          <h2 style={{ fontSize: 15, fontWeight: 700, color: '#25402C', margin: '0 0 16px' }}>
            {editando ? 'Editar campanha' : 'Nova campanha'}
          </h2>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div>
              <label style={{ fontSize: 11, color: '#9AA79C', fontWeight: 600 }}>Nome *</label>
              <input value={form.nome} onChange={e => setForm(p => ({ ...p, nome: e.target.value }))}
                required style={{ width: '100%', padding: '8px 10px', border: `1px solid ${'#EBE7DA'}`, borderRadius: 11, fontSize: 13, marginTop: 2 }} />
            </div>
            <div>
              <label style={{ fontSize: 11, color: '#9AA79C', fontWeight: 600 }}>Plataforma</label>
              <select value={form.plataforma} onChange={e => setForm(p => ({ ...p, plataforma: e.target.value as CampanhaPlataforma }))}
                style={{ width: '100%', padding: '8px 10px', border: `1px solid ${'#EBE7DA'}`, borderRadius: 11, fontSize: 13, marginTop: 2 }}>
                {Object.entries(PLATAFORMA_LABEL).map(([k, v]) => (
                  <option key={k} value={k}>{v}</option>
                ))}
              </select>
            </div>
            <div>
              <label style={{ fontSize: 11, color: '#9AA79C', fontWeight: 600 }}>UTM Source</label>
              <input value={form.utm_source} onChange={e => setForm(p => ({ ...p, utm_source: e.target.value }))}
                placeholder="facebook, google, email..." style={{ width: '100%', padding: '8px 10px', border: `1px solid ${'#EBE7DA'}`, borderRadius: 11, fontSize: 13, marginTop: 2 }} />
            </div>
            <div>
              <label style={{ fontSize: 11, color: '#9AA79C', fontWeight: 600 }}>UTM Medium</label>
              <input value={form.utm_medium} onChange={e => setForm(p => ({ ...p, utm_medium: e.target.value }))}
                placeholder="cpc, email, social..." style={{ width: '100%', padding: '8px 10px', border: `1px solid ${'#EBE7DA'}`, borderRadius: 11, fontSize: 13, marginTop: 2 }} />
            </div>
            <div>
              <label style={{ fontSize: 11, color: '#9AA79C', fontWeight: 600 }}>UTM Campaign</label>
              <input value={form.utm_campaign} onChange={e => setForm(p => ({ ...p, utm_campaign: e.target.value }))}
                placeholder="nome-da-campanha" style={{ width: '100%', padding: '8px 10px', border: `1px solid ${'#EBE7DA'}`, borderRadius: 11, fontSize: 13, marginTop: 2 }} />
            </div>
            <div>
              <label style={{ fontSize: 11, color: '#9AA79C', fontWeight: 600 }}>UTM Content</label>
              <input value={form.utm_content} onChange={e => setForm(p => ({ ...p, utm_content: e.target.value }))}
                style={{ width: '100%', padding: '8px 10px', border: `1px solid ${'#EBE7DA'}`, borderRadius: 11, fontSize: 13, marginTop: 2 }} />
            </div>
            <div>
              <label style={{ fontSize: 11, color: '#9AA79C', fontWeight: 600 }}>UTM Term</label>
              <input value={form.utm_term} onChange={e => setForm(p => ({ ...p, utm_term: e.target.value }))}
                style={{ width: '100%', padding: '8px 10px', border: `1px solid ${'#EBE7DA'}`, borderRadius: 11, fontSize: 13, marginTop: 2 }} />
            </div>
            <div>
              <label style={{ fontSize: 11, color: '#9AA79C', fontWeight: 600 }}>Pixel ID (Meta)</label>
              <input value={form.pixel_id} onChange={e => setForm(p => ({ ...p, pixel_id: e.target.value }))}
                placeholder="1234567890" style={{ width: '100%', padding: '8px 10px', border: `1px solid ${'#EBE7DA'}`, borderRadius: 11, fontSize: 13, marginTop: 2 }} />
            </div>
            <div>
              <label style={{ fontSize: 11, color: '#9AA79C', fontWeight: 600 }}>Token da Meta (Conversions API)</label>
              <p style={{ fontSize: 11.5, color: '#9AA79C', margin: '6px 0 0' }}>
                Por segurança, o token não é mais digitado nesta tela: ele é guardado pelo servidor quando a integração com a Meta for ligada.
              </p>
            </div>
            <div style={{ gridColumn: '1 / -1' }}>
              <label style={{ fontSize: 11, color: '#9AA79C', fontWeight: 600 }}>Gasto diário (R$)</label>
              <input type="number" step="0.01" min="0" value={form.gasto_diario} onChange={e => setForm(p => ({ ...p, gasto_diario: e.target.value }))}
                style={{ width: '100%', padding: '8px 10px', border: `1px solid ${'#EBE7DA'}`, borderRadius: 11, fontSize: 13, marginTop: 2 }} />
            </div>
            <div style={{ gridColumn: '1 / -1' }}>
              <label style={{ fontSize: 11, color: '#9AA79C', fontWeight: 600 }}>Ids dos anúncios da Meta (um por linha)</label>
              <textarea rows={3} value={form.meta_ad_ids} onChange={e => setForm(p => ({ ...p, meta_ad_ids: e.target.value }))}
                placeholder="120210000000000000" style={{ width: '100%', padding: '8px 10px', border: `1px solid ${'#EBE7DA'}`, borderRadius: 11, fontSize: 13, marginTop: 2, fontFamily: 'inherit' }} />
              <p style={{ fontSize: 11, color: '#9AA79C', margin: '4px 0 0' }}>
                No Gerenciador de Anúncios, coluna &quot;Identificação do anúncio&quot;. Quando alguém chega por um anúncio que não está em nenhuma campanha, o sistema cria a campanha &quot;Anúncio: título&quot; sozinho: é só renomear ou colar o id aqui.
              </p>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 10, marginTop: 18, justifyContent: 'flex-end' }}>
            <button type="button" onClick={fecharForm} style={{ padding: '8px 16px', background: '#F6F4EC', border: `1px solid ${'#EBE7DA'}`, borderRadius: 11, fontSize: 12.5, cursor: 'pointer' }}>
              Cancelar
            </button>
            <button type="submit" disabled={salvando} style={{ padding: '8px 16px', background: '#3E9849', color: '#FFFFFF', border: 'none', borderRadius: 12, fontSize: 12.5, fontWeight: 600, cursor: salvando ? 'wait' : 'pointer', boxShadow: '0 5px 14px -6px rgba(62,152,73,0.55)' }}>
              {salvando ? 'Salvando...' : editando ? 'Salvar' : 'Criar'}
            </button>
          </div>
        </form>
      )}

      {/* Lista */}
      <div style={{ background: '#FFFFFF', border: `1px solid ${'#EBE7DA'}`, borderRadius: 16, overflow: 'hidden' }}>
        {campanhas.length === 0 ? (
          <div style={{ padding: 40, textAlign: 'center', color: '#9AA79C', fontSize: 13 }}>
            Nenhuma campanha cadastrada. Clique em &quot;Nova campanha&quot; para começar.
          </div>
        ) : (
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
            <thead>
              <tr>
                <th style={{ textAlign: 'left', padding: '10px 14px', color: '#9AA79C', borderBottom: `1px solid ${'#EBE7DA'}`, fontWeight: 600 }}>Nome</th>
                <th style={{ textAlign: 'left', padding: '10px 14px', color: '#9AA79C', borderBottom: `1px solid ${'#EBE7DA'}`, fontWeight: 600 }}>Plataforma</th>
                <th style={{ textAlign: 'left', padding: '10px 14px', color: '#9AA79C', borderBottom: `1px solid ${'#EBE7DA'}`, fontWeight: 600 }}>UTM Source</th>
                <th style={{ textAlign: 'left', padding: '10px 14px', color: '#9AA79C', borderBottom: `1px solid ${'#EBE7DA'}`, fontWeight: 600 }}>UTM Campaign</th>
                <th style={{ textAlign: 'left', padding: '10px 14px', color: '#9AA79C', borderBottom: `1px solid ${'#EBE7DA'}`, fontWeight: 600 }}>Anúncios</th>
                <th style={{ textAlign: 'left', padding: '10px 14px', color: '#9AA79C', borderBottom: `1px solid ${'#EBE7DA'}`, fontWeight: 600 }}>Pixel</th>
                <th style={{ textAlign: 'center', padding: '10px 14px', color: '#9AA79C', borderBottom: `1px solid ${'#EBE7DA'}`, fontWeight: 600 }}>Status</th>
                <th style={{ textAlign: 'right', padding: '10px 14px', color: '#9AA79C', borderBottom: `1px solid ${'#EBE7DA'}`, fontWeight: 600 }}>Ações</th>
              </tr>
            </thead>
            <tbody>
              {campanhas.map(c => (
                <tr key={c.id} style={{ background: c.ativa ? '#FFFFFF' : '#F6F4EC' }}>
                  <td style={{ padding: '10px 14px', borderBottom: `1px solid ${'#EBE7DA'}`, fontWeight: 600, color: '#25402C' }}>
                    {c.nome}
                    {c.nome === 'Sem origem' && <span style={{ fontSize: 10, color: '#9AA79C', marginLeft: 6 }}>(auto)</span>}
                  </td>
                  <td style={{ padding: '10px 14px', borderBottom: `1px solid ${'#EBE7DA'}`, color: '#25402C' }}>
                    {PLATAFORMA_LABEL[c.plataforma] ?? c.plataforma}
                  </td>
                  <td style={{ padding: '10px 14px', borderBottom: `1px solid ${'#EBE7DA'}`, color: '#9AA79C' }}>
                    {c.utm_source ?? '—'}
                  </td>
                  <td style={{ padding: '10px 14px', borderBottom: `1px solid ${'#EBE7DA'}`, color: '#9AA79C' }}>
                    {c.utm_campaign ?? '—'}
                  </td>
                  <td style={{ padding: '10px 14px', borderBottom: `1px solid ${'#EBE7DA'}`, color: (c.meta_ad_ids ?? []).length ? '#25402C' : '#9AA79C' }}>
                    {(c.meta_ad_ids ?? []).length || '—'}
                  </td>
                  <td style={{ padding: '10px 14px', borderBottom: `1px solid ${'#EBE7DA'}`, color: c.pixel_id ? '#3E9849' : '#9AA79C' }}>
                    {c.pixel_id ? 'Configurado' : '—'}
                  </td>
                  <td style={{ padding: '10px 14px', borderBottom: `1px solid ${'#EBE7DA'}`, textAlign: 'center' }}>
                    <button onClick={() => toggleAtiva(c)} title={c.ativa ? 'Desativar' : 'Ativar'}
                      style={{
                        width: 36, height: 20, borderRadius: 10, border: 'none', cursor: 'pointer',
                        background: c.ativa ? '#3E9849' : '#EBE7DA',
                        position: 'relative', transition: 'background 0.2s',
                      }}>
                      <span style={{
                        position: 'absolute', top: 2, left: c.ativa ? 18 : 2,
                        width: 16, height: 16, borderRadius: '50%', background: '#FFFFFF',
                        transition: 'left 0.2s', boxShadow: '0 1px 2px rgba(0,0,0,0.15)',
                      }} />
                    </button>
                  </td>
                  <td style={{ padding: '10px 14px', borderBottom: `1px solid ${'#EBE7DA'}`, textAlign: 'right' }}>
                    <button onClick={() => abrirEdicao(c)} style={{ fontSize: 11, color: '#3E9849', background: 'none', border: 'none', cursor: 'pointer', fontWeight: 600 }}>
                      Editar
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}
