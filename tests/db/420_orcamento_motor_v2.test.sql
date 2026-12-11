-- Testes da migração 168: gatilho orcamento_em_negociacao e orçamento expirado
-- que respeita o motor V2 da unidade.

CREATE FUNCTION pg_temp.esperar(caso text, obtido text, esperado text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF obtido IS DISTINCT FROM esperado THEN
    RAISE EXCEPTION '%: esperado %, obtido %', caso, esperado, obtido;
  END IF;
END $$;

CREATE FUNCTION pg_temp.tentar(comando text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE linhas bigint;
BEGIN
  EXECUTE comando;
  GET DIAGNOSTICS linhas = ROW_COUNT;
  RETURN linhas::text;
EXCEPTION WHEN OTHERS THEN
  RETURN 'erro ' || SQLSTATE;
END $$;

CREATE FUNCTION pg_temp.id(n int) RETURNS uuid LANGUAGE sql AS $$
  SELECT ('00000000-0000-4000-8420-' || lpad(n::text, 12, '0'))::uuid
$$;

-- Unidade A (motor atual) e unidade B (motor V2 ligado), cada uma com regra
-- de expirado que move o lead para a etapa "Expirou".
INSERT INTO public.tenants (id, nome) VALUES (pg_temp.id(900), 'Rede 168');
INSERT INTO public.units (id, tenant_id, nome, tipo) VALUES
  (pg_temp.id(1), pg_temp.id(900), 'Unidade 168-A', 'clinica'),
  (pg_temp.id(2), pg_temp.id(900), 'Unidade 168-B', 'clinica');
INSERT INTO public.unit_features (unit_id, flag, ativo) VALUES (pg_temp.id(2), 'AUTOMACAO_V2_ATIVA', true);

INSERT INTO public.funnels (id, nome, unit_id) VALUES
  (pg_temp.id(11), 'Funil A', pg_temp.id(1)),
  (pg_temp.id(12), 'Funil B', pg_temp.id(2));
INSERT INTO public.funnel_stages (id, funnel_id, nome, ordem, unit_id) VALUES
  (pg_temp.id(21), pg_temp.id(11), 'Novo',    0, pg_temp.id(1)),
  (pg_temp.id(22), pg_temp.id(11), 'Expirou', 1, pg_temp.id(1)),
  (pg_temp.id(31), pg_temp.id(12), 'Novo',    0, pg_temp.id(2)),
  (pg_temp.id(32), pg_temp.id(12), 'Expirou', 1, pg_temp.id(2));
INSERT INTO public.quote_automations (unit_id, quote_status, action, stage_id) VALUES
  (pg_temp.id(1), 'expirado', 'move_stage', pg_temp.id(22)),
  (pg_temp.id(2), 'expirado', 'move_stage', pg_temp.id(32));

INSERT INTO public.leads (id, nome, funnel_id, stage_id, unit_id) VALUES
  (pg_temp.id(101), 'Lead 168-A', pg_temp.id(11), pg_temp.id(21), pg_temp.id(1)),
  (pg_temp.id(102), 'Lead 168-B', pg_temp.id(12), pg_temp.id(31), pg_temp.id(2));
INSERT INTO public.quotes (id, unit_id, lead_id, status) VALUES
  (pg_temp.id(201), pg_temp.id(1), pg_temp.id(101), 'enviado'),
  (pg_temp.id(202), pg_temp.id(2), pg_temp.id(102), 'enviado');

-- ── 1. Gatilho do status em negociação ──────────────────────────────────────
SELECT pg_temp.esperar('orcamento_em_negociacao é aceito', pg_temp.tentar(format(
  $c$INSERT INTO public.automacao_fluxos (unit_id, nome, definicao)
     VALUES (%L, 'neg', '{"trigger":"orcamento_em_negociacao","acoes":[{"tipo":"notificar","params":{}}]}')$c$,
  pg_temp.id(1))), '1');
SELECT pg_temp.esperar('orcamento_em_analise saiu', pg_temp.tentar(format(
  $c$INSERT INTO public.automacao_fluxos (unit_id, nome, definicao)
     VALUES (%L, 'ana', '{"trigger":"orcamento_em_analise","acoes":[{"tipo":"notificar","params":{}}]}')$c$,
  pg_temp.id(1))), 'erro 23514');

-- ── 2. Orçamento expirado: um motor por unidade ─────────────────────────────
UPDATE public.quotes SET status = 'expirado' WHERE id IN (pg_temp.id(201), pg_temp.id(202));

SELECT pg_temp.esperar('motor atual: a regra de expirado move o lead',
  (SELECT stage_id::text FROM public.leads WHERE id = pg_temp.id(101)), pg_temp.id(22)::text);
SELECT pg_temp.esperar('motor V2 ligado: a regra antiga não roda',
  (SELECT stage_id::text FROM public.leads WHERE id = pg_temp.id(102)), pg_temp.id(31)::text);
SELECT pg_temp.esperar('motor V2 ligado: nada gravado em automation_runs',
  (SELECT count(*)::text FROM public.automation_runs WHERE lead_id = pg_temp.id(102)), '0');

-- ── 3. A função continua fechada para o navegador ───────────────────────────
SELECT pg_temp.esperar('fn_quote_expirado_automacao fechada para authenticated',
  has_function_privilege('authenticated', 'public.fn_quote_expirado_automacao()', 'EXECUTE')::text, 'false');
