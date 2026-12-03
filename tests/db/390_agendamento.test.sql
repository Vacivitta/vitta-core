-- Agendamento e comparecimento (157): as colunas no negócio, a configuração por
-- funil e o tipo data_hora dos campos personalizados. Prefixo 8157.

CREATE FUNCTION pg_temp.esperar(caso text, obtido text, esperado text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF obtido IS DISTINCT FROM esperado THEN
    RAISE EXCEPTION '%: esperado %, obtido %', caso, esperado, obtido;
  END IF;
END $$;

-- Roda o comando com o papel e o usuário dados e MANTÉM o efeito.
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

CREATE FUNCTION pg_temp.id(n int) RETURNS uuid LANGUAGE sql AS $$
  SELECT ('00000000-0000-4000-8157-' || lpad(n::text, 12, '0'))::uuid
$$;
GRANT EXECUTE ON FUNCTION pg_temp.id(int) TO PUBLIC;

-- ── Fixtures ─────────────────────────────────────────────────────────────────
INSERT INTO public.tenants (id, nome) VALUES ('00000000-0000-4000-8157-0000000000f0', 'Rede 157');
INSERT INTO public.units (id, tenant_id, nome, tipo) VALUES
  ('00000000-0000-4000-8157-0000000000a0', '00000000-0000-4000-8157-0000000000f0', 'Unidade 157', 'clinica'),
  ('00000000-0000-4000-8157-0000000000b0', '00000000-0000-4000-8157-0000000000f0', 'Outra 157', 'clinica');
INSERT INTO public.funnels (id, nome, unit_id) VALUES
  ('00000000-0000-4000-8157-0000000000d0', 'Funil 157', '00000000-0000-4000-8157-0000000000a0'),
  ('00000000-0000-4000-8157-0000000000d1', 'Outro funil 157', '00000000-0000-4000-8157-0000000000a0');
INSERT INTO public.funnel_stages (id, funnel_id, nome, ordem, unit_id) VALUES
  ('00000000-0000-4000-8157-0000000000e0', '00000000-0000-4000-8157-0000000000d0', 'Agendado', 2, '00000000-0000-4000-8157-0000000000a0'),
  ('00000000-0000-4000-8157-0000000000e1', '00000000-0000-4000-8157-0000000000d1', 'Etapa do outro funil', 1, '00000000-0000-4000-8157-0000000000a0');
INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
  ('00000000-0000-4000-8157-000000000001', 'ag-gestor@teste.invalid', '{"full_name": "Gestor"}'),
  ('00000000-0000-4000-8157-000000000002', 'ag-atendente@teste.invalid', '{"full_name": "Atendente"}'),
  ('00000000-0000-4000-8157-000000000003', 'ag-outra@teste.invalid', '{"full_name": "Outra"}');
UPDATE public.profiles SET
  unit_id = CASE id WHEN '00000000-0000-4000-8157-000000000003' THEN '00000000-0000-4000-8157-0000000000b0'::uuid
                    ELSE '00000000-0000-4000-8157-0000000000a0'::uuid END,
  perfil  = CASE id WHEN '00000000-0000-4000-8157-000000000002' THEN 'atendente' ELSE 'gestor_unidade' END
 WHERE id::text LIKE '00000000-0000-4000-8157-00000000000_';
INSERT INTO public.user_units (user_id, unit_id) VALUES
  ('00000000-0000-4000-8157-000000000001', '00000000-0000-4000-8157-0000000000a0'),
  ('00000000-0000-4000-8157-000000000002', '00000000-0000-4000-8157-0000000000a0'),
  ('00000000-0000-4000-8157-000000000003', '00000000-0000-4000-8157-0000000000b0');
INSERT INTO public.leads (id, nome, telefone, funnel_id, stage_id, unit_id) VALUES
  ('00000000-0000-4000-8157-000000000101', 'Agendada', '(31) 98888-0001', '00000000-0000-4000-8157-0000000000d0',
   '00000000-0000-4000-8157-0000000000e0', '00000000-0000-4000-8157-0000000000a0');

-- ── As colunas do negócio ────────────────────────────────────────────────────
SELECT pg_temp.esperar('a coluna de agendamento começa vazia',
  (SELECT coalesce(agendado_para::text, '-') || ' | ' || coalesce(compareceu::text, '-')
     FROM public.leads WHERE id = pg_temp.id(101)), '- | -');

SELECT pg_temp.esperar('atendente da unidade agenda o paciente',
  pg_temp.como('authenticated', '00000000-0000-4000-8157-000000000002',
    $c$UPDATE public.leads SET agendado_para = '2026-12-04T17:00:00Z' WHERE id = pg_temp.id(101)$c$), '1');
SELECT pg_temp.esperar('o agendamento gravado é o instante pedido',
  (SELECT to_char(agendado_para AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') FROM public.leads WHERE id = pg_temp.id(101)),
  '2026-12-04 17:00');

SELECT pg_temp.esperar('usuário de outra unidade não agenda',
  pg_temp.como('authenticated', '00000000-0000-4000-8157-000000000003',
    $c$UPDATE public.leads SET agendado_para = '2026-12-05T17:00:00Z' WHERE id = pg_temp.id(101)$c$), '0');

SELECT pg_temp.esperar('compareceu é gravado',
  pg_temp.como('authenticated', '00000000-0000-4000-8157-000000000002',
    $c$UPDATE public.leads SET compareceu = true WHERE id = pg_temp.id(101)$c$), '1');
SELECT pg_temp.esperar('compareceu marcado',
  (SELECT compareceu::text FROM public.leads WHERE id = pg_temp.id(101)), 'true');

-- Reagendar zera o comparecimento: a visita anterior não vale para a nova data
SELECT pg_temp.esperar('reagendar zera o comparecimento',
  pg_temp.como('authenticated', '00000000-0000-4000-8157-000000000002',
    $c$UPDATE public.leads SET agendado_para = '2026-12-06T17:00:00Z' WHERE id = pg_temp.id(101)$c$), '1');
SELECT pg_temp.esperar('compareceu voltou a ser indeciso',
  (SELECT coalesce(compareceu::text, '-') FROM public.leads WHERE id = pg_temp.id(101)), '-');

-- Quem agenda e já marca compareceu na mesma escrita manda no comparecimento
SELECT pg_temp.esperar('agendar e marcar compareceu na mesma escrita',
  pg_temp.como('authenticated', '00000000-0000-4000-8157-000000000002',
    $c$UPDATE public.leads SET agendado_para = '2026-12-07T17:00:00Z', compareceu = true WHERE id = pg_temp.id(101)$c$), '1');
SELECT pg_temp.esperar('compareceu da mesma escrita vale',
  (SELECT compareceu::text FROM public.leads WHERE id = pg_temp.id(101)), 'true');

-- ── A configuração do funil ──────────────────────────────────────────────────
-- A policy de funnels só deixa gestor (ou admin global) atualizar a linha: um
-- atendente não chega nem a ver a linha na hora de atualizar (0 linhas, sem erro).
SELECT pg_temp.esperar('atendente não muda a configuração do funil',
  pg_temp.como('authenticated', '00000000-0000-4000-8157-000000000002',
    $c$UPDATE public.funnels SET config = '{"rotulo_agendamento": "Data"}'
        WHERE id = '00000000-0000-4000-8157-0000000000d0'$c$), '0');
SELECT pg_temp.esperar('a configuração ficou como estava',
  (SELECT config::text FROM public.funnels WHERE id = '00000000-0000-4000-8157-0000000000d0'), '{}');
SELECT pg_temp.esperar('gestor de outra unidade não mexe na configuração',
  pg_temp.como('authenticated', '00000000-0000-4000-8157-000000000003',
    $c$UPDATE public.funnels SET config = '{"rotulo_agendamento": "Data"}'
        WHERE id = '00000000-0000-4000-8157-0000000000d0'$c$), '0');
SELECT pg_temp.esperar('o servidor mexe na configuração',
  pg_temp.como('service_role', NULL,
    $c$UPDATE public.funnels SET config = '{"rotulo_agendamento": "Servidor"}'
        WHERE id = '00000000-0000-4000-8157-0000000000d0'$c$), '1');
SELECT pg_temp.esperar('a configuração do servidor ficou',
  (SELECT config->>'rotulo_agendamento' FROM public.funnels WHERE id = '00000000-0000-4000-8157-0000000000d0'),
  'Servidor');

SELECT pg_temp.esperar('gestor configura o agendamento do funil',
  pg_temp.como('authenticated', '00000000-0000-4000-8157-000000000001',
    $c$UPDATE public.funnels SET config = jsonb_build_object(
         'rotulo_agendamento', 'Próxima dose',
         'etapa_agendamento', '00000000-0000-4000-8157-0000000000e0',
         'comparecimento_obrigatorio', true,
         'antecedencia_dias', 1)
       WHERE id = '00000000-0000-4000-8157-0000000000d0'$c$), '1');
SELECT pg_temp.esperar('a configuração gravada é a pedida',
  (SELECT config->>'rotulo_agendamento' || ' | ' || (config->>'comparecimento_obrigatorio')
          || ' | ' || (config->>'antecedencia_dias')
     FROM public.funnels WHERE id = '00000000-0000-4000-8157-0000000000d0'),
  'Próxima dose | true | 1');

SELECT pg_temp.esperar('etapa de agendamento de outro funil é recusada',
  pg_temp.como('authenticated', '00000000-0000-4000-8157-000000000001',
    $c$UPDATE public.funnels SET config = jsonb_build_object(
         'etapa_agendamento', '00000000-0000-4000-8157-0000000000e1')
       WHERE id = '00000000-0000-4000-8157-0000000000d0'$c$), 'erro 23514');
SELECT pg_temp.esperar('antecedencia fora de 0 a 30 é recusada',
  pg_temp.como('authenticated', '00000000-0000-4000-8157-000000000001',
    $c$UPDATE public.funnels SET config = jsonb_build_object('antecedencia_dias', 90)
       WHERE id = '00000000-0000-4000-8157-0000000000d0'$c$), 'erro 23514');
SELECT pg_temp.esperar('rótulo vazio é recusado',
  pg_temp.como('authenticated', '00000000-0000-4000-8157-000000000001',
    $c$UPDATE public.funnels SET config = jsonb_build_object('rotulo_agendamento', '  ')
       WHERE id = '00000000-0000-4000-8157-0000000000d0'$c$), 'erro 23514');
SELECT pg_temp.esperar('a configuração continua a última válida',
  (SELECT config->>'rotulo_agendamento' FROM public.funnels WHERE id = '00000000-0000-4000-8157-0000000000d0'),
  'Próxima dose');

-- ── O tipo data_hora ─────────────────────────────────────────────────────────
SELECT pg_temp.esperar('data_hora aceita o instante em ISO',
  public.campo_valor_valido('data_hora', NULL, '"2026-12-04T17:00:00.000Z"'::jsonb)::text, 'true');
SELECT pg_temp.esperar('data_hora aceita instante com fuso',
  public.campo_valor_valido('data_hora', NULL, '"2026-12-04T14:00:00-03:00"'::jsonb)::text, 'true');
SELECT pg_temp.esperar('data_hora recusa data sem hora',
  public.campo_valor_valido('data_hora', NULL, '"2026-12-04"'::jsonb)::text, 'false');
SELECT pg_temp.esperar('data_hora recusa instante sem fuso',
  public.campo_valor_valido('data_hora', NULL, '"2026-12-04T17:00:00"'::jsonb)::text, 'false');
SELECT pg_temp.esperar('data continua recusando data com hora',
  public.campo_valor_valido('data', NULL, '"2026-12-04T17:00:00.000Z"'::jsonb)::text, 'false');

INSERT INTO public.campos_lead (unit_id, funnel_id, chave, rotulo, tipo) VALUES
  ('00000000-0000-4000-8157-0000000000a0', '00000000-0000-4000-8157-0000000000d0', 'proxima_dose', 'Próxima dose', 'data_hora');

SELECT pg_temp.esperar('campo de data com hora aceita o instante',
  pg_temp.como('authenticated', '00000000-0000-4000-8157-000000000002',
    $c$UPDATE public.leads SET campos = jsonb_build_object('proxima_dose', '2026-12-04T17:00:00.000Z')
       WHERE id = pg_temp.id(101)$c$), '1');
SELECT pg_temp.esperar('o valor do campo foi gravado',
  (SELECT campos->>'proxima_dose' FROM public.leads WHERE id = pg_temp.id(101)), '2026-12-04T17:00:00.000Z');
SELECT pg_temp.esperar('campo de data com hora recusa data sem hora',
  pg_temp.como('authenticated', '00000000-0000-4000-8157-000000000002',
    $c$UPDATE public.leads SET campos = jsonb_build_object('proxima_dose', '2026-12-04')
       WHERE id = pg_temp.id(101)$c$), 'erro 23514');
SELECT pg_temp.esperar('o valor anterior do campo ficou',
  (SELECT campos->>'proxima_dose' FROM public.leads WHERE id = pg_temp.id(101)), '2026-12-04T17:00:00.000Z');

-- ── O quadro vê o agendamento ────────────────────────────────────────────────
SELECT pg_temp.esperar('o kanban traz o agendamento e o comparecimento',
  (SELECT to_char(agendado_para AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') || ' | ' || compareceu::text
     FROM public.leads_kanban WHERE id = pg_temp.id(101)),
  '2026-12-07 17:00 | true');
SELECT pg_temp.esperar('o kanban segue com as demais colunas',
  (SELECT (stage_nome || ' | ' || funnel_nome || ' | ' || status) FROM public.leads_kanban WHERE id = pg_temp.id(101)),
  'Agendado | Funil 157 | aberto');

-- ── Comparecimento obrigatório (funil que exige) ────────────────────────────
INSERT INTO public.funnel_stages (id, funnel_id, nome, ordem, unit_id, resultado) VALUES
  ('00000000-0000-4000-8157-0000000000e2', '00000000-0000-4000-8157-0000000000d0', 'Ganho', 5,
   '00000000-0000-4000-8157-0000000000a0', 'ganho');

SELECT pg_temp.esperar('funil sem exigência: entra em ganho sem comparecimento',
  pg_temp.como('authenticated', '00000000-0000-4000-8157-000000000002',
    $c$UPDATE public.leads SET stage_id = '00000000-0000-4000-8157-0000000000e2' WHERE id = pg_temp.id(101)$c$), '1');

UPDATE public.funnels SET config = jsonb_build_object('comparecimento_obrigatorio', true)
 WHERE id = '00000000-0000-4000-8157-0000000000d0';

-- Reagendar zera o comparecimento (como o app faz): o negócio volta a não ter resposta
SELECT pg_temp.esperar('reagendar deixa o comparecimento sem resposta',
  pg_temp.como('authenticated', '00000000-0000-4000-8157-000000000002',
    $c$UPDATE public.leads SET agendado_para = '2026-12-09T17:00:00Z' WHERE id = pg_temp.id(101)$c$), '1');
SELECT pg_temp.esperar('o comparecimento voltou a ser indeciso',
  (SELECT coalesce(compareceu::text, '-') FROM public.leads WHERE id = pg_temp.id(101)), '-');

SELECT pg_temp.esperar('o negócio volta para a etapa agendada',
  pg_temp.como('authenticated', '00000000-0000-4000-8157-000000000002',
    $c$UPDATE public.leads SET stage_id = '00000000-0000-4000-8157-0000000000e0' WHERE id = pg_temp.id(101)$c$), '1');

SELECT pg_temp.esperar('funil que exige comparecimento barra o ganho sem resposta',
  pg_temp.como('authenticated', '00000000-0000-4000-8157-000000000002',
    $c$UPDATE public.leads SET stage_id = '00000000-0000-4000-8157-0000000000e2' WHERE id = pg_temp.id(101)$c$), 'erro 23514');
SELECT pg_temp.esperar('o negócio não foi para o ganho',
  (SELECT stage_nome FROM public.leads_kanban WHERE id = pg_temp.id(101)), 'Agendado');

SELECT pg_temp.esperar('comparecimento respondido é gravado',
  pg_temp.como('authenticated', '00000000-0000-4000-8157-000000000002',
    $c$UPDATE public.leads SET compareceu = true WHERE id = pg_temp.id(101)$c$), '1');
SELECT pg_temp.esperar('com comparecimento respondido, entra em ganho',
  pg_temp.como('authenticated', '00000000-0000-4000-8157-000000000002',
    $c$UPDATE public.leads SET stage_id = '00000000-0000-4000-8157-0000000000e2' WHERE id = pg_temp.id(101)$c$), '1');
SELECT pg_temp.esperar('o negócio ganho ficou com comparecimento',
  (SELECT compareceu::text || ' | ' || status FROM public.leads WHERE id = pg_temp.id(101)), 'true | ganho');

-- ── A etapa de retorno também é deste funil ──────────────────────────────────
SELECT pg_temp.esperar('etapa de retorno de outro funil é recusada',
  pg_temp.como('authenticated', '00000000-0000-4000-8157-000000000001',
    $c$UPDATE public.funnels SET config = jsonb_build_object(
         'etapa_retorno', '00000000-0000-4000-8157-0000000000e1')
       WHERE id = '00000000-0000-4000-8157-0000000000d0'$c$), 'erro 23514');
SELECT pg_temp.esperar('etapa de retorno deste funil é aceita',
  pg_temp.como('authenticated', '00000000-0000-4000-8157-000000000001',
    $c$UPDATE public.funnels SET config = jsonb_build_object(
         'etapa_retorno', '00000000-0000-4000-8157-0000000000e0')
       WHERE id = '00000000-0000-4000-8157-0000000000d0'$c$), '1');
