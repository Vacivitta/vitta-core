-- Testes da migração 170 (API de integração): quem lê tokens, webhooks e
-- entregas; o navegador nunca lê o hash nem o segredo, e nunca grava.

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
  SELECT ('00000000-0000-4000-8440-' || lpad(n::text, 12, '0'))::uuid
$$;

-- Unidade A (atendente 21, gestor 22) e unidade B (gestor 23)
INSERT INTO public.tenants (id, nome) VALUES (pg_temp.id(900), 'Rede 170');
INSERT INTO public.units (id, tenant_id, nome, tipo) VALUES
  (pg_temp.id(1), pg_temp.id(900), 'Unidade 170-A', 'clinica'),
  (pg_temp.id(2), pg_temp.id(900), 'Unidade 170-B', 'clinica');
INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
  (pg_temp.id(21), 'c170-atendente@teste.invalid', '{"full_name": "Atendente"}'),
  (pg_temp.id(22), 'c170-gestor-a@teste.invalid', '{"full_name": "Gestor A"}'),
  (pg_temp.id(23), 'c170-gestor-b@teste.invalid', '{"full_name": "Gestor B"}');
UPDATE public.profiles SET
  unit_id = CASE id WHEN pg_temp.id(23) THEN pg_temp.id(2) ELSE pg_temp.id(1) END,
  perfil  = CASE id WHEN pg_temp.id(21) THEN 'atendente' ELSE 'gestor_unidade' END
 WHERE id IN (pg_temp.id(21), pg_temp.id(22), pg_temp.id(23));
INSERT INTO public.user_units (user_id, unit_id) VALUES
  (pg_temp.id(21), pg_temp.id(1)), (pg_temp.id(22), pg_temp.id(1)), (pg_temp.id(23), pg_temp.id(2));

INSERT INTO public.api_tokens (id, user_id, unit_id, nome, prefixo, hash) VALUES
  (pg_temp.id(31), pg_temp.id(22), pg_temp.id(1), 'ERP', 'vd_abcdefg', repeat('a', 64)),
  (pg_temp.id(32), pg_temp.id(21), pg_temp.id(1), 'Planilha', 'vd_hijklmn', repeat('b', 64));
INSERT INTO public.webhooks_saida (id, unit_id, nome, url, eventos, segredo) VALUES
  (pg_temp.id(41), pg_temp.id(1), 'ERP', 'https://exemplo.invalid/x', ARRAY['lead_ganho'], 'v1:cifrado');
INSERT INTO public.webhook_entregas (webhook_id, unit_id, evento, payload) VALUES
  (pg_temp.id(41), pg_temp.id(1), 'lead_ganho', '{"evento":"lead_ganho"}');

-- ── Tokens: cada um lê os seus, sem o hash ──────────────────────────────────
SELECT pg_temp.esperar('o gestor lê o próprio token',
  pg_temp.como('authenticated', pg_temp.id(22), 'SELECT id, nome, prefixo FROM public.api_tokens'), '1');
SELECT pg_temp.esperar('o atendente lê só o dele, não o do gestor',
  pg_temp.como('authenticated', pg_temp.id(21), format('SELECT id FROM public.api_tokens WHERE id = %L', pg_temp.id(31))), '0');
SELECT pg_temp.esperar('ninguém lê o hash pelo navegador',
  pg_temp.como('authenticated', pg_temp.id(22), 'SELECT hash FROM public.api_tokens'), 'erro 42501');
SELECT pg_temp.esperar('o navegador não cria token',
  pg_temp.como('authenticated', pg_temp.id(22), format(
    $c$INSERT INTO public.api_tokens (user_id, unit_id, nome, prefixo, hash) VALUES (%L, %L, 'x', 'vd_xxxxxxx', %L)$c$,
    pg_temp.id(22), pg_temp.id(1), repeat('c', 64))), 'erro 42501');
SELECT pg_temp.esperar('o navegador não revoga nem reativa token',
  pg_temp.como('authenticated', pg_temp.id(22), 'UPDATE public.api_tokens SET revogado_em = NULL'), 'erro 42501');
SELECT pg_temp.esperar('anon não lê tokens',
  pg_temp.como('anon', pg_temp.id(22), 'SELECT id FROM public.api_tokens'), 'erro 42501');

-- ── Webhooks: só o gestor da unidade, sem o segredo ─────────────────────────
SELECT pg_temp.esperar('gestor lê os webhooks da unidade',
  pg_temp.como('authenticated', pg_temp.id(22), 'SELECT id, url, eventos FROM public.webhooks_saida'), '1');
SELECT pg_temp.esperar('atendente não lê webhooks',
  pg_temp.como('authenticated', pg_temp.id(21), 'SELECT id FROM public.webhooks_saida'), '0');
SELECT pg_temp.esperar('gestor de outra unidade não lê webhooks',
  pg_temp.como('authenticated', pg_temp.id(23), 'SELECT id FROM public.webhooks_saida'), '0');
SELECT pg_temp.esperar('ninguém lê o segredo pelo navegador',
  pg_temp.como('authenticated', pg_temp.id(22), 'SELECT segredo FROM public.webhooks_saida'), 'erro 42501');
SELECT pg_temp.esperar('o navegador não muda a url do webhook',
  pg_temp.como('authenticated', pg_temp.id(22), $c$UPDATE public.webhooks_saida SET url = 'https://outro.invalid'$c$), 'erro 42501');

-- ── Entregas: o gestor da unidade lê o histórico; ninguém grava ─────────────
SELECT pg_temp.esperar('gestor lê as entregas da unidade',
  pg_temp.como('authenticated', pg_temp.id(22), 'SELECT id FROM public.webhook_entregas'), '1');
SELECT pg_temp.esperar('atendente não lê entregas',
  pg_temp.como('authenticated', pg_temp.id(21), 'SELECT id FROM public.webhook_entregas'), '0');
SELECT pg_temp.esperar('gestor de outra unidade não lê entregas',
  pg_temp.como('authenticated', pg_temp.id(23), 'SELECT id FROM public.webhook_entregas'), '0');
SELECT pg_temp.esperar('o navegador não enfileira entrega',
  pg_temp.como('authenticated', pg_temp.id(22), format(
    $c$INSERT INTO public.webhook_entregas (webhook_id, unit_id, evento, payload) VALUES (%L, %L, 'lead_ganho', '{}')$c$,
    pg_temp.id(41), pg_temp.id(1))), 'erro 42501');

-- ── Restrições ──────────────────────────────────────────────────────────────
DO $$
BEGIN
  BEGIN
    INSERT INTO public.webhooks_saida (unit_id, nome, url, eventos, segredo)
    VALUES (pg_temp.id(1), 'http', 'http://exemplo.invalid', ARRAY['lead_ganho'], 'x');
    RAISE EXCEPTION 'aceitou url sem https';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.api_tokens (user_id, unit_id, nome, prefixo, hash)
    VALUES (pg_temp.id(22), pg_temp.id(1), 'x', 'vd_xxxxxxx', 'nao-e-hash');
    RAISE EXCEPTION 'aceitou hash fora do formato';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;
