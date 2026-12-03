-- 156_remove_empresas_tickets.sql
-- Tira as empresas e os tickets (147) do banco. O app já não os usa (a 155 é a
-- última que o app leu); aqui some o que sobrou no esquema.
--
-- Por quê: a 147 criou as tabelas empresas, empresa_vinculos e tickets, as
-- colunas wa_conversations.empresa_id e notifications.ticket_id, seis funções e
-- os gatilhos. Nada disso tem mais uso: o módulo Empresas e Tickets saiu do
-- produto (decisão de 02/12/2026). Em produção sobrou só o que a CS criou para
-- testar (1 empresa, 1 ticket, 1 funil de ticket, na unidade Teste).
--
-- O que faz:
--   1. Apaga o funil de ticket (e, em cascata, as etapas e os motivos de perda
--      dele). O funil de negócio continua como está.
--   2. Apaga as tabelas empresas, empresa_vinculos e tickets; as colunas
--      wa_conversations.empresa_id e notifications.ticket_id; os gatilhos e as
--      funções da 147 (fn_empresa_vinculo_unidade, fn_conversa_empresa,
--      fn_ticket_consistente, fn_ticket_notifica, fn_funil_objeto_fixo,
--      fn_lead_funil_negocio).
--   3. funnels.objeto passa a aceitar só 'negocio'. A coluna continua: 17
--      lugares do app filtram funis por ela (contados em 03/12/2026), e a
--      função do banco abrir_negocio_da_mensagem (SECURITY DEFINER) valida a
--      etapa contra ela — trocar isso mexeria em função já em produção.
--   4. unidade_modulos: apaga as linhas de 'empresas' e 'tickets' e aperta o
--      CHECK para os quatro módulos que restam (orcamentos, catalogo,
--      campanhas, qrcode).
--   5. mesclar_leads é recriada sem as empresas e os tickets (a da 154 já
--      levava os dois; a guarda dela recusa FK para leads sem tratamento, então
--      sem isto toda mesclagem falharia).
--
-- Não cobre: funis de negócio com leads, campos, automações ou horários — nada
-- disso muda.
--
-- Ordem pós-restore: depois da 154 (recria mesclar_leads) e antes da 118 (fecha
-- EXECUTE). A 147 sai da ordem: ela refazia as tabelas e as funções que esta
-- migração apaga.
--
-- Aplicar em produção é [H]: o Infra aplica, com aprovação e backup do dia, como
-- supabase_admin, com --single-transaction; depois registra a versão '156' e
-- roda notify pgrst, 'reload schema'. Sem BEGIN/COMMIT. Idempotente.
--
-- Ordem com o deploy: **app primeiro, migração depois**. O app desta versão não
-- lê nenhuma das tabelas apagadas; o app anterior quebraria (ele seleciona
-- notifications.ticket_id e wa_conversations.empresa_id).
--
-- Reversão:
--   (reaplicar a 147, que recria as tabelas, as colunas, as funções e o
--   mesclar_leads com empresas e tickets)
--   DROP TRIGGER IF EXISTS trg_lead_funil_negocio ON public.leads;
--   DROP FUNCTION IF EXISTS public.fn_lead_funil_negocio();

SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF current_setting('lock_timeout') <> '5s' THEN
    RAISE EXCEPTION '156: rode com --single-transaction (lock_timeout atual: %)', current_setting('lock_timeout');
  END IF;
  IF current_user <> 'supabase_admin' THEN
    RAISE EXCEPTION '156: rodar como supabase_admin (atual: %)', current_user;
  END IF;
  IF to_regprocedure('public.mesclar_leads(uuid,uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION '156: aplicar depois da 129';
  END IF;
END $$;

-- ── 1. Colunas, gatilhos, tabelas e funções ──────────────────────────────────
-- Os gatilhos das tabelas caem junto com elas; os de wa_conversations e leads
-- são explícitos.
DROP TRIGGER IF EXISTS trg_conversa_empresa ON public.wa_conversations;
DROP TRIGGER IF EXISTS trg_lead_funil_negocio ON public.leads;
DROP TRIGGER IF EXISTS trg_funil_objeto_fixo ON public.funnels;

ALTER TABLE public.wa_conversations DROP COLUMN IF EXISTS empresa_id;
ALTER TABLE public.notifications    DROP COLUMN IF EXISTS ticket_id;

DROP TABLE IF EXISTS public.empresa_vinculos;
DROP TABLE IF EXISTS public.tickets;
DROP TABLE IF EXISTS public.empresas;

DROP FUNCTION IF EXISTS public.fn_empresa_vinculo_unidade();
DROP FUNCTION IF EXISTS public.fn_conversa_empresa();
DROP FUNCTION IF EXISTS public.fn_ticket_consistente();
DROP FUNCTION IF EXISTS public.fn_ticket_notifica();
DROP FUNCTION IF EXISTS public.fn_funil_objeto_fixo();
DROP FUNCTION IF EXISTS public.fn_lead_funil_negocio();

-- ── 2. Funil de ticket ───────────────────────────────────────────────────────
-- Depois das tabelas: tickets.funnel_id é FK RESTRICT e apagaria o funil junto.
-- O funil de ticket não tem mais sentido; as etapas e os motivos de perda dele
-- vão em cascata. Leads, campos, automações e horários bloqueiam (FK RESTRICT):
-- o funil de ticket nunca recebeu lead (o trigger da 147 recusava), mas se
-- algum tiver, a migração aborta e o dado é resolvido à mão.
DELETE FROM public.funnels WHERE objeto = 'ticket';

-- ── 3. funnels.objeto agora é só 'negocio' ──────────────────────────────────
ALTER TABLE public.funnels DROP CONSTRAINT IF EXISTS funnels_objeto_check;
ALTER TABLE public.funnels ADD CONSTRAINT funnels_objeto_check CHECK (objeto = 'negocio');

-- ── 4. Módulos ───────────────────────────────────────────────────────────────
DELETE FROM public.unidade_modulos WHERE modulo IN ('empresas', 'tickets');
ALTER TABLE public.unidade_modulos DROP CONSTRAINT IF EXISTS unidade_modulos_modulo_check;
ALTER TABLE public.unidade_modulos ADD CONSTRAINT unidade_modulos_modulo_check
  CHECK (modulo IN ('orcamentos', 'catalogo', 'campanhas', 'qrcode'));

-- ── 5. mesclar_leads sem empresas e tickets ──────────────────────────────────
-- Igual à da 154, sem as duas linhas de empresa e ticket.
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
       'public.lead_eventos.lead_id']);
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
  IF to_regclass('public.empresas') IS NOT NULL
     OR to_regclass('public.empresa_vinculos') IS NOT NULL
     OR to_regclass('public.tickets') IS NOT NULL THEN
    RAISE EXCEPTION '156: sobrou tabela de empresas ou tickets';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
              WHERE c.relnamespace = 'public'::regnamespace
                AND a.attname IN ('empresa_id', 'ticket_id')
                AND a.attnum > 0 AND NOT a.attisdropped
                AND c.relname IN ('wa_conversations', 'notifications')) THEN
    RAISE EXCEPTION '156: sobrou coluna empresa_id ou ticket_id';
  END IF;
  IF EXISTS (SELECT 1 FROM public.funnels WHERE objeto <> 'negocio') THEN
    RAISE EXCEPTION '156: sobrou funil que não é de negócio';
  END IF;
  IF EXISTS (SELECT 1 FROM public.unidade_modulos WHERE modulo IN ('empresas', 'tickets')) THEN
    RAISE EXCEPTION '156: sobrou módulo de empresas ou tickets';
  END IF;
  IF has_function_privilege('authenticated', 'public.mesclar_leads(uuid,uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.mesclar_leads(uuid,uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION '156: mesclar_leads executável por anon/authenticated';
  END IF;
END $$;
