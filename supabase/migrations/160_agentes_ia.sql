-- 160_agentes_ia.sql
-- V2.0-B: agentes de IA (Monitor e Assistente) por unidade, com modelo de
-- compartilhamento, sugestões e anonimização no lado do servidor.
--
-- O que faz:
--   1. ia_agentes: o agente de uma unidade (identidade, instruções, regras,
--      conhecimento, ações e funcionamento). Status rascunho → aprovado →
--      pausado/desativado.
--   2. ia_agente_conhecimento + ia_agente_conhecimento_link: conhecimento
--      indexado por texto, ligado ao agente.
--   3. ia_agente_acoes: ações permitidas com nível (observar/sugerir/executar).
--      Trava no banco impede executar em ação que fala com o paciente.
--   4. ia_modelos + ia_modelo_versoes: agente aprovado publicado como modelo,
--      com versões imutáveis e flag de correção obrigatória.
--   5. ia_modelo_compartilhamentos: modelo compartilhado com unidades ou
--      licenciados, com rastreamento de versão adotada e atraso.
--   6. ia_sugestoes: ações em nível sugerir aguardando aprovação humana, com
--      expiração configurável (default 24h).
--   7. unidade_configs: configurações por unidade, incluindo chave de IA
--      criptografada no servidor (env var IA_ENCRYPTION_KEY).
--
-- Ordem pós-restore: nenhuma função SECURITY DEFINER criada, nenhuma tabela
-- referenciada por mesclar_leads. Ordem normal basta.

SET LOCAL lock_timeout = '5s';
DO $$
BEGIN
  IF current_setting('lock_timeout') <> '5s' THEN
    RAISE EXCEPTION '160: rode com --single-transaction e lock_timeout = 5s';
  END IF;
  IF current_user <> 'supabase_admin' THEN
    RAISE EXCEPTION '160: rodar como supabase_admin (atual: %)', current_user;
  END IF;
END $$;

-- ═══════════════════════════════════════════════════════════════════════════════
-- 1. unidade_configs (criar se não existir, adicionar coluna se existir)
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS public.unidade_configs (
  unit_id    uuid    PRIMARY KEY REFERENCES public.units (id) ON DELETE CASCADE,
  ia_api_key text,                     -- criptografado no servidor (env var)
  criado_em  timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'unidade_configs'
      AND column_name = 'ia_api_key'
  ) THEN
    ALTER TABLE public.unidade_configs ADD COLUMN ia_api_key text;
  END IF;
END $$;

ALTER TABLE public.unidade_configs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.unidade_configs FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.unidade_configs TO authenticated;
GRANT ALL ON public.unidade_configs TO service_role;

DROP POLICY IF EXISTS unidade_configs_rw ON public.unidade_configs;
CREATE POLICY unidade_configs_rw ON public.unidade_configs AS PERMISSIVE FOR ALL TO authenticated
  USING (
    (SELECT is_global_admin())
    OR (unit_id IN (SELECT unit_id FROM user_units WHERE user_id = (SELECT auth.uid())))
  )
  WITH CHECK (
    (SELECT is_global_admin())
    OR (unit_id IN (SELECT unit_id FROM user_units WHERE user_id = (SELECT auth.uid())))
  );

-- ═══════════════════════════════════════════════════════════════════════════════
-- 2. ia_agentes
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS public.ia_agentes (
  id               uuid            PRIMARY KEY DEFAULT gen_random_uuid(),
  unit_id          uuid            NOT NULL REFERENCES public.units (id) ON DELETE CASCADE,
  tipo             text            NOT NULL CHECK (tipo IN ('monitor', 'assistente')),
  nome             text            NOT NULL,
  identidade       jsonb            NOT NULL DEFAULT '{}',
    -- exemplo: {"papel":"Assistente de agendamento","tom":"acolhedor"}
  instrucoes       text            NOT NULL DEFAULT '',
  funcionamento    jsonb            NOT NULL DEFAULT '{}',
    -- exemplo: {"janela":{"inicio":"08:00","fim":"20:00"},"intervalo_minutos":30,"limite_custo_diario":10}
  status           text            NOT NULL DEFAULT 'rascunho'
                     CHECK (status IN ('rascunho', 'aprovado', 'pausado', 'desativado')),
  aprovado_por     uuid            REFERENCES public.profiles (id),
  aprovado_em      timestamptz,
  versao           integer         NOT NULL DEFAULT 1,
  criado_por       uuid            NOT NULL REFERENCES public.profiles (id),
  criado_em        timestamptz     NOT NULL DEFAULT now(),
  atualizado_em    timestamptz     NOT NULL DEFAULT now(),
  -- Origem do modelo, quando adotado de outro agente
  -- FKs adicionadas no fim da migration (ia_modelos é criada depois desta tabela)
  modelo_id        uuid,
  modelo_versao_id uuid,
  sobreposicoes    jsonb            NOT NULL DEFAULT '{}',
    -- sobreposições locais permitidas pelo modelo (ex: {"tom":"formal","janela":{"inicio":"09:00"}})
    -- estrutura: {"alteracoes":{...},"quem_subiu":"uuid","quando":"timestamptz"}
  pausado_em       timestamptz,
  pausado_motivo   text
);

CREATE INDEX IF NOT EXISTS ia_agentes_unit_id ON public.ia_agentes (unit_id);
CREATE INDEX IF NOT EXISTS ia_agentes_status   ON public.ia_agentes (status);
CREATE INDEX IF NOT EXISTS ia_agentes_modelo   ON public.ia_agentes (modelo_id) WHERE modelo_id IS NOT NULL;

ALTER TABLE public.ia_agentes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ia_agentes FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ia_agentes TO authenticated;
GRANT ALL ON public.ia_agentes TO service_role;

-- O gestor da unidade gerencia os próprios agentes. Admin global vê tudo.
DROP POLICY IF EXISTS ia_agentes_rw ON public.ia_agentes;
CREATE POLICY ia_agentes_rw ON public.ia_agentes AS PERMISSIVE FOR ALL TO authenticated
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

-- ═══════════════════════════════════════════════════════════════════════════════
-- 3. ia_agente_conhecimento
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS public.ia_agente_conhecimento (
  id           uuid            PRIMARY KEY DEFAULT gen_random_uuid(),
  agente_id    uuid            NOT NULL REFERENCES public.ia_agentes (id) ON DELETE CASCADE,
  titulo       text            NOT NULL DEFAULT '',
  conteudo     text            NOT NULL,
  tipo         text            NOT NULL DEFAULT 'geral' CHECK (tipo IN ('geral', 'protocolo', 'pergunta_frequente', 'politica')),
  ativo        boolean         NOT NULL DEFAULT true,
  criado_em    timestamptz     NOT NULL DEFAULT now(),
  atualizado_em timestamptz    NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ia_agente_conhecimento_agente ON public.ia_agente_conhecimento (agente_id);
-- Índice de texto em português para busca
CREATE INDEX IF NOT EXISTS ia_agente_conhecimento_tsv ON public.ia_agente_conhecimento USING GIN (to_tsvector('portuguese', titulo || ' ' || conteudo));

ALTER TABLE public.ia_agente_conhecimento ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ia_agente_conhecimento FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ia_agente_conhecimento TO authenticated;
GRANT ALL ON public.ia_agente_conhecimento TO service_role;

-- Acesso pelo agente (que pertence à unidade do usuário)
DROP POLICY IF EXISTS ia_agente_conhecimento_rw ON public.ia_agente_conhecimento;
CREATE POLICY ia_agente_conhecimento_rw ON public.ia_agente_conhecimento AS PERMISSIVE FOR ALL TO authenticated
  USING (
    (SELECT is_global_admin())
    OR (agente_id IN (
      SELECT id FROM public.ia_agentes
      WHERE unit_id IN (SELECT unit_id FROM user_units WHERE user_id = (SELECT auth.uid()))
    ))
  )
  WITH CHECK (
    (SELECT is_global_admin())
    OR (agente_id IN (
      SELECT id FROM public.ia_agentes
      WHERE unit_id IN (SELECT unit_id FROM user_units WHERE user_id = (SELECT auth.uid()))
    ))
  );

-- ═══════════════════════════════════════════════════════════════════════════════
-- 4. ia_agente_acoes
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS public.ia_agente_acoes (
  id           uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
  agente_id    uuid    NOT NULL REFERENCES public.ia_agentes (id) ON DELETE CASCADE,
  acao         text    NOT NULL,
  nivel        text    NOT NULL CHECK (nivel IN ('observar', 'sugerir', 'executar')),
  UNIQUE (agente_id, acao)
);

-- Trava no banco: nenhuma ação que fale com o paciente pode ser executada.
-- O motor checa essa trava antes de rodar qualquer ação proposta pelo agente.
CREATE OR REPLACE FUNCTION public.fn_block_agent_patient_action()
  RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR TG_OP = 'UPDATE' THEN
    IF NEW.acao IN ('enviar_modelo', 'executar_fluxo') AND NEW.nivel = 'executar' THEN
      RAISE EXCEPTION 'Ação "%" não pode ser executada automaticamente: fala com o paciente', NEW.acao
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_block_agent_patient_action ON public.ia_agente_acoes;
CREATE TRIGGER trg_block_agent_patient_action
  BEFORE INSERT OR UPDATE ON public.ia_agente_acoes
  FOR EACH ROW EXECUTE FUNCTION public.fn_block_agent_patient_action();

ALTER TABLE public.ia_agente_acoes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ia_agente_acoes FROM PUBLIC, anon, authenticated;
-- service_role pode ler (para validação no motor), gestor gerencia via agente
GRANT SELECT ON public.ia_agente_acoes TO authenticated, service_role;
GRANT INSERT, UPDATE, DELETE ON public.ia_agente_acoes TO service_role;

DROP POLICY IF EXISTS ia_agente_acoes_manage ON public.ia_agente_acoes;
CREATE POLICY ia_agente_acoes_manage ON public.ia_agente_acoes AS PERMISSIVE FOR ALL TO authenticated
  USING (
    (SELECT is_global_admin())
    OR (agente_id IN (
      SELECT id FROM public.ia_agentes
      WHERE unit_id IN (SELECT unit_id FROM user_units WHERE user_id = (SELECT auth.uid()))
    ))
  )
  WITH CHECK (
    (SELECT is_global_admin())
    OR (agente_id IN (
      SELECT id FROM public.ia_agentes
      WHERE unit_id IN (SELECT unit_id FROM user_units WHERE user_id = (SELECT auth.uid()))
    ))
  );

-- ═══════════════════════════════════════════════════════════════════════════════
-- 5. ia_modelos
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS public.ia_modelos (
  id                  uuid            PRIMARY KEY DEFAULT gen_random_uuid(),
  nome                text            NOT NULL,
  descricao           text,
  tipo                text            NOT NULL CHECK (tipo IN ('monitor', 'assistente')),
  identidade          jsonb            NOT NULL DEFAULT '{}',
  instrucoes          text            NOT NULL DEFAULT '',
  funcionamento       jsonb            NOT NULL DEFAULT '{}',
  sobreposicoes_permitidas jsonb       NOT NULL DEFAULT '[]',
    -- ex: ["tom","janela","intervalo","regras","autonomia","conhecimento_local"]
  compartilhamento    jsonb            NOT NULL DEFAULT '{}',
    -- ex: {"tipo":"licenciados","ids":["tenant-uuid"]} ou {"tipo":"unidades","ids":["unit-uuid"]}
  unit_id_origem      uuid            NOT NULL REFERENCES public.units (id) ON DELETE CASCADE,
  criado_por          uuid            NOT NULL REFERENCES public.profiles (id),
  criado_em           timestamptz     NOT NULL DEFAULT now(),
  ativo               boolean         NOT NULL DEFAULT true
);

CREATE INDEX IF NOT EXISTS ia_modelos_unit_id_origem ON public.ia_modelos (unit_id_origem);

ALTER TABLE public.ia_modelos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ia_modelos FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.ia_modelos TO authenticated;
GRANT ALL ON public.ia_modelos TO service_role;

-- Autor (criador) tem acesso total ao seu modelo. Admin global vê tudo.
DROP POLICY IF EXISTS ia_modelos_author ON public.ia_modelos;
CREATE POLICY ia_modelos_author ON public.ia_modelos AS PERMISSIVE FOR ALL TO authenticated
  USING (
    (SELECT is_global_admin())
    OR (criado_por = (SELECT auth.uid()))
  )
  WITH CHECK (
    (SELECT is_global_admin())
    OR (criado_por = (SELECT auth.uid()))
  );

-- ═══════════════════════════════════════════════════════════════════════════════
-- 6. ia_modelo_versoes
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS public.ia_modelo_versoes (
  id                uuid            PRIMARY KEY DEFAULT gen_random_uuid(),
  modelo_id          uuid            NOT NULL REFERENCES public.ia_modelos (id) ON DELETE CASCADE,
  versao             integer         NOT NULL,
  identidade         jsonb            NOT NULL DEFAULT '{}',
  instrucoes         text            NOT NULL DEFAULT '',
  funcionamento      jsonb            NOT NULL DEFAULT '{}',
  regras             jsonb            NOT NULL DEFAULT '[]',
  conhecimento       jsonb            NOT NULL DEFAULT '[]',
  acoes              jsonb            NOT NULL DEFAULT '[]',
  sobreposicoes_permitidas jsonb     NOT NULL DEFAULT '[]',
  obrigatoria        boolean         NOT NULL DEFAULT false,
  criado_por         uuid            NOT NULL REFERENCES public.profiles (id),
  criado_em          timestamptz     NOT NULL DEFAULT now(),
  changelog          text,
  UNIQUE (modelo_id, versao)
);

CREATE INDEX IF NOT EXISTS ia_modelo_versoes_modelo ON public.ia_modelo_versoes (modelo_id);

ALTER TABLE public.ia_modelo_versoes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ia_modelo_versoes FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.ia_modelo_versoes TO authenticated;
GRANT INSERT ON public.ia_modelo_versoes TO service_role;

-- Autor do modelo lê suas versões. Unidades adotantes leem via compartilhamento.
DROP POLICY IF EXISTS ia_modelo_versoes_author ON public.ia_modelo_versoes;
CREATE POLICY ia_modelo_versoes_author ON public.ia_modelo_versoes AS PERMISSIVE FOR SELECT TO authenticated
  USING (
    (SELECT is_global_admin())
    OR (modelo_id IN (
      SELECT id FROM public.ia_modelos WHERE criado_por = (SELECT auth.uid())
    ))
  );

-- Unidades adotantes leem as versões do modelo compartilhado
-- (policy criada depois da seção 7: depende de ia_modelo_compartilhamentos)

-- ═══════════════════════════════════════════════════════════════════════════════
-- 7. ia_modelo_compartilhamentos
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS public.ia_modelo_compartilhamentos (
  id                uuid            PRIMARY KEY DEFAULT gen_random_uuid(),
  modelo_id          uuid            NOT NULL REFERENCES public.ia_modelos (id) ON DELETE CASCADE,
  -- Compartilhamento pode ser por unidade específica ou por licenciado inteiro
  unit_id            uuid            REFERENCES public.units (id) ON DELETE CASCADE,
  licenciado_id      uuid            REFERENCES public.tenants (id) ON DELETE CASCADE,
  versao_adotada     integer         NOT NULL,
  versoes_atraso     integer         NOT NULL DEFAULT 0,
  compartilhado_em   timestamptz     NOT NULL DEFAULT now(),
  CHECK ( (unit_id IS NOT NULL AND licenciado_id IS NULL)
       OR (unit_id IS NULL AND licenciado_id IS NOT NULL) ),
  UNIQUE (modelo_id, unit_id),
  UNIQUE (modelo_id, licenciado_id)
);

CREATE INDEX IF NOT EXISTS ia_modelo_compartilhamentos_modelo ON public.ia_modelo_compartilhamentos (modelo_id);
CREATE INDEX IF NOT EXISTS ia_modelo_compartilhamentos_unit   ON public.ia_modelo_compartilhamentos (unit_id) WHERE unit_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ia_modelo_compartilhamentos_lic    ON public.ia_modelo_compartilhamentos (licenciado_id) WHERE licenciado_id IS NOT NULL;

ALTER TABLE public.ia_modelo_compartilhamentos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ia_modelo_compartilhamentos FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.ia_modelo_compartilhamentos TO authenticated;
GRANT ALL ON public.ia_modelo_compartilhamentos TO service_role;

-- Unidades adotantes leem as versões do modelo compartilhado
-- (movida da seção 6: depende desta tabela)
DROP POLICY IF EXISTS ia_modelo_versoes_adopted ON public.ia_modelo_versoes;
CREATE POLICY ia_modelo_versoes_adopted ON public.ia_modelo_versoes AS PERMISSIVE FOR SELECT TO authenticated
  USING (
    modelo_id IN (
      SELECT modelo_id FROM public.ia_modelo_compartilhamentos
      WHERE (unit_id = (
        SELECT unit_id FROM profiles WHERE id = (SELECT auth.uid())
      ))
         OR (licenciado_id = (
           SELECT tenant_id FROM units WHERE id = (
             SELECT unit_id FROM profiles WHERE id = (SELECT auth.uid())
           )
         ))
    )
  );

-- FKs de ia_agentes → modelos, adicionadas depois das tabelas existirem
ALTER TABLE public.ia_agentes
  DROP CONSTRAINT IF EXISTS ia_agentes_modelo_fk,
  DROP CONSTRAINT IF EXISTS ia_agentes_modelo_versao_fk;
ALTER TABLE public.ia_agentes
  ADD CONSTRAINT ia_agentes_modelo_fk
    FOREIGN KEY (modelo_id) REFERENCES public.ia_modelos (id) ON DELETE SET NULL,
  ADD CONSTRAINT ia_agentes_modelo_versao_fk
    FOREIGN KEY (modelo_versao_id) REFERENCES public.ia_modelo_versoes (id) ON DELETE SET NULL;

-- Autor do modelo gerencia compartilhamentos
DROP POLICY IF EXISTS ia_modelo_compartilhamentos_author ON public.ia_modelo_compartilhamentos;
CREATE POLICY ia_modelo_compartilhamentos_author ON public.ia_modelo_compartilhamentos AS PERMISSIVE FOR ALL TO authenticated
  USING (
    (SELECT is_global_admin())
    OR (modelo_id IN (
      SELECT id FROM public.ia_modelos WHERE criado_por = (SELECT auth.uid())
    ))
  )
  WITH CHECK (
    (SELECT is_global_admin())
    OR (modelo_id IN (
      SELECT id FROM public.ia_modelos WHERE criado_por = (SELECT auth.uid())
    ))
  );

-- Unidade afetada lê o próprio registro
DROP POLICY IF EXISTS ia_modelo_compartilhamentos_read ON public.ia_modelo_compartilhamentos;
CREATE POLICY ia_modelo_compartilhamentos_read ON public.ia_modelo_compartilhamentos AS PERMISSIVE FOR SELECT TO authenticated
  USING (
    (SELECT is_global_admin())
    OR (unit_id = (
      SELECT unit_id FROM profiles WHERE id = (SELECT auth.uid())
    ))
    OR (licenciado_id = (
      SELECT tenant_id FROM units WHERE id = (
        SELECT unit_id FROM profiles WHERE id = (SELECT auth.uid())
      )
    ))
  );

-- ═══════════════════════════════════════════════════════════════════════════════
-- 8. ia_sugestoes
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS public.ia_sugestoes (
  id             uuid            PRIMARY KEY DEFAULT gen_random_uuid(),
  execucao_id    uuid            NOT NULL REFERENCES public.automacao_execucoes (id) ON DELETE CASCADE,
  agente_id      uuid            NOT NULL REFERENCES public.ia_agentes (id) ON DELETE CASCADE,
  unit_id        uuid            NOT NULL REFERENCES public.units (id) ON DELETE CASCADE,
  lead_id        uuid            NOT NULL REFERENCES public.leads (id) ON DELETE CASCADE,
  acao           text            NOT NULL,
  parametros     jsonb            NOT NULL DEFAULT '{}',
  motivo         text            NOT NULL DEFAULT '',
  status         text            NOT NULL DEFAULT 'pendente'
                   CHECK (status IN ('pendente', 'aprovada', 'recusada', 'expirada', 'executada')),
  decidido_por   uuid            REFERENCES public.profiles (id),
  decidido_em    timestamptz,
  expira_em      timestamptz     NOT NULL DEFAULT (now() + interval '24 hours'),
  criado_em      timestamptz     NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ia_sugestoes_unit_id      ON public.ia_sugestoes (unit_id);
CREATE INDEX IF NOT EXISTS ia_sugestoes_lead_id      ON public.ia_sugestoes (lead_id);
CREATE INDEX IF NOT EXISTS ia_sugestoes_agente_id    ON public.ia_sugestoes (agente_id);
CREATE INDEX IF NOT EXISTS ia_sugestoes_status       ON public.ia_sugestoes (status);
CREATE INDEX IF NOT EXISTS ia_sugestoes_expira_em    ON public.ia_sugestoes (expira_em) WHERE status = 'pendente';

ALTER TABLE public.ia_sugestoes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ia_sugestoes FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ia_sugestoes TO authenticated;
GRANT ALL ON public.ia_sugestoes TO service_role;

-- Gestor da unidade: CRUD completo nas sugestões da unidade
DROP POLICY IF EXISTS ia_sugestoes_gestor ON public.ia_sugestoes;
CREATE POLICY ia_sugestoes_gestor ON public.ia_sugestoes AS PERMISSIVE FOR ALL TO authenticated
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

-- Atendente: só lê sugestões dos leads que lhe foram atribuídos e estão pendentes
DROP POLICY IF EXISTS ia_sugestoes_atendente ON public.ia_sugestoes;
CREATE POLICY ia_sugestoes_atendente ON public.ia_sugestoes AS PERMISSIVE FOR SELECT TO authenticated
  USING (
    status IN ('pendente', 'aprovada', 'recusada', 'expirada')
    AND lead_id IN (
      SELECT l.id FROM public.leads l
      WHERE l.unit_id IN (SELECT unit_id FROM user_units WHERE user_id = (SELECT auth.uid()))
        AND l.responsavel_id = (SELECT auth.uid())
    )
  );

-- ═══════════════════════════════════════════════════════════════════════════════
-- 9. ia_agente_conhecimento_link
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS public.ia_agente_conhecimento_link (
  agente_id        uuid            NOT NULL REFERENCES public.ia_agentes (id) ON DELETE CASCADE,
  conhecimento_id  uuid            NOT NULL REFERENCES public.ia_agente_conhecimento (id) ON DELETE CASCADE,
  PRIMARY KEY (agente_id, conhecimento_id)
);

ALTER TABLE public.ia_agente_conhecimento_link ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ia_agente_conhecimento_link FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.ia_agente_conhecimento_link TO authenticated;
GRANT ALL ON public.ia_agente_conhecimento_link TO service_role;

DROP POLICY IF EXISTS ia_agente_conhecimento_link_rw ON public.ia_agente_conhecimento_link;
CREATE POLICY ia_agente_conhecimento_link_rw ON public.ia_agente_conhecimento_link AS PERMISSIVE FOR ALL TO authenticated
  USING (
    (SELECT is_global_admin())
    OR (agente_id IN (
      SELECT id FROM public.ia_agentes
      WHERE unit_id IN (SELECT unit_id FROM user_units WHERE user_id = (SELECT auth.uid()))
    ))
  )
  WITH CHECK (
    (SELECT is_global_admin())
    OR (agente_id IN (
      SELECT id FROM public.ia_agentes
      WHERE unit_id IN (SELECT unit_id FROM user_units WHERE user_id = (SELECT auth.uid()))
    ))
  );

-- ═══════════════════════════════════════════════════════════════════════════════
-- 10. Função de expiração automática de sugestões
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.fn_expirar_sugestoes_pendentes()
  RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
  expiradas integer;
BEGIN
  UPDATE public.ia_sugestoes
     SET status = 'expirada'
   WHERE status = 'pendente'
     AND expira_em < now();
  GET DIAGNOSTICS expiradas = ROW_COUNT;
  RETURN expiradas;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_expirar_sugestoes_pendentes() FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.fn_expirar_sugestoes_pendentes() TO service_role;

-- ═══════════════════════════════════════════════════════════════════════════════
-- 11. Função de pausa de agentes por correção obrigatória vencida
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.fn_pausar_agentes_correcao_obrigatoria()
  RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
  pausados integer;
BEGIN
  UPDATE public.ia_agentes a
     SET status = 'pausado',
         pausado_em = now(),
         pausado_motivo = 'Correção obrigatória não aceita em 7 dias'
   WHERE a.status = 'aprovado'
     AND a.modelo_versao_id IN (
       SELECT v.id FROM public.ia_modelo_versoes v
        WHERE v.obrigatoria = true
          AND v.criado_em < now() - interval '7 days'
     )
     AND NOT EXISTS (
       SELECT 1 FROM public.ia_modelo_versoes v2
        WHERE v2.modelo_id = a.modelo_id
          AND v2.versao > (
            SELECT v3.versao FROM public.ia_modelo_versoes v3 WHERE v3.id = a.modelo_versao_id
          )
     );
  GET DIAGNOSTICS pausados = ROW_COUNT;
  RETURN pausados;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_pausar_agentes_correcao_obrigatoria() FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.fn_pausar_agentes_correcao_obrigatoria() TO service_role;

-- ═══════════════════════════════════════════════════════════════════════════════
-- 11. Função de busca textual no conhecimento do agente
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.buscar_conhecimento_agente(
  p_agente_id uuid,
  p_query text,
  p_limit int DEFAULT 5
)
RETURNS SETOF public.ia_agente_conhecimento
LANGUAGE sql STABLE AS $$
  SELECT *
  FROM public.ia_agente_conhecimento
  WHERE agente_id = p_agente_id
    AND ativo = true
    AND to_tsvector('portuguese', titulo || ' ' || conteudo) @@
        websearch_to_tsquery('portuguese', p_query)
  ORDER BY ts_rank(to_tsvector('portuguese', titulo || ' ' || conteudo),
                   websearch_to_tsquery('portuguese', p_query)) DESC
  LIMIT p_limit
$$;

REVOKE EXECUTE ON FUNCTION public.buscar_conhecimento_agente(uuid, text, int) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.buscar_conhecimento_agente(uuid, text, int) TO authenticated;

-- ═══════════════════════════════════════════════════════════════════════════════
-- Conferência final
-- ═══════════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  erros text := '';
  nome text;
  cmd text;
BEGIN
  -- RLS ativo em todas as tabelas novas
  FOR nome, cmd IN
    SELECT t.relname, format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.relname)
      FROM pg_class t
     WHERE t.relkind = 'r'
       AND t.relnamespace = 'public'::regnamespace
       AND t.relname IN (
         'ia_agentes', 'ia_agente_conhecimento', 'ia_agente_acoes',
         'ia_modelos', 'ia_modelo_versoes', 'ia_modelo_compartilhamentos',
         'ia_sugestoes', 'ia_agente_conhecimento_link', 'unidade_configs'
       )
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_tables t
      WHERE t.schemaname = 'public' AND t.tablename = nome
        AND t.rowsecurity
    ) THEN
      erros := erros || format('RLS desligado em %I; ', nome);
    END IF;
  END LOOP;

  -- Nenhum privilégio indevido para anon/authenticated nas tabelas novas
  FOR nome IN
    SELECT t.relname FROM pg_class t
     WHERE t.relkind = 'r'
       AND t.relnamespace = 'public'::regnamespace
       AND t.relname IN (
         'ia_agentes', 'ia_agente_conhecimento', 'ia_agente_acoes',
         'ia_modelos', 'ia_modelo_versoes', 'ia_modelo_compartilhamentos',
         'ia_sugestoes', 'ia_agente_conhecimento_link', 'unidade_configs'
       )
  LOOP
    IF has_table_privilege('anon', format('public.%I', nome), 'SELECT') THEN
      erros := erros || format('anon tem SELECT em %I; ', nome);
    END IF;
  END LOOP;

  -- Colunas existem
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'ia_agentes' AND column_name = 'sobreposicoes'
  ) THEN
    erros := erros || 'ia_agentes.sobreposicoes não existe; ';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'ia_sugestoes' AND column_name = 'expira_em'
  ) THEN
    erros := erros || 'ia_sugestoes.expira_em não existe; ';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'unidade_configs' AND column_name = 'ia_api_key'
  ) THEN
    erros := erros || 'unidade_configs.ia_api_key não existe; ';
  END IF;

  -- Trigger da trava de ação ao paciente existe
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'trg_block_agent_patient_action'
      AND tgrelid = 'public.ia_agente_acoes'::regclass
  ) THEN
    erros := erros || 'trigger trg_block_agent_patient_action não existe; ';
  END IF;

  IF erros <> '' THEN
    RAISE EXCEPTION '160: conferência falhou: %', erros;
  END IF;
END $$;
