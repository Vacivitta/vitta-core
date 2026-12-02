-- Remoção de empresas e tickets (156): as tabelas, as colunas e as funções da
-- 147 sumiram; funnels.objeto só aceita 'negocio'; unidade_modulos só tem os
-- quatro módulos que restam; mesclar_leads continua funcionando.

INSERT INTO public.tenants (id, nome) VALUES ('00000000-0000-4000-8156-0000000000f0', 'Rede 156');
INSERT INTO public.units (id, tenant_id, nome, tipo) VALUES
  ('00000000-0000-4000-8156-0000000000a0', '00000000-0000-4000-8156-0000000000f0', 'Unidade 156', 'clinica');

DO $$
DECLARE
  a constant uuid := '00000000-0000-4000-8156-0000000000a0';
BEGIN
  -- 1. Nada de empresas e tickets sobrou
  IF to_regclass('public.empresas') IS NOT NULL
     OR to_regclass('public.empresa_vinculos') IS NOT NULL
     OR to_regclass('public.tickets') IS NOT NULL THEN
    RAISE EXCEPTION 'tabelas de empresas/tickets ainda existem';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
              WHERE c.relnamespace = 'public'::regnamespace
                AND a.attname IN ('empresa_id', 'ticket_id')
                AND a.attnum > 0 AND NOT a.attisdropped
                AND c.relname IN ('wa_conversations', 'notifications')) THEN
    RAISE EXCEPTION 'coluna empresa_id/ticket_id ainda existe';
  END IF;
  IF to_regprocedure('public.fn_ticket_consistente()') IS NOT NULL
     OR to_regprocedure('public.fn_ticket_notifica()') IS NOT NULL
     OR to_regprocedure('public.fn_empresa_vinculo_unidade()') IS NOT NULL
     OR to_regprocedure('public.fn_conversa_empresa()') IS NOT NULL THEN
    RAISE EXCEPTION 'função de empresa/ticket ainda existe';
  END IF;

  -- 2. funnels.objeto só aceita 'negocio'
  BEGIN
    INSERT INTO public.funnels (nome, unit_id, objeto) VALUES ('Ticket', a, 'ticket');
    RAISE EXCEPTION 'funil de ticket deveria ser recusado';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  -- 3. unidade_modulos só tem os quatro módulos que restam
  BEGIN
    INSERT INTO public.unidade_modulos (unit_id, modulo, ativo) VALUES (a, 'empresas', true);
    RAISE EXCEPTION 'módulo empresas deveria ser recusado';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.unidade_modulos (unit_id, modulo, ativo) VALUES (a, 'tickets', true);
    RAISE EXCEPTION 'módulo tickets deveria ser recusado';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  INSERT INTO public.unidade_modulos (unit_id, modulo, ativo) VALUES (a, 'qrcode', true);
  IF NOT public.modulo_ativo(a, 'qrcode') THEN
    RAISE EXCEPTION 'módulo qrcode deveria estar ligado';
  END IF;

  -- 4. mesclar_leads continua movendo o lead removido e os eventos dele
  INSERT INTO public.funnels (id, nome, unit_id) VALUES
    ('00000000-0000-4000-8156-0000000000d0', 'Vendas 156', a);
  INSERT INTO public.leads (id, nome, telefone, funnel_id, unit_id) VALUES
    ('00000000-0000-4000-8156-000000000101', 'Mantido', '(11) 90000-0156', '00000000-0000-4000-8156-0000000000d0', a),
    ('00000000-0000-4000-8156-000000000102', 'Removido', '(11) 90000-0157', '00000000-0000-4000-8156-0000000000d0', a);
  INSERT INTO public.lead_eventos (lead_id, unit_id, tipo) VALUES
    ('00000000-0000-4000-8156-000000000102', a, 'arquivado');

  PERFORM public.mesclar_leads(
    '00000000-0000-4000-8156-000000000101',
    '00000000-0000-4000-8156-000000000102');

  IF NOT EXISTS (SELECT 1 FROM public.leads WHERE id = '00000000-0000-4000-8156-000000000101') THEN
    RAISE EXCEPTION 'lead mantido sumiu';
  END IF;
  IF EXISTS (SELECT 1 FROM public.leads WHERE id = '00000000-0000-4000-8156-000000000102') THEN
    RAISE EXCEPTION 'lead removido continua';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.lead_eventos WHERE lead_id = '00000000-0000-4000-8156-000000000101') THEN
    RAISE EXCEPTION 'os eventos do lead removido não foram movidos';
  END IF;

  -- 5. mesclar_leads continua fechado para o navegador
  IF has_function_privilege('authenticated', 'public.mesclar_leads(uuid,uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.mesclar_leads(uuid,uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'mesclar_leads executável por anon/authenticated';
  END IF;
END $$;
