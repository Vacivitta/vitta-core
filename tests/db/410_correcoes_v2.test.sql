-- Testes da migração 167 (correções do banco da V2.0) e da 166 (token do
-- gatilho webhook).

CREATE FUNCTION pg_temp.esperar(caso text, obtido text, esperado text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF obtido IS DISTINCT FROM esperado THEN
    RAISE EXCEPTION '%: esperado %, obtido %', caso, esperado, obtido;
  END IF;
END $$;

-- Roda o comando com o papel e o usuário dados e mantém o efeito.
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

-- ── Cenário ──────────────────────────────────────────────────────────────────
-- Unidade A (atendente ...21, gestor ...22) e unidade B (gestor ...23).
INSERT INTO public.tenants (id, nome) VALUES ('00000000-0000-4000-8410-0000000000f0', 'Rede 167');
INSERT INTO public.units (id, tenant_id, nome, tipo) VALUES
  ('00000000-0000-4000-8410-0000000000a0', '00000000-0000-4000-8410-0000000000f0', 'Unidade 167-A', 'clinica'),
  ('00000000-0000-4000-8410-0000000000b0', '00000000-0000-4000-8410-0000000000f0', 'Unidade 167-B', 'clinica');

INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
  ('00000000-0000-4000-8410-000000000021', 'c167-atendente@teste.invalid', '{"full_name": "Atendente"}'),
  ('00000000-0000-4000-8410-000000000022', 'c167-gestor-a@teste.invalid', '{"full_name": "Gestor A"}'),
  ('00000000-0000-4000-8410-000000000023', 'c167-gestor-b@teste.invalid', '{"full_name": "Gestor B"}');
UPDATE public.profiles SET
  unit_id = CASE id WHEN '00000000-0000-4000-8410-000000000023' THEN '00000000-0000-4000-8410-0000000000b0'::uuid
                    ELSE '00000000-0000-4000-8410-0000000000a0'::uuid END,
  perfil  = CASE id WHEN '00000000-0000-4000-8410-000000000021' THEN 'atendente' ELSE 'gestor_unidade' END
 WHERE id::text LIKE '00000000-0000-4000-8410-00000000002_';
INSERT INTO public.user_units (user_id, unit_id) VALUES
  ('00000000-0000-4000-8410-000000000021', '00000000-0000-4000-8410-0000000000a0'),
  ('00000000-0000-4000-8410-000000000022', '00000000-0000-4000-8410-0000000000a0'),
  ('00000000-0000-4000-8410-000000000023', '00000000-0000-4000-8410-0000000000b0');

INSERT INTO public.unidade_configs (unit_id, ia_api_key) VALUES
  ('00000000-0000-4000-8410-0000000000a0', 'chave-secreta');
INSERT INTO public.ia_agentes (id, unit_id, tipo, nome, criado_por) VALUES
  ('00000000-0000-4000-8410-0000000000c1', '00000000-0000-4000-8410-0000000000a0', 'monitor', 'Monitor 167',
   '00000000-0000-4000-8410-000000000022');
INSERT INTO public.campanhas (id, unit_id, nome, pixel_id, access_token_meta) VALUES
  ('00000000-0000-4000-8410-0000000000e1', '00000000-0000-4000-8410-0000000000a0', 'Com token', '123', 'EAAsegredo'),
  ('00000000-0000-4000-8410-0000000000e2', '00000000-0000-4000-8410-0000000000a0', 'Sem token', '123', NULL);

-- ── 1. Gatilhos novos entram; um inventado não ──────────────────────────────
SELECT pg_temp.esperar('os gatilhos que faltavam na 159 são aceitos', pg_temp.como('service_role', NULL,
  $c$INSERT INTO public.automacao_fluxos (unit_id, nome, definicao)
     SELECT '00000000-0000-4000-8410-0000000000a0', g, jsonb_build_object('trigger', g, 'acoes', '[{"tipo":"notificar","params":{}}]'::jsonb)
       FROM unnest(ARRAY['mensagem_enviada', 'lead_ganho', 'lead_perdido', 'lead_reaberto', 'tarefa_reaberta']) g$c$), '5');
SELECT pg_temp.esperar('gatilho inventado é recusado', pg_temp.como('service_role', NULL,
  $c$INSERT INTO public.automacao_fluxos (unit_id, nome, definicao)
     VALUES ('00000000-0000-4000-8410-0000000000a0', 'x', '{"trigger":"inventado","acoes":[{"tipo":"notificar","params":{}}]}')$c$), 'erro 23514');

-- ── 2. Gatilho webhook exige token no formato certo (166) ───────────────────
SELECT pg_temp.esperar('webhook sem token é recusado', pg_temp.como('service_role', NULL,
  $c$INSERT INTO public.automacao_fluxos (unit_id, nome, definicao)
     VALUES ('00000000-0000-4000-8410-0000000000a0', 'w', '{"trigger":"webhook","acoes":[{"tipo":"notificar","params":{}}]}')$c$), 'erro 23514');
SELECT pg_temp.esperar('webhook com token fora do formato é recusado', pg_temp.como('service_role', NULL,
  $c$INSERT INTO public.automacao_fluxos (unit_id, nome, definicao, webhook_token)
     VALUES ('00000000-0000-4000-8410-0000000000a0', 'w', '{"trigger":"webhook","acoes":[{"tipo":"notificar","params":{}}]}', 'curto')$c$), 'erro 23514');
SELECT pg_temp.esperar('webhook com token de 48 hex é aceito', pg_temp.como('service_role', NULL,
  $c$INSERT INTO public.automacao_fluxos (unit_id, nome, definicao, webhook_token)
     VALUES ('00000000-0000-4000-8410-0000000000a0', 'w', '{"trigger":"webhook","acoes":[{"tipo":"notificar","params":{}}]}', repeat('ab', 24))$c$), '1');
SELECT pg_temp.esperar('gerar_webhook_token não existe mais',
  (to_regprocedure('public.gerar_webhook_token()') IS NULL)::text, 'true');

-- ── 3. unidade_configs: só o servidor ───────────────────────────────────────
SELECT pg_temp.esperar('gestor não lê a chave de IA', pg_temp.como('authenticated',
  '00000000-0000-4000-8410-000000000022', $c$SELECT ia_api_key FROM public.unidade_configs$c$), 'erro 42501');
SELECT pg_temp.esperar('atendente não troca a chave de IA', pg_temp.como('authenticated',
  '00000000-0000-4000-8410-000000000021', $c$UPDATE public.unidade_configs SET ia_api_key = 'outra'$c$), 'erro 42501');
SELECT pg_temp.esperar('atendente não cria config', pg_temp.como('authenticated',
  '00000000-0000-4000-8410-000000000021', $c$INSERT INTO public.unidade_configs (unit_id, ia_api_key)
    VALUES ('00000000-0000-4000-8410-0000000000b0', 'x')$c$), 'erro 42501');
SELECT pg_temp.esperar('o servidor lê a chave', pg_temp.como('service_role', NULL,
  $c$SELECT ia_api_key FROM public.unidade_configs WHERE ia_api_key = 'chave-secreta'$c$), '1');

-- ── 4. campanhas: token fora do navegador ───────────────────────────────────
SELECT pg_temp.esperar('gestor lê as campanhas sem o token', pg_temp.como('authenticated',
  '00000000-0000-4000-8410-000000000022',
  $c$SELECT id, nome, meta_conectada FROM public.campanhas$c$), '2');
SELECT pg_temp.esperar('gestor não lê o token', pg_temp.como('authenticated',
  '00000000-0000-4000-8410-000000000022', $c$SELECT access_token_meta FROM public.campanhas$c$), 'erro 42501');
SELECT pg_temp.esperar('select * pela sessão falha (tem o token)', pg_temp.como('authenticated',
  '00000000-0000-4000-8410-000000000022', $c$SELECT * FROM public.campanhas$c$), 'erro 42501');
SELECT pg_temp.esperar('gestor não grava o token', pg_temp.como('authenticated',
  '00000000-0000-4000-8410-000000000022',
  $c$UPDATE public.campanhas SET access_token_meta = 'EAAtrocado' WHERE nome = 'Sem token'$c$), 'erro 42501');
SELECT pg_temp.esperar('gestor edita os outros campos', pg_temp.como('authenticated',
  '00000000-0000-4000-8410-000000000022',
  $c$UPDATE public.campanhas SET gasto_diario = 10 WHERE nome = 'Sem token'$c$), '1');
SELECT pg_temp.esperar('gestor cria campanha sem token', pg_temp.como('authenticated',
  '00000000-0000-4000-8410-000000000022',
  $c$INSERT INTO public.campanhas (unit_id, nome) VALUES ('00000000-0000-4000-8410-0000000000a0', 'Nova')$c$), '1');
SELECT pg_temp.esperar('gestor de outra unidade não vê as campanhas', pg_temp.como('authenticated',
  '00000000-0000-4000-8410-000000000023', $c$SELECT id FROM public.campanhas$c$), '0');
SELECT pg_temp.esperar('meta_conectada diz se há pixel e token',
  (SELECT string_agg(nome || '=' || meta_conectada, ', ' ORDER BY nome) FROM public.campanhas
    WHERE unit_id = '00000000-0000-4000-8410-0000000000a0'),
  'Com token=true, Nova=false, Sem token=false');

-- ── 5. ia_agente_acoes: o gestor edita, o atendente não ─────────────────────
SELECT pg_temp.esperar('gestor grava ação do agente', pg_temp.como('authenticated',
  '00000000-0000-4000-8410-000000000022', $c$INSERT INTO public.ia_agente_acoes (agente_id, acao, nivel)
    VALUES ('00000000-0000-4000-8410-0000000000c1', 'mover_etapa', 'sugerir')$c$), '1');
SELECT pg_temp.esperar('gestor muda o nível', pg_temp.como('authenticated',
  '00000000-0000-4000-8410-000000000022', $c$UPDATE public.ia_agente_acoes SET nivel = 'executar'
    WHERE acao = 'mover_etapa'$c$), '1');
SELECT pg_temp.esperar('a trava continua: enviar_modelo em executar', pg_temp.como('authenticated',
  '00000000-0000-4000-8410-000000000022', $c$INSERT INTO public.ia_agente_acoes (agente_id, acao, nivel)
    VALUES ('00000000-0000-4000-8410-0000000000c1', 'enviar_modelo', 'executar')$c$), 'erro 42501');
SELECT pg_temp.esperar('atendente não vê nem muda as ações', pg_temp.como('authenticated',
  '00000000-0000-4000-8410-000000000021', $c$UPDATE public.ia_agente_acoes SET nivel = 'observar'$c$), '0');
SELECT pg_temp.esperar('gestor de outra unidade não grava no agente daqui', pg_temp.como('authenticated',
  '00000000-0000-4000-8410-000000000023', $c$INSERT INTO public.ia_agente_acoes (agente_id, acao, nivel)
    VALUES ('00000000-0000-4000-8410-0000000000c1', 'notificar', 'executar')$c$), 'erro 42501');

-- ── 6. buscar_campanha_por_utm ──────────────────────────────────────────────
SELECT pg_temp.esperar('a sessão não chama buscar_campanha_por_utm', pg_temp.como('authenticated',
  '00000000-0000-4000-8410-000000000022',
  $c$SELECT public.buscar_campanha_por_utm('00000000-0000-4000-8410-0000000000a0', 'x', 'y')$c$), 'erro 42501');
SELECT pg_temp.esperar('o servidor cria a campanha "Sem origem"', pg_temp.como('service_role', NULL,
  $c$SELECT public.buscar_campanha_por_utm('00000000-0000-4000-8410-0000000000b0', 'x', 'y')$c$), '1');
SELECT pg_temp.esperar('"Sem origem" ficou gravada',
  (SELECT count(*)::text FROM public.campanhas
    WHERE unit_id = '00000000-0000-4000-8410-0000000000b0' AND nome = 'Sem origem'), '1');
