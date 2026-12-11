/**
 * /api/integracoes/webhooks — webhooks de saída da unidade ativa (V2.0-F1).
 *   GET                         lista os webhooks e as últimas entregas
 *   POST {nome, url, eventos}   cria; devolve o segredo de assinatura só nesta resposta
 *   PATCH {id, nome?, url?, eventos?, ativo?, novo_segredo?}  altera; religar zera as falhas
 *   DELETE ?id=                 remove (e as entregas)
 * Só gestor/admin. A URL passa pela mesma checagem de rede interna da ação
 * webhook do motor; o segredo fica cifrado (WEBHOOK_SAIDA_CHAVE).
 */
import { randomBytes } from 'node:crypto'
import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { gestorDaUnidade } from '@/lib/api/gestor'
import { UUID } from '@/lib/api/autenticar'
import { urlDeWebhookPermitida } from '@/lib/automacoes-v2/webhook-seguro'
import { ehEventoWebhook } from '@/lib/webhooks/eventos'
import { cifraDoWebhook } from '@/lib/webhooks/fila'

const CAMPOS = 'id, nome, url, eventos, ativo, falhas_seguidas, ultimo_envio_em, criado_em, atualizado_em'
const MAX_POR_UNIDADE = 10

function eventosValidos(v: unknown): string[] | null {
  if (!Array.isArray(v) || v.length === 0) return null
  const lista = [...new Set(v)]
  return lista.every(e => typeof e === 'string' && ehEventoWebhook(e)) ? lista as string[] : null
}

function novoSegredo() {
  return 'whsec_' + randomBytes(24).toString('base64url')
}

export async function GET() {
  const g = await gestorDaUnidade()
  if ('erro' in g) return g.erro
  const admin = createAdminClient()
  const [{ data: webhooks }, { data: entregas }] = await Promise.all([
    admin.from('webhooks_saida').select(CAMPOS).eq('unit_id', g.unitId).order('criado_em'),
    admin.from('webhook_entregas')
      .select('id, webhook_id, evento, status, tentativas, status_http, erro, criado_em, entregue_em')
      .eq('unit_id', g.unitId).order('criado_em', { ascending: false }).limit(50),
  ])
  return NextResponse.json({ webhooks: webhooks ?? [], entregas: entregas ?? [], pode_gravar: cifraDoWebhook.disponivel() })
}

export async function POST(req: Request) {
  const g = await gestorDaUnidade()
  if ('erro' in g) return g.erro
  if (!cifraDoWebhook.disponivel()) {
    return NextResponse.json({ error: 'O servidor ainda não tem a chave para guardar o segredo do webhook. Fale com a Infra.' }, { status: 503 })
  }
  const body = await req.json().catch(() => null) as { nome?: unknown; url?: unknown; eventos?: unknown } | null
  const nome = typeof body?.nome === 'string' ? body.nome.trim() : ''
  if (!nome || nome.length > 80) return NextResponse.json({ error: 'Dê um nome ao webhook (até 80 caracteres)' }, { status: 400 })
  const eventos = eventosValidos(body?.eventos)
  if (!eventos) return NextResponse.json({ error: 'Escolha ao menos um evento válido' }, { status: 400 })
  const url = typeof body?.url === 'string' && body.url.length <= 500 ? await urlDeWebhookPermitida(body.url.trim()) : null
  if (!url?.ok) return NextResponse.json({ error: `Endereço recusado: ${url?.erro ?? 'url inválida'}` }, { status: 400 })

  const admin = createAdminClient()
  const { count } = await admin.from('webhooks_saida').select('id', { count: 'exact', head: true }).eq('unit_id', g.unitId)
  if ((count ?? 0) >= MAX_POR_UNIDADE) return NextResponse.json({ error: `A unidade já tem ${MAX_POR_UNIDADE} webhooks` }, { status: 409 })

  const segredo = novoSegredo()
  const { data, error } = await admin.from('webhooks_saida').insert({
    unit_id: g.unitId, nome, url: url.url.toString(), eventos, segredo: cifraDoWebhook.cifrar(segredo), criado_por: g.userId,
  }).select(CAMPOS).single()
  if (error) return NextResponse.json({ error: 'Não foi possível criar o webhook' }, { status: 500 })
  return NextResponse.json({ webhook: data, segredo }, { status: 201 })
}

export async function PATCH(req: Request) {
  const g = await gestorDaUnidade()
  if ('erro' in g) return g.erro
  const body = await req.json().catch(() => null) as Record<string, unknown> | null
  const id = typeof body?.id === 'string' ? body.id : ''
  if (!UUID.test(id)) return NextResponse.json({ error: 'id inválido' }, { status: 400 })

  const mudanca: Record<string, unknown> = { atualizado_em: new Date().toISOString() }
  if (body?.nome !== undefined) {
    const nome = typeof body.nome === 'string' ? body.nome.trim() : ''
    if (!nome || nome.length > 80) return NextResponse.json({ error: 'Nome inválido' }, { status: 400 })
    mudanca.nome = nome
  }
  if (body?.eventos !== undefined) {
    const eventos = eventosValidos(body.eventos)
    if (!eventos) return NextResponse.json({ error: 'Escolha ao menos um evento válido' }, { status: 400 })
    mudanca.eventos = eventos
  }
  if (body?.url !== undefined) {
    const url = typeof body.url === 'string' && body.url.length <= 500 ? await urlDeWebhookPermitida(body.url.trim()) : null
    if (!url?.ok) return NextResponse.json({ error: `Endereço recusado: ${url?.erro ?? 'url inválida'}` }, { status: 400 })
    mudanca.url = url.url.toString()
  }
  if (body?.ativo !== undefined) {
    if (typeof body.ativo !== 'boolean') return NextResponse.json({ error: 'ativo deve ser true ou false' }, { status: 400 })
    mudanca.ativo = body.ativo
    if (body.ativo) mudanca.falhas_seguidas = 0
  }
  let segredo: string | undefined
  if (body?.novo_segredo === true) {
    if (!cifraDoWebhook.disponivel()) return NextResponse.json({ error: 'Sem WEBHOOK_SAIDA_CHAVE no servidor' }, { status: 503 })
    segredo = novoSegredo()
    mudanca.segredo = cifraDoWebhook.cifrar(segredo)
  }

  const { data, error } = await createAdminClient().from('webhooks_saida')
    .update(mudanca).eq('id', id).eq('unit_id', g.unitId).select(CAMPOS).maybeSingle()
  if (error) return NextResponse.json({ error: 'Não foi possível salvar' }, { status: 500 })
  if (!data) return NextResponse.json({ error: 'Webhook não encontrado' }, { status: 404 })
  return NextResponse.json({ webhook: data, ...(segredo ? { segredo } : {}) })
}

export async function DELETE(req: Request) {
  const g = await gestorDaUnidade()
  if ('erro' in g) return g.erro
  const id = new URL(req.url).searchParams.get('id') ?? ''
  if (!UUID.test(id)) return NextResponse.json({ error: 'id inválido' }, { status: 400 })
  const { data } = await createAdminClient().from('webhooks_saida').delete().eq('id', id).eq('unit_id', g.unitId).select('id').maybeSingle()
  if (!data) return NextResponse.json({ error: 'Webhook não encontrado' }, { status: 404 })
  return NextResponse.json({ ok: true })
}
