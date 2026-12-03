-- 157_agendamento.sql
-- Agendamento e comparecimento do paciente (Fatia 3 do diagnóstico).
--
-- Por quê: hoje não existe onde a data e hora do agendamento fique. A tela do dia
-- do atendente, o lembrete D-1 e as métricas do Funil leem a mesma data, então ela
-- precisa ser uma coluna (índice, faixa de data, fuso). O que o gestor quer mudar
-- — o nome que aparece ("Agendado para", "Próxima dose"), a etapa que recebe o
-- negócio agendado, se o comparecimento é obrigatório, quantos dias antes o
-- lembrete sai — fica em funnels.config, por funil.
--
-- O que faz:
--   1. leads.agendado_para timestamptz: o instante do agendamento.
--      leads.compareceu boolean: null = ainda não decidido, true = compareceu,
--      false = faltou. Reagendar zera o comparecimento (trigger).
--   2. funnels.config jsonb: a configuração de agendamento do funil, com CHECK
--      de forma e um trigger que recusa etapa de outro funil. Só gestor muda.
--      Chaves: rotulo_agendamento, etapa_agendamento, etapa_retorno,
--      comparecimento_obrigatorio, antecedencia_dias.
--   3. campos_lead.tipo aceita 'data_hora' (a 'data' de hoje é só YYYY-MM-DD) e
--      campo_valor_valido valida esse tipo: o app manda o horário de Brasília
--      convertido para instante (inputBRParaISO) e o banco guarda ISO.
--   4. leads_kanban traz agendado_para e compareceu, para o card do quadro
--      mostrar o agendamento (definição da 151 + as duas colunas).
--   5. Funil que exige comparecimento barra o ganho sem resposta
--      (trigger fn_lead_comparecimento): vale no quadro, no chat, na lista do
--      dia e na automação, porque a trava é no banco.
--
-- Aplicar em produção é [H]: o Infra aplica, com aprovação e backup do dia, como
-- supabase_admin, com --single-transaction; depois registra a versão '157' e roda
-- notify pgrst, 'reload schema'. Sem BEGIN/COMMIT. Idempotente. Depois do deploy
-- do app (o app novo lê agendado_para/compareceu e grava funnels.config).
-- Depois de um restore: reaplicar depois da 156 e antes da 118 (ordem
-- pós-restore): a 157 recria campo_valor_valido e leads_kanban, que estão na
-- lista da 129 e da 151.
--
-- Reversão (só com aprovação):
--   DROP TRIGGER IF EXISTS trg_lead_comparecimento ON public.leads;
--   DROP FUNCTION IF EXISTS public.fn_lead_comparecimento();
--   DROP TRIGGER IF EXISTS trg_lead_agendamento ON public.leads;
--   DROP FUNCTION IF EXISTS public.fn_lead_agendamento();
--   DROP TRIGGER IF EXISTS trg_funnel_config ON public.funnels;
--   DROP FUNCTION IF EXISTS public.fn_funnel_config();
--   ALTER TABLE public.funnels DROP COLUMN IF EXISTS config;
--   ALTER TABLE public.leads DROP COLUMN IF EXISTS compareceu;
--   ALTER TABLE public.leads DROP COLUMN IF EXISTS agendado_para;
--   (a volta de campos_lead.tipo e de campo_valor_valido é reaplicar a 129; a
--    volta da view é reaplicar a 151.)

SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF current_setting('lock_timeout') <> '5s' THEN
    RAISE EXCEPTION '157: rode com --single-transaction (lock_timeout atual: %)', current_setting('lock_timeout');
  END IF;
  IF current_user <> 'supabase_admin' THEN
    RAISE EXCEPTION '157: rodar como supabase_admin (atual: %)', current_user;
  END IF;
  IF to_regclass('public.leads') IS NULL THEN
    RAISE EXCEPTION '157: depende da 001 (leads)';
  END IF;
  IF to_regclass('public.funnel_stages') IS NULL THEN
    RAISE EXCEPTION '157: depende da 002 (funnel_stages)';
  END IF;
  IF to_regclass('public.campos_lead') IS NULL THEN
    RAISE EXCEPTION '157: depende da 129 (campos_lead)';
  END IF;
END $$;

-- ── 1. colunas no negócio ────────────────────────────────────────────────────

ALTER TABLE public.leads ADD COLUMN IF NOT EXISTS agendado_para timestamptz;
ALTER TABLE public.leads ADD COLUMN IF NOT EXISTS compareceu boolean;

COMMENT ON COLUMN public.leads.agendado_para IS
  'Instante do agendamento (Fatia 3). O app grava o horário de Brasília já convertido para instante (inputBRParaISO).';
COMMENT ON COLUMN public.leads.compareceu IS
  'Comparecimento: null = ainda não decidido, true = compareceu, false = faltou. Reagendar zera.';

CREATE INDEX IF NOT EXISTS idx_leads_agendado_para
  ON public.leads (agendado_para)
  WHERE agendado_para IS NOT NULL;

-- Reagendar zera o comparecimento: quem marcou "compareceu" na visita anterior
-- não pode valer para a nova data. Se a mesma escrita mexe nos dois campos, o
-- comparecimento novo vale (a condição abaixo só zera quando ele não mudou).
CREATE OR REPLACE FUNCTION public.fn_lead_agendamento()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
BEGIN
  IF NEW.agendado_para IS DISTINCT FROM OLD.agendado_para
     AND NEW.compareceu IS NOT DISTINCT FROM OLD.compareceu THEN
    NEW.compareceu := NULL;
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.fn_lead_agendamento() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_lead_agendamento ON public.leads;
CREATE TRIGGER trg_lead_agendamento
  BEFORE UPDATE OF agendado_para, compareceu ON public.leads
  FOR EACH ROW EXECUTE FUNCTION public.fn_lead_agendamento();

-- ── 2. configuração por funil ────────────────────────────────────────────────

ALTER TABLE public.funnels ADD COLUMN IF NOT EXISTS config jsonb NOT NULL DEFAULT '{}'::jsonb;

COMMENT ON COLUMN public.funnels.config IS
  'Configuração do funil. Agendamento: rotulo_agendamento, etapa_agendamento, etapa_retorno, comparecimento_obrigatorio, antecedencia_dias.';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.funnels'::regclass
                 AND conname = 'funnels_config_check') THEN
    ALTER TABLE public.funnels ADD CONSTRAINT funnels_config_check CHECK (
      jsonb_typeof(config) = 'object'
      AND (CASE WHEN config ? 'rotulo_agendamento'
            THEN jsonb_typeof(config->'rotulo_agendamento') = 'string'
                 AND char_length(btrim(config->>'rotulo_agendamento')) BETWEEN 1 AND 80
            ELSE true END)
      AND (CASE WHEN config ? 'etapa_agendamento'
            THEN jsonb_typeof(config->'etapa_agendamento') = 'string'
                 AND (config->>'etapa_agendamento') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
            ELSE true END)
      AND (CASE WHEN config ? 'etapa_retorno'
            THEN jsonb_typeof(config->'etapa_retorno') = 'string'
                 AND (config->>'etapa_retorno') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
            ELSE true END)
      AND (CASE WHEN config ? 'comparecimento_obrigatorio'
            THEN jsonb_typeof(config->'comparecimento_obrigatorio') = 'boolean'
            ELSE true END)
      AND (CASE WHEN config ? 'antecedencia_dias'
            THEN jsonb_typeof(config->'antecedencia_dias') = 'number'
                 AND (config->>'antecedencia_dias')::numeric BETWEEN 0 AND 30
            ELSE true END)
    );
  END IF;
END $$;

-- A etapa de agendamento (e a de retorno) têm de ser etapas deste funil, e a
-- configuração é do gestor: um atendente mexe nas regras do funil, não nelas.
CREATE OR REPLACE FUNCTION public.fn_funnel_config()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  chave text;
BEGIN
  FOR chave IN
    SELECT k FROM jsonb_object_keys(NEW.config) k
     WHERE k IN ('etapa_agendamento', 'etapa_retorno')
  LOOP
    IF (NEW.config->>chave) ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.funnel_stages s
        WHERE s.id = (NEW.config->>chave)::uuid AND s.funnel_id = NEW.id
      ) THEN
        RAISE EXCEPTION '157: % não é uma etapa deste funil', chave USING ERRCODE = '23514';
      END IF;
    END IF;
  END LOOP;

  -- A policy de funnels já deixa só gestor (ou admin global) atualizar a linha;
  -- a trava aqui é para o dia em que a policy afrouxar, e para o servidor.
  IF TG_OP = 'UPDATE' AND NEW.config IS DISTINCT FROM OLD.config
     AND current_user NOT IN ('service_role', 'supabase_admin', 'postgres')
     AND NOT (public.is_global_admin() OR public.is_gestor()) THEN
    RAISE EXCEPTION '157: só gestor muda a configuração do funil' USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.fn_funnel_config() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_funnel_config ON public.funnels;
CREATE TRIGGER trg_funnel_config
  BEFORE INSERT OR UPDATE OF config ON public.funnels
  FOR EACH ROW EXECUTE FUNCTION public.fn_funnel_config();

-- ── 3. data com hora em campo personalizado ──────────────────────────────────

ALTER TABLE public.campos_lead DROP CONSTRAINT IF EXISTS campos_lead_tipo_check;
ALTER TABLE public.campos_lead ADD CONSTRAINT campos_lead_tipo_check
  CHECK (tipo IN ('texto', 'numero', 'data', 'data_hora', 'selecao', 'multipla',
                  'sim_nao', 'telefone', 'email', 'moeda'));

COMMENT ON COLUMN public.campos_lead.tipo IS
  'Tipo do campo: texto, numero, data (só dia), data_hora (dia e hora), selecao, multipla, sim_nao, telefone, email, moeda.';

-- campo_valor_valido (129) com o tipo novo. O valor é o instante em ISO: o app
-- manda o horário de Brasília já convertido (inputBRParaISO) e valida o formato
-- no cliente; aqui, o banco confere que a string é um instante de verdade.
CREATE OR REPLACE FUNCTION public.campo_valor_valido(tipo text, opcoes jsonb, valor jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO ''
AS $function$
DECLARE
  t text := jsonb_typeof(valor);
  s text;
BEGIN
  IF valor IS NULL THEN
    RETURN false;
  END IF;
  s := CASE WHEN t = 'string' THEN valor #>> '{}' END;
  CASE tipo
    WHEN 'texto' THEN
      RETURN t = 'string' AND btrim(s) <> '' AND char_length(s) <= 2000;
    WHEN 'numero' THEN
      RETURN t = 'number';
    WHEN 'moeda' THEN
      RETURN t = 'number' AND valor::numeric = round(valor::numeric, 2);
    WHEN 'sim_nao' THEN
      RETURN t = 'boolean';
    WHEN 'data' THEN
      IF t <> 'string' OR s !~ '^(19|2[01])[0-9]{2}-[0-9]{2}-[0-9]{2}$' THEN
        RETURN false;
      END IF;
      BEGIN
        RETURN to_char(make_date(substr(s, 1, 4)::int, substr(s, 6, 2)::int, substr(s, 9, 2)::int), 'YYYY-MM-DD') = s;
      EXCEPTION WHEN OTHERS THEN
        RETURN false;
      END;
    WHEN 'data_hora' THEN
      -- Instante ISO 8601 com fuso: 2026-12-04T17:00:00.000Z, 2026-12-04T14:00:00-03:00
      IF t <> 'string' OR s !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2})?(\.[0-9]{1,3})?(Z|[+-][0-9]{2}:[0-9]{2})$' THEN
        RETURN false;
      END IF;
      BEGIN
        RETURN s::timestamptz <> 'infinity'::timestamptz
           AND s::timestamptz <> '-infinity'::timestamptz;
      EXCEPTION WHEN OTHERS THEN
        RETURN false;
      END;
    WHEN 'selecao' THEN
      RETURN t = 'string' AND jsonb_typeof(opcoes) = 'array' AND opcoes ? s;
    WHEN 'multipla' THEN
      RETURN t = 'array' AND jsonb_typeof(opcoes) = 'array'
        AND jsonb_array_length(valor) > 0
        AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(valor) e
                         WHERE jsonb_typeof(e) <> 'string' OR NOT opcoes ? (e #>> '{}'))
        AND (SELECT count(DISTINCT e) FROM jsonb_array_elements(valor) e) = jsonb_array_length(valor);
    WHEN 'telefone' THEN
      RETURN t = 'string' AND s ~ '^[0-9 ()+.-]+$'
        AND char_length(regexp_replace(s, '[^0-9]', '', 'g')) BETWEEN 8 AND 15;
    WHEN 'email' THEN
      RETURN t = 'string' AND char_length(s) <= 254 AND s ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$';
    ELSE
      RETURN false;
  END CASE;
END;
$function$;

REVOKE EXECUTE ON FUNCTION
  public.campo_chave_slug(text),
  public.campo_opcoes_validas(jsonb),
  public.campo_valor_valido(text, jsonb, jsonb)
FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION
  public.campo_chave_slug(text),
  public.campo_opcoes_validas(jsonb),
  public.campo_valor_valido(text, jsonb, jsonb)
TO authenticated, service_role;

-- ── 4. o quadro vê o agendamento ─────────────────────────────────────────────
-- Definição EXATA da 151 (que já traz o contato no FROM), com as duas colunas
-- do agendamento.
CREATE OR REPLACE VIEW public.leads_kanban WITH (security_invoker = true) AS
 SELECT l.id, l.nome, l.sobrenome, l.profissao, l.cidade, l.estado, l.pais,
    l.instagram, l.site, l.email, l.telefone, l.responsavel_id, l.arquivado,
    l.motivo_perda, l.ordem, l.created_at, l.updated_at, l.funnel_id, l.stage_id,
    l.origem, l.stage_changed_at, l.unit_id, l.is_converted,
    COALESCE(NULLIF(TRIM(p.apelido), ''), split_part(p.full_name, ' ', 1)) AS responsavel_nome,
    p.avatar_url AS responsavel_avatar,
    fs.nome AS stage_nome, fs.cor AS stage_cor, fs.ordem AS stage_ordem,
    fs.alerta_horas AS stage_alerta_horas,
    fs.sla_mensal AS stage_sla_mensal,
    f.nome AS funnel_nome,
    ln.valor_proposta, ln.modelo, ln.valor_negociado,
    (SELECT COALESCE(SUM(q.total_calculado), 0) FROM quotes q
     WHERE q.lead_id = l.id AND q.status IN ('enviado','visualizado','em_negociacao','aceito')
    )::numeric(12,2) AS valor_orcamentos,
    (SELECT MIN(t2.data_limite) FROM lead_tasks t2
     WHERE t2.lead_id = l.id AND t2.concluida = false AND t2.data_limite IS NOT NULL
    ) AS proxima_tarefa_data,
    ((SELECT count(*) FROM lead_tasks t WHERE t.lead_id = l.id AND t.concluida = false))::integer AS tarefas_pendentes,
    ((SELECT count(*) FROM lead_notes n WHERE n.lead_id = l.id))::integer AS total_notas,
    ((SELECT count(*) FROM lead_contacts c WHERE c.lead_id = l.id))::integer AS total_contatos,
    l.status, l.ganho_em, l.perdido_em, l.motivo_perda_id,
    mp.nome AS motivo_perda_nome,
    fs.resultado AS stage_resultado,
    l.arquivado_em, l.arquivado_motivo, l.arquivado_por,
    l.campos || COALESCE(ct.campos, '{}'::jsonb) AS campos,
    -- as colunas novas do agendamento entram no fim: CREATE OR REPLACE VIEW só
    -- aceita coluna nova depois da última.
    l.agendado_para, l.compareceu
   FROM leads l
     LEFT JOIN profiles p ON p.id = l.responsavel_id
     LEFT JOIN funnel_stages fs ON fs.id = l.stage_id
     LEFT JOIN funnels f ON f.id = l.funnel_id
     LEFT JOIN lead_negotiation ln ON ln.lead_id = l.id
     LEFT JOIN motivos_perda mp ON mp.id = l.motivo_perda_id
     LEFT JOIN contatos ct ON ct.id = l.contato_id
  WHERE NOT l.arquivado
  ORDER BY fs.ordem, l.ordem, l.created_at;

REVOKE ALL ON public.leads_kanban FROM anon;
GRANT SELECT ON public.leads_kanban TO authenticated, service_role;

-- ── 5. comparecimento obrigatório ───────────────────────────────────────────
-- Quando o funil exige comparecimento, o negócio só entra em ganho depois que
-- o comparecimento foi respondido. A trava fica no banco para valer em todos
-- os caminhos (quadro, chat, lista do dia, automação).
CREATE OR REPLACE FUNCTION public.fn_lead_comparecimento()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  exige boolean;
BEGIN
  IF NEW.stage_id IS NOT DISTINCT FROM OLD.stage_id THEN
    RETURN NEW;
  END IF;
  IF NEW.compareceu IS NOT NULL THEN
    RETURN NEW;
  END IF;

  SELECT CASE WHEN jsonb_typeof(f.config->'comparecimento_obrigatorio') = 'boolean'
              THEN (f.config->>'comparecimento_obrigatorio')::boolean
              ELSE false END
    INTO exige
    FROM public.funnels f
   WHERE f.id = NEW.funnel_id;
  IF NOT COALESCE(exige, false) THEN
    RETURN NEW;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.funnel_stages s
     WHERE s.id = NEW.stage_id AND s.resultado = 'ganho'
  ) THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION '157: este funil exige o comparecimento antes do ganho' USING ERRCODE = '23514';
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.fn_lead_comparecimento() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_lead_comparecimento ON public.leads;
CREATE TRIGGER trg_lead_comparecimento
  BEFORE UPDATE OF stage_id, compareceu ON public.leads
  FOR EACH ROW EXECUTE FUNCTION public.fn_lead_comparecimento();

-- ── Conferência ──────────────────────────────────────────────────────────────
DO $$
DECLARE
  ok boolean;
BEGIN
  SELECT count(*) = 1 INTO ok
    FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'leads' AND column_name = 'agendado_para';
  IF NOT ok THEN RAISE EXCEPTION '157: leads.agendado_para não existe'; END IF;

  SELECT count(*) = 1 INTO ok
    FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'leads' AND column_name = 'compareceu';
  IF NOT ok THEN RAISE EXCEPTION '157: leads.compareceu não existe'; END IF;

  SELECT count(*) = 1 INTO ok
    FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'funnels' AND column_name = 'config';
  IF NOT ok THEN RAISE EXCEPTION '157: funnels.config não existe'; END IF;

  -- o tipo novo tem de passar na validação do banco
  IF NOT public.campo_valor_valido('data_hora', NULL, '"2026-12-04T17:00:00.000Z"'::jsonb) THEN
    RAISE EXCEPTION '157: campo_valor_valido não aceitou data_hora';
  END IF;
  IF public.campo_valor_valido('data_hora', NULL, '"2026-12-04"'::jsonb) THEN
    RAISE EXCEPTION '157: campo_valor_valido aceitou data sem hora em data_hora';
  END IF;
  IF public.campo_valor_valido('data_hora', NULL, '"2026-12-04T17:00:00.000"'::jsonb) THEN
    RAISE EXCEPTION '157: campo_valor_valido aceitou data_hora sem fuso';
  END IF;
  IF public.campo_valor_valido('data', NULL, '"2026-12-04T17:00:00.000Z"'::jsonb) THEN
    RAISE EXCEPTION '157: campo_valor_valido aceitou data_hora como data';
  END IF;

  -- a view do quadro traz as colunas novas
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'leads_kanban' AND column_name = 'agendado_para'
  ) THEN
    RAISE EXCEPTION '157: leads_kanban não traz agendado_para';
  END IF;
END $$;

notify pgrst, 'reload schema';
