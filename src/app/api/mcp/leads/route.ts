/**
 * GET /api/mcp/leads — leads da unidade do token (API de leitura, V2.0-F2).
 * Filtros: status (aberto|ganho|perdido), funnel_id, stage_id, desde/ate
 * (criação), arquivados=1, limite (1–100, padrão 50), pagina (a partir de 1).
 *
 * POST /api/mcp/leads — cria um lead (API de escrita, V2.0-F3). Body: { nome*,
 * telefone*, sobrenome?, email?, origem?, funnel_id?, stage_id? }. Sem funil
 * e etapa, vai para a primeira etapa do primeiro funil ativo da unidade.
 * Criado com a sessão do usuário do token (RLS dele); avisa o motor
 * (lead_criado).
 *
 * Authorization: Bearer <token de API>. Documentação: docs/api/index.md.
 */
import { autenticarApi, dataDoParametro, erroApi, UUID } from '@/lib/api/autenticar'
import { valorDoNegocio, somaOrcamentosAtivos } from '@/lib/valor-negocio'
import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { despacharEvento } from '@/lib/automacoes-v2/despacho'

export const CAMPOS_LEAD = 'id, nome, sobrenome, telefone, email, origem, status, funnel_id, stage_id, responsavel_id,'
  + ' created_at, ganho_em, perdido_em, arquivado, agendado_para, compareceu,'
  + ' negociacao:lead_negotiation(valor_negociado, valor_proposta), orcamentos:quotes(status, total_calculado)'

type Linha = Record<string, unknown> & {
  negociacao?: { valor_negociado: number | null; valor_proposta: number | null } | { valor_negociado: number | null; valor_proposta: number | null }[] | null
  orcamentos?: { status: string; total_calculado: number | null }[] | null
}

/** A linha com o valor do negócio (regra do card do funil) no lugar das tabelas de origem. */
export function leadDaApi(l: Linha) {
  const { negociacao, orcamentos, ...resto } = l
  const n = Array.isArray(negociacao) ? negociacao[0] : negociacao
  return { ...resto, valor: valorDoNegocio(n?.valor_negociado, n?.valor_proposta, somaOrcamentosAtivos(orcamentos ?? [])) }
}

export async function GET(req: Request) {
  const auth = await autenticarApi(req)
  if (!auth.ok) return auth.resposta
  const { supabase, unitId } = auth.ctx
  const p = new URL(req.url).searchParams

  const limite = Math.min(Math.max(Number(p.get('limite')) || 50, 1), 100)
  const pagina = Math.max(Number(p.get('pagina')) || 1, 1)
  let q = supabase.from('leads').select(CAMPOS_LEAD, { count: 'exact' }).eq('unit_id', unitId)

  const status = p.get('status')
  if (status) {
    if (!['aberto', 'ganho', 'perdido'].includes(status)) return erroApi(400, 'status deve ser aberto, ganho ou perdido')
    q = q.eq('status', status)
  }
  for (const campo of ['funnel_id', 'stage_id'] as const) {
    const v = p.get(campo)
    if (v) {
      if (!UUID.test(v)) return erroApi(400, `${campo} inválido`)
      q = q.eq(campo, v)
    }
  }
  const desde = dataDoParametro(p.get('desde'))
  const ate = dataDoParametro(p.get('ate'))
  if (p.get('desde') && !desde) return erroApi(400, 'desde inválido')
  if (p.get('ate') && !ate) return erroApi(400, 'ate inválido')
  if (desde) q = q.gte('created_at', desde)
  if (ate) q = q.lte('created_at', ate)
  if (p.get('arquivados') !== '1') q = q.eq('arquivado', false)

  const { data, count, error } = await q
    .order('created_at', { ascending: false })
    .order('id')
    .range((pagina - 1) * limite, pagina * limite - 1)
  if (error) return erroApi(500, 'não foi possível ler os leads')

  return NextResponse.json({ dados: (data ?? []).map(l => leadDaApi(l as unknown as Linha)), pagina, limite, total: count ?? null })
}

function texto(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null
  const t = v.trim()
  return t && t.length <= max ? t : null
}

export async function POST(req: Request) {
  const auth = await autenticarApi(req)
  if (!auth.ok) return auth.resposta
  const { supabase, unitId, userId } = auth.ctx
  const body = await req.json().catch(() => null) as Record<string, unknown> | null
  if (!body) return erroApi(400, 'corpo JSON inválido')

  const nome = texto(body.nome, 120)
  const telefone = texto(body.telefone, 30)
  if (!nome || !telefone) return erroApi(400, 'nome e telefone são obrigatórios')
  const email = body.email === undefined ? null : texto(body.email, 200)
  if (body.email !== undefined && body.email !== null && !email) return erroApi(400, 'email inválido')

  let funnelId = typeof body.funnel_id === 'string' ? body.funnel_id : null
  let stageId = typeof body.stage_id === 'string' ? body.stage_id : null
  if ((funnelId && !UUID.test(funnelId)) || (stageId && !UUID.test(stageId))) return erroApi(400, 'funnel_id ou stage_id inválido')
  if (stageId) {
    let q = supabase.from('funnel_stages').select('funnel_id').eq('id', stageId).eq('unit_id', unitId)
    if (funnelId) q = q.eq('funnel_id', funnelId)
    const { data } = await q.maybeSingle<{ funnel_id: string }>()
    if (!data) return erroApi(400, 'stage_id não é uma etapa desta unidade (e do funil)')
    funnelId = data.funnel_id
  } else {
    if (!funnelId) {
      const { data } = await supabase.from('funnels').select('id').eq('unit_id', unitId).eq('objeto', 'negocio').eq('ativo', true)
        .order('ordem').limit(1).maybeSingle<{ id: string }>()
      funnelId = data?.id ?? null
    }
    if (funnelId) {
      const { data } = await supabase.from('funnel_stages').select('id').eq('funnel_id', funnelId).eq('unit_id', unitId)
        .order('ordem').limit(1).maybeSingle<{ id: string }>()
      stageId = data?.id ?? null
    }
  }
  if (!funnelId || !stageId) return erroApi(400, 'unidade sem funil ativo; informe funnel_id e stage_id')

  const { data: lead, error } = await supabase.from('leads').insert({
    unit_id: unitId, funnel_id: funnelId, stage_id: stageId, nome, telefone, email,
    sobrenome: texto(body.sobrenome, 120), origem: texto(body.origem, 60) ?? 'API',
    responsavel_id: userId, is_converted: false,
  }).select('id').single()
  if (error || !lead) {
    return error?.code === '23505'
      ? erroApi(409, 'já existe um contato com este telefone na unidade')
      : erroApi(400, 'não foi possível criar o lead')
  }

  try {
    await despacharEvento(createAdminClient(), {
      gatilho: 'lead_criado', lead_id: lead.id, unit_id: unitId, origem: 'usuario',
      dados_extras: { funnel_id: funnelId, stage_id: stageId },
    })
  } catch (e) {
    console.error('[api/mcp] despacharEvento falhou:', e instanceof Error ? e.message : String(e))
  }
  return NextResponse.json({ dados: { id: lead.id, funnel_id: funnelId, stage_id: stageId } }, { status: 201 })
}
