-- 159_automacao_fluxos.sql
-- Motor de automação V2.0: as tabelas dos fluxos, o rastro das execuções, o
-- lock de concorrência e a flag por unidade que liga o motor novo.
--
-- Por quê: o motor atual (src/lib/automacoes + wa_automations/wa_timed_automations)
-- só sabe "evento → uma ação" e "tempo → uma ação". O motor V2.0 quer fluxos
-- (gatilho → condições → ações), com rastro de cada execução e trava quando dois
-- workers pegam o mesmo lead ao mesmo tempo. As tabelas abaixo são o lugar
-- disso; enquanto a flag AUTOMACAO_V2_ATIVA da unidade está desligada, o motor
-- novo não roda e nada aqui é gravado — o motor atual continua dono dos eventos.
--
-- O que faz:
--   1. automacao_fluxos: o fluxo (gatilho, condições, ações) por unidade. A
--      definição inteira fica em `definicao` (jsonb); `gatilho` é coluna
--      gerada a partir dela, para o cron filtrar sem varrer o jsonb e para
--      não haver duas verdades sobre qual é o gatilho do fluxo.
--   2. automacao_execucoes: o rastro de cada execução (gatilho, resultado,
--      erro, o que foi feito). Guardar tokens e custo é para o agente
--      monitor e o assistente (V2.0-B/E), que rodam no mesmo rastro.
--   3. automacao_locks: trava por (lead, fluxo) com validade de 30s. A
--      aquisição é feita pelo app, em duas etapas atômicas (insert ignorando
--      conflito e update só de trava vencida), sem função no banco: assim a
--      159 não precisa entrar na ordem pós-restore por causa de função.
--   4. unit_features: as flags por unidade (AUTOMACAO_V2_ATIVA). Só o
--      servidor liga e desliga; o navegador só lê a flag da própria unidade.
--   5. mesclar_leads é recriada com as duas tabelas novas que têm chave
--      estrangeira para leads: sem isso a mesclagem passa a recusar todo
--      merge ("chave estrangeira para leads sem tratamento").
--
-- Ordem pós-restore: a 159 recria mesclar_leads, então entra na ordem testada
-- depois da 157 e antes da 118 (118 fecha as funções e aborta se alguma
-- SECURITY DEFINER fora da lista dele ficar executável por authenticated).
--
-- Depende da 113 (is_gestor), da 126 (leads.status) e da 156 (mesclar_leads
-- sem empresas e tickets). Aplicar em produção é [H]: o Infra aplica, com
-- aprovação e backup do dia, como supabase_admin, com --single-transaction;
-- depois registra a versão '159' e roda notify pgrst, 'reload schema'.
-- Sem BEGIN/COMMIT. Idempotente.
--
-- Reversão (só com aprovação; como supabase_admin, --single-transaction):
--   DROP TABLE public.automacao_locks, public.automacao_execucoes,
--                public.automacao_fluxos, public.unit_features;
--   reaplicar a 156 (mesclar_leads sem as tabelas novas).

SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF current_setting('lock_timeout') <> '5s' THEN
    RAISE EXCEPTION '159: rode com --single-transaction (lock_timeout atual: %)', current_setting('lock_timeout');
  END IF;
  IF current_user <> 'supabase_admin' THEN
    RAISE EXCEPTION '159: rodar como supabase_admin (atual: %)', current_user;
  END IF;
  IF to_regprocedure('public.is_gestor()') IS NULL THEN
    RAISE EXCEPTION '159: depende da 113 (função is_gestor() não existe)';
  END IF;
  IF to_regclass('public.leads') IS NULL OR to_regclass('public.units') IS NULL
     OR to_regclass('public.wa_conversations') IS NULL THEN
    RAISE EXCEPTION '159: depende do schema base (leads, units, wa_conversations)';
  END IF;
END $$;

-- ── 1. Fluxos ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.automacao_fluxos (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  unit_id       uuid        NOT NULL REFERENCES public.units (id) ON DELETE CASCADE,
  nome          text        NOT NULL CHECK (length(btrim(nome)) > 0),
  ativo         boolean     NOT NULL DEFAULT true,
  definicao     jsonb       NOT NULL,
  gatilho       text        GENERATED ALWAYS AS (definicao ->> 'trigger') STORED,
  versao        integer     NOT NULL DEFAULT 1 CHECK (versao > 0),
  criado_por    uuid        REFERENCES public.profiles (id) ON DELETE SET NULL,
  criado_em     timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),

  -- De onde veio o fluxo: a regra do motor atual que ele veio. NULL quando o
  -- gestor criou o fluxo na tela. A unicidade abaixo faz o script de migração
  -- ser idempotente (rodar de novo atualiza o fluxo, não cria outro).
  origem        text        CHECK (origem IS NULL OR origem IN (
                   'wa_timed_automations', 'quote_automations', 'arquivamento')),
  origem_id     uuid,

  -- A definição tem que dizer o gatilho e ter as listas de condições e ações:
  -- um fluxo sem gatilho ou sem ação não é um fluxo.
  CONSTRAINT automacao_fluxos_definicao_form CHECK (
    jsonb_typeof(definicao) = 'object'
    AND definicao ? 'trigger'
    AND jsonb_typeof(definicao -> 'acoes') = 'array'
    AND jsonb_array_length(definicao -> 'acoes') > 0
    AND (NOT definicao ? 'condicoes' OR jsonb_typeof(definicao -> 'condicoes') = 'array')
  ),
  CONSTRAINT automacao_fluxos_gatilho_valido CHECK (gatilho IN (
    'mensagem_recebida', 'mensagem_enviada', 'etapa_movida',
    'orcamento_criado', 'orcamento_enviado', 'orcamento_visualizado',
    'orcamento_aceito', 'orcamento_recusado', 'orcamento_expirado',
    'orcamento_em_analise', 'data_chegou', 'data_dia_anterior',
    'lead_criado', 'lead_ganho', 'lead_perdido', 'lead_reaberto',
    'lead_arquivado', 'lead_desarquivado', 'lead_verificado',
    'compareceu_sim', 'compareceu_nao',
    'tarefa_criada', 'tarefa_concluida'
  ))
);

ALTER TABLE public.automacao_fluxos OWNER TO postgres;

CREATE UNIQUE INDEX IF NOT EXISTS idx_automacao_fluxos_origem
  ON public.automacao_fluxos (unit_id, origem, origem_id)
  WHERE origem IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_automacao_fluxos_unit
  ON public.automacao_fluxos (unit_id, ativo);
CREATE INDEX IF NOT EXISTS idx_automacao_fluxos_gatilho
  ON public.automacao_fluxos (gatilho) WHERE ativo;

DROP TRIGGER IF EXISTS automacao_fluxos_atualizado_em ON public.automacao_fluxos;
CREATE TRIGGER automacao_fluxos_atualizado_em
  BEFORE UPDATE ON public.automacao_fluxos
  FOR EACH ROW EXECUTE FUNCTION public.set_atualizado_em();

-- ── 2. Execuções ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.automacao_execucoes (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  fluxo_id        uuid        REFERENCES public.automacao_fluxos (id) ON DELETE SET NULL,
  unit_id         uuid        NOT NULL REFERENCES public.units (id) ON DELETE CASCADE,
  lead_id         uuid        REFERENCES public.leads (id) ON DELETE SET NULL,
  conversation_id uuid        REFERENCES public.wa_conversations (id) ON DELETE SET NULL,
  gatilho         text        NOT NULL,
  resultado       text        NOT NULL CHECK (resultado IN (
                   'executando', 'sucesso', 'pulado', 'falhou', 'loop_detectado', 'aguardando')),
  erro            text,
  contexto        jsonb,
  tipo_agente     text        CHECK (tipo_agente IN ('fluxo', 'monitor', 'assistente')),
  tokens_input    integer     CHECK (tokens_input IS NULL OR tokens_input >= 0),
  tokens_output   integer     CHECK (tokens_output IS NULL OR tokens_output >= 0),
  custo_estimado  numeric(12,6) CHECK (custo_estimado IS NULL OR custo_estimado >= 0),
  profundidade    integer     NOT NULL DEFAULT 0 CHECK (profundidade >= 0),
  iniciado_em     timestamptz NOT NULL DEFAULT now(),
  finalizado_em   timestamptz
);

ALTER TABLE public.automacao_execucoes OWNER TO postgres;

CREATE INDEX IF NOT EXISTS idx_automacao_execucoes_unit
  ON public.automacao_execucoes (unit_id, iniciado_em DESC);
CREATE INDEX IF NOT EXISTS idx_automacao_execucoes_fluxo
  ON public.automacao_execucoes (fluxo_id, iniciado_em DESC);
CREATE INDEX IF NOT EXISTS idx_automacao_execucoes_lead
  ON public.automacao_execucoes (lead_id, iniciado_em DESC);

-- ── 3. Lock de concorrência ─────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.automacao_locks (
  lead_id   uuid        NOT NULL REFERENCES public.leads (id) ON DELETE CASCADE,
  fluxo_id  uuid        NOT NULL REFERENCES public.automacao_fluxos (id) ON DELETE CASCADE,
  expira_em timestamptz NOT NULL,
  criado_em timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (lead_id, fluxo_id)
);

ALTER TABLE public.automacao_locks OWNER TO postgres;

CREATE INDEX IF NOT EXISTS idx_automacao_locks_expira
  ON public.automacao_locks (expira_em);

-- ── 4. Flags por unidade ────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.unit_features (
  unit_id uuid    NOT NULL REFERENCES public.units (id) ON DELETE CASCADE,
  flag    text    NOT NULL CHECK (flag ~ '^[A-Z0-9_]+$'),
  ativo   boolean NOT NULL DEFAULT false,
  PRIMARY KEY (unit_id, flag)
);

ALTER TABLE public.unit_features OWNER TO postgres;

-- ── 5. RLS e privilégios ────────────────────────────────────────────────────
-- Os fluxos são do gestor da unidade: ele lê, escreve e liga. As execuções e
-- as flags ele só lê. Lock e rastro de execução são do servidor (service_role).

ALTER TABLE public.automacao_fluxos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.automacao_execucoes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.automacao_locks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.unit_features ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.automacao_fluxos FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.automacao_fluxos TO authenticated;
GRANT ALL ON public.automacao_fluxos TO service_role;

REVOKE ALL ON public.automacao_execucoes FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.automacao_execucoes TO authenticated;
GRANT ALL ON public.automacao_execucoes TO service_role;

REVOKE ALL ON public.automacao_locks FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.automacao_locks TO service_role;

REVOKE ALL ON public.unit_features FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.unit_features TO authenticated;
GRANT ALL ON public.unit_features TO service_role;

DROP POLICY IF EXISTS gestores_automacao_fluxos ON public.automacao_fluxos;
CREATE POLICY gestores_automacao_fluxos ON public.automacao_fluxos AS PERMISSIVE FOR ALL TO authenticated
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

DROP POLICY IF EXISTS gestores_automacao_execucoes_select ON public.automacao_execucoes;
CREATE POLICY gestores_automacao_execucoes_select ON public.automacao_execucoes AS PERMISSIVE FOR SELECT TO authenticated
  USING (
    (SELECT is_global_admin())
    OR ((SELECT is_gestor())
        AND unit_id IN (SELECT unit_id FROM user_units WHERE user_id = (SELECT auth.uid())))
  );

DROP POLICY IF EXISTS gestores_unit_features_select ON public.unit_features;
CREATE POLICY gestores_unit_features_select ON public.unit_features AS PERMISSIVE FOR SELECT TO authenticated
  USING (
    (SELECT is_global_admin())
    OR ((SELECT is_gestor())
        AND unit_id IN (SELECT unit_id FROM user_units WHERE user_id = (SELECT auth.uid())))
  );

-- ── 6. mesclar_leads com as tabelas novas ───────────────────────────────────
-- Igual à da 156, com automacao_execucoes e automacao_locks na lista de chaves
-- estrangeiras para leads que a mesclagem trata: o rastro da execução vai
-- para o lead mantido e o lock do lead removido some com ele.
CREATE OR REPLACE FUNCTION public.mesclar_leads(manter uuid, remover uuid, por uuid DEFAULT NULL)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = ''
AS $function$
DECLARE
  lm public.leads%ROWTYPE;
  lr public.leads%ROWTYPE;
  nr public.lead_negotiation%ROWTYPE;
  sem_tratamento text;
  status_final text;
  motivo_de_lr boolean;
BEGIN
  -- Depois de um restore o EXECUTE volta para authenticated (ver CLAUDE.md); a
  -- função não pode depender só do GRANT, porque apaga lead de qualquer unidade.
  IF coalesce(auth.role(), '') IN ('anon', 'authenticated') THEN
    RAISE EXCEPTION 'mesclar_leads: só o servidor mescla leads (api/leads/mesclar)' USING ERRCODE = '42501';
  END IF;
  IF manter IS NULL OR remover IS NULL THEN
    RAISE EXCEPTION 'mesclar_leads: informe os dois leads' USING ERRCODE = '22004';
  END IF;
  IF manter = remover THEN
    RAISE EXCEPTION 'mesclar_leads: o lead a manter e o lead a remover são o mesmo' USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.leads WHERE id IN (manter, remover) ORDER BY id FOR UPDATE;
  SELECT * INTO lm FROM public.leads WHERE id = manter;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'mesclar_leads: lead % não existe', manter USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO lr FROM public.leads WHERE id = remover;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'mesclar_leads: lead % não existe', remover USING ERRCODE = 'P0002';
  END IF;
  IF lm.unit_id IS DISTINCT FROM lr.unit_id THEN
    RAISE EXCEPTION 'mesclar_leads: os leads são de unidades diferentes' USING ERRCODE = '22023';
  END IF;

  SELECT string_agg(format('%s.%s', c.conrelid::regclass, a.attname), ', ') INTO sem_tratamento
    FROM pg_catalog.pg_constraint c
    JOIN pg_catalog.pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
   WHERE c.contype = 'f'
     AND c.confrelid = 'public.leads'::regclass
     AND format('%s.%s', c.conrelid::regclass, a.attname) <> ALL (ARRAY[
       'public.lead_contacts.lead_id', 'public.lead_notes.lead_id', 'public.lead_tasks.lead_id',
       'public.lead_responsible_history.lead_id', 'public.lead_stage_history.lead_id',
       'public.notifications.lead_id', 'public.wa_conversations.lead_id',
       'public.wa_campaign_recipients.lead_id', 'public.wa_timed_automation_log.lead_id',
       'public.quotes.lead_id', 'public.lead_negotiation.lead_id', 'public.automation_runs.lead_id',
       'public.lead_tags.lead_id', 'public.lead_anexos.lead_id',
       'public.lead_eventos.lead_id',
       'public.automacao_execucoes.lead_id', 'public.automacao_locks.lead_id']);
  IF sem_tratamento IS NOT NULL THEN
    RAISE EXCEPTION 'mesclar_leads: chave estrangeira para leads sem tratamento: %', sem_tratamento;
  END IF;

  UPDATE public.lead_contacts            SET lead_id = manter WHERE lead_id = remover;
  UPDATE public.lead_notes               SET lead_id = manter WHERE lead_id = remover;
  UPDATE public.lead_tasks               SET lead_id = manter WHERE lead_id = remover;
  UPDATE public.lead_responsible_history SET lead_id = manter WHERE lead_id = remover;
  UPDATE public.lead_stage_history       SET lead_id = manter WHERE lead_id = remover;
  UPDATE public.notifications            SET lead_id = manter WHERE lead_id = remover;
  UPDATE public.wa_conversations         SET lead_id = manter WHERE lead_id = remover;
  UPDATE public.wa_campaign_recipients   SET lead_id = manter WHERE lead_id = remover;
  UPDATE public.wa_timed_automation_log  SET lead_id = manter WHERE lead_id = remover;
  UPDATE public.quotes                   SET lead_id = manter WHERE lead_id = remover;
  UPDATE public.automation_runs          SET lead_id = manter WHERE lead_id = remover;
  UPDATE public.lead_anexos              SET lead_id = manter WHERE lead_id = remover;
  UPDATE public.lead_eventos             SET lead_id = manter WHERE lead_id = remover;
  UPDATE public.automacao_execucoes      SET lead_id = manter WHERE lead_id = remover;

  -- Os dois podem ter a mesma tag (chave primária lead_id, tag_id)
  INSERT INTO public.lead_tags (lead_id, tag_id, unit_id, criado_em, criado_por)
  SELECT manter, tag_id, unit_id, criado_em, criado_por FROM public.lead_tags WHERE lead_id = remover
  ON CONFLICT (lead_id, tag_id) DO NOTHING;
  DELETE FROM public.lead_tags WHERE lead_id = remover;

  SELECT * INTO nr FROM public.lead_negotiation WHERE lead_id = remover;
  IF FOUND THEN
    IF EXISTS (SELECT 1 FROM public.lead_negotiation WHERE lead_id = manter) THEN
      UPDATE public.lead_negotiation
         SET valor_proposta  = coalesce(valor_proposta, nr.valor_proposta),
             modelo          = coalesce(modelo, nr.modelo),
             valor_negociado = coalesce(valor_negociado, nr.valor_negociado)
       WHERE lead_id = manter;
      DELETE FROM public.lead_negotiation WHERE lead_id = remover;
    ELSE
      UPDATE public.lead_negotiation SET lead_id = manter WHERE lead_id = remover;
    END IF;
  END IF;

  -- Negócio: ganho em qualquer um vale; senão, aberto em qualquer um vale
  status_final := CASE
    WHEN 'ganho'  IN (lm.status, lr.status) THEN 'ganho'
    WHEN 'aberto' IN (lm.status, lr.status) THEN 'aberto'
    ELSE 'perdido'
  END;
  -- Os dois perdidos: fica o motivo da perda mais recente
  motivo_de_lr := lr.status = 'perdido'
    AND (lm.status <> 'perdido'
         OR (lr.perdido_em IS NOT NULL AND (lm.perdido_em IS NULL OR lr.perdido_em > lm.perdido_em)));

  -- Apaga antes de completar `manter`: com o índice único da 122, copiar o
  -- telefone de `remover` para `manter` com os dois ainda vivos daria 23505
  DELETE FROM public.leads WHERE id = remover;

  UPDATE public.leads
     SET telefone        = coalesce(lm.telefone, lr.telefone),
         email           = coalesce(lm.email, lr.email),
         cpf             = coalesce(lm.cpf, lr.cpf),
         data_nascimento = coalesce(lm.data_nascimento, lr.data_nascimento),
         sobrenome       = coalesce(lm.sobrenome, lr.sobrenome),
         observacoes_cli = coalesce(lm.observacoes_cli, lr.observacoes_cli),
         origem          = coalesce(lm.origem, lr.origem),
         campanha_id     = coalesce(lm.campanha_id, lr.campanha_id),
         -- `||` fica com o valor da direita: o do lead mantido vence
         campos          = lr.campos || lm.campos,
         is_converted    = lm.is_converted OR lr.is_converted,
         status          = status_final,
         ganho_em        = greatest(lm.ganho_em, lr.ganho_em),
         perdido_em      = greatest(lm.perdido_em, lr.perdido_em),
         motivo_perda_id = CASE WHEN status_final <> 'perdido' THEN NULL
                                WHEN motivo_de_lr THEN lr.motivo_perda_id ELSE lm.motivo_perda_id END,
         motivo_perda    = CASE WHEN status_final <> 'perdido' THEN NULL
                                WHEN motivo_de_lr THEN lr.motivo_perda ELSE lm.motivo_perda END,
         wa_optin_at     = least(lm.wa_optin_at, lr.wa_optin_at),
         -- opt-out é obrigação legal: basta o dos dois ter pedido
         wa_optout_at    = coalesce(lm.wa_optout_at, lr.wa_optout_at),
         created_at      = least(lm.created_at, lr.created_at)
   WHERE id = manter;

  INSERT INTO public.lead_notes (lead_id, unit_id, autor_id, conteudo)
  VALUES (manter, lm.unit_id, por,
          format('Lead mesclado com %s em %s',
                 concat_ws(' ', lr.nome, lr.sobrenome),
                 to_char(now() AT TIME ZONE 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI')));
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.mesclar_leads(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.mesclar_leads(uuid, uuid, uuid) TO service_role;

-- ── Conferência ──────────────────────────────────────────────────────────────
DO $$
DECLARE outras text;
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.automacao_fluxos'::regclass)
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.automacao_execucoes'::regclass)
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.automacao_locks'::regclass)
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.unit_features'::regclass) THEN
    RAISE EXCEPTION '159: RLS desligado em alguma tabela nova';
  END IF;
  IF has_table_privilege('anon', 'public.automacao_fluxos', 'SELECT')
     OR has_table_privilege('anon', 'public.automacao_execucoes', 'SELECT')
     OR has_table_privilege('anon', 'public.automacao_locks', 'SELECT')
     OR has_table_privilege('anon', 'public.unit_features', 'SELECT')
     OR has_table_privilege('authenticated', 'public.automacao_execucoes', 'INSERT,UPDATE,DELETE,TRUNCATE')
     OR has_table_privilege('authenticated', 'public.automacao_locks', 'SELECT')
     OR has_table_privilege('authenticated', 'public.unit_features', 'INSERT,UPDATE,DELETE,TRUNCATE')
     OR has_table_privilege('authenticated', 'public.automacao_fluxos', 'TRUNCATE') THEN
    RAISE EXCEPTION '159: privilégios inesperados nas tabelas do motor V2.0';
  END IF;
  IF has_function_privilege('authenticated', 'public.mesclar_leads(uuid,uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.mesclar_leads(uuid,uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION '159: mesclar_leads executável por anon/authenticated';
  END IF;
  SELECT string_agg(policyname, ', ') INTO outras
    FROM pg_policies
   WHERE schemaname = 'public'
     AND tablename IN ('automacao_fluxos', 'automacao_execucoes', 'automacao_locks', 'unit_features')
     AND policyname NOT IN ('gestores_automacao_fluxos', 'gestores_automacao_execucoes_select',
                            'gestores_unit_features_select');
  IF outras IS NOT NULL THEN
    RAISE EXCEPTION '159: policies inesperadas nas tabelas do motor V2.0: %', outras;
  END IF;
END $$;
