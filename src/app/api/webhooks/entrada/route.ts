import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { processarUTM } from '@/lib/campanhas/utm'
import { atribuirCampanha } from '@/lib/campanhas/atribuicao'
import { enviarEventoMeta } from '@/lib/meta/conversoes'
import { createHash, timingSafeEqual } from 'node:crypto'

/**
 * POST /api/webhooks/entrada — porta de entrada de leads de campanha.
 *
 * Formulários/landing pages (Meta, Google, links com UTM) criam o lead aqui.
 * Autenticação: `Authorization: Bearer <WEBHOOK_ENTRADA_SECRET>`.
 *
 * Body:
 *   unit_id*   string  unidade que recebe o lead
 *   nome*      string
 *   telefone*  string
 *   email?     string  | sobrenome? string | origem? string (texto exibido no lead)
 *   funnel_id? string  | stage_id? string (padrão: primeiro funil/etapa da unidade)
 *   utm_source?, utm_medium?, utm_campaign?, utm_content?, utm_term?,
 *   fbclid?, gclid? (ou click_id?)
 *
 * Efeitos: cria o lead, atribui a campanha (utm → lead_campanhas/leads.campanha_id)
 * e enfileira o evento 'lead' da Meta Conversions API (se a unidade ligou).
 *
 * O segredo é comparado em tempo constante. O funil e a etapa do body têm que
 * ser da unidade (e a etapa do funil). Erros do banco não voltam ao chamador:
 * ficam no log do servidor.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Compara em tempo constante (os hashes têm o mesmo tamanho). */
function segredoConfere(recebido: string, esperado: string): boolean {
  const a = createHash('sha256').update(recebido).digest()
  const b = createHash('sha256').update(esperado).digest()
  return timingSafeEqual(a, b)
}

const CAMPOS_UTM = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'fbclid', 'gclid'] as const

interface CorpoEntrada {
  unit_id:    string
  nome:       string
  sobrenome?: string | null
  telefone:   string
  email?:     string | null
  origem?:    string | null
  funnel_id?: string
  stage_id?:  string
  click_id?:  string
  [utm: string]: unknown
}

export async function POST(request: Request) {
  const segredo = process.env.WEBHOOK_ENTRADA_SECRET
  if (!segredo) {
    return NextResponse.json({ error: 'Integração de entrada não configurada' }, { status: 503 })
  }
  if (!segredoConfere(request.headers.get('authorization') ?? '', `Bearer ${segredo}`)) {
    return NextResponse.json({ error: 'Não autorizado' }, { status: 401 })
  }

  let body: CorpoEntrada
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'JSON inválido' }, { status: 400 })
  }

  const unitId   = (body.unit_id ?? '').trim()
  const nome     = (body.nome ?? '').trim()
  const telefone = (body.telefone ?? '').trim()
  if (!unitId || !nome || !telefone) {
    return NextResponse.json({ error: 'unit_id, nome e telefone são obrigatórios' }, { status: 400 })
  }
  if (!UUID.test(unitId)) return NextResponse.json({ error: 'unit_id inválido' }, { status: 400 })

  const supabase = createAdminClient()

  const { data: unidade } = await supabase
    .from('units').select('id').eq('id', unitId).eq('ativo', true).maybeSingle()
  if (!unidade) return NextResponse.json({ error: 'Unidade não encontrada' }, { status: 404 })

  // Funil/etapa: os do body (conferidos contra a unidade) ou o primeiro funil
  // de negócio ativo da unidade
  let funnelId = typeof body.funnel_id === 'string' ? body.funnel_id.trim() || null : null
  let stageId  = typeof body.stage_id === 'string' ? body.stage_id.trim() || null : null
  if (funnelId) {
    const { data: funil } = UUID.test(funnelId)
      ? await supabase.from('funnels').select('id').eq('id', funnelId).eq('unit_id', unitId).eq('ativo', true).maybeSingle()
      : { data: null }
    if (!funil) return NextResponse.json({ error: 'funnel_id não é um funil ativo desta unidade' }, { status: 400 })
  }
  if (stageId) {
    let etapa = UUID.test(stageId)
      ? supabase.from('funnel_stages').select('id, funnel_id').eq('id', stageId).eq('unit_id', unitId)
      : null
    if (etapa && funnelId) etapa = etapa.eq('funnel_id', funnelId)
    const { data } = etapa ? await etapa.maybeSingle<{ id: string; funnel_id: string }>() : { data: null }
    if (!data) return NextResponse.json({ error: 'stage_id não é uma etapa desta unidade (e do funil)' }, { status: 400 })
    funnelId = funnelId ?? data.funnel_id
  }
  if (!funnelId || !stageId) {
    const { data: funil } = await supabase
      .from('funnels').select('id').eq('unit_id', unitId).eq('objeto', 'negocio').eq('ativo', true)
      .order('ordem').limit(1).maybeSingle()
    funnelId = funnelId ?? funil?.id ?? null
    if (funnelId && !stageId) {
      const { data: etapa } = await supabase
        .from('funnel_stages').select('id').eq('funnel_id', funnelId).order('ordem').limit(1).maybeSingle()
      stageId = etapa?.id ?? null
    }
  }
  if (!funnelId || !stageId) {
    return NextResponse.json({ error: 'Unidade sem funil ativo; informe funnel_id e stage_id' }, { status: 400 })
  }

  const { data: lead, error: leadErr } = await supabase
    .from('leads')
    .insert({
      unit_id:       unitId,
      funnel_id:     funnelId,
      stage_id:      stageId,
      nome,
      sobrenome:     body.sobrenome?.trim() || null,
      telefone,
      email:         body.email?.trim() || null,
      origem:        body.origem?.trim() || 'Campanha',
      is_converted:  false,
    })
    .select('id')
    .single()

  if (leadErr || !lead) {
    console.error('[webhooks/entrada] falha ao criar o lead:', leadErr?.code, leadErr?.message)
    // 23505: o contato já existe na unidade (telefone único por unidade)
    return leadErr?.code === '23505'
      ? NextResponse.json({ error: 'Já existe um contato com este telefone na unidade' }, { status: 409 })
      : NextResponse.json({ error: 'Não foi possível criar o lead' }, { status: 400 })
  }

  const params = new URLSearchParams()
  for (const campo of CAMPOS_UTM) {
    const valor = body[campo]
    if (typeof valor === 'string' && valor.trim()) params.set(campo, valor.trim())
  }
  const clickId = typeof body.click_id === 'string' ? body.click_id.trim() : undefined
  if (clickId && !params.get('gclid')) params.set('gclid', clickId)

  const { campanha_id, origem } = await processarUTM(supabase, unitId, params)
  await atribuirCampanha(
    supabase,
    lead.id,
    campanha_id,
    origem,
    params.get('fbclid') ?? undefined,
    params.get('gclid') ?? undefined,
  )

  // O fbclid já foi gravado em lead_campanhas; o evento lê de lá
  await enviarEventoMeta({
    unidadeId:  unitId,
    evento:     'lead',
    leadId:     lead.id,
    campanhaId: campanha_id ?? undefined,
  })

  return NextResponse.json({ ok: true, lead_id: lead.id, campanha_id, origem })
}
