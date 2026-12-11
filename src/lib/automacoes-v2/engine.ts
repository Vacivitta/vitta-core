import type { SupabaseClient } from '@supabase/supabase-js'
import {
  type AutomacaoFluxo,
  type ContextoExecucao,
  type FluxoResultado,
} from './tipos.ts'
import { executarAcao } from './acoes.ts'
import { avaliarCondicoes } from './condicoes.ts'
import { adquirirLock, liberarLock } from './lock.ts'

// ---------------------------------------------------------------------------
// Engine de execução de fluxos.
//
//   1. corta o loop: o mesmo fluxo não roda para o mesmo lead sem parar
//   2. trava (lead + fluxo) — a menos que o fluxo peça paralelo
//   3. abre o rastro em automacao_execucoes
//   4. lead arquivado: o fluxo nem começa
//   5. confere o gatilho
//   6. avalia as condições
//   7. executa as ações em ordem (a ação "aguardar" para o fluxo aqui)
//   8. fecha o rastro e solta a trava
// ---------------------------------------------------------------------------

/** Quantas vezes o mesmo fluxo pode rodar para o mesmo lead na janela do loop. */
const LOOP_MAX_DEFAULT = 10
/** Janela do corte de loop: execuções do mesmo fluxo para o mesmo lead. */
const JANELA_LOOP_MS = 60 * 60 * 1000
/** Quantos fluxos podem chamar uns aos outros. */
export const PROFUNDIDADE_MAXIMA = 3

export interface OpcoesExecucao {
  /** Nível na cascata: 0 é o fluxo disparado pelo evento */
  profundidade?: number
  /** Chamado por outro fluxo: o gatilho do fluxo não é conferido */
  ignorarGatilho?: boolean
  /**
   * Retomada depois de uma espera: índice da primeira ação a rodar. As ações
   * antes desta já rodaram na execução que esperou.
   */
  retomarDoIndice?: number
  /**
   * Retomada depois de uma espera: a linha de rastro que já existe (a que
   * ficou com resultado 'aguardando') é a mesma que continua.
   */
  execucaoId?: string
  /** Ações que já rodaram antes da espera (para o rastro ficar completo) */
  acoesAnteriores?: string[]
  /** Ações que já foram puladas antes da espera */
  pulados?: string[]
  /**
   * Chamado pelo cron para um candidato (verificação periódica, gatilho de
   * data): se o lead está arquivado ou as condições não passam, sai sem
   * gravar rastro. Sem isso, cada candidato gravaria uma linha "pulado" por
   * minuto.
   */
  semRastroSeNaoPassar?: boolean
}

export async function executarFluxo(
  supabase: SupabaseClient,
  fluxo: AutomacaoFluxo,
  contexto: ContextoExecucao,
  gatilhoEvento: string,
  opcoes: OpcoesExecucao = {},
): Promise<FluxoResultado> {
  const definicao = fluxo.definicao
  const profundidade = opcoes.profundidade ?? 0

  if (profundidade > PROFUNDIDADE_MAXIMA) {
    return { ok: false, motivo: 'profundidade_maxima' }
  }

  if (opcoes.semRastroSeNaoPassar) {
    if (contexto.lead?.arquivado) return { ok: false, motivo: 'arquivado' }
    if (!avaliarCondicoes(definicao.condicoes ?? [], contexto)) {
      return { ok: false, motivo: 'condicoes_nao_satisfeitas' }
    }
  }

  const loopMax = definicao.config?.loop_max ?? LOOP_MAX_DEFAULT

  // 1. Corte de loop: o mesmo fluxo pode rodar `loop_max` vezes por hora para
  // o mesmo lead; a vez que passa do limite é cortada. A contagem vem antes de
  // abrir a execução, para não contar a si mesma.
  const repeticoes = await execucoesRecentes(supabase, fluxo.id, contexto.lead_id)
  if (repeticoes >= loopMax) {
    await registrarLoopDetectado(supabase, fluxo, contexto, gatilhoEvento, profundidade, repeticoes)
    return { ok: false, motivo: 'loop_detectado' }
  }

  // 2. Trava: dois workers não entram no mesmo fluxo do mesmo lead
  let expiraEm: string | undefined
  if (!definicao.config?.paralelo) {
    const trava = await adquirirLock(supabase, contexto.lead_id, fluxo.id)
    if (!trava.adquiriu) return { ok: false, motivo: 'trava_ativa' }
    expiraEm = trava.expira_em
  }

  // A linha de rastro: na retomada é a mesma que ficou esperando.
  const execucaoId = opcoes.execucaoId
    ?? await abrirExecucao(supabase, fluxo, contexto, gatilhoEvento, profundidade)

  try {
    // 3. O lead arquivado fica fora do quadro (spam, fornecedor, contato
    // errado...): nenhuma automação age nele.
    if (contexto.lead?.arquivado) {
      await fecharExecucao(supabase, execucaoId, 'pulado', 'lead arquivado')
      return { ok: false, motivo: 'arquivado' }
    }

    // 4. O gatilho do fluxo é o evento que o disparou? Na retomada o gatilho
    // já foi conferido quando o fluxo começou: o que mudou agora foi o tempo.
    if (!opcoes.ignorarGatilho && !opcoes.execucaoId && definicao.trigger !== gatilhoEvento) {
      await fecharExecucao(supabase, execucaoId, 'pulado', 'gatilho diferente do evento')
      return { ok: false, motivo: 'gatilho_diferente' }
    }

    // 5. Condições — na retomada são reavaliadas: a espera só faz sentido se
    // o motivo da espera (o que a condição mede) ainda estiver valendo.
    if (!avaliarCondicoes(definicao.condicoes ?? [], contexto)) {
      await fecharExecucao(supabase, execucaoId, 'pulado', 'condições não satisfeitas')
      return { ok: false, motivo: 'condicoes_nao_satisfeitas' }
    }

    // 6. Ações, em ordem. Na retomada, recomeça de onde parou.
    const acoesExecutadas: string[] = [...(opcoes.acoesAnteriores ?? [])]
    const acoesPuladas: string[] = [...(opcoes.pulados ?? [])]
    const acoes = definicao.acoes ?? []
    const inicio = opcoes.retomarDoIndice ?? 0

    for (let indice = inicio; indice < acoes.length; indice++) {
      const acao = acoes[indice]
      const resultado = await executarAcao(supabase, acao, contexto, {
        fluxo_id: fluxo.id,
        gatilho: gatilhoEvento,
        profundidade,
      })

      if (!resultado.ok) {
        await fecharExecucao(supabase, execucaoId, 'falhou', resultado.erro ?? 'erro na ação')
        return { ok: false, motivo: resultado.erro ?? 'erro na ação' }
      }

      // A ação não agiu (o modelo já foi enviado, por exemplo): o fluxo segue,
      // mas o rastro diz o que foi pulado.
      if (resultado.pulado) {
        acoesPuladas.push(`${acao.tipo}: ${resultado.pulado}`)
        continue
      }

      acoesExecutadas.push(acao.tipo)

      // A ação "aguardar" para o fluxo: o cron volta depois. A linha de rastro
      // guarda onde parar, para a retomada não repetir o que já rodou.
      if (resultado.aguardando) {
        await fecharExecucao(supabase, execucaoId, 'aguardando', null, {
          acoes: acoesExecutadas,
          pulados: acoesPuladas,
          reavaliar_em: resultado.aguardando,
          proxima_acao: indice + 1,
        })
        return { ok: true, acoes_executadas: acoesExecutadas, aguardando: resultado.aguardando }
      }
    }

    await fecharExecucao(supabase, execucaoId, 'sucesso', null, {
      acoes: acoesExecutadas,
      pulados: acoesPuladas,
    })
    return { ok: true, acoes_executadas: acoesExecutadas }
  } catch (erro) {
    const mensagem = erro instanceof Error ? erro.message : String(erro)
    await fecharExecucao(supabase, execucaoId, 'falhou', mensagem.slice(0, 500))
    return { ok: false, motivo: mensagem.slice(0, 500) }
  } finally {
    if (expiraEm) await liberarLock(supabase, contexto.lead_id, fluxo.id, expiraEm)
  }
}

// ---------------------------------------------------------------------------
// Rastro
// ---------------------------------------------------------------------------

async function abrirExecucao(
  supabase: SupabaseClient,
  fluxo: AutomacaoFluxo,
  contexto: ContextoExecucao,
  gatilho: string,
  profundidade: number,
): Promise<string> {
  const { data, error } = await supabase
    .from('automacao_execucoes')
    .insert({
      fluxo_id: fluxo.id,
      unit_id: contexto.unit_id,
      lead_id: contexto.lead_id,
      conversation_id: contexto.conversation_id ?? null,
      gatilho,
      resultado: 'executando',
      tipo_agente: 'fluxo',
      profundidade,
      iniciado_em: new Date().toISOString(),
    })
    .select('id')
    .single()

  if (error) {
    console.error('[automacao-v2] não deu para abrir a execução:', error.message)
    return ''
  }

  return data.id
}

async function fecharExecucao(
  supabase: SupabaseClient,
  execucaoId: string,
  resultado: string,
  erro: string | null = null,
  contexto?: Record<string, unknown>,
): Promise<void> {
  if (!execucaoId) return

  // Uma execução que está esperando não terminou: ela ganha a hora de volta
  // no contexto e continua na mesma linha quando o cron voltar.
  const finalizada = resultado !== 'aguardando'

  const { error } = await supabase
    .from('automacao_execucoes')
    .update({
      resultado,
      erro: erro?.slice(0, 500) ?? null,
      contexto: contexto ?? null,
      finalizado_em: finalizada ? new Date().toISOString() : null,
    })
    .eq('id', execucaoId)

  if (error) console.error('[automacao-v2] não deu para fechar a execução:', error.message)
}

/** O corte de loop também fica no rastro: quem olha precisa saber que parou. */
async function registrarLoopDetectado(
  supabase: SupabaseClient,
  fluxo: AutomacaoFluxo,
  contexto: ContextoExecucao,
  gatilho: string,
  profundidade: number,
  repeticoes: number,
): Promise<void> {
  const { error } = await supabase.from('automacao_execucoes').insert({
    fluxo_id: fluxo.id,
    unit_id: contexto.unit_id,
    lead_id: contexto.lead_id,
    conversation_id: contexto.conversation_id ?? null,
    gatilho,
    resultado: 'loop_detectado',
    erro: `o fluxo já rodou ${repeticoes}x em uma hora`,
    contexto: { repeticoes },
    tipo_agente: 'fluxo',
    profundidade,
    iniciado_em: new Date().toISOString(),
    finalizado_em: new Date().toISOString(),
  })

  if (error) console.error('[automacao-v2] não deu para registrar o loop:', error.message)
}

/**
 * Quantas vezes o fluxo já rodou para este lead dentro da janela do loop.
 *
 * Só contam as execuções que fizeram algo (sucesso ou espera): uma execução
 * pulada por condição não satisfeita não é iteração de loop — senão um fluxo
 * que quase nunca se aplica bateria em "loop detectado" depois de algumas
 * mensagens.
 *
 * Erro na consulta conta como zero: a trava e o rastro não podem travar o
 * motor por causa de uma leitura que falhou.
 */
async function execucoesRecentes(
  supabase: SupabaseClient,
  fluxoId: string,
  leadId: string,
): Promise<number> {
  const desde = new Date(Date.now() - JANELA_LOOP_MS).toISOString()

  const { count, error } = await supabase
    .from('automacao_execucoes')
    .select('id', { count: 'exact', head: true })
    .eq('fluxo_id', fluxoId)
    .eq('lead_id', leadId)
    .in('resultado', ['sucesso', 'falhou', 'aguardando'])
    .gte('iniciado_em', desde)

  if (error) {
    console.error('[automacao-v2] não deu para contar as execuções do fluxo:', error.message)
    return 0
  }

  return count ?? 0
}
