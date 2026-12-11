-- ============================================================
-- VITTA CORE CRM — Migration 170: API de integração (V2.0-F)
-- ============================================================
-- Etapa 7 do plano de correção (docs/v2-auditoria.md).
--
-- 1. api_tokens: token de API por usuário, preso a uma unidade. O banco guarda
--    só o SHA-256 do token (o token em claro aparece uma vez, na criação). O
--    navegador lê os próprios tokens, sem o hash; criar e revogar é do
--    servidor (/api/integracoes/tokens), que confere o perfil e a unidade.
-- 2. webhooks_saida: para onde a unidade quer receber os eventos. O segredo
--    que assina as entregas fica cifrado (WEBHOOK_SAIDA_CHAVE) e o navegador
--    não lê a coluna. Só o gestor da unidade vê; gravar é do servidor.
-- 3. webhook_entregas: a fila de entregas, com tentativas e backoff
--    (src/lib/webhooks/). O gestor da unidade vê o histórico; só o servidor
--    grava. A entrega leva ids e status, não dados do paciente.
--
-- Sem função nova: a reserva das entregas é uma atualização condicional
-- feita pelo servidor. Fora da ordem pós-restore.
--
-- Aplicar como supabase_admin, com --single-transaction. Idempotente.

SET LOCAL lock_timeout = '5s';
DO $$
BEGIN
  IF current_setting('lock_timeout') <> '5s' THEN
    RAISE EXCEPTION '170: rode com --single-transaction e lock_timeout = 5s';
  END IF;
  IF current_user <> 'supabase_admin' THEN
    RAISE EXCEPTION '170: rodar como supabase_admin (atual: %)', current_user;
  END IF;
END $$;

-- ── 1. api_tokens ───────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.api_tokens (
  id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid        NOT NULL REFERENCES public.profiles (id) ON DELETE CASCADE,
  unit_id        uuid        NOT NULL REFERENCES public.units (id) ON DELETE CASCADE,
  nome           text        NOT NULL CHECK (length(btrim(nome)) BETWEEN 1 AND 80),
  prefixo        text        NOT NULL CHECK (length(prefixo) BETWEEN 4 AND 16),
  hash           text        NOT NULL UNIQUE CHECK (hash ~ '^[0-9a-f]{64}$'),
  criado_em      timestamptz NOT NULL DEFAULT now(),
  expira_em      timestamptz,
  ultimo_uso_em  timestamptz,
  revogado_em    timestamptz
);
CREATE INDEX IF NOT EXISTS api_tokens_user ON public.api_tokens (user_id);

ALTER TABLE public.api_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.api_tokens FROM PUBLIC, anon, authenticated;
GRANT SELECT (id, user_id, unit_id, nome, prefixo, criado_em, expira_em, ultimo_uso_em, revogado_em)
  ON public.api_tokens TO authenticated;
GRANT ALL ON public.api_tokens TO service_role;

DROP POLICY IF EXISTS api_tokens_proprios ON public.api_tokens;
CREATE POLICY api_tokens_proprios ON public.api_tokens AS PERMISSIVE FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

-- ── 2. webhooks_saida ───────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.webhooks_saida (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  unit_id          uuid        NOT NULL REFERENCES public.units (id) ON DELETE CASCADE,
  nome             text        NOT NULL CHECK (length(btrim(nome)) BETWEEN 1 AND 80),
  url              text        NOT NULL CHECK (url ~ '^https://' AND length(url) <= 500),
  eventos          text[]      NOT NULL CHECK (cardinality(eventos) BETWEEN 1 AND 40),
  segredo          text        NOT NULL,
  ativo            boolean     NOT NULL DEFAULT true,
  falhas_seguidas  integer     NOT NULL DEFAULT 0 CHECK (falhas_seguidas >= 0),
  ultimo_envio_em  timestamptz,
  criado_por       uuid        REFERENCES public.profiles (id) ON DELETE SET NULL,
  criado_em        timestamptz NOT NULL DEFAULT now(),
  atualizado_em    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS webhooks_saida_unit ON public.webhooks_saida (unit_id) WHERE ativo;

ALTER TABLE public.webhooks_saida ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.webhooks_saida FROM PUBLIC, anon, authenticated;
GRANT SELECT (id, unit_id, nome, url, eventos, ativo, falhas_seguidas, ultimo_envio_em, criado_por, criado_em, atualizado_em)
  ON public.webhooks_saida TO authenticated;
GRANT ALL ON public.webhooks_saida TO service_role;

DROP POLICY IF EXISTS webhooks_saida_gestor ON public.webhooks_saida;
CREATE POLICY webhooks_saida_gestor ON public.webhooks_saida AS PERMISSIVE FOR SELECT TO authenticated
  USING (
    (SELECT is_global_admin())
    OR ((SELECT is_gestor())
        AND unit_id IN (SELECT uu.unit_id FROM public.user_units uu WHERE uu.user_id = (SELECT auth.uid())))
  );

-- ── 3. webhook_entregas ─────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.webhook_entregas (
  id                 uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  webhook_id         uuid        NOT NULL REFERENCES public.webhooks_saida (id) ON DELETE CASCADE,
  unit_id            uuid        NOT NULL REFERENCES public.units (id) ON DELETE CASCADE,
  evento             text        NOT NULL,
  payload            jsonb       NOT NULL,
  status             text        NOT NULL DEFAULT 'pendente'
                       CHECK (status IN ('pendente', 'enviando', 'entregue', 'falhou')),
  tentativas         integer     NOT NULL DEFAULT 0 CHECK (tentativas >= 0),
  proxima_tentativa  timestamptz NOT NULL DEFAULT now(),
  status_http        integer,
  erro               text,
  criado_em          timestamptz NOT NULL DEFAULT now(),
  entregue_em        timestamptz
);
CREATE INDEX IF NOT EXISTS webhook_entregas_fila ON public.webhook_entregas (proxima_tentativa)
  WHERE status IN ('pendente', 'enviando');
CREATE INDEX IF NOT EXISTS webhook_entregas_webhook ON public.webhook_entregas (webhook_id, criado_em DESC);

ALTER TABLE public.webhook_entregas ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.webhook_entregas FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.webhook_entregas TO authenticated;
GRANT ALL ON public.webhook_entregas TO service_role;

DROP POLICY IF EXISTS webhook_entregas_gestor ON public.webhook_entregas;
CREATE POLICY webhook_entregas_gestor ON public.webhook_entregas AS PERMISSIVE FOR SELECT TO authenticated
  USING (
    (SELECT is_global_admin())
    OR ((SELECT is_gestor())
        AND unit_id IN (SELECT uu.unit_id FROM public.user_units uu WHERE uu.user_id = (SELECT auth.uid())))
  );

DO $$
BEGIN
  IF has_column_privilege('authenticated', 'public.api_tokens', 'hash', 'SELECT') THEN
    RAISE EXCEPTION '170: authenticated não pode ler api_tokens.hash';
  END IF;
  IF has_column_privilege('authenticated', 'public.webhooks_saida', 'segredo', 'SELECT') THEN
    RAISE EXCEPTION '170: authenticated não pode ler webhooks_saida.segredo';
  END IF;
  IF has_table_privilege('authenticated', 'public.webhook_entregas', 'INSERT')
     OR has_table_privilege('authenticated', 'public.webhooks_saida', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.api_tokens', 'INSERT') THEN
    RAISE EXCEPTION '170: o navegador não grava tokens, webhooks nem entregas';
  END IF;
END $$;
