/**
 * GET/POST /api/cron/meta-eventos
 *
 * Cron que processa a fila de eventos da Meta Conversions API.
 * Roda a cada 5 minutos, chamado pelo pg_cron.
 *
 * Protege com CRON_SECRET:
 *   Authorization: Bearer <CRON_SECRET>
 */
import { NextRequest, NextResponse } from 'next/server'
import { cronAutorizado } from '@/lib/auth/cron'
import { processarFilaMeta } from '@/lib/meta/conversoes'

export const maxDuration = 60

export async function GET(req: NextRequest) { return handler(req) }
export async function POST(req: NextRequest) { return handler(req) }

async function handler(req: NextRequest) {
  if (!cronAutorizado(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const resultado = await processarFilaMeta()
    return NextResponse.json(resultado)
  } catch (err) {
    console.error('[cron/meta-eventos] erro:', err)
    return NextResponse.json(
      { error: 'Erro ao processar fila Meta', detail: String(err) },
      { status: 500 },
    )
  }
}
