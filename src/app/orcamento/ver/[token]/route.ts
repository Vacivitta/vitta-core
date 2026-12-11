import { paginaDoOrcamento } from '@/lib/orcamento/pagina'

// Link longo do orçamento (o que já foi enviado continua valendo). O link
// novo é o curto, /o/<codigo> (migração 172).
export const dynamic = 'force-dynamic'

export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  if (!/^[0-9a-f-]{36}$/i.test(token)) return new Response('Orçamento não encontrado', { status: 404 })
  return paginaDoOrcamento({ token })
}
