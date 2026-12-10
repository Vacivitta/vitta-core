/**
 * POST /api/automacoes-v2/webhook
 *
 * Webhook público autenticado por token.
 * Cada fluxo com gatilho "webhook" tem um `webhook_token` único
 * gerado no momento da criação/atualização.
 *
 * Body: {
 *   webhook_token: string     (obrigatório)
 *   lead_id?: string          (opcional, mas necessário se não houver telefone)
 *   telefone?: string         (opcional, usado para localizar o lead)
 *   dados_extras?: object     (dados adicionais passados para condições/ações)
 * }
 */
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { despacharEvento } from '@/lib/automacoes-v2'

export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}))
    const { webhook_token, lead_id, telefone, dados_extras } = body as {
      webhook_token: string
      lead_id?: string
      telefone?: string
      dados_extras?: Record<string, unknown>
    }

    if (!webhook_token) {
      return NextResponse.json({ error: 'webhook_token obrigatório' }, { status: 400 })
    }

    const supabase = await createClient()

    // Busca o fluxo pelo webhook_token
    const { data: fluxo, error: fluxoError } = await supabase
      .from('automacao_fluxos')
      .select('id, unit_id, nome, gatilho, ativo, definicao')
      .eq('webhook_token', webhook_token)
      .eq('ativo', true)
      .eq('gatilho', 'webhook')
      .single()

    if (fluxoError || !fluxo) {
      return NextResponse.json({ error: 'Fluxo não encontrado ou inativo' }, { status: 404 })
    }

    // Resolve lead_id: recebido diretamente, por telefone, ou erro
    let leadId: string | undefined
    const leadIdDireto = typeof lead_id === 'string' ? lead_id.trim() : ''
    const telefoneLimpo = typeof telefone === 'string' ? telefone.trim() : ''

    if (leadIdDireto) {
      leadId = leadIdDireto
    } else if (telefoneLimpo) {
      const { data: lead } = await supabase
        .from('leads')
        .select('id')
        .eq('unit_id', fluxo.unit_id)
        .eq('telefone', telefoneLimpo)
        .maybeSingle()
      leadId = lead?.id
    }

    if (!leadId) {
      return NextResponse.json(
        { error: 'lead_id ou telefone é obrigatório no body' },
        { status: 400 },
      )
    }

    // Dispara o fluxo com os dados recebidos
    await despacharEvento(supabase, {
      gatilho: 'webhook',
      unit_id: fluxo.unit_id,
      lead_id: leadId,
      dados_extras: dados_extras ?? {},
    })

    return NextResponse.json({ ok: true, fluxo: fluxo.nome })
  } catch (err) {
    console.error('[webhook] erro:', err)
    return NextResponse.json({ error: 'Erro interno' }, { status: 500 })
  }
}
