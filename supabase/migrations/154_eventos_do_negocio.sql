-- 154_eventos_do_negocio.sql
-- Arquivar e desarquivar passam a ficar no histórico do negócio (diagnóstico de
-- 27/11/2026, P1 "Arquivamento"; Fatia 2 do plano de implementação).
--
-- Por quê: hoje arquivar só grava leads.arquivado_em/arquivado_motivo (132). Ao
-- desarquivar, o trigger fn_lead_arquivado limpa motivo e autor, e não sobra
-- rastro de que o card esteve arquivado, por quê, por quem e quando voltou. O
-- diagnóstico testou: o card do sócio arquivado como Funcionário voltou com a
-- mensagem seguinte e a aba Histórico não mostrava nada.
--
-- Por que uma tabela nova e não lead_stage_history: o Dashboard (tempo em etapa,
-- passagem por etapa) lê cada linha de lead_stage_history como uma entrada numa
-- etapa. Um arquivamento não muda de etapa e entraria nas contas.
--
-- O que faz:
--   1. lead_eventos: um registro por evento do negócio (por ora 'arquivado' e
--      'desarquivado'), com o motivo, quem fez (NULL = sistema, ex.: mensagem
--      recebida) e quando. unit_id copiado do negócio. Pensada para receber os
--      próximos eventos do plano (reaberto, desfecho) sem nova tabela.
--   2. RLS: quem está na unidade do evento lê; admin da marca lê tudo. Ninguém
--      grava pela API: só o trigger (SECURITY DEFINER) insere. authenticated só
--      tem SELECT.
--   3. Trigger fn_lead_evento_arquivo (AFTER UPDATE OF arquivado_em,
--      arquivado_motivo ON leads): arquivar grava 'arquivado' com o motivo;
--      desarquivar grava 'desarquivado' com o motivo que o negócio tinha; trocar
--      o motivo de um arquivado grava 'arquivado' de novo com o motivo novo.
--      Autor = auth.uid() (NULL quando quem grava é o servidor).
--      EXECUTE fechado para PUBLIC, anon e authenticated (trigger não precisa).
--
-- Não cobre: arquivamentos anteriores a esta migração (não há de onde tirar) e
-- os eventos do negócio removido numa mesclagem (mesclar_leads não é recriada;
-- os eventos dele somem com ele, como o próprio arquivamento, ver 132).
--
-- Ordem pós-restore: entra antes da 118 (fecha EXECUTE de fn_lead_evento_arquivo).
--
-- Aplicar em produção é [H]: o Infra aplica, com aprovação e backup do dia, como
-- supabase_admin, com --single-transaction; depois registra a versão '154' e roda
-- notify pgrst, 'reload schema'. Sem BEGIN/COMMIT. Idempotente. Pode ir antes do
-- deploy do app (o app de hoje ignora a tabela).
--
-- Reversão:
--   DROP TRIGGER IF EXISTS trg_lead_evento_arquivo ON public.leads;
--   DROP FUNCTION IF EXISTS public.fn_lead_evento_arquivo();
--   DROP TABLE IF EXISTS public.lead_eventos;

SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF current_setting('lock_timeout') <> '5s' THEN
    RAISE EXCEPTION '154: rode com --single-transaction (lock_timeout atual: %)', current_setting('lock_timeout');
  END IF;
  IF current_user <> 'supabase_admin' THEN
    RAISE EXCEPTION '154: rodar como supabase_admin (atual: %)', current_user;
  END IF;
END $$;

-- ── 1. Tabela ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.lead_eventos (
  id        uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id   uuid        NOT NULL REFERENCES public.leads (id) ON DELETE CASCADE,
  unit_id   uuid        NOT NULL REFERENCES public.units (id) ON DELETE CASCADE,
  tipo      text        NOT NULL CHECK (tipo IN ('arquivado', 'desarquivado')),
  detalhe   text,
  autor_id  uuid        REFERENCES public.profiles (id) ON DELETE SET NULL,
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_lead_eventos_lead ON public.lead_eventos (lead_id, criado_em DESC);

-- ── 2. Acesso ────────────────────────────────────────────────────────────────
ALTER TABLE public.lead_eventos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.lead_eventos FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.lead_eventos FROM authenticated;
GRANT SELECT ON public.lead_eventos TO authenticated;
GRANT ALL ON public.lead_eventos TO service_role;

DROP POLICY IF EXISTS lead_eventos_select ON public.lead_eventos;
CREATE POLICY lead_eventos_select ON public.lead_eventos FOR SELECT TO authenticated USING (
  (SELECT public.is_global_admin())
  OR unit_id IN (SELECT uu.unit_id FROM public.user_units uu WHERE uu.user_id = (SELECT auth.uid()))
);

-- ── 3. Trigger ───────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_lead_evento_arquivo()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_tipo    text;
  v_detalhe text;
BEGIN
  IF OLD.arquivado_em IS NULL AND NEW.arquivado_em IS NOT NULL THEN
    v_tipo := 'arquivado';    v_detalhe := NEW.arquivado_motivo;
  ELSIF OLD.arquivado_em IS NOT NULL AND NEW.arquivado_em IS NULL THEN
    v_tipo := 'desarquivado'; v_detalhe := OLD.arquivado_motivo;
  ELSIF NEW.arquivado_em IS NOT NULL AND NEW.arquivado_motivo IS DISTINCT FROM OLD.arquivado_motivo THEN
    v_tipo := 'arquivado';    v_detalhe := NEW.arquivado_motivo;
  ELSE
    RETURN NULL;
  END IF;

  INSERT INTO public.lead_eventos (lead_id, unit_id, tipo, detalhe, autor_id)
  VALUES (NEW.id, NEW.unit_id, v_tipo, v_detalhe,
          (SELECT p.id FROM public.profiles p WHERE p.id = auth.uid()));
  RETURN NULL;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.fn_lead_evento_arquivo() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_lead_evento_arquivo ON public.leads;
CREATE TRIGGER trg_lead_evento_arquivo AFTER UPDATE OF arquivado_em, arquivado_motivo ON public.leads
  FOR EACH ROW EXECUTE FUNCTION public.fn_lead_evento_arquivo();

-- ── Conferência ──────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF has_function_privilege('authenticated', 'public.fn_lead_evento_arquivo()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.fn_lead_evento_arquivo()', 'EXECUTE') THEN
    RAISE EXCEPTION '154: fn_lead_evento_arquivo executável por anon/authenticated';
  END IF;
  IF has_table_privilege('authenticated', 'public.lead_eventos', 'INSERT')
     OR has_table_privilege('anon', 'public.lead_eventos', 'SELECT') THEN
    RAISE EXCEPTION '154: lead_eventos aberta além de SELECT para authenticated';
  END IF;
END $$;
