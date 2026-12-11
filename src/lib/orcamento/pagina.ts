import { createAdminClient } from '@/lib/supabase/admin'
import { createClient } from '@/lib/supabase/server'
import { despacharEvento } from '@/lib/automacoes-v2'
import type { QuoteWithItems } from '@/types/database'
import { PACOTE_DEFAULTS } from '@/types/database'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

async function getUnit(supabase: ReturnType<typeof createAdminClient>, unitId: string) {
  const { data } = await supabase
    .from('units')
    .select('slug,nome,cidade,estado,endereco,complemento,bairro,cep,telefone,telefone_link,whatsapp,whatsapp_numero,usa_central_whatsapp,email,mapa_link,foto,cnpj')
    .eq('id', unitId)
    .single()

  return data
}

function buildUnitData(unit: Record<string, unknown> | null) {
  if (!unit) return null
  return {
    slug: String(unit.slug ?? ''),
    nome: String(unit.nome ?? ''),
    cidade: String(unit.cidade ?? ''),
    uf: String(unit.estado ?? ''),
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

/**
 * A página pública do orçamento (HTML com os dados embutidos), achada pelo
 * token longo (/orcamento/ver/<token>) ou pelo código curto (/o/<codigo>).
 */
export async function paginaDoOrcamento(busca: { token: string } | { codigo: string }): Promise<Response> {
  const supabase = createAdminClient()

  const { data } = await supabase
    .from('quotes')
    .select(`
      *,
      quote_items (*),
      template:quote_templates (*),
      lead:leads (nome, sobrenome, telefone),
      responsavel:profiles!responsavel_id (full_name)
    `)
    .eq('token' in busca ? 'token_publico' : 'codigo', 'token' in busca ? busca.token : busca.codigo)
    .maybeSingle()

  if (!data) return new Response('Orçamento não encontrado', { status: 404 })

  // ── Privacidade: só marca como visualizado se NÃO está logado no VittaDesk ──
  // O admin client não carrega cookies; a sessão só existe no server client.
  const sessionClient = await createClient()
  const { data: { user } } = await sessionClient.auth.getUser()
  const isLoggedIn = user !== null
  if (!isLoggedIn && !data.visualizado_em && ['rascunho', 'enviado'].includes(data.status)) {
    await supabase
      .from('quotes')
      .update({
        visualizado_em: new Date().toISOString(),
        status: data.status === 'enviado' ? 'visualizado' : data.status,
      })
      .eq('id', data.id)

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

  // Buscar produtos do catálogo que correspondem aos itens do orçamento.
  // Prefere a unidade do orçamento; se ela não tiver nada semeado, usa outra.
  const productNames = quote.items.map(i => i.nome_snapshot).filter(Boolean)
  // nome_exibicao e marca: migração 171 (aplicar antes de publicar este código)
  const productCols = 'nome,nome_exibicao,marca,slug,categoria,cor,descricao,protege_contra,aplicacao,tipo_vacina,imagem,imagem_fit'
  const { data: unitProducts } = await supabase
    .from('products')
    .select(productCols)
    .eq('unit_id', data.unit_id)
    .in('nome', productNames)
  const products = unitProducts && unitProducts.length > 0
    ? unitProducts
    : (await supabase.from('products').select(productCols).in('nome', productNames)).data ?? []

  const productMap = new Map(products.map(p => [p.nome, p]))
  const catalogo = quote.items
    .map(item => {
      const p = productMap.get(item.nome_snapshot)
      if (!p) return null
      return {
        produto_vittadesk: String(p.nome),
        slug: String(p.slug ?? ''),
        nome: String(p.nome_exibicao || p.nome),
        marca: p.marca ? String(p.marca) : '',
        categoria: String(p.categoria ?? 'Vacina'),
        cor: String(p.cor ?? '#1673e6'),
        descricao: p.descricao ? String(p.descricao) : '',
        protege_contra: Array.isArray(p.protege_contra) ? p.protege_contra : [],
        aplicacao: p.aplicacao ? String(p.aplicacao) : '—',
        tipo: p.tipo_vacina ? String(p.tipo_vacina) : '—',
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

  const unitData = buildUnitData(unitRaw)

  // Condições de pagamento: as que o atendente configurou no orçamento;
  // sem pacote ativo, usa o padrão do sistema.
  const opcoes: Array<{ label: string; metodos: string[]; desconto: number }> =
    data.pacote_ativo && Array.isArray(data.pacote_opcoes) && data.pacote_opcoes.length > 0
      ? data.pacote_opcoes
      : PACOTE_DEFAULTS

  const condicoes_pagamento = opcoes.map(o => {
    const parcelas = [...o.metodos.join(' ').matchAll(/(\d+)\s*x/gi)]
    const parcelasMax = parcelas.length
      ? Math.max(...parcelas.map(m => parseInt(m[1], 10)))
      : undefined
    return {
      titulo: o.label,
      detalhe: o.metodos.join(' · '),
      desconto: (o.desconto ?? 0) / 100,
      ...(parcelasMax ? { parcelas_max: parcelasMax } : {}),
    }
  })

  const dados = {
    orcamento: {
      numero: String(quote.numero ?? '0001'),
      status: quote.status,
      emitido_em: quote.criado_em ? new Date(quote.criado_em).toISOString().slice(0, 10) : '',
      valido_ate: quote.validade_ate ?? '',
      unidade_slug: unitData?.slug ?? '',
      paciente_nome: quote.lead?.nome?.split(' ')[0] ?? quote.paciente_nome?.split(' ')[0] ?? '',
      responsavel_nome: (data.responsavel as { full_name?: string } | null)?.full_name ?? '',
      template: quote.template ? {
        nome: String(quote.template.nome ?? ''),
        logo_url: quote.template.logo_url ? String(quote.template.logo_url) : null,
        cor_primaria: String(quote.template.cor_primaria ?? '#123f7a'),
        cor_secundaria: String(quote.template.cor_secundaria ?? '#1a8fb8'),
        nome_clinica: quote.template.nome_clinica ? String(quote.template.nome_clinica) : null,
        endereco: quote.template.endereco ? String(quote.template.endereco) : null,
        cidade_estado: quote.template.cidade_estado ? String(quote.template.cidade_estado) : null,
        telefone_clinica: quote.template.telefone_clinica ? String(quote.template.telefone_clinica) : null,
        cnpj: quote.template.cnpj ? String(quote.template.cnpj) : null,
        texto_cabecalho: quote.template.texto_cabecalho ? String(quote.template.texto_cabecalho) : null,
        texto_rodape: quote.template.texto_rodape ? String(quote.template.texto_rodape) : null,
        validade_dias: quote.template.validade_dias ?? null,
        paginas_imagens: quote.template.paginas_imagens ?? [],
        cor_texto_conteudo: String(quote.template.cor_texto_conteudo ?? '#ffffff'),
      } : null,
      itens: quote.items.map(it => ({
        produto: it.nome_snapshot,
        quantidade: it.quantidade,
        // valor_final já embute o desconto do item; a página recalcula qtd × unitário
        valor_unitario: Math.round((Number(it.valor_final) / it.quantidade) * 100) / 100,
      })),
      condicoes_pagamento,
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
