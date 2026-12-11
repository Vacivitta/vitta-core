import { criarCifra } from '../cifra.ts'

// O token da Meta (campanhas.access_token_meta) fica cifrado no banco, com a
// chave em META_TOKEN_CHAVE (src/lib/cifra.ts). Um token antigo em texto puro
// ainda é lido e passa a ser cifrado quando o gestor salvar de novo.
const cifra = criarCifra('META_TOKEN_CHAVE')

export const cifraDisponivel = (): boolean => cifra.disponivel()
export const cifrarToken = (token: string): string => cifra.cifrar(token)
export const decifrarToken = (gravado: string | null | undefined): string | null => cifra.decifrar(gravado)
