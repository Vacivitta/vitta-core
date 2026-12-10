/**
 * Barrel exports do módulo Campanhas V2.0-C.
 */
export { processarUTM } from './utm'
export type { UTMResult } from './utm'

export { atribuirCampanha } from './atribuicao'

export { enviarEventoMeta, processarFilaMeta } from '../meta/conversoes'
export type { EventoMeta, ProcessamentoResultado } from '../meta/conversoes'
