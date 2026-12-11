-- Testes da migração 161 (campanhas): quem lê a origem do lead, a fila da
-- Meta e as funções de atribuição.

CREATE FUNCTION pg_temp.esperar(caso text, obtido text, esperado text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF obtido IS DISTINCT FROM esperado THEN
    RAISE EXCEPTION '%: esperado %, obtido %', caso, esperado, obtido;
  END IF;
END $$;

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
  SELECT ('00000000-0000-4000-8430-' || lpad(n::text, 12, '0'))::uuid
$$;

-- Unidade A (atendente 21, gestor 22) e unidade B (gestor 23)
INSERT INTO public.tenants (id, nome) VALUES (pg_temp.id(900), 'Rede 161');
INSERT INTO public.units (id, tenant_id, nome, tipo) VALUES
  (pg_temp.id(1), pg_temp.id(900), 'Unidade 161-A', 'clinica'),
  (pg_temp.id(2), pg_temp.id(900), 'Unidade 161-B', 'clinica');
INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
  (pg_temp.id(21), 'c161-atendente@teste.invalid', '{"full_name": "Atendente"}'),
  (pg_temp.id(22), 'c161-gestor-a@teste.invalid', '{"full_name": "Gestor A"}'),
  (pg_temp.id(23), 'c161-gestor-b@teste.invalid', '{"full_name": "Gestor B"}');
UPDATE public.profiles SET
  unit_id = CASE id WHEN pg_temp.id(23) THEN pg_temp.id(2) ELSE pg_temp.id(1) END,
  perfil  = CASE id WHEN pg_temp.id(21) THEN 'atendente' ELSE 'gestor_unidade' END
 WHERE id IN (pg_temp.id(21), pg_temp.id(22), pg_temp.id(23));
INSERT INTO public.user_units (user_id, unit_id) VALUES
  (pg_temp.id(21), pg_temp.id(1)), (pg_temp.id(22), pg_temp.id(1)), (pg_temp.id(23), pg_temp.id(2));

INSERT INTO public.funnels (id, nome, unit_id) VALUES (pg_temp.id(11), 'Funil 161', pg_temp.id(1));
INSERT INTO public.funnel_stages (id, funnel_id, nome, ordem, unit_id) VALUES (pg_temp.id(12), pg_temp.id(11), 'Novo', 0, pg_temp.id(1));
INSERT INTO public.campanhas (id, unit_id, nome) VALUES (pg_temp.id(31), pg_temp.id(1), 'Campanha A');
INSERT INTO public.leads (id, nome, funnel_id, stage_id, unit_id, campanha_id)
VALUES (pg_temp.id(101), 'Lead 161', pg_temp.id(11), pg_temp.id(12), pg_temp.id(1), pg_temp.id(31));
INSERT INTO public.lead_campanhas (lead_id, campanha_id, origem, fbclid)
VALUES (pg_temp.id(101), pg_temp.id(31), 'utm', 'fbclid-secreto');
INSERT INTO public.meta_eventos_fila (unit_id, evento_tipo, campanha_id, payload)
VALUES (pg_temp.id(1), 'lead', pg_temp.id(31), '{"event_name":"Lead"}');

-- ── Origem do lead: a unidade lê, a outra não; ninguém grava pelo navegador ─
SELECT pg_temp.esperar('atendente da unidade lê a origem do lead',
  pg_temp.como('authenticated', pg_temp.id(21), 'SELECT * FROM public.lead_campanhas'), '1');
SELECT pg_temp.esperar('gestor de outra unidade não lê a origem do lead',
  pg_temp.como('authenticated', pg_temp.id(23), 'SELECT * FROM public.lead_campanhas'), '0');
SELECT pg_temp.esperar('o navegador não grava origem do lead', pg_temp.como('authenticated', pg_temp.id(22),
  format($c$INSERT INTO public.lead_campanhas (lead_id, origem) VALUES (%L, 'direto')$c$, pg_temp.id(101))), 'erro 42501');

-- ── Campanhas: só o gestor da unidade ───────────────────────────────────────
SELECT pg_temp.esperar('gestor lê as campanhas da unidade',
  pg_temp.como('authenticated', pg_temp.id(22), 'SELECT id, nome FROM public.campanhas'), '1');
SELECT pg_temp.esperar('atendente não lê campanhas',
  pg_temp.como('authenticated', pg_temp.id(21), 'SELECT id, nome FROM public.campanhas'), '0');
SELECT pg_temp.esperar('gestor de outra unidade não lê campanhas',
  pg_temp.como('authenticated', pg_temp.id(23), 'SELECT id, nome FROM public.campanhas'), '0');

-- ── Fila da Meta: só o servidor ─────────────────────────────────────────────
SELECT pg_temp.esperar('gestor não lê a fila da Meta',
  pg_temp.como('authenticated', pg_temp.id(22), 'SELECT * FROM public.meta_eventos_fila'), 'erro 42501');
SELECT pg_temp.esperar('anon não lê a fila da Meta',
  pg_temp.como('anon', NULL, 'SELECT * FROM public.meta_eventos_fila'), 'erro 42501');

-- ── Funções de atribuição: só o servidor ────────────────────────────────────
SELECT pg_temp.esperar('atribuir_campanha_lead fechada para authenticated',
  has_function_privilege('authenticated', 'public.atribuir_campanha_lead(uuid, uuid, text, text, text, jsonb)', 'EXECUTE')::text, 'false');
SELECT pg_temp.esperar('marcar_meta_eventos_expirados fechada para authenticated',
  has_function_privilege('authenticated', 'public.marcar_meta_eventos_expirados()', 'EXECUTE')::text, 'false');
SELECT pg_temp.esperar('buscar_campanha_por_utm cria "Sem origem" (VOLATILE)',
  (SELECT (public.buscar_campanha_por_utm(pg_temp.id(1), NULL, NULL) IS NOT NULL)::text), 'true');
