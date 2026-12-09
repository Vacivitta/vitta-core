// ═══════════════════════════════════════════════════════════════════════════════
// B2 — Montagem do contexto do agente
// ═══════════════════════════════════════════════════════════════════════════════
// Função pura que monta o que o agente recebe em cada execução:
// 1. Configuração efetiva (modelo adotado + sobreposições, ou agente próprio)
// 2. Variáveis da unidade resolvidas
// 3. Regras ativas e ações permitidas com nível
// 4. Conhecimento relevante (B3)
// 5. Últimas N mensagens e estado do lead

import type { SupabaseClient } from '@supabase/supabase-js'
import type {
  IaAgente,
  IaAgenteConhecimento,
  IaAgenteAcao,
  IaModelo,
  IaModeloVersao,
  IaSugestao,
  Unit,
  Lead,
} from '@/types/database'
import { buscarConhecimentoRelevante } from './conhecimento'

// ── Tipos ─────────────────────────────────────────────────────────────────────

export interface ContextoAgente {
  /** Configuração efetiva (sobreposições aplicadas) */
  agente: IaAgente
  /** Modelo de origem, se adotado de outro agente */
  modelo?: IaModelo
  /** Versão do modelo adotado */
  modeloVersao?: IaModeloVersao
  /** Variáveis da unidade resolvidas */
  variaveisUnidade: VariaveisUnidade
  /** Regras ativas extraídas do funcionamento */
  regras: RegraAtiva[]
  /** Ações permitidas com nível */
  acoes: IaAgenteAcao[]
  /** Conhecimento relevante para a conversa */
  conhecimento: IaAgenteConhecimento[]
  /** Estado atual do lead */
  lead?: Lead
  /** Unidade */
  unidade: Unit
  /** Últimas mensagens da conversa */
  mensagens: MensagemConversa[]
  /** Ações sugeridas pendentes para este lead */
  sugestoesPendentes: IaSugestao[]
}

export interface VariaveisUnidade {
  nome: string
  tipo: string
  fuso?: string
  horario_atendimento?: Record<string, unknown>
  telefone?: string
  endereco?: string | null
}

export interface RegraAtiva {
  id: string
  tipo: string
  descricao: string
  gravidade: 'alta' | 'media' | 'baixa'
  ativo: boolean
  parametros: Record<string, unknown>
}

export interface MensagemConversa {
  id: string
  tipo: 'entrada' | 'saida'
  corpo: string
  criado_em: string
  autor?: string | null
}

// ── Montagem do contexto ──────────────────────────────────────────────────────

export async function montarContexto(
  supabase: SupabaseClient,
  agenteId: string,
  leadId: string,
  conversationId?: string,
  limiteMensagens = 20,
): Promise<ContextoAgente | null> {
  // 1. Carregar o agente com modelo e versão
  const { data: agente, error: agenteErr } = await supabase
    .from('ia_agentes')
    .select(`
      *,
      ia_modelos (
        id, nome, tipo, identidade, instrucoes, funcionamento,
        sobreposicoes_permitidas, compartilhamento, unit_id_origem, criado_por, criado_em, ativo
      ),
      ia_modelo_versoes (
        id, modelo_id, versao, identidade, instrucoes, funcionamento,
        regras, conhecimento, acoes, sobreposicoes_permitidas, obrigatoria,
        criado_por, criado_em, changelog
      )
    `)
    .eq('id', agenteId)
    .single()

  if (agenteErr || !agente) return null

  // Cast manual pois o supabase retorna tipos diferentes
  const agenteTyped = agente as IaAgente & {
    ia_modelos: IaModelo | null
    ia_modelo_versoes: IaModeloVersao | null
  }

  // 2. Aplicar sobreposições locais sobre o modelo
  const modelo = agenteTyped.ia_modelos ?? undefined
  const modeloVersao = agenteTyped.ia_modelo_versoes ?? undefined

  // 3. Carregar a unidade
  const { data: unidade } = await supabase
    .from('units')
    .select('*')
    .eq('id', agenteTyped.unit_id)
    .single()

  if (!unidade) return null

  // 4. Resolver variáveis da unidade
  const variaveisUnidade = resolverVariaveisUnidade(unidade)

  // 5. Extrair regras ativas do funcionamento
  const regras = extrairRegras(agenteTyped.funcionamento)

  // 6. Carregar ações permitidas
  const { data: acoes } = await supabase
    .from('ia_agente_acoes')
    .select('*')
    .eq('agente_id', agenteId)

  const acoesTyped = (acoes ?? []) as IaAgenteAcao[]

  // 7. Buscar conhecimento relevante
  const conhecimento = await buscarConhecimentoRelevante(
    supabase,
    agenteId,
    '', // query vazia = retorna todos os ativos (top-k controlado dentro)
  )

  // 8. Carregar o lead
  const { data: lead } = await supabase
    .from('leads')
    .select('*')
    .eq('id', leadId)
    .single()

  // 9. Carregar mensagens da conversa
  const mensagens = await carregarMensagens(
    supabase,
    conversationId,
    leadId,
    limiteMensagens,
  )

  // 10. Carregar sugestões pendentes
  const { data: sugestoes } = await supabase
    .from('ia_sugestoes')
    .select('*')
    .eq('lead_id', leadId)
    .eq('agente_id', agenteId)
    .eq('status', 'pendente')
    .order('criado_em', { ascending: true })

  return {
    agente: agenteTyped,
    modelo,
    modeloVersao,
    variaveisUnidade,
    regras,
    acoes: acoesTyped,
    conhecimento,
    lead: lead ?? undefined,
    unidade: unidade as Unit,
    mensagens,
    sugestoesPendentes: (sugestoes ?? []) as IaSugestao[],
  }
}

// ── Funções auxiliares ────────────────────────────────────────────────────────

function resolverVariaveisUnidade(unidade: Unit): VariaveisUnidade {
  return {
    nome: unidade.nome,
    tipo: unidade.tipo,
    fuso: unidade.fuso ?? 'America/Sao_Paulo',
    horario_atendimento: {}, // TODO: carregar de horarios_atendimento quando disponível
    telefone: '', // TODO: carregar do wa_config
    endereco: null, // TODO: adicionar coluna endereco em units se necessário
  }
}

function extrairRegras(funcionamento: Record<string, unknown>): RegraAtiva[] {
  const regras: RegraAtiva[] = []
  const regrasRaw = funcionamento.regras as Record<string, unknown>[] | undefined

  if (!regrasRaw) return regras

  for (const r of regrasRaw) {
    if (r.ativo !== false) {
      regras.push({
        id: String(r.id ?? crypto.randomUUID()),
        tipo: String(r.tipo ?? 'custom'),
        descricao: String(r.descricao ?? ''),
        gravidade: (r.gravidade as RegraAtiva['gravidade']) ?? 'media',
        ativo: r.ativo !== false,
        parametros: (r.parametros ?? {}) as Record<string, unknown>,
      })
    }
  }

  return regras
}

async function carregarMensagens(
  supabase: SupabaseClient,
  conversationId: string | undefined,
  leadId: string,
  limite: number,
): Promise<MensagemConversa[]> {
  if (conversationId) {
    const { data } = await supabase
      .from('wa_messages')
      .select('id, tipo, corpo, criado_em, de_ou_para')
      .eq('conversation_id', conversationId)
      .order('criado_em', { ascending: true })
      .limit(limite)

    if (data) {
      return data.map(m => ({
        id: m.id,
        tipo: m.tipo === 'saida' ? 'saida' : 'entrada',
        corpo: m.corpo,
        criado_em: m.criado_em,
        autor: m.de_ou_para,
      }))
    }
  }

  // Fallback: buscar mensagens pelo lead_id se não houver conversation_id
  const { data } = await supabase
    .from('wa_messages')
    .select('id, tipo, corpo, criado_em, de_ou_para')
    .eq('lead_id', leadId)
    .order('criado_em', { ascending: true })
    .limit(limite)

  if (!data) return []

  return data.map(m => ({
    id: m.id,
    tipo: m.tipo === 'saida' ? 'saida' : 'entrada',
    corpo: m.corpo,
    criado_em: m.criado_em,
    autor: m.de_ou_para,
  }))
}
