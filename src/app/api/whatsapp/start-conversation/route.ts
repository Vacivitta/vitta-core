import { NextRequest, NextResponse } from 'next/server'
import { createClient }             from '@supabase/supabase-js'
import { createClient as createServerClient } from '@/lib/supabase/server'
import { conexaoOficialDaUnidade, getCredenciaisDaConexao } from '@/lib/whatsapp/credentials'
import { canAccessUnit }            from '@/lib/auth/access'
import { buscarConversaPorTelefone, buscarLeadPorTelefone } from '@/lib/whatsapp/telefone'
import { formatarTelefone, normalizarTelefone } from '@/lib/telefone'
import { resumoErro } from '@/lib/log-seguro'
import { despacharEvento } from '@/lib/automacoes-v2'

const META_API_URL = 'https://graph.facebook.com/v20.0'

function adminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error('NEXT_PUBLIC_SUPABASE_URL ou SUPABASE_SERVICE_ROLE_KEY não configurados')
  return createClient(url, key)
}

// ── POST /api/whatsapp/start-conversation ────────────────────────────────────
//
// Body: { phone, unit_id, template_name, language?, components? }
//
// Cria (ou recupera) uma conversa e envia o template de abertura.
// Retorna { conversation_id }
//
export async function POST(req: NextRequest) {
  const supabaseUser = await createServerClient()
  const { data: { user } } = await supabaseUser.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Não autorizado' }, { status: 401 })

  const body = await req.json() as {
    phone:           string
    unit_id:         string
    template_name:   string
    language?:       string
    components?:     object[]
    register_optin?: boolean
    body_text?:      string
    contact_name?:   string
  }

  const { unit_id, template_name, language = 'pt_BR', components = [], register_optin = false, body_text = '', contact_name } = body
  const phone = normalizarTelefone(body.phone)

  if (!phone)
    return NextResponse.json({ error: 'Telefone inválido. Informe DDD + número (ex: 11999998888) ou, se for de outro país, + e o DDI' }, { status: 400 })
  if (!unit_id)
    return NextResponse.json({ error: 'unit_id obrigatório' }, { status: 400 })
  if (!template_name)
    return NextResponse.json({ error: 'template_name obrigatório' }, { status: 400 })

  // Autorização: unit_id vem do navegador — o usuário precisa pertencer à unidade
  if (!await canAccessUnit(supabaseUser, user.id, unit_id))
    return NextResponse.json({ error: 'Sem permissão para esta unidade' }, { status: 403 })

  const supabase = adminClient()

  // Conversa nova pela unidade sai pelo número oficial dela (143)
  const conexaoId = await conexaoOficialDaUnidade(unit_id)
  if (!conexaoId)
    return NextResponse.json({ error: 'WhatsApp não configurado para esta unidade' }, { status: 503 })

  // 1. Reaproveita a conversa existente (com ou sem o 9º dígito) ou cria uma nova.
  // O envio usa o wa_phone da conversa encontrada — o mesmo wa_id pelo qual o
  // cliente responde —, evitando abrir uma segunda conversa para a mesma pessoa.
  const existente = await buscarConversaPorTelefone(supabase, conexaoId, phone)
  let conv: { id: string; lead_id: string | null } | null = existente
  const destino = existente?.wa_phone ?? phone
  if (!conv) {
    const { data: criada, error: convErr } = await supabase
      .from('wa_conversations')
      .upsert(
        { unit_id, conexao_id: conexaoId, wa_phone: phone, wa_contact_name: contact_name || null },
        { onConflict: 'conexao_id,wa_phone', ignoreDuplicates: false }
      )
      .select('id, lead_id')
      .maybeSingle()
    if (convErr || !criada)
      return NextResponse.json({ error: 'Erro ao criar conversa', details: convErr?.message }, { status: 500 })
    conv = criada
  }

  // 1b. Criar ou vincular lead com o nome fornecido
  if (!conv.lead_id && contact_name) {
    const parts = contact_name.trim().split(/\s+/)
    const nome = parts[0]
    const sobrenome = parts.length > 1 ? parts.slice(1).join(' ') : null

    const matched = await buscarLeadPorTelefone(supabase, unit_id, phone)

    let leadId: string | null = null

    if (matched) {
      leadId = matched.id
    } else {
      // Busca primeiro stage do primeiro funil ativo
      const { data: funnel } = await supabase
        .from('funnels').select('id').eq('objeto', 'negocio').eq('unit_id', unit_id).eq('ativo', true).order('ordem').limit(1).maybeSingle()
      if (funnel) {
        const { data: stage } = await supabase
          .from('funnel_stages').select('id').eq('funnel_id', funnel.id).order('ordem').limit(1).maybeSingle()
        if (stage) {
          const { data: newLead } = await supabase
            .from('leads')
            .insert({
              unit_id, nome, sobrenome, telefone: formatarTelefone(phone),
              origem: 'whatsapp', funnel_id: funnel.id, stage_id: stage.id,
            })
            .select('id').single()
          if (newLead) leadId = newLead.id
        }
      }
    }

    if (leadId) {
      await supabase.from('wa_conversations').update({ lead_id: leadId }).eq('id', conv.id)
    }
  }

  // 2. Envia o template pelo Meta
  const creds = await getCredenciaisDaConexao(conexaoId)
  if (!creds.phoneNumberId || !creds.accessToken)
    return NextResponse.json({ error: 'WhatsApp não configurado para esta unidade' }, { status: 503 })

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tpl: any = { name: template_name, language: { code: language } }
  if (components && components.length > 0) tpl.components = components
  const metaPayload = { messaging_product: 'whatsapp', to: destino, type: 'template', template: tpl }

  console.log(`[start-conv] enviando template=${template_name} unidade=${unit_id}`)

  const metaRes  = await fetch(`${META_API_URL}/${creds.phoneNumberId}/messages`, {
    method:  'POST',
    headers: { Authorization: `Bearer ${creds.accessToken}`, 'Content-Type': 'application/json' },
    body:    JSON.stringify(metaPayload),
  })
  const metaData = await metaRes.json() as { messages?: { id: string }[]; error?: { message: string } }

  if (!metaRes.ok) {
    console.error(`[start-conv] Meta erro unidade=${unit_id}:`, resumoErro(metaData))
    return NextResponse.json({ error: metaData.error?.message ?? 'Falha ao enviar template' }, { status: metaRes.status })
  }

  const waMessageId = metaData.messages?.[0]?.id ?? null
  console.log(`[start-conv] enviado conversa=${conv.id} template=${template_name} wamid=${waMessageId}`)
  const preview     = `📋 ${template_name}`

  // 3. Salva mensagem outbound
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const headerImg = (components as any[])?.find((c: any) => c.type === 'header' && c.parameters?.[0]?.type === 'image')
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const headerImageUrl = (headerImg?.parameters?.[0] as any)?.image?.link as string | undefined

  await supabase.from('wa_messages').insert({
    conversation_id: conv.id,
    unit_id,
    wa_message_id:   waMessageId,
    direction:       'outbound',
    type:            'template',
    template_name,
    content:         body_text || null,
    media_url:       headerImageUrl ?? null,
    media_mime_type: headerImageUrl ? 'image/jpeg' : null,
    status:          'sent',
    sent_by:         user.id,
  })

  // 4. Atualiza last_message e auto-atribui
  await supabase.from('wa_conversations').update({
    last_message_at:        new Date().toISOString(),
    last_message_content:   preview,
    last_message_direction: 'outbound',
    assigned_to:            user.id,
    status:                 'open',
  }).eq('id', conv.id)

  // 4b. Sem a automação "atendente respondeu": abrir conversa é sempre um
  // template, e template disparado não é resposta ao paciente (diagnóstico 27/11)

  // 5. Registra optin no lead vinculado ao telefone (se solicitado)
  if (register_optin) {
    const now = new Date().toISOString()
    const { data: leads } = await supabase
      .from('leads')
      .select('id')
      .eq('unit_id', unit_id)
      .is('wa_optin_at', null)
      .eq('telefone_norm', phone)
      .limit(5)
    if (leads && leads.length > 0) {
      await supabase.from('leads')
        .update({ wa_optin_at: now })
        .in('id', leads.map(l => l.id))
    }
  }

  // 6. Dispatch v2: template_enviado (mensagem automática de abertura)
  if (conv.lead_id) {
    try {
      await despacharEvento(supabase, {
        gatilho: 'mensagem_enviada',
        lead_id: conv.lead_id,
        unit_id,
        conversation_id: conv.id,
        dados_extras: { tipo: 'template', template_name, origem: 'start_conversation' },
      })
    } catch (e) {
      console.error('[start-conv] despacharEvento:', e instanceof Error ? e.message : String(e))
    }
  }

  return NextResponse.json({ conversation_id: conv.id })
}
