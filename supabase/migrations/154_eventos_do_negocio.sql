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
--   4. mesclar_leads (igual à da 147) passa a levar os eventos do lead removido
--      para o mantido. A guarda dela recusa FK para leads sem tratamento, então
--      sem isto toda mesclagem falharia.
--
-- Não cobre: arquivamentos anteriores a esta migração (não há de onde tirar).
--
-- Ordem pós-restore: depois da 153, antes da 156 e da 118 (fecha EXECUTE de
-- fn_lead_evento_arquivo e de mesclar_leads). A 147 saiu da ordem: a 156 apaga o
-- que ela criou, e reaplicar a 147 recriaria as tabelas e as funções apagadas.
-- Depois da 156, esta migração recria mesclar_leads ainda citando
-- empresa_vinculos e tickets (tabelas que já não existem); a 156 vem logo
-- depois na ordem e a recria sem eles.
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
--   recriar mesclar_leads sem lead_eventos: é a mesclar_leads da 156 (que já não
--   mexe em empresas e tickets) com as linhas de lead_eventos tiradas. A seção 7
--   da 147 só serve se a 156 ainda não tiver sido aplicada — ela mexe em
--   empresa_vinculos e tickets, que a 156 apaga.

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

  -- clock_timestamp: dois eventos na mesma transação ficam na ordem em que aconteceram
  INSERT INTO public.lead_eventos (lead_id, unit_id, tipo, detalhe, autor_id, criado_em)
  VALUES (NEW.id, NEW.unit_id, v_tipo, v_detalhe,
          (SELECT p.id FROM public.profiles p WHERE p.id = auth.uid()), clock_timestamp());
  RETURN NULL;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.fn_lead_evento_arquivo() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_lead_evento_arquivo ON public.leads;
CREATE TRIGGER trg_lead_evento_arquivo AFTER UPDATE OF arquivado_em, arquivado_motivo ON public.leads
  FOR EACH ROW EXECUTE FUNCTION public.fn_lead_evento_arquivo();

-- ── 4. Mesclar leads leva os eventos ────────────────────────────────────────
-- Igual à da 147, com lead_eventos na lista e no que é movido.
CREATE OR REPLACE FUNCTION public.mesclar_leads(manter uuid, remover uuid, por uuid DEFAULT NULL)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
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
       'public.empresa_vinculos.lead_id', 'public.tickets.lead_id', 'public.lead_eventos.lead_id']);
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
  UPDATE public.tickets                  SET lead_id = manter WHERE lead_id = remover;
  UPDATE public.lead_eventos             SET lead_id = manter WHERE lead_id = remover;

  -- Os dois podem estar na mesma empresa (chave primária empresa_id, lead_id)
  INSERT INTO public.empresa_vinculos (empresa_id, lead_id, papel, criado_em)
  SELECT empresa_id, manter, papel, criado_em FROM public.empresa_vinculos WHERE lead_id = remover
  ON CONFLICT (empresa_id, lead_id) DO NOTHING;
  DELETE FROM public.empresa_vinculos WHERE lead_id = remover;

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
         -- opt-out é obrigação legal: basta um dos dois ter pedido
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
BEGIN
  IF has_function_privilege('authenticated', 'public.fn_lead_evento_arquivo()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.fn_lead_evento_arquivo()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.mesclar_leads(uuid,uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.mesclar_leads(uuid,uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION '154: funções SECURITY DEFINER executáveis por anon/authenticated';
  END IF;
  IF has_table_privilege('authenticated', 'public.lead_eventos', 'INSERT')
     OR has_table_privilege('anon', 'public.lead_eventos', 'SELECT') THEN
    RAISE EXCEPTION '154: lead_eventos aberta além de SELECT para authenticated';
  END IF;
END $$;
