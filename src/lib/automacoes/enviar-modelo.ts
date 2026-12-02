import type { SupabaseClient } from '@supabase/supabase-js'
import { getCredenciaisDaConexao } from '@/lib/whatsapp/credentials'
import { resumoErro } from '@/lib/log-seguro'
import { falha, type ResultadoAutomacao } from '@/lib/automacoes/execucao'

const META_API_URL = 'https://graph.facebook.com/v20.0'

/**
 * Envia um modelo aprovado da Meta para a conversa e grava a mensagem.
 * Usado pelas regras por tempo e pelas automações de orçamento.
 */
export async function enviarModeloParaConversa(
  admin: SupabaseClient,
  unitId: string,
  conv: { id: string; wa_phone: string | null; conexao_id: string | null },
  templateId: string,
): Promise<ResultadoAutomacao> {
  if (!conv.wa_phone) return { kind: 'pulado', motivo: 'sem_telefone' }

  const { data: template } = await admin
    .from('wa_message_templates')
    .select('template_name, content, language, variable_order')
    .eq('id', templateId)
    .maybeSingle()

  if (!template?.template_name) return { kind: 'pulado', motivo: 'modelo_ausente' }

  const creds = await getCredenciaisDaConexao(conv.conexao_id)
  if (!creds.phoneNumberId || !creds.accessToken) return { kind: 'pulado', motivo: 'sem_credenciais' }

  const varCount = (template.content?.match(/\{\{\d+\}\}/g) ?? []).length
  let components: object[] = []
  let renderedText = template.content ?? ''

  if (varCount > 0) {
    const order = (template.variable_order as string[] | null)?.length === varCount
      ? template.variable_order as string[]
      : ['nome_cliente', 'nome_atendente', 'data', 'horario'].slice(0, varCount)

    const now = new Date()
    const values = order.map((id: string) => {
      switch (id) {
        case 'nome_cliente':   return 'Cliente'
        case 'nome_atendente': return 'Equipe'
        case 'data':           return now.toLocaleDateString('pt-BR')
        case 'horario':        return now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
        default:               return ''
      }
    })

    components = [{ type: 'body', parameters: values.map(v => ({ type: 'text', text: v })) }]
    renderedText = template.content?.replace(
      /\{\{(\d+)\}\}/g,
      (_m: string, n: string) => values[parseInt(n, 10) - 1] ?? `{{${n}}}`,
    ) ?? ''
  }

  let metaRes: Response
  try {
    metaRes = await fetch(`${META_API_URL}/${creds.phoneNumberId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${creds.accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: conv.wa_phone,
        type: 'template',
        template: {
          name: template.template_name,
          language: { code: template.language ?? 'pt_BR' },
          components,
        },
      }),
      signal: AbortSignal.timeout(15_000),
    })
  } catch (e) {
    console.error(`[automacoes] Meta sem resposta conv=${conv.id}:`, resumoErro(e))
    return falha('meta', e)
  }

  const metaData = await metaRes.json().catch(() => null) as { messages?: { id: string }[] } | null

  if (!metaRes.ok) {
    console.error(`[automacoes] Meta send failed conv=${conv.id}:`, resumoErro(metaData))
    return falha('meta', metaData ?? `HTTP ${metaRes.status}`, metaRes.status)
  }

  const waId = metaData?.messages?.[0]?.id ?? null

  const [{ error: msgErr }, { error: convErr }] = await Promise.all([
    admin.from('wa_messages').insert({
      conversation_id: conv.id,
      unit_id: unitId,
      wa_message_id: waId,
      direction: 'outbound',
      type: 'template',
      content: renderedText,
      template_name: template.template_name,
      status: 'sent',
    }),
    admin.from('wa_conversations').update({
      last_message_at: new Date().toISOString(),
      last_message_content: renderedText || `📋 ${template.template_name}`,
      last_message_direction: 'outbound',
    }).eq('id', conv.id),
  ])

  if (msgErr || convErr) return falha('banco_apos_envio', msgErr ?? convErr)

  return { kind: 'modelo_enviado', templateId, waMessageId: waId }
}
