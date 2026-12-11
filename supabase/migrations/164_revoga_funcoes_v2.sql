-- ============================================================
-- VITTA CORE CRM — Migration 164: privilégios das funções V2.0
-- ============================================================
-- As migrations 160 (agentes de IA) e 161 (campanhas) criam funções com
-- REVOKE/GRANT, mas não podem ser reaplicadas depois de um restore: usam
-- CREATE TABLE sem IF NOT EXISTS e CREATE POLICY (que não tem IF NOT EXISTS).
-- Esta migration repete só os privilégios, de forma idempotente, para entrar
-- na ordem pós-restore sem reexecutar DDL.
--
-- Aplicar como supabase_admin, com --single-transaction.

-- 160 — funções de manutenção dos agentes (revogadas de authenticated)
REVOKE EXECUTE ON FUNCTION public.fn_expirar_sugestoes_pendentes() FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.fn_expirar_sugestoes_pendentes() TO service_role;

REVOKE EXECUTE ON FUNCTION public.fn_pausar_agentes_correcao_obrigatoria() FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.fn_pausar_agentes_correcao_obrigatoria() TO service_role;

-- 160 — busca de conhecimento (fechada para anon; aberta só a authenticated)
REVOKE EXECUTE ON FUNCTION public.buscar_conhecimento_agente(uuid, text, int) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.buscar_conhecimento_agente(uuid, text, int) TO authenticated;

-- 161 — utilitários de campanha (servidor apenas; a 167 fecha buscar_campanha_por_utm para authenticated)
REVOKE EXECUTE ON FUNCTION public.buscar_campanha_por_utm(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.buscar_campanha_por_utm(uuid, text, text) TO service_role;

REVOKE EXECUTE ON FUNCTION public.atribuir_campanha_lead(uuid, uuid, text, text, text, jsonb) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.atribuir_campanha_lead(uuid, uuid, text, text, text, jsonb) TO service_role;

REVOKE EXECUTE ON FUNCTION public.marcar_meta_eventos_expirados() FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.marcar_meta_eventos_expirados() TO service_role;
