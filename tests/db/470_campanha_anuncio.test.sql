-- Campanhas de marketing (migração 173): quem é da unidade lê, só o gestor
-- grava, o navegador não alcança o token da Meta nem muda a unidade; o lead
-- aponta para campanhas (FK) e o disparo vai para leads.disparo_id.

CREATE FUNCTION pg_temp.esperar(caso text, obtido text, esperado text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF obtido IS DISTINCT FROM esperado THEN
    RAISE EXCEPTION '%: esperado %, obtido %', caso, esperado, obtido;
  END IF;
END $$;

-- Roda o comando com o papel e o usuário dados e mantém o efeito. Devolve as
-- linhas afetadas ou o erro.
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
INSERT INTO public.tenants (id, nome) VALUES ('00000000-0000-4000-8470-0000000000f0', 'Rede Campanhas');
INSERT INTO public.units (id, tenant_id, nome, tipo) VALUES
  ('00000000-0000-4000-8470-0000000000a0', '00000000-0000-4000-8470-0000000000f0', 'Unidade A', 'clinica'),
  ('00000000-0000-4000-8470-0000000000b0', '00000000-0000-4000-8470-0000000000f0', 'Unidade B', 'clinica');

INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
  ('00000000-0000-4000-8470-000000000001', 'camp-atendente-a@teste.invalid', '{"full_name": "Atendente A"}'),
  ('00000000-0000-4000-8470-000000000002', 'camp-gestor-a@teste.invalid', '{"full_name": "Gestor A"}');
UPDATE public.profiles SET
  unit_id = '00000000-0000-4000-8470-0000000000a0',
  perfil  = CASE id WHEN '00000000-0000-4000-8470-000000000001' THEN 'atendente' ELSE 'gestor_unidade' END
 WHERE id IN ('00000000-0000-4000-8470-000000000001', '00000000-0000-4000-8470-000000000002');
INSERT INTO public.user_units (user_id, unit_id) VALUES
  ('00000000-0000-4000-8470-000000000001', '00000000-0000-4000-8470-0000000000a0'),
  ('00000000-0000-4000-8470-000000000002', '00000000-0000-4000-8470-0000000000a0');

INSERT INTO public.campanhas (id, unit_id, nome, plataforma, pixel_id, access_token_meta, meta_ad_ids) VALUES
  ('00000000-0000-4000-8470-0000000000c1', '00000000-0000-4000-8470-0000000000a0', 'Gripe A', 'meta', '123', 'segredo', '{111}'),
  ('00000000-0000-4000-8470-0000000000c2', '00000000-0000-4000-8470-0000000000b0', 'Gripe B', 'meta', NULL, NULL, '{}');

-- ── Leitura ──────────────────────────────────────────────────────────────────
SELECT pg_temp.esperar('atendente lê a campanha da unidade', pg_temp.como('authenticated',
  '00000000-0000-4000-8470-000000000001', $q$SELECT nome, meta_ad_ids, meta_conectada FROM public.campanhas WHERE unit_id = '00000000-0000-4000-8470-0000000000a0'$q$), '1');
SELECT pg_temp.esperar('atendente não lê campanha de outra unidade', pg_temp.como('authenticated',
  '00000000-0000-4000-8470-000000000001', $q$SELECT nome FROM public.campanhas WHERE unit_id = '00000000-0000-4000-8470-0000000000b0'$q$), '0');
SELECT pg_temp.esperar('atendente não lê o token da Meta', pg_temp.como('authenticated',
  '00000000-0000-4000-8470-000000000001', $q$SELECT access_token_meta FROM public.campanhas$q$), 'erro 42501');
SELECT pg_temp.esperar('gestor também não lê o token da Meta', pg_temp.como('authenticated',
  '00000000-0000-4000-8470-000000000002', $q$SELECT access_token_meta FROM public.campanhas$q$), 'erro 42501');
SELECT pg_temp.esperar('anon não lê campanhas', pg_temp.como('anon', NULL,
  $q$SELECT nome FROM public.campanhas$q$), 'erro 42501');
SELECT pg_temp.esperar('meta_conectada mostra pixel + token sem expor o token',
  (SELECT meta_conectada::text FROM public.campanhas WHERE id = '00000000-0000-4000-8470-0000000000c1'), 'true');

-- ── Escrita ──────────────────────────────────────────────────────────────────
SELECT pg_temp.esperar('atendente não edita campanha', pg_temp.como('authenticated',
  '00000000-0000-4000-8470-000000000001', $q$UPDATE public.campanhas SET nome = 'x' WHERE id = '00000000-0000-4000-8470-0000000000c1'$q$), '0');
SELECT pg_temp.esperar('gestor grava os ids de anúncio', pg_temp.como('authenticated',
  '00000000-0000-4000-8470-000000000002', $q$UPDATE public.campanhas SET meta_ad_ids = '{111,222}' WHERE id = '00000000-0000-4000-8470-0000000000c1'$q$), '1');
SELECT pg_temp.esperar('gestor não grava o token pelo navegador', pg_temp.como('authenticated',
  '00000000-0000-4000-8470-000000000002', $q$UPDATE public.campanhas SET access_token_meta = 'outro' WHERE id = '00000000-0000-4000-8470-0000000000c1'$q$), 'erro 42501');
SELECT pg_temp.esperar('gestor não muda a unidade da campanha', pg_temp.como('authenticated',
  '00000000-0000-4000-8470-000000000002', $q$UPDATE public.campanhas SET unit_id = '00000000-0000-4000-8470-0000000000b0' WHERE id = '00000000-0000-4000-8470-0000000000c1'$q$), 'erro 42501');
SELECT pg_temp.esperar('gestor cria campanha na unidade', pg_temp.como('authenticated',
  '00000000-0000-4000-8470-000000000002', $q$INSERT INTO public.campanhas (unit_id, nome, meta_ad_ids) VALUES ('00000000-0000-4000-8470-0000000000a0', 'Nova', '{333}')$q$), '1');
SELECT pg_temp.esperar('gestor não cria campanha em outra unidade', pg_temp.como('authenticated',
  '00000000-0000-4000-8470-000000000002', $q$INSERT INTO public.campanhas (unit_id, nome) VALUES ('00000000-0000-4000-8470-0000000000b0', 'Intrusa')$q$), 'erro 42501');
SELECT pg_temp.esperar('o token gravado continua lá',
  (SELECT access_token_meta FROM public.campanhas WHERE id = '00000000-0000-4000-8470-0000000000c1'), 'segredo');

-- ── Estrutura ────────────────────────────────────────────────────────────────
SELECT pg_temp.esperar('leads.campanha_id aponta para campanhas',
  (SELECT confrelid::regclass::text FROM pg_constraint WHERE conname = 'leads_campanha_id_fkey'), 'campanhas');
SELECT pg_temp.esperar('leads.disparo_id aponta para wa_campaigns',
  (SELECT c.confrelid::regclass::text FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
   WHERE c.conrelid = 'public.leads'::regclass AND c.contype = 'f' AND a.attname = 'disparo_id'), 'wa_campaigns');
SELECT pg_temp.esperar('lead_campanhas aceita a origem anuncio',
  (SELECT (pg_get_constraintdef(oid) LIKE '%anuncio%')::text FROM pg_constraint WHERE conname = 'lead_campanhas_origem_check'), 'true');
SELECT pg_temp.esperar('wa_messages.anuncio só aceita objeto',
  (SELECT (pg_get_constraintdef(oid) LIKE '%jsonb_typeof%')::text FROM pg_constraint WHERE conname = 'wa_messages_anuncio_objeto'), 'true');
SELECT pg_temp.esperar('a busca por id de anúncio usa o índice GIN',
  (SELECT count(*)::text FROM pg_indexes WHERE indexname = 'campanhas_meta_ad_ids' AND indexdef LIKE '%gin%'), '1');
