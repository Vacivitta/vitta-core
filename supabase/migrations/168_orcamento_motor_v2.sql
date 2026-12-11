-- ============================================================
-- VITTA CORE CRM — Migration 168: orçamento no motor V2
-- ============================================================
-- Etapa 3 do plano de correção (docs/v2-auditoria.md).
--
-- 1. Gatilho orcamento_em_analise vira orcamento_em_negociacao. O status do
--    orçamento é em_negociacao (quotes_status_check) e a rota da equipe
--    despacha orcamento_<status>: o gatilho em_analise nunca disparava, e
--    marcar "Em negociação" não achava fluxo. Decisão de 11/12: o paciente não
--    marca nada na página, então não há "em análise" vindo dele. Fluxo que já
--    use o nome antigo é renomeado (definicao.trigger; gatilho é gerado).
-- 2. fn_quote_expirado_automacao (138): unidade com AUTOMACAO_V2_ATIVA ligada
--    não roda mais a regra antiga de orçamento expirado. O corpo é o da 138
--    (conferido contra produção e Teste em 11/12: md5 0266178c...), com a
--    saída antecipada pela flag. Sem isso, os dois motores agiriam no mesmo
--    orçamento expirado.
--
-- Ordem pós-restore: recria uma função SECURITY DEFINER, então entra depois
-- da 138 e da 159 (unit_features) e antes da 118.
--
-- Aplicar como supabase_admin, com --single-transaction. Idempotente.

SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF current_setting('lock_timeout') <> '5s' THEN
    RAISE EXCEPTION '168: rode com --single-transaction (lock_timeout atual: %)', current_setting('lock_timeout');
  END IF;
  IF current_user <> 'supabase_admin' THEN
    RAISE EXCEPTION '168: rodar como supabase_admin (atual: %)', current_user;
  END IF;
  IF to_regclass('public.unit_features') IS NULL OR to_regclass('public.automacao_fluxos') IS NULL THEN
    RAISE EXCEPTION '168: depende da 159 (unit_features, automacao_fluxos)';
  END IF;
  IF to_regprocedure('public.execute_quote_automation(uuid,uuid,text,text)') IS NULL THEN
    RAISE EXCEPTION '168: depende da 138 (execute_quote_automation)';
  END IF;
END $$;

-- ── 1. Gatilho do status em negociação ──────────────────────────────────────

ALTER TABLE public.automacao_fluxos DROP CONSTRAINT IF EXISTS automacao_fluxos_gatilho_valido;

UPDATE public.automacao_fluxos
   SET definicao = jsonb_set(definicao, '{trigger}', '"orcamento_em_negociacao"')
 WHERE definicao->>'trigger' = 'orcamento_em_analise';

ALTER TABLE public.automacao_fluxos ADD CONSTRAINT automacao_fluxos_gatilho_valido CHECK (gatilho IN (
  'mensagem_recebida', 'mensagem_enviada', 'etapa_movida',
  'orcamento_criado', 'orcamento_enviado', 'orcamento_visualizado',
  'orcamento_aceito', 'orcamento_recusado', 'orcamento_expirado',
  'orcamento_em_negociacao', 'data_chegou', 'data_dia_anterior',
  'lead_criado', 'lead_ganho', 'lead_perdido', 'lead_reaberto',
  'lead_arquivado', 'lead_desarquivado', 'lead_verificado',
  'compareceu_sim', 'compareceu_nao',
  'tarefa_criada', 'tarefa_concluida', 'tarefa_reaberta',
  'webhook'
));

-- ── 2. Orçamento expirado: um motor por unidade ─────────────────────────────

CREATE OR REPLACE FUNCTION public.fn_quote_expirado_automacao()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  regra      record;
  antes      record;
  depois     record;
  v_resultado text;
  v_motivo    text;
  v_detalhe   jsonb;
BEGIN
  IF NEW.status IS DISTINCT FROM 'expirado' OR OLD.status IS NOT DISTINCT FROM 'expirado' OR NEW.lead_id IS NULL THEN
    RETURN NULL;
  END IF;

  -- Um motor por unidade (168): com o motor V2 ligado, quem trata o orçamento
  -- expirado são os fluxos de orcamento_expirado (check-expiring despacha).
  IF EXISTS (SELECT 1 FROM public.unit_features f
              WHERE f.unit_id = NEW.unit_id AND f.flag = 'AUTOMACAO_V2_ATIVA' AND f.ativo) THEN
    RETURN NULL;
  END IF;

  SELECT q.id, q.action, q.stage_id INTO regra
    FROM public.quote_automations q
   WHERE q.unit_id = NEW.unit_id AND q.quote_status = 'expirado' AND q.ativo
   LIMIT 1;
  IF NOT FOUND OR regra.action = 'none' THEN
    RETURN NULL;
  END IF;

  SELECT l.stage_id, l.status INTO antes FROM public.leads l WHERE l.id = NEW.lead_id;

  IF regra.action = 'move_stage' AND regra.stage_id IS NULL THEN
    v_resultado := 'pulado'; v_motivo := 'mal_configurada';
  ELSIF regra.action = 'move_stage' AND antes.stage_id IS NOT DISTINCT FROM regra.stage_id THEN
    v_resultado := 'pulado'; v_motivo := 'ja_na_etapa';
  ELSIF regra.action = 'archive' AND antes.status = 'perdido' THEN
    v_resultado := 'pulado'; v_motivo := 'ja_perdido';
  ELSE
    BEGIN
      PERFORM public.execute_quote_automation(NEW.unit_id, NEW.lead_id, 'expirado', NULL);
      SELECT l.stage_id, l.status INTO depois FROM public.leads l WHERE l.id = NEW.lead_id;
      v_resultado := CASE regra.action WHEN 'archive' THEN 'lead_perdido' ELSE 'etapa_movida' END;
      v_detalhe := jsonb_build_object('de', antes.stage_id, 'para', depois.stage_id);
    EXCEPTION WHEN OTHERS THEN
      v_resultado := 'falhou'; v_motivo := SQLSTATE;
      v_detalhe := jsonb_build_object('etapa', 'banco');
    END;
  END IF;

  INSERT INTO public.automation_runs (unit_id, origem, automation_id, gatilho, acao, lead_id, resultado, motivo, detalhe)
  VALUES (NEW.unit_id, 'evento', regra.id, 'quote_expirado', regra.action, NEW.lead_id, v_resultado, v_motivo, v_detalhe);

  RETURN NULL;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.fn_quote_expirado_automacao() FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  IF has_function_privilege('authenticated', 'public.fn_quote_expirado_automacao()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.fn_quote_expirado_automacao()', 'EXECUTE') THEN
    RAISE EXCEPTION '168: fn_quote_expirado_automacao continua executável pelo navegador';
  END IF;
  IF position('AUTOMACAO_V2_ATIVA' IN (SELECT prosrc FROM pg_proc WHERE oid = 'public.fn_quote_expirado_automacao()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION '168: fn_quote_expirado_automacao sem a saída pela flag';
  END IF;
END $$;
