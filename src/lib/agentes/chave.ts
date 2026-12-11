import { criarCifra } from '../cifra.ts'

// A chave de IA da unidade (unidade_configs.ia_api_key) fica cifrada no
// banco, com a chave em IA_TOKEN_CHAVE (src/lib/cifra.ts). Só o servidor lê
// e grava a tabela (migração 167).
export const cifraDaChaveIA = criarCifra('IA_TOKEN_CHAVE')
