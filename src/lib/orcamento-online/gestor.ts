import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { buscarPerfil } from '@/lib/supabase/perfil'
import { isPerfilGestor } from '@/lib/auth/access'

/** O gestor logado e a unidade ativa dele; senão, a resposta de erro. */
export async function gestorDaUnidade(): Promise<{ userId: string; unitId: string } | { erro: NextResponse }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { erro: NextResponse.json({ error: 'não autenticado' }, { status: 401 }) }
  const { data: perfil } = await buscarPerfil(supabase, user.id, 'unit_id, perfil')
  if (!perfil?.unit_id || !isPerfilGestor(perfil.perfil)) {
    return { erro: NextResponse.json({ error: 'sem permissão' }, { status: 403 }) }
  }
  return { userId: user.id, unitId: perfil.unit_id as string }
}
