/**
 * POST /api/automacoes-v2/executar
 *
 * Despacha um evento para o motor de automação V2.0. É a porta de entrada
 * para quem quiser disparar um fluxo sem ser o cron (o webhook do WhatsApp
 * chama a engine direto; os gatilhos de tempo são do cron).
 *
 * Body: { gatilho, lead_id, unit_id, conversation_id?, dados_extras? }
 *
 * A flag AUTOMACAO_V2_ATIVA da unidade decide se o motor novo roda: com a
 * flag desligada a resposta vem vazia e nada acontece.
 *
 * Autenticação: header Authorization: Bearer <CRON_SECRET>.
 */
import { NextRequest, NextResponse } from 'next/server'
import { cronAutorizado } from '@/lib/auth/cron'
import { createAdminClient } from '@/lib/supabase/admin'
import { despacharEvento } from '@/lib/automacoes-v2'
import type { TriggerAutomacao } from '@/lib/automacoes-v2'

export const maxDuration = 30

export async function POST(req: NextRequest) {
  if (!cronAutorizado(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  let body: {
    gatilho?: string
    lead_id?: string
    unit_id?: string
    conversation_id?: string | null
    dados_extras?: Record<string, unknown>
  }
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Body inválido' }, { status: 400 })
  }

  const { gatilho, lead_id, unit_id } = body
  if (!gatilho || !lead_id || !unit_id) {
    return NextResponse.json(
      { error: 'Campos obrigatórios: gatilho, lead_id, unit_id' },
      { status: 400 },
    )
  }

  const supabase = createAdminClient()
  const resultado = await despacharEvento(supabase, {
    gatilho: gatilho as TriggerAutomacao,
    lead_id,
    unit_id,
    conversation_id: body.conversation_id ?? null,
    dados_extras: body.dados_extras ?? {},
  })

  return NextResponse.json(resultado)
}
