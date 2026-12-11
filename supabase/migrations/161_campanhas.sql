-- 161_campanhas.sql
-- V2.0-C: Rastreamento de Campanha + Meta Conversions API
--
-- O que faz:
--   1. campanhas: campanhas de marketing por unidade, com UTM e credenciais Meta
--   2. lead_campanhas: associação lead↔campanha, rastreando origem (utm/pixel/qr/direto)
--   3. meta_eventos_fila: fila de eventos para enviar à Meta Conversions API
--
-- Ordem pós-restore: nenhuma SECURITY DEFINER, nenhuma referência por
-- mesclar_leads. Ordem normal basta.

SET LOCAL lock_timeout = '5s';
DO $$
BEGIN
  IF current_setting('lock_timeout') <> '5s' THEN
    RAISE EXCEPTION '161: rode com --single-transaction e lock_timeout = 5s';
  END IF;
  IF current_user <> 'supabase_admin' THEN
    RAISE EXCEPTION '161: rodar como supabase_admin (atual: %)', current_user;
  END IF;
END $$;

-- ═══════════════════════════════════════════════════════════════════════════════
-- 1. campanhas
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS public.campanhas (
  id                uuid            PRIMARY KEY DEFAULT gen_random_uuid(),
  unit_id           uuid            NOT NULL REFERENCES public.units (id) ON DELETE CASCADE,
  nome              text            NOT NULL CHECK (length(btrim(nome)) > 0),
  plataforma        text            NOT NULL DEFAULT 'meta'
                     CHECK (plataforma IN ('meta', 'google', 'direto', 'outro')),
  utm_source        text            NULL,
  utm_medium        text            NULL,
  utm_campaign      text            NULL,
  utm_content       text            NULL,
  utm_term          text            NULL,
  pixel_id          text            NULL,
  access_token_meta text            NULL,
    -- TEXT puro: criptografia é responsabilidade do operador da infra
  gasto_diario      numeric(12,2)   NULL,
  ativa             boolean         NOT NULL DEFAULT true,
  criado_em         timestamptz     NOT NULL DEFAULT now(),
  atualizado_em     timestamptz     NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS campanhas_unit_id    ON public.campanhas (unit_id);
CREATE INDEX IF NOT EXISTS campanhas_utm        ON public.campanhas (utm_source, utm_campaign) WHERE utm_source IS NOT NULL AND utm_campaign IS NOT NULL;
CREATE INDEX IF NOT EXISTS campanhas_plataforma ON public.campanhas (plataforma);

ALTER TABLE public.campanhas ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.campanhas FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.campanhas TO authenticated;
GRANT ALL ON public.campanhas TO service_role;

-- Gestor e admin gerenciam campanhas da unidade
DROP POLICY IF EXISTS campanhas_rw ON public.campanhas;
CREATE POLICY campanhas_rw ON public.campanhas AS PERMISSIVE FOR ALL TO authenticated
  USING (
    (SELECT is_global_admin())
    OR ((SELECT is_gestor())
        AND unit_id IN (SELECT unit_id FROM user_units WHERE user_id = (SELECT auth.uid())))
  )
  WITH CHECK (
    (SELECT is_global_admin())
    OR ((SELECT is_gestor())
        AND unit_id IN (SELECT unit_id FROM user_units WHERE user_id = (SELECT auth.uid())))
  );

DROP TRIGGER IF EXISTS campanhas_atualizado_em ON public.campanhas;
CREATE TRIGGER campanhas_atualizado_em
  BEFORE UPDATE ON public.campanhas
  FOR EACH ROW EXECUTE FUNCTION public.set_atualizado_em();

-- ═══════════════════════════════════════════════════════════════════════════════
-- 2. lead_campanhas
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS public.lead_campanhas (
  id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id             uuid        NOT NULL REFERENCES public.leads (id) ON DELETE CASCADE,
  campanha_id         uuid        NULL REFERENCES public.campanhas (id) ON DELETE SET NULL,
  origem              text        NOT NULL CHECK (origem IN ('utm', 'pixel', 'qr_code', 'direto')),
  fbclid              text        NULL,
  click_id            text        NULL,
  data_primeiro_contato timestamptz NULL,
  dados_extras        jsonb       NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE (lead_id, origem)
);

CREATE INDEX IF NOT EXISTS lead_campanhas_lead_id     ON public.lead_campanhas (lead_id);
CREATE INDEX IF NOT EXISTS lead_campanhas_campanha_id ON public.lead_campanhas (campanha_id) WHERE campanha_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS lead_campanhas_origem      ON public.lead_campanhas (origem);

ALTER TABLE public.lead_campanhas ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.lead_campanhas FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.lead_campanhas TO authenticated;
GRANT ALL ON public.lead_campanhas TO service_role;

-- Qualquer usuário autenticado da unidade pode ler; só service_role escreve
-- (atribuição é feita no servidor, não pelo cliente)
DROP POLICY IF EXISTS lead_campanhas_r ON public.lead_campanhas;
CREATE POLICY lead_campanhas_r ON public.lead_campanhas AS PERMISSIVE FOR SELECT TO authenticated
  USING (
    lead_id IN (SELECT l.id FROM public.leads l
                WHERE l.unit_id IN (SELECT unit_id FROM user_units WHERE user_id = (SELECT auth.uid())))
  );

-- ═══════════════════════════════════════════════════════════════════════════════
-- 3. meta_eventos_fila
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS public.meta_eventos_fila (
  id                uuid            PRIMARY KEY DEFAULT gen_random_uuid(),
  unit_id           uuid            NOT NULL REFERENCES public.units (id) ON DELETE CASCADE,
  evento_tipo       text            NOT NULL CHECK (evento_tipo IN (
                       'lead', 'orcamento_enviado', 'orcamento_aceito', 'orcamento_recusado')),
  payload           jsonb           NOT NULL,
  tentativas        integer         NOT NULL DEFAULT 0,
  max_tentativas    integer         NOT NULL DEFAULT 5,
  proxima_tentativa timestamptz     NOT NULL DEFAULT now(),
  erro              text            NULL,
  criado_em         timestamptz     NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS meta_eventos_fila_unit_prox ON public.meta_eventos_fila (unit_id, proxima_tentativa) WHERE tentativas < max_tentativas;
CREATE INDEX IF NOT EXISTS meta_eventos_fila_criado    ON public.meta_eventos_fila (criado_em);

ALTER TABLE public.meta_eventos_fila ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.meta_eventos_fila FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.meta_eventos_fila TO service_role;

-- Ninguém além do service_role mexe na fila (cron + processador)
-- Apenas service_role tem acesso completo

-- ═══════════════════════════════════════════════════════════════════════════════
-- 4. Coluna campanha_id em leads (se não existir)
-- ═══════════════════════════════════════════════════════════════════════════════

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'leads'
      AND column_name = 'campanha_id'
  ) THEN
    ALTER TABLE public.leads ADD COLUMN campanha_id uuid NULL REFERENCES public.campanhas (id) ON DELETE SET NULL;
    CREATE INDEX IF NOT EXISTS leads_campanha_id ON public.leads (campanha_id) WHERE campanha_id IS NOT NULL;
  END IF;
END $$;

-- ═══════════════════════════════════════════════════════════════════════════════
-- 5. Coluna modulo 'campanhas' em unidade_modulos (se não existir)
-- ═══════════════════════════════════════════════════════════════════════════════

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'unidade_modulos'
      AND column_name = 'modulo'
  ) THEN
    ALTER TABLE public.unidade_modulos ADD COLUMN modulo text NOT NULL DEFAULT 'campanhas';
  END IF;
END $$;

-- ═══════════════════════════════════════════════════════════════════════════════
-- 6. Função: busca campanha por UTM (ou cria/retorna "Sem origem")
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.buscar_campanha_por_utm(
  p_unit_id     uuid,
  p_utm_source  text,
  p_utm_campaign text
)
RETURNS uuid
LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_campanha_id uuid;
  v_sem_origem_id uuid;
BEGIN
  -- Tenta encontrar campanha que bate source + campaign
  SELECT id INTO v_campanha_id
    FROM public.campanhas
   WHERE unit_id = p_unit_id
     AND ativa = true
     AND utm_source = p_utm_source
     AND utm_campaign = p_utm_campaign
   LIMIT 1;

  IF v_campanha_id IS NOT NULL THEN
    RETURN v_campanha_id;
  END IF;

  -- Busca (ou cria) a campanha "Sem origem" para a unidade
  SELECT id INTO v_sem_origem_id
    FROM public.campanhas
   WHERE unit_id = p_unit_id
     AND nome = 'Sem origem'
     AND plataforma = 'direto'
   LIMIT 1;

  IF v_sem_origem_id IS NULL THEN
    INSERT INTO public.campanhas (unit_id, nome, plataforma, ativa)
    VALUES (p_unit_id, 'Sem origem', 'direto', true)
    RETURNING id INTO v_sem_origem_id;
  END IF;

  RETURN v_sem_origem_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.buscar_campanha_por_utm(uuid, text, text) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.buscar_campanha_por_utm(uuid, text, text) TO authenticated, service_role;

-- ═══════════════════════════════════════════════════════════════════════════════
-- 7. Função: atribuir campanha ao lead (idempotente)
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.atribuir_campanha_lead(
  p_lead_id    uuid,
  p_campanha_id uuid,
  p_origem     text,
  p_fbclid      text DEFAULT NULL,
  p_click_id    text DEFAULT NULL,
  p_dados_extras jsonb DEFAULT '{}'::jsonb
)
RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  -- Insere a associação (UNIQUE em lead_id + origem impede duplicatas)
  INSERT INTO public.lead_campanhas (lead_id, campanha_id, origem, fbclid, click_id, data_primeiro_contato, dados_extras)
  VALUES (p_lead_id, p_campanha_id, p_origem, p_fbclid, p_click_id, now(), p_dados_extras)
  ON CONFLICT (lead_id, origem) DO NOTHING;

  -- Atualiza leads.campanha_id apenas se estiver null
  UPDATE public.leads
     SET campanha_id = COALESCE(campanha_id, p_campanha_id)
   WHERE id = p_lead_id
     AND campanha_id IS NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.atribuir_campanha_lead(uuid, uuid, text, text, text, jsonb) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.atribuir_campanha_lead(uuid, uuid, text, text, text, jsonb) TO service_role;
-- authenticated não precisa: atribuição é sempre pelo servidor

-- ═══════════════════════════════════════════════════════════════════════════════
-- 7. Função: marca eventos expirados (max_tentativas atingido)
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.marcar_meta_eventos_expirados()
RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
  expirados integer;
BEGIN
  UPDATE public.meta_eventos_fila
     SET erro = 'máximo de tentativas atingido'
   WHERE tentativas >= max_tentativas
     AND (erro IS NULL OR NOT erro LIKE '%máximo%');
  GET DIAGNOSTICS expirados = ROW_COUNT;
  RETURN expirados;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.marcar_meta_eventos_expirados() FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.marcar_meta_eventos_expirados() TO service_role;

-- ═══════════════════════════════════════════════════════════════════════════════
-- Conferência final
-- ═══════════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  erros text := '';
  nome text;
BEGIN
  -- RLS ativo nas tabelas novas
  FOR nome IN SELECT t.relname FROM pg_class t
   WHERE t.relkind = 'r'
     AND t.relnamespace = 'public'::regnamespace
     AND t.relname IN ('campanhas', 'lead_campanhas', 'meta_eventos_fila')
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_tables t
      WHERE t.schemaname = 'public' AND t.tablename = nome AND t.rowsecurity
    ) THEN
      erros := erros || format('RLS desligado em %I; ', nome);
    END IF;
  END LOOP;

  -- Campanha "Sem origem" padrão existe para cada unidade com leads
  -- (criada sob demanda por buscar_campanha_por_utm; não valida aqui)

  -- Funções existem
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc WHERE proname = 'buscar_campanha_por_utm'
  ) THEN
    erros := erros || 'função buscar_campanha_por_utm não existe; ';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc WHERE proname = 'atribuir_campanha_lead'
  ) THEN
    erros := erros || 'função atribuir_campanha_lead não existe; ';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc WHERE proname = 'marcar_meta_eventos_expirados'
  ) THEN
    erros := erros || 'função marcar_meta_eventos_expirados não existe; ';
  END IF;

  -- leads.campanha_id existe
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'leads' AND column_name = 'campanha_id'
  ) THEN
    erros := erros || 'leads.campanha_id não existe; ';
  END IF;

  IF erros <> '' THEN
    RAISE EXCEPTION '161: conferência falhou: %', erros;
  END IF;
END $$;
