/**
 * GET/POST /api/cron/webhooks-saida — envia as entregas vencidas dos webhooks
 * de saída (job 'v2-webhooks-saida', a cada minuto). Authorization: Bearer
 * <CRON_SECRET>.
 */
import { NextRequest, NextResponse } from 'next/server'
import { cronAutorizado } from '@/lib/auth/cron'
import { createAdminClient } from '@/lib/supabase/admin'
import { processarEntregas } from '@/lib/webhooks/fila'

export const maxDuration = 120

async function handler(req: NextRequest) {
  if (!cronAutorizado(req)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  return NextResponse.json(await processarEntregas(createAdminClient()))
}

export const GET = handler
export const POST = handler
