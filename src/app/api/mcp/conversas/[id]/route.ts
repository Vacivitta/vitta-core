/**
 * GET /api/mcp/conversas/{id} — a conversa e as mensagens, da mais antiga
 * para a mais nova. limite (1–200, padrão 50): as últimas N; antes=<ISO>
 * para paginar para trás. API de leitura, V2.0-F2.
 */
import { NextResponse } from 'next/server'
import { autenticarApi, dataDoParametro, erroApi, UUID } from '@/lib/api/autenticar'

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await autenticarApi(req)
  if (!auth.ok) return auth.resposta
  const { supabase, unitId } = auth.ctx
  const { id } = await params
  if (!UUID.test(id)) return erroApi(404, 'conversa não encontrada')

  const { data: conversa } = await supabase
    .from('wa_conversations')
    .select('id, lead_id, status, assigned_to, last_message_at, created_at')
    .eq('id', id).eq('unit_id', unitId).maybeSingle()
  if (!conversa) return erroApi(404, 'conversa não encontrada')

  const p = new URL(req.url).searchParams
  const limite = Math.min(Math.max(Number(p.get('limite')) || 50, 1), 200)
  const antes = dataDoParametro(p.get('antes'))
  let q = supabase
    .from('wa_messages')
    .select('id, direction, type, content, media_mime_type, template_name, status, sent_by, created_at')
    .eq('conversation_id', id)
  if (antes) q = q.lt('created_at', antes)
  const { data: mensagens, error } = await q.order('created_at', { ascending: false }).limit(limite)
  if (error) return erroApi(500, 'não foi possível ler as mensagens')

  return NextResponse.json({ dados: { ...conversa, mensagens: (mensagens ?? []).reverse() } })
}
