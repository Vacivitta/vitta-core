import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'

const PUBLIC_PATHS = [
  '/login',
  '/termos',
  '/privacidade',
  '/auth/callback',
  '/auth/reset-password',
  '/orcamento/ver',
  '/orcamento-online/',           // página do orçamento do paciente: modelo HTML, script e imagens, sem dados
  '/api/orcamento/check-expiring', // cron (pg_cron) — a rota valida o CRON_SECRET
  '/api/orcamento/visualizado',  // a página do paciente avisa que abriu — a rota valida o token do orçamento
  '/api/cron',                   // cron (pg_cron) — cada rota valida o CRON_SECRET
  '/api/automacoes-v2/executar', // disparo de fluxo por outro sistema — a rota valida o CRON_SECRET
  '/api/automacoes-v2/webhook',  // entrada de fluxo com gatilho webhook — a rota valida o webhook_token
  '/api/whatsapp',
  '/api/mcp/',                   // API de leitura por token de usuário — cada rota valida o token (src/lib/api/autenticar.ts)
  '/api/webhooks/entrada',       // entrada de leads de campanha — a rota valida WEBHOOK_ENTRADA_SECRET
]

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl


  // Health check do Coolify: só este caminho exato, sem sessão
  if (pathname === '/api/saude') return NextResponse.next({ request })

  const isPublic = PUBLIC_PATHS.some(p => pathname.startsWith(p))
  if (isPublic) return NextResponse.next({ request })

  let response = NextResponse.next({ request })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value))
          response = NextResponse.next({ request })
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options)
          )
        },
      },
    }
  )

  const { data: { user } } = await supabase.auth.getUser()

  if (!user) {
    const loginUrl = request.nextUrl.clone()
    loginUrl.pathname = '/login'
    return NextResponse.redirect(loginUrl)
  }

  return response
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
}
