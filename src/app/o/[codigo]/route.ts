import { paginaDoOrcamento } from '@/lib/orcamento/pagina'

// Link curto do orçamento: https://vittadesk.com.br/o/<codigo> (migração 172).
// Mostra a mesma página do link longo, sem redirecionar.
export const dynamic = 'force-dynamic'

export async function GET(_req: Request, { params }: { params: Promise<{ codigo: string }> }) {
  const { codigo } = await params
  if (!/^[A-Za-z0-9]{8,16}$/.test(codigo)) return new Response('Orçamento não encontrado', { status: 404 })
  return paginaDoOrcamento({ codigo })
}
