import { createAdminClient } from '@/lib/supabase/admin'
import { notFound } from 'next/navigation'
import { despacharEvento } from '@/lib/automacoes-v2'
import type { QuoteWithItems } from '@/types/database'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

export const metadata = { title: 'Orçamento — VittaDesk' }

interface Props {
  params: Promise<{ token: string }>
}

async function getUnit(supabase: ReturnType<typeof createAdminClient>, unitId: string) {
  const { data } = await supabase
    .from('units')
    .select('slug,nome,cidade,uf,endereco,complemento,bairro,cep,telefone,telefone_link,whatsapp,whatsapp_numero,usa_central_whatsapp,email,mapa_link,foto,cnpj')
    .eq('id', unitId)
    .single()

  return data
}

function buildUnitData(unit: Record<string, unknown> | null, central: Record<string, string>) {
  if (!unit) return null
  return {
    slug: String(unit.slug ?? ''),
    nome: String(unit.nome ?? ''),
    cidade: String(unit.cidade ?? ''),
    uf: String(unit.uf ?? ''),
    endereco: String(unit.endereco ?? ''),
    complemento: unit.complemento ?? null,
    bairro: unit.bairro ?? null,
    cep: unit.cep ?? null,
    telefone: String(unit.telefone ?? ''),
    telefone_link: String(unit.telefone_link ?? ''),
    whatsapp: unit.whatsapp ? String(unit.whatsapp) : null,
    whatsapp_numero: unit.whatsapp_numero ? String(unit.whatsapp_numero) : null,
    usa_central_whatsapp: unit.usa_central_whatsapp ?? false,
    email: unit.email ? String(unit.email) : null,
    mapa_link: unit.mapa_link ? String(unit.mapa_link) : null,
    foto: unit.foto ? String(unit.foto) : null,
    cnpj: unit.cnpj ? String(unit.cnpj) : null,
  }
}

export default async function PublicQuotePage({ params }: Props) {
  const { token } = await params
  const supabase = createAdminClient()

  const { data } = await supabase
    .from('quotes')
    .select(`
      *,
      quote_items (*),
      template:quote_templates (*),
      lead:leads (nome, sobrenome, telefone)
    `)
    .eq('token_publico', token)
    .single()

  if (!data) notFound()

  // ── Privacidade: só marca como visualizado se NÃO está logado no VittaDesk ──
  const isLoggedIn = (await supabase.auth.getSession()).data.session !== null
  if (!isLoggedIn && !data.visualizado_em && ['rascunho', 'enviado'].includes(data.status)) {
    await supabase
      .from('quotes')
      .update({
        visualizado_em: new Date().toISOString(),
        status: data.status === 'enviado' ? 'visualizado' : data.status,
      })
      .eq('token_publico', token)

    if (data.status === 'enviado' && data.lead_id) {
      try {
        await despacharEvento(supabase, {
          gatilho: 'orcamento_visualizado',
          lead_id: data.lead_id,
          unit_id: data.unit_id,
          dados_extras: { quote_id: data.id, quote_numero: data.numero ?? null },
        })
      } catch (e) {
        console.error('[orcamento/page] despacharEvento falhou:', e instanceof Error ? e.message : String(e))
      }
    }
  }

  const quote: QuoteWithItems = {
    ...data,
    items: data.quote_items ?? [],
    template: data.template ?? null,
    lead: data.lead ?? null,
  }

  // ── Montar dados para a página ──────────────────────────────────────────────
  const unitRaw = await getUnit(supabase, data.unit_id)

  // Buscar produtos do catálogo que correspondem aos itens do orçamento
  const productNames = quote.items.map(i => i.nome_snapshot).filter(Boolean)
  const { data: products } = await supabase
    .from('products')
    .select('nome,slug,categoria,cor,descricao,protege_contra,aplicacao,tipo,imagem,imagem_fit')
    .in('nome', productNames)

  // Montar catálogo: mapear nome_snapshot → campos de exibição
  const productMap = new Map((products ?? []).map(p => [p.nome, p]))
  const catalogo = quote.items
    .map(item => {
      const p = productMap.get(item.nome_snapshot)
      if (!p) return null
      return {
        produto_vittadesk: String(p.nome),
        slug: String(p.slug ?? ''),
        nome: String(p.slug ?? p.nome),
        marca: '',
        categoria: String(p.categoria ?? 'Vacina'),
        cor: String(p.cor ?? '#1673e6'),
        descricao: p.descricao ? String(p.descricao) : '',
        protege_contra: Array.isArray(p.protege_contra) ? p.protege_contra : [],
        aplicacao: p.aplicacao ? String(p.aplicacao) : '—',
        tipo: p.tipo ? String(p.tipo) : '—',
        imagem: p.imagem ? String(p.imagem) : null,
        imagem_fit: p.imagem_fit ?? 'contain',
      }
    })
    .filter(Boolean)

  // Unidade central (fixa)
  const { data: centralData } = await supabase
    .from('units')
    .select('telefone,telefone_link,whatsapp_numero')
    .eq('slug', 'central')
    .single()

  const central = {
    telefone: String(centralData?.telefone ?? '0800 123 3333'),
    telefone_link: String(centralData?.telefone_link ?? 'tel:08001233333'),
    whatsapp_numero: String(centralData?.whatsapp_numero ?? '551108001233333'),
  }

  const unitData = buildUnitData(unitRaw, central)

  const dados = {
    orcamento: {
      numero: String(quote.numero ?? '0001'),
      status: quote.status,
      emitido_em: quote.criado_em ? new Date(quote.criado_em).toISOString().slice(0, 10) : '',
      valido_ate: quote.validade_ate ?? '',
      unidade_slug: unitData?.slug ?? '',
      paciente_nome: quote.lead?.nome?.split(' ')[0] ?? quote.paciente_nome?.split(' ')[0] ?? '',
      responsavel_nome: quote.lead?.nome ?? '',
      itens: quote.items.map(it => ({
        produto: it.nome_snapshot,
        quantidade: it.quantidade,
        valor_unitario: Number(it.valor_snapshot),
      })),
      condicoes_pagamento: [
        { titulo: 'À vista', detalhe: 'PIX · Dinheiro · Débito · Crédito à vista', desconto: 0.10 },
        { titulo: 'Parcelado', detalhe: 'Cartão de crédito em 6x a 10x', desconto: 0.05, parcelas_max: 10 },
      ],
    },
    catalogo,
    unidades: {
      central,
      unidades: unitData ? [unitData] : [],
    },
  }

  // ── Montar HTML com dados embutidos ────────────────────────────────────────
  const htmlPath = join(process.cwd(), 'public', 'orcamento-online', 'index.html')
  let html = await readFile(htmlPath, 'utf8')

  const json = JSON.stringify(dados)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')

  const baseUrl = '/orcamento-online/'
  const unitName = unitData?.nome ?? 'Vacivitta'
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? 'https://vittadesk.app.vacivitta.com.br'

  html = html
    .replace('<head>', `<head>\n    <base href="${baseUrl}">`)
    .replace(
      '<script>window.VACIVITTA_DADOS={};</script>',
      `<script>window.VACIVITTA_DADOS=${json};</script>`
    )
    .replace(
      /<meta property="og:title"[^>]*>/,
      `<meta property="og:title" content="Seu plano vacinal · ${unitName.replace(/"/g, '&quot;')}">`
    )
    .replace(
      /<meta property="og:image"[^>]*>/,
      `<meta property="og:image" content="${siteUrl}${baseUrl}assets/capa/og-whatsapp.jpg">`
    )

  return new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store',
    },
  })
}
