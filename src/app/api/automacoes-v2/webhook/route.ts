/**
 * POST /api/automacoes-v2/webhook — entrada pública de um fluxo com gatilho
 * "webhook" (um sistema de fora avisa que algo aconteceu com um lead).
 *
 * Sem sessão: quem chama se identifica pelo `webhook_token` do fluxo (48
 * caracteres hexadecimais, 192 bits aleatórios gerados pelo servidor — 166).
 * O token aponta um fluxo só, e só ele roda (não todos os fluxos de webhook da
 * unidade). O lead tem que ser da unidade do fluxo: um token de uma unidade
 * nunca age em lead de outra.
 *
 * Body: {
 *   webhook_token: string      (obrigatório)
 *   lead_id?: string           (ou telefone)
 *   telefone?: string          (procurado já normalizado, na unidade do fluxo)
 *   dados_extras?: object      (até 8 KB, chega às condições e ações)
 * }
 */
import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { executarFluxo, montarContexto, type AutomacaoFluxo } from '@/lib/automacoes-v2'
import { isFlagAtiva } from '@/lib/feature-flags'
import { normalizarTelefone } from '@/lib/telefone'

export const dynamic = 'force-dynamic'
export const maxDuration = 30

const TOKEN = /^[0-9a-f]{48}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null) as {
    webhook_token?: unknown
    lead_id?: unknown
    telefone?: unknown
    dados_extras?: unknown
  } | null

  // Token mal formado não chega ao banco; a resposta é a mesma de token errado
  const token = typeof body?.webhook_token === 'string' ? body.webhook_token.trim().toLowerCase() : ''
  if (!TOKEN.test(token)) return naoEncontrado()

  const extras = body?.dados_extras
  const dadosExtras = extras && typeof extras === 'object' && !Array.isArray(extras)
    ? extras as Record<string, unknown>
    : {}
  if (JSON.stringify(dadosExtras).length > 8000) {
    return NextResponse.json({ error: 'dados_extras grande demais' }, { status: 413 })
  }

  const admin = createAdminClient()

  const { data: fluxo } = await admin
    .from('automacao_fluxos')
    .select('*')
    .eq('webhook_token', token)
    .eq('ativo', true)
    .eq('gatilho', 'webhook')
    .maybeSingle<AutomacaoFluxo>()
  if (!fluxo) return naoEncontrado()

  if (!await isFlagAtiva('AUTOMACAO_V2_ATIVA', admin, fluxo.unit_id)) {
    return NextResponse.json({ error: 'Motor de automação V2 desligado nesta unidade' }, { status: 409 })
  }

  const leadId = await acharLead(admin, fluxo.unit_id, body?.lead_id, body?.telefone)
  if (leadId === 'sem_identificacao') {
    return NextResponse.json({ error: 'lead_id ou telefone é obrigatório' }, { status: 400 })
  }
  if (!leadId) return NextResponse.json({ error: 'Lead não encontrado' }, { status: 404 })

  const contexto = {
    ...await montarContexto(admin, fluxo.unit_id, leadId, { dados_extras: dadosExtras }),
    origem: 'sistema' as const,
  }
  const resultado = await executarFluxo(admin, fluxo, contexto, 'webhook')

  return NextResponse.json({
    ok: resultado.ok,
    fluxo: fluxo.nome,
    ...(resultado.ok ? {} : { motivo: resultado.motivo }),
  })
}

function naoEncontrado() {
  return NextResponse.json({ error: 'Fluxo não encontrado ou inativo' }, { status: 404 })
}

async function acharLead(
  admin: ReturnType<typeof createAdminClient>,
  unitId: string,
  leadIdBruto: unknown,
  telefoneBruto: unknown,
): Promise<string | null | 'sem_identificacao'> {
  const leadId = typeof leadIdBruto === 'string' ? leadIdBruto.trim() : ''
  if (leadId) {
    if (!UUID.test(leadId)) return null
    const { data } = await admin
      .from('leads').select('id').eq('id', leadId).eq('unit_id', unitId).maybeSingle<{ id: string }>()
    return data?.id ?? null
  }

  const telefone = typeof telefoneBruto === 'string' ? normalizarTelefone(telefoneBruto) : null
  if (!telefone) return 'sem_identificacao'

  // O mesmo contato pode ter mais de um negócio: vale o aberto mais recente
  const { data } = await admin
    .from('leads')
    .select('id')
    .eq('unit_id', unitId)
    .eq('telefone_norm', telefone)
    .eq('arquivado', false)
    .order('status', { ascending: true })
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle<{ id: string }>()
  return data?.id ?? null
}
