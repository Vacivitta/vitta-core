'use client'

import { useCallback, useEffect, useState } from 'react'
import { EVENTOS_WEBHOOK } from '@/lib/webhooks/lista-eventos'

// Configurações › Integrações (V2.0-F): tokens de API do usuário e webhooks
// de saída da unidade. O token e o segredo aparecem uma vez só, na criação.

interface Token {
  id: string; nome: string; prefixo: string; criado_em: string
  expira_em: string | null; ultimo_uso_em: string | null; revogado_em: string | null
  /** Calculado ao buscar (não no render) */
  vencido?: boolean
}
interface Webhook {
  id: string; nome: string; url: string; eventos: string[]; ativo: boolean
  falhas_seguidas: number; ultimo_envio_em: string | null
}
interface Entrega {
  id: string; webhook_id: string; evento: string; status: string; tentativas: number
  status_http: number | null; erro: string | null; criado_em: string
}

const btn = 'px-3 py-1.5 border border-neutral-300 dark:border-neutral-600 text-sm rounded-md text-neutral-700 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-neutral-800 disabled:opacity-50'
const btnPrim = 'px-3 py-1.5 bg-blue-600 text-white text-sm rounded-md hover:bg-blue-700 disabled:opacity-50'
const campo = 'w-full px-2 py-1.5 text-sm border border-neutral-300 dark:border-neutral-600 rounded-md bg-transparent'
const cartao = 'bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-lg p-4'

function data(iso: string | null) {
  return iso ? new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '—'
}

async function chamar(url: string, init?: RequestInit) {
  const res = await fetch(url, init).catch(() => null)
  const json = await res?.json().catch(() => null)
  return { ok: !!res?.ok, json: json as Record<string, unknown> | null }
}

async function buscarTokens(): Promise<Token[]> {
  const r = await chamar('/api/integracoes/tokens')
  const agora = Date.now()
  return r.ok ? (r.json?.tokens as Token[]).map(t => ({ ...t, vencido: !!t.expira_em && new Date(t.expira_em).getTime() <= agora })) : []
}

async function buscarWebhooks(): Promise<{ webhooks: Webhook[]; entregas: Entrega[]; pode_gravar: boolean }> {
  const r = await chamar('/api/integracoes/webhooks')
  return r.ok ? r.json as never : { webhooks: [], entregas: [], pode_gravar: false }
}

function Segredo({ titulo, valor, onFechar }: { titulo: string; valor: string; onFechar: () => void }) {
  return (
    <div className="border border-amber-300 bg-amber-50 dark:bg-amber-950/30 rounded-md p-3 space-y-2">
      <p className="text-sm font-medium text-amber-900 dark:text-amber-200">{titulo}</p>
      <p className="text-xs text-amber-800 dark:text-amber-300">Copie agora: ele não aparece de novo.</p>
      <div className="flex gap-2">
        <code className="flex-1 text-xs bg-white dark:bg-neutral-900 border rounded px-2 py-1.5 break-all select-all">{valor}</code>
        <button className={btn} onClick={() => navigator.clipboard.writeText(valor)}>Copiar</button>
        <button className={btn} onClick={onFechar}>Pronto</button>
      </div>
    </div>
  )
}

function Tokens() {
  const [tokens, setTokens] = useState<Token[] | null>(null)
  const [nome, setNome] = useState('')
  const [dias, setDias] = useState(90)
  const [novo, setNovo] = useState<string | null>(null)
  const [erro, setErro] = useState<string | null>(null)
  const [ocupado, setOcupado] = useState(false)

  const carregar = useCallback(() => buscarTokens().then(setTokens), [])
  useEffect(() => { buscarTokens().then(setTokens) }, [])

  const criar = async () => {
    setOcupado(true); setErro(null)
    const r = await chamar('/api/integracoes/tokens', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nome, dias }),
    })
    if (!r.ok) setErro((r.json?.error as string) ?? 'Não foi possível criar o token')
    else { setNovo(r.json?.token as string); setNome(''); await carregar() }
    setOcupado(false)
  }
  const revogar = async (id: string) => {
    if (!confirm('Revogar este token? Integrações que usam ele param de funcionar.')) return
    const r = await chamar(`/api/integracoes/tokens?id=${id}`, { method: 'DELETE' })
    if (!r.ok) setErro((r.json?.error as string) ?? 'Não foi possível revogar')
    await carregar()
  }
  return (
    <section className={cartao + ' space-y-3'}>
      <div>
        <h2 className="text-base font-semibold">Tokens de API</h2>
        <p className="text-xs text-neutral-500">Cada token é seu e da unidade ativa: a API vê o que você vê na tela. Documentação em docs/api/index.md.</p>
      </div>
      {novo && <Segredo titulo="Token criado" valor={novo} onFechar={() => setNovo(null)} />}
      <div className="flex gap-2 items-end flex-wrap">
        <label className="flex-1 min-w-48 text-xs">Nome<input className={campo} value={nome} maxLength={80} onChange={e => setNome(e.target.value)} placeholder="Ex.: Planilha do financeiro" /></label>
        <label className="text-xs">Validade
          <select className={campo} value={dias} onChange={e => setDias(Number(e.target.value))}>
            {[30, 90, 180, 365].map(d => <option key={d} value={d}>{d} dias</option>)}
          </select>
        </label>
        <button className={btnPrim} disabled={ocupado || !nome.trim()} onClick={criar}>Criar token</button>
      </div>
      {erro && <p className="text-xs text-red-600">{erro}</p>}
      {tokens === null ? <p className="text-xs text-neutral-500">Carregando…</p> : tokens.length === 0 ? (
        <p className="text-xs text-neutral-500">Nenhum token ainda.</p>
      ) : (
        <table className="w-full text-sm">
          <thead><tr className="text-left text-xs text-neutral-500"><th className="py-1">Nome</th><th>Início</th><th>Último uso</th><th>Vence</th><th /></tr></thead>
          <tbody>
            {tokens.map(t => {
              const vencido = !!t.vencido
              return (
                <tr key={t.id} className="border-t border-neutral-100 dark:border-neutral-800">
                  <td className="py-1.5">{t.nome}</td>
                  <td><code className="text-xs">{t.prefixo}…</code></td>
                  <td className="text-xs">{data(t.ultimo_uso_em)}</td>
                  <td className="text-xs">{t.revogado_em ? 'revogado' : vencido ? 'vencido' : data(t.expira_em)}</td>
                  <td className="text-right">{!t.revogado_em && !vencido && <button className="text-xs text-red-600 hover:underline" onClick={() => revogar(t.id)}>Revogar</button>}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
    </section>
  )
}

function FormWebhook({ inicial, onSalvar, onCancelar }: {
  inicial?: Webhook
  onSalvar: (v: { nome: string; url: string; eventos: string[] }) => Promise<void>
  onCancelar: () => void
}) {
  const [nome, setNome] = useState(inicial?.nome ?? '')
  const [url, setUrl] = useState(inicial?.url ?? 'https://')
  const [eventos, setEventos] = useState<string[]>(inicial?.eventos ?? ['lead_ganho'])
  const [ocupado, setOcupado] = useState(false)
  const alternar = (e: string) => setEventos(l => l.includes(e) ? l.filter(x => x !== e) : [...l, e])
  return (
    <div className="border border-neutral-200 dark:border-neutral-700 rounded-md p-3 space-y-2">
      <label className="block text-xs">Nome<input className={campo} value={nome} maxLength={80} onChange={e => setNome(e.target.value)} /></label>
      <label className="block text-xs">Endereço (https)<input className={campo} value={url} maxLength={500} onChange={e => setUrl(e.target.value)} /></label>
      <fieldset className="text-xs">
        <legend className="mb-1">Eventos</legend>
        <div className="grid grid-cols-2 md:grid-cols-3 gap-1">
          {EVENTOS_WEBHOOK.map(e => (
            <label key={e} className="flex items-center gap-1.5">
              <input type="checkbox" checked={eventos.includes(e)} onChange={() => alternar(e)} />{e}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="flex justify-end gap-2">
        <button className={btn} onClick={onCancelar}>Cancelar</button>
        <button
          className={btnPrim}
          disabled={ocupado || !nome.trim() || eventos.length === 0}
          onClick={async () => { setOcupado(true); await onSalvar({ nome, url, eventos }); setOcupado(false) }}
        >Salvar</button>
      </div>
    </div>
  )
}

function Webhooks() {
  const [dados, setDados] = useState<{ webhooks: Webhook[]; entregas: Entrega[]; pode_gravar: boolean } | null>(null)
  const [editando, setEditando] = useState<string | 'novo' | null>(null)
  const [segredo, setSegredo] = useState<string | null>(null)
  const [erro, setErro] = useState<string | null>(null)

  const carregar = useCallback(() => buscarWebhooks().then(setDados), [])
  useEffect(() => { buscarWebhooks().then(setDados) }, [])

  const enviar = async (metodo: 'POST' | 'PATCH', corpo: Record<string, unknown>) => {
    setErro(null)
    const r = await chamar('/api/integracoes/webhooks', {
      method: metodo, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo),
    })
    if (!r.ok) { setErro((r.json?.error as string) ?? 'Não foi possível salvar'); return false }
    if (r.json?.segredo) setSegredo(r.json.segredo as string)
    await carregar()
    return true
  }
  const remover = async (id: string) => {
    if (!confirm('Remover este webhook e o histórico de entregas dele?')) return
    const r = await chamar(`/api/integracoes/webhooks?id=${id}`, { method: 'DELETE' })
    if (!r.ok) setErro((r.json?.error as string) ?? 'Não foi possível remover')
    await carregar()
  }

  if (!dados) return <section className={cartao}><p className="text-xs text-neutral-500">Carregando…</p></section>
  return (
    <section className={cartao + ' space-y-3'}>
      <div className="flex justify-between items-start gap-2">
        <div>
          <h2 className="text-base font-semibold">Webhooks</h2>
          <p className="text-xs text-neutral-500">A unidade avisa outro sistema quando algo acontece. O corpo leva ids e status, não dados do paciente; cada envio é assinado (cabeçalho X-VittaDesk-Assinatura). Falhou: tenta de novo em 1, 5 e 30 minutos.</p>
        </div>
        {editando === null && <button className={btnPrim} disabled={!dados.pode_gravar} onClick={() => setEditando('novo')}>Novo webhook</button>}
      </div>
      {!dados.pode_gravar && <p className="text-xs text-orange-700">O servidor ainda não tem a chave de cifra (WEBHOOK_SAIDA_CHAVE). Fale com a Infra.</p>}
      {segredo && <Segredo titulo="Segredo de assinatura" valor={segredo} onFechar={() => setSegredo(null)} />}
      {erro && <p className="text-xs text-red-600">{erro}</p>}
      {editando === 'novo' && (
        <FormWebhook onCancelar={() => setEditando(null)} onSalvar={async v => { if (await enviar('POST', v)) setEditando(null) }} />
      )}
      {dados.webhooks.length === 0 && editando !== 'novo' && <p className="text-xs text-neutral-500">Nenhum webhook ainda.</p>}
      {dados.webhooks.map(w => editando === w.id ? (
        <FormWebhook key={w.id} inicial={w} onCancelar={() => setEditando(null)} onSalvar={async v => { if (await enviar('PATCH', { id: w.id, ...v })) setEditando(null) }} />
      ) : (
        <div key={w.id} className="border border-neutral-200 dark:border-neutral-700 rounded-md p-3 text-sm space-y-1">
          <div className="flex justify-between gap-2">
            <div>
              <span className="font-medium">{w.nome}</span>{' '}
              <span className={`text-xs ${w.ativo ? 'text-green-700' : 'text-neutral-500'}`}>{w.ativo ? 'ativo' : 'desligado'}</span>
              {w.falhas_seguidas > 0 && <span className="text-xs text-orange-700"> · {w.falhas_seguidas} falhas seguidas</span>}
            </div>
            <div className="flex gap-3 text-xs">
              <button className="hover:underline" onClick={() => enviar('PATCH', { id: w.id, ativo: !w.ativo })}>{w.ativo ? 'Desligar' : 'Ligar'}</button>
              <button className="hover:underline" onClick={() => setEditando(w.id)}>Editar</button>
              <button className="hover:underline" disabled={!dados.pode_gravar} onClick={() => { if (confirm('Gerar um segredo novo? O antigo para de valer.')) void enviar('PATCH', { id: w.id, novo_segredo: true }) }}>Novo segredo</button>
              <button className="text-red-600 hover:underline" onClick={() => remover(w.id)}>Remover</button>
            </div>
          </div>
          <p className="text-xs text-neutral-500 break-all">{w.url}</p>
          <p className="text-xs text-neutral-500">{w.eventos.join(', ')} · último envio {data(w.ultimo_envio_em)}</p>
        </div>
      ))}
      {dados.entregas.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-xs text-neutral-600">Últimas entregas</summary>
          <table className="w-full text-xs mt-2">
            <thead><tr className="text-left text-neutral-500"><th className="py-1">Quando</th><th>Webhook</th><th>Evento</th><th>Situação</th><th>Tentativas</th><th>Resposta</th></tr></thead>
            <tbody>
              {dados.entregas.map(e => (
                <tr key={e.id} className="border-t border-neutral-100 dark:border-neutral-800">
                  <td className="py-1">{data(e.criado_em)}</td>
                  <td>{dados.webhooks.find(w => w.id === e.webhook_id)?.nome ?? '—'}</td>
                  <td>{e.evento}</td>
                  <td className={e.status === 'falhou' ? 'text-red-600' : e.status === 'entregue' ? 'text-green-700' : ''}>{e.status}</td>
                  <td>{e.tentativas}</td>
                  <td className="text-neutral-500">{e.status_http ?? ''} {e.erro ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </section>
  )
}

export default function IntegracoesClient() {
  return (
    <div className="p-6 max-w-4xl space-y-4">
      <h1 className="text-xl font-semibold">Integrações</h1>
      <Tokens />
      <Webhooks />
    </div>
  )
}
