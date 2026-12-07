-- Motor de automação V2.0: tabelas dos fluxos, execuções, lock e flag por
-- unidade (migração 159).

CREATE FUNCTION pg_temp.esperar(caso text, obtido text, esperado text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF obtido IS DISTINCT FROM esperado THEN
    RAISE EXCEPTION '%: esperado %, obtido %', caso, esperado, obtido;
  END IF;
END $$;

-- Roda o comando com o papel e o usuário dados e MANTÉM o efeito (os casos em
-- sequência dependem do estado anterior). Devolve as linhas afetadas ou o erro.
CREATE FUNCTION pg_temp.como(papel text, usuario uuid, comando text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  linhas bigint;
  resultado text;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', usuario, 'role', papel)::text, true);
  EXECUTE format('SET LOCAL ROLE %I', papel);
  BEGIN
    EXECUTE comando;
    GET DIAGNOSTICS linhas = ROW_COUNT;
    resultado := linhas::text;
  EXCEPTION WHEN OTHERS THEN
    resultado := 'erro ' || SQLSTATE;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN resultado;
END $$;

CREATE FUNCTION pg_temp.lead(n int) RETURNS uuid LANGUAGE sql AS $$
  SELECT ('00000000-0000-4000-8400-' || lpad(n::text, 12, '0'))::uuid
$$;
GRANT EXECUTE ON FUNCTION pg_temp.lead(int) TO PUBLIC;

CREATE FUNCTION pg_temp.fluxo(n int) RETURNS uuid LANGUAGE sql AS $$
  SELECT ('00000000-0000-4000-8401-' || lpad(n::text, 12, '0'))::uuid
$$;
GRANT EXECUTE ON FUNCTION pg_temp.fluxo(int) TO PUBLIC;

-- ── Cenário ──────────────────────────────────────────────────────────────────
INSERT INTO public.tenants (id, nome) VALUES ('00000000-0000-4000-8400-0000000000f0', 'Rede Motor V2');
INSERT INTO public.units (id, tenant_id, nome, tipo) VALUES
  ('00000000-0000-4000-8400-0000000000a0', '00000000-0000-4000-8400-0000000000f0', 'Unidade A', 'clinica'),
  ('00000000-0000-4000-8400-0000000000b0', '00000000-0000-4000-8400-0000000000f0', 'Unidade B', 'clinica');

INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
  ('00000000-0000-4000-8400-000000000001', 'mv2-atendente@teste.invalid', '{"full_name": "Atendente"}'),
  ('00000000-0000-4000-8400-000000000002', 'mv2-gestor-a@teste.invalid', '{"full_name": "Gestor A"}'),
  ('00000000-0000-4000-8400-000000000003', 'mv2-gestor-b@teste.invalid', '{"full_name": "Gestor B"}');
UPDATE public.profiles SET
  unit_id = CASE id WHEN '00000000-0000-4000-8400-000000000003' THEN '00000000-0000-4000-8400-0000000000b0'::uuid
                    ELSE '00000000-0000-4000-8400-0000000000a0'::uuid END,
  perfil  = CASE id WHEN '00000000-0000-4000-8400-000000000001' THEN 'atendente' ELSE 'gestor_unidade' END
 WHERE id::text LIKE '00000000-0000-4000-8400-00000000000_';
INSERT INTO public.user_units (user_id, unit_id) VALUES
  ('00000000-0000-4000-8400-000000000001', '00000000-0000-4000-8400-0000000000a0'),
  ('00000000-0000-4000-8400-000000000002', '00000000-0000-4000-8400-0000000000a0'),
  ('00000000-0000-4000-8400-000000000003', '00000000-0000-4000-8400-0000000000b0');

INSERT INTO public.funnels (id, nome, unit_id) VALUES
  ('00000000-0000-4000-8400-0000000000d0', 'Funil A', '00000000-0000-4000-8400-0000000000a0');
INSERT INTO public.funnel_stages (id, funnel_id, nome, ordem, unit_id) VALUES
  ('00000000-0000-4000-8400-0000000000d1', '00000000-0000-4000-8400-0000000000d0', 'Novo', 0,
   '00000000-0000-4000-8400-0000000000a0');

INSERT INTO public.leads (id, nome, funnel_id, stage_id, unit_id) VALUES
  (pg_temp.lead(1), 'Lead 1', '00000000-0000-4000-8400-0000000000d0', '00000000-0000-4000-8400-0000000000d1',
   '00000000-0000-4000-8400-0000000000a0'),
  (pg_temp.lead(2), 'Lead 2', '00000000-0000-4000-8400-0000000000d0', '00000000-0000-4000-8400-0000000000d1',
   '00000000-0000-4000-8400-0000000000a0');

-- Fluxos: dois na unidade A, um na unidade B
INSERT INTO public.automacao_fluxos (id, unit_id, nome, definicao) VALUES
  (pg_temp.fluxo(1), '00000000-0000-4000-8400-0000000000a0', 'Boas-vindas',
   '{"trigger":"mensagem_recebida","condicoes":[],"acoes":[{"tipo":"adicionar_tag","params":{"tag":"novo"}}],"config":{"loop_max":10,"paralelo":false}}'),
  (pg_temp.fluxo(2), '00000000-0000-4000-8400-0000000000a0', 'Lead parado',
   '{"trigger":"lead_verificado","condicoes":[{"tipo":"tempo_parado_dias","valor":7}],"acoes":[{"tipo":"marcar_perdido","params":{}}],"config":{"loop_max":10,"paralelo":false}}'),
  (pg_temp.fluxo(3), '00000000-0000-4000-8400-0000000000b0', 'Fluxo da B',
   '{"trigger":"lead_criado","condicoes":[],"acoes":[{"tipo":"notificar","params":{}}],"config":{"loop_max":10,"paralelo":false}}');

INSERT INTO public.automacao_execucoes (fluxo_id, unit_id, lead_id, gatilho, resultado, tipo_agente) VALUES
  (pg_temp.fluxo(1), '00000000-0000-4000-8400-0000000000a0', pg_temp.lead(1), 'mensagem_recebida', 'sucesso', 'fluxo');

INSERT INTO public.unit_features (unit_id, flag, ativo) VALUES
  ('00000000-0000-4000-8400-0000000000a0', 'AUTOMACAO_V2_ATIVA', false);

-- ── O gatilho vem da definição ──────────────────────────────────────────────
SELECT pg_temp.esperar('gatilho vem da definição',
  (SELECT string_agg(nome || '=' || gatilho, ', ' ORDER BY nome) FROM public.automacao_fluxos),
  'Boas-vindas=mensagem_recebida, Fluxo da B=lead_criado, Lead parado=lead_verificado');

-- ── Quem lê e quem escreve ───────────────────────────────────────────────────
SELECT pg_temp.esperar('gestor da unidade lê os fluxos da unidade', pg_temp.como('authenticated',
  '00000000-0000-4000-8400-000000000002', $c$SELECT * FROM public.automacao_fluxos$c$), '2');
SELECT pg_temp.esperar('gestor de outra unidade não lê os fluxos daqui', pg_temp.como('authenticated',
  '00000000-0000-4000-8400-000000000003', $c$SELECT * FROM public.automacao_fluxos$c$), '1');
SELECT pg_temp.esperar('atendente da unidade não lê os fluxos', pg_temp.como('authenticated',
  '00000000-0000-4000-8400-000000000001', $c$SELECT * FROM public.automacao_fluxos$c$), '0');
SELECT pg_temp.esperar('anon não lê os fluxos', pg_temp.como('anon', NULL,
  $c$SELECT * FROM public.automacao_fluxos$c$), 'erro 42501');

SELECT pg_temp.esperar('gestor da unidade grava fluxo', pg_temp.como('authenticated',
  '00000000-0000-4000-8400-000000000002', $c$INSERT INTO public.automacao_fluxos (unit_id, nome, definicao)
    VALUES ('00000000-0000-4000-8400-0000000000a0', 'Fluxo do gestor',
            '{"trigger":"lead_criado","acoes":[{"tipo":"notificar","params":{}}]}')$c$), '1');
SELECT pg_temp.esperar('gestor não grava fluxo na unidade alheia', pg_temp.como('authenticated',
  '00000000-0000-4000-8400-000000000003', $c$INSERT INTO public.automacao_fluxos (unit_id, nome, definicao)
    VALUES ('00000000-0000-4000-8400-0000000000a0', 'Fluxo atravessado',
            '{"trigger":"lead_criado","acoes":[{"tipo":"notificar","params":{}}]}')$c$), 'erro 42501');

-- ── Execuções: o gestor lê, ninguém grava ───────────────────────────────────
SELECT pg_temp.esperar('gestor da unidade lê as execuções da unidade', pg_temp.como('authenticated',
  '00000000-0000-4000-8400-000000000002', $c$SELECT * FROM public.automacao_execucoes$c$), '1');
SELECT pg_temp.esperar('gestor de outra unidade não lê as execuções', pg_temp.como('authenticated',
  '00000000-0000-4000-8400-000000000003', $c$SELECT * FROM public.automacao_execucoes$c$), '0');
SELECT pg_temp.esperar('atendente não lê as execuções', pg_temp.como('authenticated',
  '00000000-0000-4000-8400-000000000001', $c$SELECT * FROM public.automacao_execucoes$c$), '0');
SELECT pg_temp.esperar('gestor não grava execução', pg_temp.como('authenticated',
  '00000000-0000-4000-8400-000000000002', $c$INSERT INTO public.automacao_execucoes (unit_id, gatilho, resultado)
    VALUES ('00000000-0000-4000-8400-0000000000a0', 'lead_criado', 'sucesso')$c$), 'erro 42501');
SELECT pg_temp.esperar('service_role grava execução', pg_temp.como('service_role', NULL,
  $c$INSERT INTO public.automacao_execucoes (unit_id, gatilho, resultado)
    VALUES ('00000000-0000-4000-8400-0000000000a0', 'lead_criado', 'sucesso')$c$), '1');
SELECT pg_temp.esperar('resultado fora da lista é recusado', pg_temp.como('service_role', NULL,
  $c$INSERT INTO public.automacao_execucoes (unit_id, gatilho, resultado)
    VALUES ('00000000-0000-4000-8400-0000000000a0', 'lead_criado', 'ok')$c$), 'erro 23514');

-- ── Lock: só o servidor ─────────────────────────────────────────────────────
SELECT pg_temp.esperar('gestor não lê os locks', pg_temp.como('authenticated',
  '00000000-0000-4000-8400-000000000002', $c$SELECT * FROM public.automacao_locks$c$), 'erro 42501');
SELECT pg_temp.esperar('service_role grava lock', pg_temp.como('service_role', NULL,
  $c$INSERT INTO public.automacao_locks (lead_id, fluxo_id, expira_em)
    VALUES (pg_temp.lead(1), pg_temp.fluxo(1), now() + interval '30 seconds')$c$), '1');
SELECT pg_temp.esperar('lock repetido é recusado', pg_temp.como('service_role', NULL,
  $c$INSERT INTO public.automacao_locks (lead_id, fluxo_id, expira_em)
    VALUES (pg_temp.lead(1), pg_temp.fluxo(1), now() + interval '30 seconds')$c$), 'erro 23505');

-- ── Flags por unidade ───────────────────────────────────────────────────────
SELECT pg_temp.esperar('gestor lê a flag da própria unidade', pg_temp.como('authenticated',
  '00000000-0000-4000-8400-000000000002', $c$SELECT * FROM public.unit_features$c$), '1');
SELECT pg_temp.esperar('gestor de outra unidade não lê a flag', pg_temp.como('authenticated',
  '00000000-0000-4000-8400-000000000003', $c$SELECT * FROM public.unit_features$c$), '0');
SELECT pg_temp.esperar('gestor não liga a flag', pg_temp.como('authenticated',
  '00000000-0000-4000-8400-000000000002', $c$INSERT INTO public.unit_features (unit_id, flag, ativo)
    VALUES ('00000000-0000-4000-8400-0000000000a0', 'AUTOMACAO_V2_ATIVA', true)$c$), 'erro 42501');
SELECT pg_temp.esperar('service_role liga a flag', pg_temp.como('service_role', NULL,
  $c$UPDATE public.unit_features SET ativo = true
    WHERE unit_id = '00000000-0000-4000-8400-0000000000a0' AND flag = 'AUTOMACAO_V2_ATIVA'$c$), '1');
SELECT pg_temp.esperar('flag com nome fora do padrão é recusada', pg_temp.como('service_role', NULL,
  $c$INSERT INTO public.unit_features (unit_id, flag, ativo)
    VALUES ('00000000-0000-4000-8400-0000000000a0', 'flag com espaço', true)$c$), 'erro 23514');

-- ── Definição inválida é recusada ───────────────────────────────────────────
SELECT pg_temp.esperar('fluxo sem ação é recusado', pg_temp.como('service_role', NULL,
  $c$INSERT INTO public.automacao_fluxos (unit_id, nome, definicao)
    VALUES ('00000000-0000-4000-8400-0000000000a0', 'Sem ação',
            '{"trigger":"lead_criado","acoes":[]}')$c$), 'erro 23514');
SELECT pg_temp.esperar('fluxo sem gatilho é recusado', pg_temp.como('service_role', NULL,
  $c$INSERT INTO public.automacao_fluxos (unit_id, nome, definicao)
    VALUES ('00000000-0000-4000-8400-0000000000a0', 'Sem gatilho',
            '{"acoes":[{"tipo":"notificar","params":{}}]}')$c$), 'erro 23514');
SELECT pg_temp.esperar('gatilho fora da lista é recusado', pg_temp.como('service_role', NULL,
  $c$INSERT INTO public.automacao_fluxos (unit_id, nome, definicao)
    VALUES ('00000000-0000-4000-8400-0000000000a0', 'Gatilho inventado',
            '{"trigger":"quando_der_vontade","acoes":[{"tipo":"notificar","params":{}}]}')$c$), 'erro 23514');

-- ── A mesclagem de leads conhece as tabelas novas ───────────────────────────
SELECT pg_temp.esperar('mesclar_leads move o rastro para o lead mantido', pg_temp.como('service_role', NULL,
  $c$SELECT public.mesclar_leads(pg_temp.lead(1), pg_temp.lead(2))$c$), '1');
SELECT pg_temp.esperar('a execução do lead removido ficou no lead mantido',
  (SELECT lead_id::text FROM public.automacao_execucoes WHERE id = (
     SELECT id FROM public.automacao_execucoes ORDER BY iniciado_em LIMIT 1)),
  pg_temp.lead(1)::text);
SELECT pg_temp.esperar('o lead removido sumiu',
  (SELECT count(*)::text FROM public.leads WHERE id = pg_temp.lead(2)), '0');
