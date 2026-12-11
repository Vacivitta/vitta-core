'use client'

import { useMemo, useState } from 'react'
import type { Profile, QuoteTemplate } from '@/types/database'
import TemplatesClient from './TemplatesClient'

// Configurações › Orçamento online. Substitui os "Templates PDF" por faixa
// etária (infantil/adulto/idoso), que não existem mais: aqui o gestor cadastra
// o que a página pública do orçamento mostra — os dados e a foto da unidade e,
// para cada vacina, nome curto, marca, foto, descrição e "protege contra".
// Grava pelas rotas /api/orcamento-online/* (o servidor confere o perfil).

export interface UnidadeOrcamento {
  id: string; nome: string; slug: string | null
  endereco: string | null; complemento: string | null; bairro: string | null; cep: string | null
  telefone: string | null; whatsapp: string | null; usa_central_whatsapp: boolean | null
  mapa_link: string | null; cnpj: string | null; foto: string | null
}

export interface VacinaOrcamento {
  id: string; nome: string; nome_exibicao: string | null; marca: string | null
  categoria: string | null; cor: string | null; descricao: string | null
  protege_contra: string[] | null; aplicacao: string | null; tipo_vacina: string | null
  imagem: string | null; imagem_fit: 'contain' | 'white' | 'cover' | null
}

interface Props {
  currentUser: Profile
  unidade: UnidadeOrcamento
  vacinas: VacinaOrcamento[]
  templates: QuoteTemplate[]
}

const campo = 'w-full text-sm border border-gray-200 rounded-xl px-3 py-2 focus:outline-none focus:ring-2 focus:ring-[#3E9849]/30 focus:border-[#3E9849]'
const rotulo = 'block text-xs font-medium text-gray-600 mb-1'
const btnPrim = 'text-sm px-4 py-2 bg-[#3E9849] text-white rounded-xl hover:bg-[#35853F] transition-colors font-medium disabled:opacity-50'
const btnSec = 'text-sm px-4 py-2 border border-gray-200 text-gray-700 rounded-xl hover:bg-gray-50 transition-colors disabled:opacity-50'

async function subirImagem(arquivo: File, tipo: 'unidade' | 'vacina'): Promise<{ url?: string; erro?: string }> {
  const form = new FormData()
  form.set('arquivo', arquivo)
  form.set('tipo', tipo)
  const res = await fetch('/api/orcamento-online/imagem', { method: 'POST', body: form }).catch(() => null)
  const json = await res?.json().catch(() => null) as { url?: string; error?: string } | null
  return res?.ok && json?.url ? { url: json.url } : { erro: json?.error ?? 'Não foi possível subir a imagem' }
}

async function salvar(url: string, corpo: Record<string, unknown>) {
  const res = await fetch(url, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo),
  }).catch(() => null)
  const json = await res?.json().catch(() => null) as Record<string, unknown> | null
  return { ok: !!res?.ok, json, erro: (json?.error as string | undefined) ?? 'Não foi possível salvar' }
}

function CampoFoto({ url, onArquivo, enviando, altura = 'h-40' }: {
  url: string | null; onArquivo: (f: File) => void; enviando: boolean; altura?: string
}) {
  return (
    <div className="space-y-2">
      <div className={`${altura} rounded-xl border border-gray-200 bg-gray-50 bg-center bg-contain bg-no-repeat flex items-center justify-center`}
        style={url ? { backgroundImage: `url("${url}")` } : undefined}>
        {!url && <span className="text-xs text-gray-400">Sem foto</span>}
      </div>
      <label className={`inline-flex items-center gap-1.5 text-xs font-medium cursor-pointer ${enviando ? 'text-gray-400' : 'text-[#3E9849] hover:text-[#35853F]'}`}>
        {enviando ? 'Enviando…' : url ? 'Trocar foto' : 'Enviar foto'}
        <input type="file" accept="image/webp,image/png,image/jpeg" className="hidden" disabled={enviando}
          onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onArquivo(f) }} />
      </label>
      <p className="text-[11px] text-gray-400">WEBP, PNG ou JPG, até 2 MB.</p>
    </div>
  )
}

// ─── Unidade ─────────────────────────────────────────────────────────────────

function AbaUnidade({ inicial }: { inicial: UnidadeOrcamento }) {
  const [u, setU] = useState(inicial)
  const [salvando, setSalvando] = useState(false)
  const [enviando, setEnviando] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null)
  const set = (k: keyof UnidadeOrcamento, v: unknown) => { setU(x => ({ ...x, [k]: v })); setMsg(null) }

  const enviarFoto = async (f: File) => {
    setEnviando(true)
    const r = await subirImagem(f, 'unidade')
    setEnviando(false)
    if (r.url) set('foto', r.url)
    else setMsg({ ok: false, texto: r.erro! })
  }
  const gravar = async () => {
    setSalvando(true)
    const r = await salvar('/api/orcamento-online/unidade', {
      endereco: u.endereco, complemento: u.complemento, bairro: u.bairro, cep: u.cep, telefone: u.telefone,
      whatsapp: u.whatsapp, usa_central_whatsapp: !!u.usa_central_whatsapp, mapa_link: u.mapa_link, cnpj: u.cnpj, foto: u.foto,
    })
    setSalvando(false)
    setMsg(r.ok ? { ok: true, texto: 'Unidade salva. Os orçamentos já abrem com estes dados.' } : { ok: false, texto: r.erro })
  }

  const texto = (k: keyof UnidadeOrcamento, label: string, placeholder = '', classe = '') => (
    <div className={classe}>
      <label className={rotulo}>{label}</label>
      <input className={campo} value={(u[k] as string | null) ?? ''} placeholder={placeholder} onChange={e => set(k, e.target.value)} />
    </div>
  )

  return (
    <div className="grid md:grid-cols-[280px_1fr] gap-6 max-w-5xl">
      <div>
        <p className={rotulo}>Foto da unidade (capa do orçamento)</p>
        <CampoFoto url={u.foto} onArquivo={enviarFoto} enviando={enviando} altura="h-48" />
      </div>
      <div className="space-y-4">
        <div className="grid grid-cols-6 gap-3">
          {texto('endereco', 'Endereço', 'Av. Plaza, 70', 'col-span-6 md:col-span-4')}
          {texto('complemento', 'Complemento', 'Sala 2', 'col-span-6 md:col-span-2')}
          {texto('bairro', 'Bairro', 'Centro', 'col-span-3')}
          {texto('cep', 'CEP', '00000-000', 'col-span-3')}
          {texto('telefone', 'Telefone', '(11) 2429-2154', 'col-span-3')}
          {texto('whatsapp', 'WhatsApp', '(11) 94339-4444', 'col-span-3')}
          {texto('mapa_link', 'Link de rotas (Google Maps)', 'https://maps.google.com/…', 'col-span-6')}
          {texto('cnpj', 'CNPJ', '00.000.000/0000-00', 'col-span-3')}
        </div>
        <label className="flex items-center gap-2 text-sm text-gray-700">
          <input type="checkbox" checked={!!u.usa_central_whatsapp} onChange={e => set('usa_central_whatsapp', e.target.checked)} />
          Os botões de WhatsApp do orçamento usam a Central (0800), não o WhatsApp da unidade
        </label>
        <div className="flex items-center gap-3">
          <button className={btnPrim} disabled={salvando || enviando} onClick={gravar}>{salvando ? 'Salvando…' : 'Salvar unidade'}</button>
          {msg && <span className={`text-xs ${msg.ok ? 'text-[#3E9849]' : 'text-red-600'}`}>{msg.texto}</span>}
        </div>
      </div>
    </div>
  )
}

// ─── Vacinas ─────────────────────────────────────────────────────────────────

function EditarVacina({ vacina, onFechar, onSalva }: {
  vacina: VacinaOrcamento; onFechar: () => void; onSalva: (v: VacinaOrcamento) => void
}) {
  const [v, setV] = useState(vacina)
  const [protege, setProtege] = useState((vacina.protege_contra ?? []).join('\n'))
  const [salvando, setSalvando] = useState(false)
  const [enviando, setEnviando] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const set = (k: keyof VacinaOrcamento, val: unknown) => { setV(x => ({ ...x, [k]: val })); setErro(null) }

  const enviarFoto = async (f: File) => {
    setEnviando(true)
    const r = await subirImagem(f, 'vacina')
    setEnviando(false)
    if (r.url) set('imagem', r.url)
    else setErro(r.erro!)
  }
  const gravar = async () => {
    setSalvando(true)
    const r = await salvar('/api/orcamento-online/vacina', {
      id: v.id, nome_exibicao: v.nome_exibicao, marca: v.marca, categoria: v.categoria, cor: v.cor,
      descricao: v.descricao, protege_contra: protege.split('\n'), aplicacao: v.aplicacao, tipo_vacina: v.tipo_vacina,
      imagem: v.imagem, imagem_fit: v.imagem_fit ?? 'contain',
    })
    setSalvando(false)
    if (r.ok) onSalva(r.json?.vacina as VacinaOrcamento)
    else setErro(r.erro)
  }
  const texto = (k: keyof VacinaOrcamento, label: string, placeholder = '') => (
    <div>
      <label className={rotulo}>{label}</label>
      <input className={campo} value={(v[k] as string | null) ?? ''} placeholder={placeholder} onChange={e => set(k, e.target.value)} />
    </div>
  )

  return (
    <div className="fixed inset-0 z-50 bg-black/30 flex items-center justify-center p-4" onClick={onFechar}>
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-3xl max-h-[90vh] overflow-auto" onClick={e => e.stopPropagation()}>
        <div className="px-6 py-4 border-b border-gray-100">
          <h2 className="text-sm font-semibold text-gray-900">{vacina.nome}</h2>
          <p className="text-xs text-gray-400">O nome do produto, o preço e o tipo continuam em Produtos. Aqui é só como a vacina aparece no orçamento.</p>
        </div>
        <div className="p-6 grid md:grid-cols-[220px_1fr] gap-6">
          <div className="space-y-3">
            <CampoFoto url={v.imagem} onArquivo={enviarFoto} enviando={enviando} />
            <div>
              <label className={rotulo}>Ajuste da foto</label>
              <select className={campo} value={v.imagem_fit ?? 'contain'} onChange={e => set('imagem_fit', e.target.value)}>
                <option value="contain">Inteira</option>
                <option value="white">Inteira, fundo branco</option>
                <option value="cover">Preencher o espaço</option>
              </select>
            </div>
            <div>
              <label className={rotulo}>Cor do cartão</label>
              <input type="color" className="h-9 w-full rounded-xl border border-gray-200" value={v.cor ?? '#1673e6'} onChange={e => set('cor', e.target.value)} />
            </div>
          </div>
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              {texto('nome_exibicao', 'Nome no orçamento', 'VSR')}
              {texto('marca', 'Marca', 'Pfizer · Abrysvo')}
              {texto('categoria', 'Categoria', 'Respiratório')}
              {texto('tipo_vacina', 'Tipo', 'Recombinante')}
              {texto('aplicacao', 'Aplicação', 'Intramuscular')}
            </div>
            <div>
              <label className={rotulo}>Descrição</label>
              <textarea className={campo} rows={4} maxLength={1500} value={v.descricao ?? ''} onChange={e => set('descricao', e.target.value)} />
            </div>
            <div>
              <label className={rotulo}>Protege contra (uma doença por linha)</label>
              <textarea className={campo} rows={4} value={protege} onChange={e => { setProtege(e.target.value); setErro(null) }} />
            </div>
          </div>
        </div>
        <div className="px-6 py-4 border-t border-gray-100 flex items-center justify-end gap-3">
          {erro && <span className="text-xs text-red-600 mr-auto">{erro}</span>}
          <button className={btnSec} onClick={onFechar}>Cancelar</button>
          <button className={btnPrim} disabled={salvando || enviando} onClick={gravar}>{salvando ? 'Salvando…' : 'Salvar'}</button>
        </div>
      </div>
    </div>
  )
}

function AbaVacinas({ inicial }: { inicial: VacinaOrcamento[] }) {
  const [vacinas, setVacinas] = useState(inicial)
  const [busca, setBusca] = useState('')
  const [soSemFoto, setSoSemFoto] = useState(false)
  const [editando, setEditando] = useState<VacinaOrcamento | null>(null)

  const lista = useMemo(() => {
    const b = busca.trim().toLowerCase()
    return vacinas.filter(v =>
      (!b || `${v.nome} ${v.nome_exibicao ?? ''} ${v.marca ?? ''}`.toLowerCase().includes(b))
      && (!soSemFoto || !v.imagem))
  }, [vacinas, busca, soSemFoto])
  const semFoto = vacinas.filter(v => !v.imagem).length

  return (
    <div className="space-y-4 max-w-5xl">
      <div className="flex flex-wrap items-center gap-3">
        <input className={campo + ' max-w-xs'} placeholder="Buscar vacina" value={busca} onChange={e => setBusca(e.target.value)} />
        <label className="flex items-center gap-2 text-sm text-gray-600">
          <input type="checkbox" checked={soSemFoto} onChange={e => setSoSemFoto(e.target.checked)} />
          Só as sem foto ({semFoto})
        </label>
      </div>
      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {lista.map(v => (
          <button key={v.id} onClick={() => setEditando(v)}
            className="text-left flex gap-3 items-center bg-white border border-gray-200 rounded-xl p-3 hover:border-[#3E9849] transition-colors">
            <div className="w-14 h-14 rounded-lg bg-gray-50 bg-center bg-contain bg-no-repeat shrink-0 flex items-center justify-center border border-gray-100"
              style={v.imagem ? { backgroundImage: `url("${v.imagem}")` } : undefined}>
              {!v.imagem && <span className="text-[10px] text-gray-400">sem foto</span>}
            </div>
            <div className="min-w-0">
              <p className="text-sm font-medium text-gray-900 truncate">{v.nome_exibicao || v.nome}</p>
              <p className="text-xs text-gray-500 truncate">{v.marca || v.nome}</p>
              <p className="text-[11px] text-gray-400">
                {(v.protege_contra ?? []).length ? `Protege contra ${(v.protege_contra ?? []).length}` : 'Sem "protege contra"'}
                {!v.descricao && ' · sem descrição'}
              </p>
            </div>
          </button>
        ))}
        {lista.length === 0 && <p className="text-sm text-gray-400">Nenhuma vacina encontrada.</p>}
      </div>
      {editando && (
        <EditarVacina vacina={editando} onFechar={() => setEditando(null)}
          onSalva={salva => { setVacinas(l => l.map(x => x.id === salva.id ? salva : x)); setEditando(null) }} />
      )}
    </div>
  )
}

// ─── Página ──────────────────────────────────────────────────────────────────

type Aba = 'unidade' | 'vacinas' | 'modelos'

export default function OrcamentoOnlineClient({ currentUser, unidade, vacinas, templates }: Props) {
  const [aba, setAba] = useState<Aba>('unidade')
  const abas: { id: Aba; label: string }[] = [
    { id: 'unidade', label: 'Unidade' },
    { id: 'vacinas', label: 'Vacinas' },
    { id: 'modelos', label: 'Validade e textos' },
  ]
  return (
    <div className="flex flex-col flex-1 overflow-hidden">
      <header className="bg-white border-b border-gray-200 px-6 pt-4 shrink-0">
        <h1 className="text-base font-semibold text-gray-900">Orçamento online</h1>
        <p className="text-xs text-gray-400 mt-0.5">O que o paciente vê no link do orçamento: a unidade {unidade.nome} e as vacinas.</p>
        <nav className="flex gap-1 mt-3">
          {abas.map(a => (
            <button key={a.id} onClick={() => setAba(a.id)}
              className={`text-sm px-4 py-2 border-b-2 -mb-px ${aba === a.id ? 'border-[#3E9849] text-[#3E9849] font-medium' : 'border-transparent text-gray-500 hover:text-gray-700'}`}>
              {a.label}
            </button>
          ))}
        </nav>
      </header>
      {aba === 'modelos' ? (
        <TemplatesClient currentUser={currentUser} initialTemplates={templates} />
      ) : (
        <main className="flex-1 overflow-auto p-6 bg-gray-50">
          {aba === 'unidade' ? <AbaUnidade inicial={unidade} /> : <AbaVacinas inicial={vacinas} />}
        </main>
      )}
    </div>
  )
}
