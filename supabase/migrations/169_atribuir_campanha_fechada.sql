-- ============================================================
-- VITTA CORE CRM — Migration 169: atribuir_campanha_lead só no servidor
-- ============================================================
-- Etapa 4 do plano de correção (docs/v2-auditoria.md).
--
-- A 161 e a 164 revogam EXECUTE de PUBLIC e anon, mas não de authenticated,
-- que recebe EXECUTE pelo privilégio padrão do Supabase: o navegador
-- conseguia chamar a função. Ela é SECURITY INVOKER, então a RLS ainda
-- barrava a gravação (lead_campanhas não tem policy de INSERT), mas a
-- atribuição é sempre do servidor (src/lib/campanhas/atribuicao.ts, com o
-- cliente admin) e o comentário da 161 já dizia isso. Achado pelo teste
-- tests/db/430.
--
-- Ordem pós-restore: o restore devolve EXECUTE para authenticated; entra
-- antes da 118.
--
-- Aplicar como supabase_admin, com --single-transaction. Idempotente.

DO $$
BEGIN
  IF current_user <> 'supabase_admin' THEN
    RAISE EXCEPTION '169: rodar como supabase_admin (atual: %)', current_user;
  END IF;
  IF to_regprocedure('public.atribuir_campanha_lead(uuid, uuid, text, text, text, jsonb)') IS NULL THEN
    RAISE EXCEPTION '169: depende da 161 (atribuir_campanha_lead)';
  END IF;
END $$;

REVOKE EXECUTE ON FUNCTION public.atribuir_campanha_lead(uuid, uuid, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.atribuir_campanha_lead(uuid, uuid, text, text, text, jsonb) TO service_role;

DO $$
BEGIN
  IF has_function_privilege('authenticated', 'public.atribuir_campanha_lead(uuid, uuid, text, text, text, jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION '169: atribuir_campanha_lead continua executável por authenticated';
  END IF;
END $$;
