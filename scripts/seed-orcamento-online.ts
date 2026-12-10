/**
 * Seed — Catálogo de vacinas e unidades estendidas
 *
 * Popula as novas colunas adicionadas pela migration 162:
 *   - products: slug, categoria, cor, descricao, protege_contra, aplicacao, tipo, imagem, imagem_fit
 *   - units: complemento, bairro, cep, email, foto, cnpj, usa_central_whatsapp, telefone_link, whatsapp_numero
 *
 * Uso:
 *   npx tsx scripts/seed-orcamento-online.ts [--dry-run]
 */

import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient } from '@supabase/supabase-js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const DRY_RUN = process.argv.includes('--dry-run')

async function main() {
  const base = join(__dirname, '..')

  const catalogoSrc = join(base, 'public', 'orcamento-online', 'data', 'catalogo-vacinas.json')
  const unidadesSrc = join(base, 'public', 'orcamento-online', 'data', 'unidades.json')

  if (!existsSync(catalogoSrc)) {
    console.error('❌ Não encontrei public/orcamento-online/data/catalogo-vacinas.json')
    process.exit(1)
  }
  if (!existsSync(unidadesSrc)) {
    console.error('❌ Não encontrei public/orcamento-online/data/unidades.json')
    process.exit(1)
  }

  const catalogo = JSON.parse(readFileSync(catalogoSrc, 'utf-8'))
  const unidadesData = JSON.parse(readFileSync(unidadesSrc, 'utf-8'))

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) {
    console.error('❌ Configure NEXT_PUBLIC_SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY')
    process.exit(1)
  }
  const supabase = createClient(url, key)

  // ── Upsert produtos ────────────────────────────────────────────────────────
  // products é por unidade: atualizamos todas as linhas com o nome do catálogo
  console.log(`\n📦 Upserting ${catalogo.length} products (por nome, todas as unidades)...`)

  let encontrados = 0
  const naoEncontrados: string[] = []

  for (const p of catalogo) {
    const payload: Record<string, unknown> = {
      slug:           p.slug ?? p.produto_vittadesk?.toLowerCase().replace(/\s+/g, '-'),
      categoria:      p.categoria ?? 'Vacina',
      cor:            p.cor ?? '#1673e6',
      descricao:      p.descricao ?? null,
      protege_contra: p.protege_contra ?? [],
      aplicacao:      p.aplicacao ?? null,
      tipo_vacina:    p.tipo ?? null,
      imagem:         p.imagem ? `/orcamento-online/${p.imagem}` : null,
      imagem_fit:     p.imagem_fit ?? 'contain',
    }

    const { data: existing } = await supabase
      .from('products')
      .select('id')
      .eq('nome', p.produto_vittadesk)
      .limit(1)

    if (existing && existing.length > 0) {
      encontrados++
      if (DRY_RUN) {
        console.log(`  [dry-run] UPDATE products SET ... WHERE nome = '${p.produto_vittadesk}'`)
      } else {
        const { error } = await supabase
          .from('products')
          .update(payload)
          .eq('nome', p.produto_vittadesk)
        if (error) console.error(`  ⚠️ ${p.produto_vittadesk}: ${error.message}`)
        else console.log(`  ✅ ${p.produto_vittadesk}`)
      }
    } else {
      naoEncontrados.push(p.produto_vittadesk)
    }
  }

  if (naoEncontrados.length) {
    console.log(`\n  ℹ️ ${naoEncontrados.length} produto(s) do catálogo não existem em nenhuma unidade (cadastre-os pelo app antes de rodar de novo):`)
    for (const n of naoEncontrados) console.log(`     - ${n}`)
  }
  console.log(`  Total encontrados: ${encontrados}/${catalogo.length}`)

  // ── Upsert unidades ────────────────────────────────────────────────────────
  // Casa por slug (se já preenchido) ou por nome; não cria unidades novas
  // (units exige tenant_id e isso é cadastro do app, não do seed).
  console.log(`\n🏢 Upserting ${unidadesData.unidades.length} units...`)

  let unitsAtualizadas = 0
  const unitsNaoEncontradas: string[] = []

  for (const u of unidadesData.unidades) {
    const payload: Record<string, unknown> = {
      slug:               u.slug,
      endereco:           u.endereco ?? null,
      whatsapp:           u.whatsapp ?? null,
      mapa_link:          u.mapa_link ?? null,
      complemento:        u.complemento ?? null,
      bairro:             u.bairro ?? null,
      cep:                u.cep ?? null,
      email:              u.email ?? null,
      foto:               u.foto ? `/orcamento-online/${u.foto}` : null,
      cnpj:               u.cnpj ?? null,
      usa_central_whatsapp: u.usa_central_whatsapp ?? false,
      telefone_link:      u.telefone_link ?? null,
      whatsapp_numero:    u.whatsapp_numero ?? null,
    }

    let existingId: string | null = null
    const { data: bySlug } = await supabase.from('units').select('id').eq('slug', u.slug).limit(1)
    if (bySlug && bySlug.length) existingId = bySlug[0].id
    if (!existingId) {
      const { data: byName } = await supabase.from('units').select('id').eq('nome', u.nome).limit(1)
      if (byName && byName.length) existingId = byName[0].id
    }

    if (!existingId) {
      unitsNaoEncontradas.push(u.nome)
      continue
    }

    unitsAtualizadas++
    if (DRY_RUN) {
      console.log(`  [dry-run] UPDATE units SET ... WHERE id = ${existingId} (${u.nome})`)
    } else {
      const { error } = await supabase.from('units').update(payload).eq('id', existingId)
      if (error) console.error(`  ⚠️ ${u.nome}: ${error.message}`)
      else console.log(`  ✅ ${u.nome}`)
    }
  }

  if (unitsNaoEncontradas.length) {
    console.log(`\n  ℹ️ ${unitsNaoEncontradas.length} unidade(s) do design não existem no banco (cadastre pelo app antes de rodar de novo):`)
    for (const n of unitsNaoEncontradas) console.log(`     - ${n}`)
  }
  console.log(`  Total atualizadas: ${unitsAtualizadas}/${unidadesData.unidades.length}`)

  console.log(DRY_RUN ? '\n🔎 Dry-run finalizado. Remova --dry-run para aplicar.' : '\n✅ Seed finalizado.')
}

main().catch(err => {
  console.error('Fatal:', err)
  process.exit(1)
})
