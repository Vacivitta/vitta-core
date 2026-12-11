// ═══════════════════════════════════════════════════════════════════════════════
// B6 — Provedor de IA e chave
// ═══════════════════════════════════════════════════════════════════════════════
// Cliente único para chamar o LLM, com provedor e modelo configuráveis por agente
// e registro de tokens e custo.
// Chave por unidade, em tabela própria com valor criptografado (Opção B).

import type { SupabaseClient } from '@supabase/supabase-js'
import { cifraDaChaveIA } from './chave'

// ── Tipos ─────────────────────────────────────────────────────────────────────

export interface ProvedorIA {
  nome: 'openai' | 'anthropic' | 'google' | 'outro'
  modelo: string
  temperatura?: number
  max_tokens?: number
}

export interface ChamadaLLM {
  system: string
  user: string
  provedor: ProvedorIA
  temperatura?: number
  max_tokens?: number
}

export interface ResultadoLLM {
  texto: string
  tokens_input: number
  tokens_output: number
  custo_estimado: number
  modelo: string
}

export interface CustoExecucao {
  tokens_input: number
  tokens_output: number
  custo_estimado: number
}

// ── Preços por milhão de tokens (USD) ─────────────────────────────────────────
// Atualizar conforme tabelas oficiais dos provedores.

const PRECOS: Record<string, { input: number; output: number }> = {
  // OpenAI
  'gpt-4o':              { input: 2.50, output: 10.00 },
  'gpt-4o-mini':         { input: 0.15, output: 0.60 },
  'gpt-4-turbo':         { input: 10.00, output: 30.00 },
  // Anthropic
  'claude-sonnet-4-20250514': { input: 3.00, output: 15.00 },
  'claude-3-5-haiku-20241022': { input: 0.80, output: 4.00 },
  'claude-3-5-sonnet-20241022': { input: 3.00, output: 15.00 },
  // Google
  'gemini-2.0-flash':    { input: 0.10, output: 0.40 },
  'gemini-1.5-pro':      { input: 1.25, output: 5.00 },
}

// ── Cálculo de custo ──────────────────────────────────────────────────────────

export function calcularCusto(
  modelo: string,
  tokensInput: number,
  tokensOutput: number,
): number {
  const preco = PRECOS[modelo] ?? { input: 1.0, output: 3.0 }
  return (tokensInput * preco.input + tokensOutput * preco.output) / 1_000_000
}

// ── Cliente LLM ───────────────────────────────────────────────────────────────

export class ClienteIA {
  private supabase: SupabaseClient
  private cacheChaves: Map<string, string> = new Map()

  constructor(supabase: SupabaseClient) {
    this.supabase = supabase
  }

  /**
   * Busca a chave de IA da unidade (criptografada no banco).
   * Decifrada no servidor com IA_TOKEN_CHAVE (src/lib/agentes/chave.ts).
   */
  async buscarChave(unitId: string): Promise<string | null> {
    if (this.cacheChaves.has(unitId)) {
      return this.cacheChaves.get(unitId)!
    }

    const { data, error } = await this.supabase
      .from('unidade_configs')
      .select('ia_api_key')
      .eq('unit_id', unitId)
      .single()

    const chave = error ? null : cifraDaChaveIA.decifrar(data?.ia_api_key)
    if (!chave) return null

    this.cacheChaves.set(unitId, chave)
    return chave
  }

  /**
   * Chamada ao LLM com o provedor configurado.
   * Decida o provedor baseado em `provedor.nome` e chame a API correspondente.
   */
  async chamar(chamada: ChamadaLLM, unitId: string): Promise<ResultadoLLM> {
    const chave = await this.buscarChave(unitId)
    if (!chave) {
      throw new Error('Chave de IA não configurada para esta unidade')
    }

    switch (chamada.provedor.nome) {
      case 'openai':
        return this.chamarOpenAI(chamada, chave)
      case 'anthropic':
        return this.chamarAnthropic(chamada, chave)
      case 'google':
        return this.chamarGoogle(chamada, chave)
      default:
        throw new Error(`Provedor não suportado: ${chamada.provedor.nome}`)
    }
  }

  // ── Implementações por provedor ─────────────────────────────────────────────

  private async chamarOpenAI(
    chamada: ChamadaLLM,
    apiKey: string,
  ): Promise<ResultadoLLM> {
    const temperatura = chamada.temperatura ?? chamada.provedor.temperatura ?? 0.7
    const maxTokens = chamada.max_tokens ?? chamada.provedor.max_tokens ?? 1024

    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      signal: AbortSignal.timeout(60_000),
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: chamada.provedor.modelo,
        messages: [
          { role: 'system', content: chamada.system },
          { role: 'user', content: chamada.user },
        ],
        temperature: temperatura,
        max_tokens: maxTokens,
      }),
    })

    if (!response.ok) {
      const err = await response.text()
      throw new Error(`OpenAI erro ${response.status}: ${err.slice(0, 300)}`)
    }

    const data = await response.json() as {
      choices: { message: { content: string } }[]
      usage: { prompt_tokens: number; completion_tokens: number }
      model: string
    }

    const tokensInput = data.usage.prompt_tokens
    const tokensOutput = data.usage.completion_tokens
    const custo = calcularCusto(data.model, tokensInput, tokensOutput)

    return {
      texto: data.choices[0]?.message?.content ?? '',
      tokens_input: tokensInput,
      tokens_output: tokensOutput,
      custo_estimado: custo,
      modelo: data.model,
    }
  }

  private async chamarAnthropic(
    chamada: ChamadaLLM,
    apiKey: string,
  ): Promise<ResultadoLLM> {
    const temperatura = chamada.temperatura ?? chamada.provedor.temperatura ?? 0.7
    const maxTokens = chamada.max_tokens ?? chamada.provedor.max_tokens ?? 1024

    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      signal: AbortSignal.timeout(60_000),
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: chamada.provedor.modelo,
        max_tokens: maxTokens,
        temperature: temperatura,
        system: chamada.system,
        messages: [
          { role: 'user', content: chamada.user },
        ],
      }),
    })

    if (!response.ok) {
      const err = await response.text()
      throw new Error(`Anthropic erro ${response.status}: ${err.slice(0, 300)}`)
    }

    const data = await response.json() as {
      content: { text: string }[]
      usage: { input_tokens: number; output_tokens: number }
      model: string
    }

    const tokensInput = data.usage.input_tokens
    const tokensOutput = data.usage.output_tokens
    const custo = calcularCusto(data.model, tokensInput, tokensOutput)

    return {
      texto: data.content[0]?.text ?? '',
      tokens_input: tokensInput,
      tokens_output: tokensOutput,
      custo_estimado: custo,
      modelo: data.model,
    }
  }

  private async chamarGoogle(
    chamada: ChamadaLLM,
    apiKey: string,
  ): Promise<ResultadoLLM> {
    const temperatura = chamada.temperatura ?? chamada.provedor.temperatura ?? 0.7
    const maxTokens = chamada.max_tokens ?? chamada.provedor.max_tokens ?? 1024

    // A chave vai no cabeçalho, não na URL (que acaba em log)
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(chamada.provedor.modelo)}:generateContent`

    const response = await fetch(url, {
      method: 'POST',
      signal: AbortSignal.timeout(60_000),
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        contents: [{ parts: [{ text: chamada.user }] }],
        system_instruction: { parts: [{ text: chamada.system }] },
        generationConfig: {
          temperature: temperatura,
          maxOutputTokens: maxTokens,
        },
      }),
    })

    if (!response.ok) {
      const err = await response.text()
      throw new Error(`Google erro ${response.status}: ${err.slice(0, 300)}`)
    }

    const data = await response.json() as {
      candidates: { content: { parts: { text: string }[] } }[]
      usageMetadata: { promptTokenCount: number; candidatesTokenCount: number }
    }

    const tokensInput = data.usageMetadata?.promptTokenCount ?? 0
    const tokensOutput = data.usageMetadata?.candidatesTokenCount ?? 0
    const custo = calcularCusto(chamada.provedor.modelo, tokensInput, tokensOutput)

    return {
      texto: data.candidates[0]?.content?.parts?.[0]?.text ?? '',
      tokens_input: tokensInput,
      tokens_output: tokensOutput,
      custo_estimado: custo,
      modelo: chamada.provedor.modelo,
    }
  }

  limparCache() {
    this.cacheChaves.clear()
  }
}
