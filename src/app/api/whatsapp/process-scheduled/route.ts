/**
 * GET/POST /api/whatsapp/process-scheduled
 *
 * Processa mensagens agendadas com scheduled_for <= now() e status = 'pending'.
 * Deve ser chamado periodicamente por um cron (Vercel Cron, pg_cron, etc.).
 *
 * As mensagens são reservadas por reservar_mensagens_agendadas (migração 137)
 * antes do envio: duas execuções ao mesmo tempo nunca pegam a mesma mensagem.
 * O lote cabe com folga nos 10 min da reserva (20 × 15 s de timeout da Meta).
 *
 * Proteja com CRON_SECRET:
 *   Authorization: Bearer <CRON_SECRET>
 */
import { NextRequest, NextResponse } from 'next/server'
import { cronAutorizado } from '@/lib/auth/cron'
import { createClient } from '@supabase/supabase-js'
import { getCredenciaisDaConexao } from '@/lib/whatsapp/credentials'
import { runWaAutomation } from '@/lib/whatsapp/automation'
import { resumoErro } from '@/lib/log-seguro'

const META_API_URL = 'https://graph.facebook.com/v20.0'
const LOTE = 20

interface MensagemAgendada {
  id:              string
  conversation_id: string
  unit_id:         string
  content:         string | null
  type:            string
  template_name:   string | null
  language:        string | null
  components:      unknown
}

// Garante que o Vercel não mate a função antes de processar toda a fila
export const maxDuration = 60

function adminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error('[WA] NEXT_PUBLIC_SUPABASE_URL ou SUPABASE_SERVICE_ROLE_KEY não configurados')
  return createClient(url, key)
}

export async function GET(req: NextRequest) { return handler(req) }
export async function POST(req: NextRequest) { return handler(req) }

async function handler(req: NextRequest) {
  if (!cronAutorizado(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const admin = adminClient()

  const { data, error } = await admin.rpc('reservar_mensagens_agendadas', { p_limite: LOTE })

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  const msgs = (data ?? []) as MensagemAgendada[]
  if (msgs.length === 0) return NextResponse.json({ processed: 0 })

  // Batch: buscar todas as conversas de uma vez em vez de N+1 SELECTs no loop
  const convIds = [...new Set(msgs.map(m => m.conversation_id))]
  const { data: convRows } = await admin
    .from('wa_conversations')
    .select('id, wa_phone, conexao_id')
    .in('id', convIds)
  const convMap = new Map((convRows ?? []).map(c => [c.id as string, { waPhone: c.wa_phone as string, conexaoId: c.conexao_id as string }]))

  // Cache de credenciais por conexão: a mensagem sai pela conexão da conversa
  const credsCache = new Map<string, Awaited<ReturnType<typeof getCredenciaisDaConexao>>>()
  async function credsFor(conexaoId: string | undefined) {
    if (!conexaoId) return getCredenciaisDaConexao(null)
    if (!credsCache.has(conexaoId)) credsCache.set(conexaoId, await getCredenciaisDaConexao(conexaoId))
    return credsCache.get(conexaoId)!
  }

  let processed = 0
  for (const msg of msgs) {
    try {
      const conv    = convMap.get(msg.conversation_id)
      const waPhone = conv?.waPhone
      const creds   = await credsFor(conv?.conexaoId)
      if (!waPhone || !creds.phoneNumberId || !creds.accessToken) {
        await admin.from('wa_scheduled_messages').update({ status: 'failed' }).eq('id', msg.id)
        continue
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let metaPayload: any
      if (msg.type === 'template') {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const tpl: any = { name: msg.template_name, language: { code: msg.language ?? 'pt_BR' } }
        const comps = msg.components as object[] | null
        if (comps && comps.length > 0) tpl.components = comps
        metaPayload = { messaging_product: 'whatsapp', to: waPhone, type: 'template', template: tpl }
      } else {
        metaPayload = {
            messaging_product: 'whatsapp',
            to:   waPhone,
            type: 'text',
            text: { body: msg.content, preview_url: false },
          }
      }

      // AbortSignal evita que um hang na Meta deixe a função pendurada e re-envie na próxima execução do cron
      const metaRes = await fetch(`${META_API_URL}/${creds.phoneNumberId}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${creds.accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(metaPayload),
        signal: AbortSignal.timeout(15_000),
      })
      const metaData = await metaRes.json() as { messages?: { id: string }[]; error?: { message: string } }

      if (!metaRes.ok) {
        console.error(`[process-scheduled] erro Meta id=${msg.id} type=${msg.type}:`, resumoErro(metaData))
        await admin.from('wa_scheduled_messages').update({ status: 'failed' }).eq('id', msg.id)
        continue
      }

      const waId = metaData.messages?.[0]?.id ?? null

      // Extrai image URL do header component (se houver)
      const comps = msg.components as { type?: string; parameters?: { type?: string; image?: { link?: string } }[] }[] | null
      const hdrImg = comps?.find(c => c.type === 'header' && c.parameters?.[0]?.type === 'image')
      const hdrUrl = hdrImg?.parameters?.[0]?.image?.link ?? null

      // As duas escritas são independentes — paralelizar
      await Promise.all([
        admin.from('wa_messages').insert({
          conversation_id: msg.conversation_id,
          unit_id:         msg.unit_id,
          wa_message_id:   waId,
          direction:       'outbound',
          type:            msg.type,
          content:         msg.content,
          template_name:   msg.type === 'template' ? msg.template_name : null,
          media_url:       hdrUrl,
          media_mime_type: hdrUrl ? 'image/jpeg' : null,
          status:          'sent',
        }),
        admin.from('wa_conversations').update({ last_message_at: new Date().toISOString() }).eq('id', msg.conversation_id),
        admin.from('wa_scheduled_messages').update({ status: 'sent', sent_at: new Date().toISOString() }).eq('id', msg.id),
      ])
      processed++

      // Automação "atendente respondeu": só texto agendado; template não é resposta
      if (msg.type !== 'template') {
        try {
          await runWaAutomation(admin, 'outbound_message', msg.unit_id, msg.conversation_id)
        } catch (e) {
          console.error(`[process-scheduled] runWaAutomation outbound falhou id=${msg.id}:`, e)
        }
      }
    } catch {
      await admin.from('wa_scheduled_messages').update({ status: 'failed' }).eq('id', msg.id)
    }
  }

  return NextResponse.json({ processed })
}
