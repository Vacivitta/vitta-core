// ---------------------------------------------------------------------------
// O navegador avisa o motor V2 de um evento do lead.
//
// O motor não roda no navegador (a sessão não acessa as tabelas de trava e
// de rastro): o aviso vai para POST /api/automacoes-v2/eventos, que confere o
// lead e roda os fluxos no servidor. Nunca lança: o que o usuário fez já foi
// gravado, e a automação é consequência.
// ---------------------------------------------------------------------------

/** Os eventos que o navegador pode avisar. */
export const EVENTOS_DO_NAVEGADOR = [
  'lead_criado', 'lead_ganho', 'lead_perdido', 'lead_reaberto',
  'lead_arquivado', 'lead_desarquivado', 'etapa_movida',
  'tarefa_criada', 'tarefa_concluida', 'tarefa_reaberta',
] as const

export type EventoDoNavegador = (typeof EVENTOS_DO_NAVEGADOR)[number]

export interface AvisoDeEvento {
  gatilho: EventoDoNavegador
  lead_id: string
  dados_extras?: Record<string, unknown>
}

export async function avisarEvento(aviso: AvisoDeEvento): Promise<void> {
  try {
    const resposta = await fetch('/api/automacoes-v2/eventos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(aviso),
      // O aviso termina mesmo que o usuário mude de página
      keepalive: true,
    })
    if (!resposta.ok && resposta.status !== 409) {
      console.error(`[automacao-v2] aviso ${aviso.gatilho} recusado: ${resposta.status}`)
    }
  } catch (e) {
    console.error(`[automacao-v2] aviso ${aviso.gatilho} falhou:`, e instanceof Error ? e.message : String(e))
  }
}
