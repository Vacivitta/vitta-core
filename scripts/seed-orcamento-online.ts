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
import { createAdminClient } from '@/lib/supabase/admin'

const __dirname = dirname(fileURLToPath(import.meta.url))
const DRY_RUN = process.argv.includes('--dry-run')

async function main() {
  const base = join(__dirname, '..', '..', 'public', 'orcamento-online')

  // ── Ler JSONs do design ────────────────────────────────────────────────────
  const catalogoPath = join(base, 'assets', '..', '..', '..', '..', '..', '.t3', 'userdata', 'attachments', 'orcamento-online-extract', 'orcamento-online', 'data', 'catalogo-vacinas.json')
  const unidadesPath = join(base, 'assets', '..', '..', '..', '..', '..', '.t3', 'userdata', 'attachments', 'orcamento-online-extract', 'orcamento-online', 'data', 'unidades.json')

  // Try public directory first (if manually placed there)
  const catalogoSrc = existsSync(join(base, 'data', 'catalogo-vacinas.json'))
    ? join(base, 'data', 'catalogo-vacinas.json')
    : existsSync(catalogoPath)
      ? catalogoPath
      : null
  const unidadesSrc = existsSync(join(base, 'data', 'unidades.json'))
    ? join(base, 'data', 'unidades.json')
    : existsSync(unidadesPath)
      ? unidadesPath
      : null

  if (!catalogoSrc) {
    console.error('❌ Não encontrei catalogo-vacinas.json. Coloque em public/orcamento-online/data/')
    process.exit(1)
  }
  if (!unidadesSrc) {
    console.error('❌ Não encontrei unidades.json. Coloque em public/orcamento-online/data/')
    process.exit(1)
  }

  const catalogo = JSON.parse(readFileSync(catalogoSrc, 'utf-8'))
  const unidadesData = JSON.parse(readFileSync(unidadesSrc, 'utf-8'))

  const supabase = createAdminClient()

  // ── Upsert produtos ────────────────────────────────────────────────────────
  console.log(`\n📦 Upserting ${catalogo.length} products...`)

  for (const p of catalogo) {
    const payload: Record<string, unknown> = {
      slug:           p.slug ?? p.produto_vittadesk?.toLowerCase().replace(/\s+/g, '-'),
      categoria:      p.categoria ?? 'Vacina',
      cor:            p.cor ?? '#1673e6',
      descricao:      p.descricao ?? null,
      protege_contra: p.protege_contra ?? [],
      aplicacao:      p.aplicacao ?? null,
      tipo:           p.tipo ?? null,
      imagem:         p.imagem ? `/orcamento-online/${p.imagem}` : null,
      imagem_fit:     p.imagem_fit ?? 'contain',
    }

    // Buscar product por nome (snapshot usado nos orçamentos)
    const { data: existing } = await supabase
      .from('products')
      .select('id')
      .eq('nome', p.produto_vittadesk)
      .maybeSingle()

    if (existing) {
      if (DRY_RUN) {
        console.log(`  [dry-run] UPDATE products SET ... WHERE id = ${existing.id} (${p.produto_vittadesk})`)
      } else {
        const { error } = await supabase
          .from('products')
          .update(payload)
          .eq('id', existing.id)
        if (error) console.error(`  ⚠️ ${p.produto_vittadesk}: ${error.message}`)
        else console.log(`  ✅ ${p.produto_vittadesk}`)
      }
    } else {
      if (DRY_RUN) {
        console.log(`  [dry-run] INSERT INTO products (nome, ...) VALUES (${p.produto_vittadesk}, ...)`)
      } else {
        const { error } = await supabase
          .from('products')
          .insert({ nome: p.produto_vittadesk, ...payload })
        if (error) console.error(`  ⚠️ ${p.produto_vittadesk}: ${error.message}`)
        else console.log(`  ✅ ${p.produto_vittadesk} (criado)`)
      }
    }
  }

  // ── Upsert unidades ────────────────────────────────────────────────────────
  console.log(`\n🏢 Upserting ${unidadesData.unidades.length} units...`)

  for (const u of unidadesData.unidades) {
    const payload: Record<string, unknown> = {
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

    const { data: existing } = await supabase
      .from('units')
      .select('id')
      .eq('slug', u.slug)
      .maybeSingle()

    if (existing) {
      if (DRY_RUN) {
        console.log(`  [dry-run] UPDATE units SET ... WHERE slug = ${u.slug}`)
      } else {
        const { error } = await supabase
          .from('units')
          .update(payload)
          .eq('slug', u.slug)
        if (error) console.error(`  ⚠️ ${u.slug}: ${error.message}`)
        else console.log(`  ✅ ${u.slug}`)
      }
    } else {
      if (DRY_RUN) {
        console.log(`  [dry-run] INSERT INTO units (slug, ...) VALUES (${u.slug}, ...)`)
      } else {
        const { error } = await supabase
          .from('units')
          .insert({ slug: u.slug, ...payload })
        if (error) console.error(`  ⚠️ ${u.slug}: ${error.message}`)
        else console.log(`  ✅ ${u.slug} (criado)`)
      }
    }
  }

  // ── Upsert central ─────────────────────────────────────────────────────────
  const { data: existingCentral } = await supabase
    .from('units')
    .select('id')
    .eq('slug', 'central')
    .maybeSingle()

  if (unidadesData.central) {
    const centralPayload: Record<string, unknown> = {
      telefone:       unidadesData.central.telefone,
      telefone_link:  unidadesData.central.telefone_link,
      whatsapp_numero: unidadesData.central.whatsapp_numero,
    }
    if (existingCentral) {
      if (!DRY_RUN) {
        const { error } = await supabase.from('units').update(centralPayload).eq('slug', 'central')
        if (error) console.error(`  ⚠️ central: ${error.message}`)
        else console.log('  ✅ central')
      } else {
        console.log('  [dry-run] UPDATE central')
      }
    } else {
      if (!DRY_RUN) {
        const { error } = await supabase.from('units').insert({ slug: 'central', nome: 'Central Vacivitta', ...centralPayload })
        if (error) console.error(`  ⚠️ central: ${error.message}`)
        else console.log('  ✅ central (criado)')
      } else {
        console.log('  [dry-run] INSERT central')
      }
    }
  }

  console.log(DRY_RUN ? '\n🔎 Dry-run finalizado. Remova --dry-run para aplicar.' : '\n✅ Seed finalizado.')
}

main().catch(err => {
  console.error('Fatal:', err)
  process.exit(1)
})
