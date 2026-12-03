-- Eventos do negócio (154): arquivar e desarquivar ficam em lead_eventos, com
-- motivo e autor; só o trigger grava; cada unidade lê só os seus. Prefixo 8154.

INSERT INTO public.tenants (id, nome) VALUES ('00000000-0000-4000-8154-0000000000f0', 'Rede 154');
INSERT INTO public.units (id, tenant_id, nome, tipo) VALUES
  ('00000000-0000-4000-8154-0000000000a0', '00000000-0000-4000-8154-0000000000f0', 'Unidade 154 A', 'clinica'),
  ('00000000-0000-4000-8154-0000000000b0', '00000000-0000-4000-8154-0000000000f0', 'Unidade 154 B', 'clinica');
INSERT INTO public.funnels (id, nome, unit_id) VALUES
  ('00000000-0000-4000-8154-0000000000d0', 'Funil 154 A', '00000000-0000-4000-8154-0000000000a0');
INSERT INTO public.funnel_stages (id, funnel_id, nome, ordem, unit_id) VALUES
  ('00000000-0000-4000-8154-0000000000e0', '00000000-0000-4000-8154-0000000000d0', 'Novo', 0, '00000000-0000-4000-8154-0000000000a0');
INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
  ('00000000-0000-4000-8154-000000000001', 'membro154a@teste.invalid', '{"full_name": "Membro A"}'),
  ('00000000-0000-4000-8154-000000000002', 'membro154b@teste.invalid', '{"full_name": "Membro B"}');
INSERT INTO public.user_units (user_id, unit_id) VALUES
  ('00000000-0000-4000-8154-000000000001', '00000000-0000-4000-8154-0000000000a0'),
  ('00000000-0000-4000-8154-000000000002', '00000000-0000-4000-8154-0000000000b0');
INSERT INTO public.leads (id, nome, funnel_id, stage_id, unit_id) VALUES
  ('00000000-0000-4000-8154-000000000101', 'Sócio', '00000000-0000-4000-8154-0000000000d0',
   '00000000-0000-4000-8154-0000000000e0', '00000000-0000-4000-8154-0000000000a0'),
  ('00000000-0000-4000-8154-000000000102', 'Sócio duplicado', '00000000-0000-4000-8154-0000000000d0',
   '00000000-0000-4000-8154-0000000000e0', '00000000-0000-4000-8154-0000000000a0');

-- Roda o comando com o papel e o usuário dados e MANTÉM o efeito; devolve as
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

CREATE FUNCTION pg_temp.eventos() RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(concat_ws(' | ', e.tipo, coalesce(e.detalhe, '-'),
                                       CASE WHEN e.autor_id IS NULL THEN 'sistema' ELSE right(e.autor_id::text, 1) END),
                             ' ; ' ORDER BY e.criado_em, e.id), '')
    FROM public.lead_eventos e WHERE e.lead_id = '00000000-0000-4000-8154-000000000101'
$$;

DO $$
DECLARE r text;
BEGIN
  -- 1. A pessoa arquiva como Funcionário
  r := pg_temp.como('authenticated', '00000000-0000-4000-8154-000000000001',
    $c$UPDATE public.leads SET arquivado_em = now(), arquivado_motivo = 'Funcionário: sócio' WHERE id = '00000000-0000-4000-8154-000000000101'$c$);
  IF r <> '1' THEN RAISE EXCEPTION 'arquivar como membro deveria afetar 1 linha (obtido %)', r; END IF;
  IF pg_temp.eventos() <> 'arquivado | Funcionário: sócio | 1' THEN
    RAISE EXCEPTION 'arquivar deveria gerar 1 evento com motivo e autor (obtido %)', pg_temp.eventos();
  END IF;

  -- 2. Trocar o motivo de um arquivado gera outro evento
  r := pg_temp.como('authenticated', '00000000-0000-4000-8154-000000000001',
    $c$UPDATE public.leads SET arquivado_motivo = 'Spam' WHERE id = '00000000-0000-4000-8154-000000000101'$c$);
  IF pg_temp.eventos() <> 'arquivado | Funcionário: sócio | 1 ; arquivado | Spam | 1' THEN
    RAISE EXCEPTION 'trocar o motivo deveria gerar um evento (obtido %)', pg_temp.eventos();
  END IF;

  -- 3. Outro campo do lead não gera evento
  UPDATE public.leads SET nome = 'Sócio X' WHERE id = '00000000-0000-4000-8154-000000000101';
  IF (SELECT count(*) FROM public.lead_eventos WHERE lead_id = '00000000-0000-4000-8154-000000000101') <> 2 THEN
    RAISE EXCEPTION 'mudar o nome não deveria gerar evento';
  END IF;

  -- 4. O servidor desarquiva (mensagem recebida): evento sem autor, com o motivo que tinha
  UPDATE public.leads SET arquivado_em = NULL WHERE id = '00000000-0000-4000-8154-000000000101';
  IF pg_temp.eventos() NOT LIKE '% ; desarquivado | Spam | sistema' THEN
    RAISE EXCEPTION 'desarquivar deveria gerar evento do sistema com o motivo anterior (obtido %)', pg_temp.eventos();
  END IF;

  -- 5. Leitura: a unidade do lead vê os 3; a outra unidade não vê nenhum
  r := pg_temp.como('authenticated', '00000000-0000-4000-8154-000000000001',
    $c$SELECT 1 FROM public.lead_eventos WHERE lead_id = '00000000-0000-4000-8154-000000000101'$c$);
  IF r <> '3' THEN RAISE EXCEPTION 'membro da unidade deveria ler 3 eventos (obtido %)', r; END IF;
  r := pg_temp.como('authenticated', '00000000-0000-4000-8154-000000000002',
    $c$SELECT 1 FROM public.lead_eventos WHERE lead_id = '00000000-0000-4000-8154-000000000101'$c$);
  IF r <> '0' THEN RAISE EXCEPTION 'outra unidade não deveria ler eventos (obtido %)', r; END IF;

  -- 6. Ninguém grava evento pela API
  r := pg_temp.como('authenticated', '00000000-0000-4000-8154-000000000001',
    $c$INSERT INTO public.lead_eventos (lead_id, unit_id, tipo) VALUES ('00000000-0000-4000-8154-000000000101', '00000000-0000-4000-8154-0000000000a0', 'arquivado')$c$);
  IF r NOT LIKE 'erro %' THEN RAISE EXCEPTION 'inserir evento pela API deveria falhar (obtido %)', r; END IF;
  r := pg_temp.como('authenticated', '00000000-0000-4000-8154-000000000001',
    $c$DELETE FROM public.lead_eventos WHERE lead_id = '00000000-0000-4000-8154-000000000101'$c$);
  IF r NOT LIKE 'erro %' THEN RAISE EXCEPTION 'apagar evento pela API deveria falhar (obtido %)', r; END IF;

  IF has_function_privilege('authenticated', 'public.fn_lead_evento_arquivo()', 'EXECUTE') THEN
    RAISE EXCEPTION 'fn_lead_evento_arquivo não deveria ser executável por authenticated';
  END IF;

  -- 7. Mesclar leva os eventos do lead removido para o mantido
  UPDATE public.leads SET arquivado_em = now(), arquivado_motivo = 'Duplicado' WHERE id = '00000000-0000-4000-8154-000000000102';
  r := pg_temp.como('service_role', NULL,
    $c$SELECT public.mesclar_leads('00000000-0000-4000-8154-000000000101', '00000000-0000-4000-8154-000000000102')$c$);
  IF r <> '1' THEN RAISE EXCEPTION 'mesclar como service_role deveria funcionar (obtido %)', r; END IF;
  IF (SELECT count(*) FROM public.lead_eventos WHERE lead_id = '00000000-0000-4000-8154-000000000101') <> 4 THEN
    RAISE EXCEPTION 'o evento do lead removido deveria ir para o mantido (obtido % eventos)',
      (SELECT count(*) FROM public.lead_eventos WHERE lead_id = '00000000-0000-4000-8154-000000000101');
  END IF;
END $$;
