import { NextRequest, NextResponse } from 'next/server'
import { createClient }             from '@supabase/supabase-js'
import { createClient as createServerClient } from '@/lib/supabase/server'
import { dadosDaConexao, getCredenciaisDaConexao } from '@/lib/whatsapp/credentials'
import { destinoQr, enviarPorQrCode } from '@/lib/whatsapp/envio-qrcode'
import { runWaAutomation }          from '@/lib/whatsapp/automation'
import { getAccessibleConversation } from '@/lib/auth/access'
import { resumoErro } from '@/lib/log-seguro'
import { despacharEvento } from '@/lib/automacoes-v2'

const META_API_URL = 'https://graph.facebook.com/v20.0'

function adminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error('[WA] NEXT_PUBLIC_SUPABASE_URL ou SUPABASE_SERVICE_ROLE_KEY não configurados')
  return createClient(url, key)
}

// ── POST /api/whatsapp/send ───────────────────────────────────────────────────
//
// Body para mensagem de texto:
//   { conversation_id: string, content: string }
//
// Body para template:
//   { conversation_id: string, type: "template", template_name: string,
//     language?: string, components?: object[] }
//
export async function POST(req: NextRequest) {
  // Valida sessão do usuário
  const supabaseUser = await createServerClient()
  const { data: { user } } = await supabaseUser.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Não autorizado' }, { status: 401 })

  const body = await req.json() as SendBody
  const { conversation_id, type = 'text', content, template_name, language = 'pt_BR', components = [], rendered_text, context_message_id, header_image_url } = body

  if (!conversation_id) {
    return NextResponse.json({ error: 'conversation_id obrigatório' }, { status: 400 })
  }
  if (type === 'text' && !content?.trim()) {
    return NextResponse.json({ error: 'content obrigatório para mensagens de texto' }, { status: 400 })
  }
  if (type === 'template' && !template_name) {
    return NextResponse.json({ error: 'template_name obrigatório' }, { status: 400 })
  }

  // Autorização: a conversa precisa ser de uma unidade do usuário (RLS)
  if (!await getAccessibleConversation(supabaseUser, conversation_id)) {
    return NextResponse.json({ error: 'Conversa não encontrada' }, { status: 404 })
  }

  const supabase = adminClient()

  // Busca a conversa para obter o número de destino
  const { data: conv, error: convErr } = await supabase
    .from('wa_conversations')
    .select('id, wa_phone, unit_id, conexao_id, tipo, assigned_to, lead_id')
    .eq('id', conversation_id)
    .single()

  if (convErr || !conv) {
    return NextResponse.json({ error: 'Conversa não encontrada' }, { status: 404 })
  }

  // Conversa de QR Code sai pela Evolution; as outras, pela API da Meta
  const conexao = await dadosDaConexao(conv.conexao_id)
  let waMessageId: string | null
  if (conexao?.tipo === 'qrcode') {
    if (type !== 'text') {
      return NextResponse.json({ error: 'Modelos de mensagem só existem na API oficial; este número é por QR Code.' }, { status: 400 })
    }
    const envio = await enviarPorQrCode(supabase, conexao, destinoQr(conv), { tipo: 'texto', texto: content!.trim() })
    if (!envio.ok) return NextResponse.json({ error: envio.erro }, { status: envio.status })
    waMessageId = envio.waMessageId
  } else {
    // Monta o payload para a API do Meta
    const metaPayload = buildMetaPayload(conv.wa_phone, type, content, template_name, language, components, context_message_id)

    // Responde sempre pela conexão da conversa
    const creds = await getCredenciaisDaConexao(conv.conexao_id)

    if (!creds.phoneNumberId || !creds.accessToken) {
      return NextResponse.json({ error: 'WhatsApp não configurado. Acesse Configurações → WhatsApp API.' }, { status: 503 })
    }

    console.log(`[WA send] enviando conversa=${conversation_id} unidade=${conv.unit_id} tipo=${type}`)

    let metaData: MetaResponse = {}
    let metaOk = false
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0) await new Promise(r => setTimeout(r, 1000 * attempt))

      const metaRes = await fetch(`${META_API_URL}/${creds.phoneNumberId}/messages`, {
        method:  'POST',
        headers: {
          'Authorization': `Bearer ${creds.accessToken}`,
          'Content-Type':  'application/json',
        },
        body: JSON.stringify(metaPayload),
      })

      metaData = await metaRes.json() as MetaResponse

      if (metaRes.ok) { metaOk = true; break }
      if (!metaData.error?.is_transient) break
      console.warn(`[WA send] transient error, retrying (${attempt + 1}/3):`, metaData.error?.message)
    }

    if (!metaOk) {
      console.error(`[WA send] erro da API do Meta conversa=${conversation_id}:`, resumoErro(metaData))
      return NextResponse.json(
        { error: 'Falha ao enviar mensagem', details: metaData },
        { status: 502 }
      )
    }

    waMessageId = metaData.messages?.[0]?.id ?? null
  }

  // Salva a mensagem outbound no banco
  // upsert: no QR Code, a Evolution pode devolver a própria mensagem pelo webhook antes daqui
  const { data: msg, error: msgErr } = await supabase
    .from('wa_messages')
    .upsert({
      conversation_id,
      unit_id:       conv.unit_id,
      wa_message_id: waMessageId,
      direction:     'outbound',
      type,
      content:       type === 'text' ? content : (rendered_text ?? null),
      template_name: type === 'template' ? template_name : null,
      media_url:     header_image_url ?? null,
      media_mime_type: header_image_url ? 'image/jpeg' : null,
      status:        'sent',
      sent_by:       user.id,
      reply_to_wa_message_id: context_message_id ?? null,
    }, { onConflict: 'wa_message_id' })
    .select('id, created_at')
    .single()

  if (msgErr) {
    console.error(`[WA send] erro ao salvar mensagem conversa=${conversation_id}:`, resumoErro(msgErr))
    // Não retorna erro — a mensagem já foi enviada ao Meta
  }

  // Atualiza last_message_at, prévia, zera unread e auto-atribui ao atendente se não tiver responsável
  const lastContent = type === 'template' ? (rendered_text ?? `📋 ${template_name}`) : (content?.trim() ?? '')
  const convUpdate: Record<string, unknown> = {
    last_message_at:        new Date().toISOString(),
    last_message_content:   lastContent,
    last_message_direction: 'outbound',
    unread_count:           0,
  }
  if (!conv.assigned_to) convUpdate.assigned_to = user.id
  await supabase
    .from('wa_conversations')
    .update(convUpdate)
    .eq('id', conversation_id)

  // Automação "atendente respondeu" (ex.: mover para Em atendimento): só para
  // mensagem digitada. Template disparado não é resposta ao paciente.
  if (type === 'text') await runWaAutomation(supabase, 'outbound_message', conv.unit_id, conversation_id)

  // Dispatch v2: mensagem_enviada
  if (conv.lead_id) {
    try {
      await despacharEvento(supabase, {
        gatilho: 'mensagem_enviada',
        lead_id: conv.lead_id,
        unit_id: conv.unit_id,
        conversation_id: conversation_id,
        dados_extras: { tipo: type, template_name: template_name ?? null },
      })
    } catch (e) {
      console.error('[WA send] despacharEvento:', e instanceof Error ? e.message : String(e))
    }
  }

  return NextResponse.json({ success: true, message_id: waMessageId, db_id: msg?.id ?? null })
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function buildMetaPayload(
  to: string,
  type: string,
  content?: string,
  templateName?: string,
  language?: string,
  components?: object[],
  contextMessageId?: string,
) {
  if (type === 'template') {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tpl: any = {
      name:     templateName,
      language: { code: language ?? 'pt_BR' },
    }
    if (components && components.length > 0) tpl.components = components
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const payload: any = { messaging_product: 'whatsapp', to, type: 'template', template: tpl }
    if (contextMessageId) payload.context = { message_id: contextMessageId }
    return payload
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const payload: any = {
    messaging_product: 'whatsapp',
    to,
    type: 'text',
    text: { body: content, preview_url: false },
  }
  if (contextMessageId) payload.context = { message_id: contextMessageId }
  return payload
}

// ── Tipos ─────────────────────────────────────────────────────────────────────

interface SendBody {
  conversation_id: string
  type?:           'text' | 'template'
  content?:        string
  template_name?:  string
  language?:       string
  components?:     object[]
  rendered_text?:  string
  context_message_id?: string
  header_image_url?: string
}

interface MetaResponse {
  messaging_product?: string
  contacts?:  { input: string; wa_id: string }[]
  messages?:  { id: string }[]
  error?: {
    message: string
    type:    string
    code:    number
    is_transient?: boolean
  }
}
