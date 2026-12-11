// ═══════════════════════════════════════════════════════════════════════════════
// B3 — Consulta ao conhecimento do agente
// ═══════════════════════════════════════════════════════════════════════════════
// Busca por texto em ia_agente_conhecimento do agente efetivo
// (to_tsvector('portuguese') + websearch_to_tsquery), com top-k configurável.
// Para dados vivos da unidade, oferece ferramentas de consulta somente leitura.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { IaAgenteConhecimento } from '@/types/database'

// ── Tipos ─────────────────────────────────────────────────────────────────────

export interface ResultadoBusca {
  itens: IaAgenteConhecimento[]
  query: string
  total: number
}

export interface FerramentaConsulta {
  nome: string
  descricao: string
  executar: (params: Record<string, unknown>) => Promise<ResultadoFerramenta>
}

export interface ResultadoFerramenta {
  dados: Record<string, unknown>
  formato: 'texto' | 'lista' | 'tabela'
}

// ── Busca textual ─────────────────────────────────────────────────────────────

export async function buscarConhecimentoRelevante(
  supabase: SupabaseClient,
  agenteId: string,
  query: string,
  topK = 5,
): Promise<IaAgenteConhecimento[]> {
  if (!query.trim()) {
    // Sem query: retorna os itens ativos mais recentes
    const { data } = await supabase
      .from('ia_agente_conhecimento')
      .select('*')
      .eq('agente_id', agenteId)
      .eq('ativo', true)
      .order('atualizado_em', { ascending: false })
      .limit(topK)

    return (data ?? []) as IaAgenteConhecimento[]
  }

  // Busca textual em português
  const { data, error } = await supabase.rpc('buscar_conhecimento_agente', {
    p_agente_id: agenteId,
    p_query: query,
    p_limit: topK,
  })

  if (error || !data) {
    // Fallback: busca client-side se a função RPC não existir
    return buscarConhecimentoFallback(supabase, agenteId, query, topK)
  }

  return data as IaAgenteConhecimento[]
}

async function buscarConhecimentoFallback(
  supabase: SupabaseClient,
  agenteId: string,
  query: string,
  topK: number,
): Promise<IaAgenteConhecimento[]> {
  const { data } = await supabase
    .from('ia_agente_conhecimento')
    .select('*')
    .eq('agente_id', agenteId)
    .eq('ativo', true)
    .ilike('titulo', `%${query}%`)
    .limit(topK)

  return (data ?? []) as IaAgenteConhecimento[]
}

// ── Ferramentas de consulta (dados vivos da unidade) ─────────────────────────

export function ferramentasConsulta(
  supabase: SupabaseClient,
  unitId: string,
): FerramentaConsulta[] {
  return [
    {
      nome: 'produtos',
      descricao: 'Lista de produtos/procedimentos com preços atuais da unidade',
      executar: async () => {
        const { data } = await supabase
          .from('products')
          .select('nome, tipo, product_prices(preco)')
          .eq('unit_id', unitId)
          .eq('ativo', true)

        return {
          dados: { produtos: data ?? [] },
          formato: 'lista',
        }
      },
    },
    {
      nome: 'etapas_funil',
      descricao: 'Etapas dos funis da unidade',
      executar: async () => {
        const { data } = await supabase
          .from('funnel_stages')
          .select('id, nome, cor, ordem, funnels(nome)')
          .eq('unit_id', unitId)
          .order('ordem')

        return {
          dados: { etapas: data ?? [] },
          formato: 'lista',
        }
      },
    },
    {
      nome: 'horario_atendimento',
      descricao: 'Horário de atendimento da unidade',
      executar: async () => {
        const { data } = await supabase
          .from('horarios_atendimento')
          .select('*')
          .eq('unit_id', unitId)

        return {
          dados: { horarios: data ?? [] },
          formato: 'lista',
        }
      },
    },
    {
      nome: 'tags',
      descricao: 'Tags disponíveis na unidade',
      executar: async () => {
        const { data } = await supabase
          .from('wa_tags')
          .select('name, tipo, color')
          .eq('unit_id', unitId)
          .order('name')

        return {
          dados: { tags: data ?? [] },
          formato: 'lista',
        }
      },
    },
  ]
}

// ── Anonimização ──────────────────────────────────────────────────────────────
// Substitui dados sensíveis por marcadores antes de enviar ao LLM.
// O mapa de marcadores fica só no servidor.

interface MapaAnonimizacao {
  padroes: { regex: RegExp; marcador: string }[]
}

const MAPA_ANONIMIZACAO: MapaAnonimizacao = {
  padroes: [
    { regex: /\b[\w.-]+@[\w.-]+\.\w{2,}\b/gi, marcador: '[EMAIL]' },
    { regex: /\+?\d{1,3}[\s.-]?\(?\d{2,3}\)?[\s.-]?\d{4,5}[\s.-]?\d{4}/g, marcador: '[TELEFONE]' },
    // Formato nacional, sem o código do país: (11) 98765-4321, 11 3456-7890
    { regex: /\(?\b\d{2}\)?[\s.-]?9?\d{4}[\s.-]?\d{4}\b/g, marcador: '[TELEFONE]' },
    { regex: /\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, marcador: '[CPF]' },
    { regex: /\b\d{11}\b/g, marcador: '[CPF]' },
    { regex: /\b\d{9,10}\b/g, marcador: '[TELEFONE]' },
    // Datas de nascimento: dd/mm/aaaa ou dd-mm-aaaa (idade preservada se calculada)
    { regex: /\b(0[1-9]|[12]\d|3[01])[\/\-](0[1-9]|1[0-2])[\/\-](\d{4})\b/g, marcador: '[DATA_NASCIMENTO]' },
    // Endereços (padrão simples: rua + número)
    { regex: /\b(Rua|Av\.?|Avenida|R\.|Alameda|Travessa)\s+[^,]+,\s*\d+[^,]*/gi, marcador: '[ENDERECO]' },
    // CEP
    { regex: /\b\d{5}-?\d{3}\b/g, marcador: '[CEP]' },
  ],
}

/**
 * Anonimiza um texto substituindo dados sensíveis por marcadores.
 * Use antes de enviar ao LLM.
 */
export function anonimizarTexto(texto: string): string {
  let resultado = texto
  for (const { regex, marcador } of MAPA_ANONIMIZACAO.padroes) {
    resultado = resultado.replace(regex, marcador)
  }
  return resultado
}

/**
 * Verifica se um texto contém dados de saúde sensíveis que dependem de parecer jurídico.
 * Por enquanto, apenas detecta padrões — a remoção depende de aprovação jurídica.
 */
export function detectarDadosSaude(texto: string): string[] {
  const padroesSaude = [
    /\b(diagn[oó]stico|diab[ée]tes|hipertens[ãa]o|gravidez|gesta[çc][ãa]o|alergia|al[ée]rgico|c[âa]ncer|HIV|hepatite)\b/gi,
    /\b(rem[ée]dio|medicamento|tratamento|cirurgia|interna[çc][ãa]o)\b/gi,
  ]

  const encontrados: string[] = []
  for (const regex of padroesSaude) {
    const matches = texto.match(regex)
    if (matches) {
      encontrados.push(...matches)
    }
  }
  return [...new Set(encontrados)]
}
