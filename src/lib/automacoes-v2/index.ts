// automacoes-v2 — o motor de automação por fluxos (gatilho → condições → ações)
export * from './tipos'
export { avaliarCondicoes } from './condicoes'
export { executarAcao, type AcaoResultado, type ContextoAcao } from './acoes'
export { adquirirLock, liberarLock, limparLocksExpirados, LOCK_TTL_MS } from './lock'
export { executarFluxo, PROFUNDIDADE_MAXIMA, type OpcoesExecucao } from './engine'
export { montarContexto } from './contexto'
export { despacharEvento, type EventoAutomacao, type ResultadoDespacho } from './despacho'
