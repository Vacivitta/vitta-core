/**
 * Feature flags do sistema.
 *
 * A flag pode ser global (variável de ambiente) ou por unidade. Por unidade,
 * ela vive em `unit_features` (migração 159): o servidor liga e desliga; o
 * navegador só lê a flag da própria unidade (o RLS restringe).
 *
 * O motor de automação V2.0 só roda onde a flag `AUTOMACAO_V2_ATIVA` está
 * ligada; com a flag desligada, os eventos continuam indo para o motor atual.
 * Os agentes de IA rodam onde a flag `IA_ATIVA` está ligada.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

interface FeatureFlag {
  descricao: string
  padrao: boolean
  por_unidade: boolean
}

const FLAGS: Record<string, FeatureFlag> = {
  AUTOMACAO_V2_ATIVA: {
    descricao: 'Usar o motor de automação V2.0 (no lugar do motor atual)',
    padrao: false,
    por_unidade: true,
  },
  META_CONVERSOES_ATIVA: {
    descricao: 'Enviar eventos de campanha para a Meta Conversions API (ligar só depois do parecer LGPD)',
    padrao: false,
    por_unidade: true,
  },
  IA_ATIVA: {
    descricao: 'Agentes de IA ativos (monitor e assistente)',
    padrao: false,
    por_unidade: true,
  },
}

/** Flags globais: variáveis de ambiente com o mesmo nome. */
function flagGlobal(flag: string): boolean | undefined {
  const valor = process.env[flag]
  if (valor === undefined) return undefined
  return valor === 'true'
}

/**
 * A flag está ligada?
 *
 * @param flag - Nome da flag
 * @param supabase - Cliente Supabase (service_role no servidor)
 * @param unitId - Unidade (para flags por unidade)
 */
export async function isFlagAtiva(
  flag: string,
  supabase?: SupabaseClient,
  unitId?: string,
): Promise<boolean> {
  const config = FLAGS[flag]
  if (!config) {
    console.warn(`[feature-flags] flag desconhecida: ${flag}`)
    return false
  }

  if (config.por_unidade && supabase && unitId) {
    const { data, error } = await supabase
      .from('unit_features')
      .select('ativo')
      .eq('unit_id', unitId)
      .eq('flag', flag)
      .maybeSingle()

    if (error) {
      console.error(`[feature-flags] não deu para ler a flag ${flag}:`, error.message)
    } else if (data) {
      return data.ativo
    }
  }

  return flagGlobal(flag) ?? config.padrao
}

/**
 * Liga ou desliga a flag de uma unidade. Só o servidor chama: a escrita é
 * decisão de quem opera a unidade, não do app.
 */
/**
 * O motor de automação atual roda nesta unidade? Uma unidade tem um motor só:
 * com AUTOMACAO_V2_ATIVA ligada, as regras antigas (wa_automations,
 * wa_timed_automations, quote_automations) param e os fluxos V2 assumem — senão
 * as duas engrenagens agiriam no mesmo evento (mensagem dobrada, etapa movida
 * duas vezes).
 */
export async function motorAntigoAtivo(supabase: SupabaseClient, unitId: string): Promise<boolean> {
  return !await isFlagAtiva('AUTOMACAO_V2_ATIVA', supabase, unitId)
}

export async function setFlagAtiva(
  flag: string,
  ativo: boolean,
  supabase: SupabaseClient,
  unitId: string,
): Promise<void> {
  const { error } = await supabase
    .from('unit_features')
    .upsert({ unit_id: unitId, flag, ativo }, { onConflict: 'unit_id,flag' })

  if (error) throw new Error(`[feature-flags] não deu para gravar a flag ${flag}: ${error.message}`)
}
