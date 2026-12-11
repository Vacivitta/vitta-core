/**
 * POST /api/orcamento-online/imagem — sobe a foto da unidade ou de uma
 * vacina para o bucket público quote-templates e devolve a URL. Multipart:
 * arquivo (webp, png ou jpg, até 2 MB) e tipo ('unidade' | 'vacina').
 * Só gestor/admin. O tipo do arquivo é conferido pelos bytes; o caminho é
 * montado aqui (orcamento-online/<unidade>/...), nunca pelo navegador.
 * A URL só vale depois de salvar a unidade ou a vacina.
 */
import { randomUUID } from 'node:crypto'
import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { gestorDaUnidade } from '@/lib/orcamento-online/gestor'
import { IMAGEM_MAX_BYTES, tipoDaImagem } from '@/lib/orcamento-online/config'

const MIME = { webp: 'image/webp', png: 'image/png', jpg: 'image/jpeg' } as const

export async function POST(req: Request) {
  const g = await gestorDaUnidade()
  if ('erro' in g) return g.erro
  const form = await req.formData().catch(() => null)
  const arquivo = form?.get('arquivo')
  const tipo = form?.get('tipo')
  if (!(arquivo instanceof File)) return NextResponse.json({ error: 'Envie um arquivo' }, { status: 400 })
  if (tipo !== 'unidade' && tipo !== 'vacina') return NextResponse.json({ error: 'tipo inválido' }, { status: 400 })
  if (arquivo.size > IMAGEM_MAX_BYTES) return NextResponse.json({ error: 'A imagem pode ter no máximo 2 MB' }, { status: 400 })

  const bytes = new Uint8Array(await arquivo.arrayBuffer())
  const ext = tipoDaImagem(bytes)
  if (!ext) return NextResponse.json({ error: 'Use uma imagem WEBP, PNG ou JPG' }, { status: 400 })

  const caminho = `orcamento-online/${g.unitId}/${tipo}-${randomUUID()}.${ext}`
  const admin = createAdminClient()
  const { error } = await admin.storage.from('quote-templates').upload(caminho, bytes, {
    contentType: MIME[ext], upsert: false, cacheControl: '31536000',
  })
  if (error) return NextResponse.json({ error: 'Não foi possível subir a imagem' }, { status: 500 })
  const { data } = admin.storage.from('quote-templates').getPublicUrl(caminho)
  return NextResponse.json({ url: data.publicUrl })
}
