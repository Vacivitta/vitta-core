-- ============================================================
-- VITTA CORE CRM — Migration 167: correções do banco da V2.0
-- ============================================================
-- Etapa 1 do plano de correção (docs/v2-auditoria.md).
--
-- 1. Gatilhos: a 159 aplicada em produção aceita 19 gatilhos; o código usa 25
--    (mensagem_enviada, lead_ganho, lead_perdido, lead_reaberto,
--    tarefa_reaberta e webhook). A 159 voltou ao texto aplicado; o CHECK novo
--    fica aqui, para valer em quem já rodou a 159.
-- 2. unidade_configs (chave de IA): só o servidor lê e grava. O navegador não
--    tem nenhum privilégio. Nenhuma tela grava a chave ainda.
-- 3. campanhas.access_token_meta: o navegador não lê nem grava a coluna.
--    meta_conectada (gerada) diz se há token, sem mostrá-lo. O token é gravado
--    por /api/campanhas/[id]/token, com o cliente admin.
-- 4. ia_agente_acoes: o gestor edita as ações do agente (a tela fazia PUT e
--    recebia 403). A policy já exige o agente visível, e ia_agentes só é
--    visível ao gestor; o trigger fn_block_agent_patient_action continua
--    travando enviar_modelo e executar_fluxo em 'sugerir'.
-- 5. buscar_campanha_por_utm pode inserir a campanha "Sem origem": VOLATILE
--    (STABLE fazia o INSERT falhar). Só o servidor chama.
-- 6. Modelos compartilhados: as policies de leitura da 160 usavam a unidade
--    ativa (profiles.unit_id), o que a 140 proíbe; passam a usar user_units.
--
-- 7. mesclar_leads: a guarda recusava toda mesclagem com a 160 e a 161
--    aplicadas (ia_sugestoes.lead_id e lead_campanhas.lead_id sem tratamento).
--
-- Ordem pós-restore: recria mesclar_leads (SECURITY DEFINER), então entra na
-- ordem depois da 159 (que recria a função sem as tabelas novas) e antes da
-- 118. Os privilégios de buscar_campanha_por_utm voltam pela 164.
--
-- Aplicar como supabase_admin, com --single-transaction.

-- ── 1. Gatilhos ─────────────────────────────────────────────────────────────

ALTER TABLE public.automacao_fluxos DROP CONSTRAINT IF EXISTS automacao_fluxos_gatilho_valido;
ALTER TABLE public.automacao_fluxos ADD CONSTRAINT automacao_fluxos_gatilho_valido CHECK (gatilho IN (
  'mensagem_recebida', 'mensagem_enviada', 'etapa_movida',
  'orcamento_criado', 'orcamento_enviado', 'orcamento_visualizado',
  'orcamento_aceito', 'orcamento_recusado', 'orcamento_expirado',
  'orcamento_em_analise', 'data_chegou', 'data_dia_anterior',
  'lead_criado', 'lead_ganho', 'lead_perdido', 'lead_reaberto',
  'lead_arquivado', 'lead_desarquivado', 'lead_verificado',
  'compareceu_sim', 'compareceu_nao',
  'tarefa_criada', 'tarefa_concluida', 'tarefa_reaberta',
  'webhook'
));

-- ── 2. unidade_configs: só o servidor ───────────────────────────────────────

DROP POLICY IF EXISTS unidade_configs_rw ON public.unidade_configs;
REVOKE ALL ON public.unidade_configs FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.unidade_configs TO service_role;

-- ── 3. campanhas: token fora do alcance do navegador ────────────────────────

ALTER TABLE public.campanhas
  ADD COLUMN IF NOT EXISTS meta_conectada boolean
  GENERATED ALWAYS AS (pixel_id IS NOT NULL AND access_token_meta IS NOT NULL) STORED;

REVOKE ALL ON public.campanhas FROM PUBLIC, anon, authenticated;
GRANT SELECT (id, unit_id, nome, plataforma, utm_source, utm_medium, utm_campaign,
              utm_content, utm_term, pixel_id, gasto_diario, ativa, criado_em,
              atualizado_em, meta_conectada)
  ON public.campanhas TO authenticated;
GRANT INSERT (unit_id, nome, plataforma, utm_source, utm_medium, utm_campaign,
              utm_content, utm_term, pixel_id, gasto_diario, ativa)
  ON public.campanhas TO authenticated;
GRANT UPDATE (nome, plataforma, utm_source, utm_medium, utm_campaign,
              utm_content, utm_term, pixel_id, gasto_diario, ativa)
  ON public.campanhas TO authenticated;
GRANT DELETE ON public.campanhas TO authenticated;
GRANT ALL ON public.campanhas TO service_role;

-- ── 4. ia_agente_acoes: o gestor edita ──────────────────────────────────────

GRANT SELECT, INSERT, UPDATE, DELETE ON public.ia_agente_acoes TO authenticated;

-- ── 5. buscar_campanha_por_utm ──────────────────────────────────────────────

ALTER FUNCTION public.buscar_campanha_por_utm(uuid, text, text) VOLATILE;
REVOKE EXECUTE ON FUNCTION public.buscar_campanha_por_utm(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.buscar_campanha_por_utm(uuid, text, text) TO service_role;

-- ── 6. Modelos compartilhados: unidades do usuário, não a unidade ativa ─────
-- A 160 lia profiles.unit_id (a unidade ativa), o que a 140 proíbe: quem tem
-- várias unidades só via os modelos da que estava aberta. Passa a valer
-- qualquer unidade do usuário (user_units) e o licenciado dessas unidades.

DROP POLICY IF EXISTS ia_modelo_versoes_adopted ON public.ia_modelo_versoes;
CREATE POLICY ia_modelo_versoes_adopted ON public.ia_modelo_versoes AS PERMISSIVE FOR SELECT TO authenticated
  USING (
    modelo_id IN (
      SELECT c.modelo_id FROM public.ia_modelo_compartilhamentos c
      WHERE c.unit_id IN (SELECT uu.unit_id FROM public.user_units uu WHERE uu.user_id = (SELECT auth.uid()))
         OR c.licenciado_id IN (
           SELECT u.tenant_id FROM public.units u
           WHERE u.id IN (SELECT uu.unit_id FROM public.user_units uu WHERE uu.user_id = (SELECT auth.uid()))
         )
    )
  );

DROP POLICY IF EXISTS ia_modelo_compartilhamentos_read ON public.ia_modelo_compartilhamentos;
CREATE POLICY ia_modelo_compartilhamentos_read ON public.ia_modelo_compartilhamentos AS PERMISSIVE FOR SELECT TO authenticated
  USING (
    (SELECT is_global_admin())
    OR unit_id IN (SELECT uu.unit_id FROM public.user_units uu WHERE uu.user_id = (SELECT auth.uid()))
    OR licenciado_id IN (
      SELECT u.tenant_id FROM public.units u
      WHERE u.id IN (SELECT uu.unit_id FROM public.user_units uu WHERE uu.user_id = (SELECT auth.uid()))
    )
  );

-- ── 7. mesclar_leads com as tabelas da 160 e da 161 ─────────────────────────
-- Igual à da 159, com ia_sugestoes e lead_campanhas na lista de chaves
-- estrangeiras para leads: sem isso a guarda da função recusava toda
-- mesclagem assim que a 160 e a 161 estivessem aplicadas.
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
       'public.automacao_execucoes.lead_id', 'public.automacao_locks.lead_id',
       'public.ia_sugestoes.lead_id', 'public.lead_campanhas.lead_id']);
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
  UPDATE public.ia_sugestoes             SET lead_id = manter WHERE lead_id = remover;

  -- Uma origem de campanha por lead (UNIQUE lead_id, origem): fica o primeiro
  -- contato mais antigo de cada origem
  DELETE FROM public.lead_campanhas r USING public.lead_campanhas m
   WHERE r.lead_id = remover AND m.lead_id = manter AND m.origem = r.origem
     AND m.data_primeiro_contato <= r.data_primeiro_contato;
  DELETE FROM public.lead_campanhas m USING public.lead_campanhas r
   WHERE m.lead_id = manter AND r.lead_id = remover AND m.origem = r.origem;
  UPDATE public.lead_campanhas           SET lead_id = manter WHERE lead_id = remover;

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


-- ── Conferência ─────────────────────────────────────────────────────────────

DO $$
DECLARE
  erros text := '';
BEGIN
  IF has_table_privilege('authenticated', 'public.unidade_configs', 'SELECT')
     OR has_table_privilege('authenticated', 'public.unidade_configs', 'UPDATE') THEN
    erros := erros || 'authenticated ainda acessa unidade_configs; ';
  END IF;
  IF has_column_privilege('authenticated', 'public.campanhas', 'access_token_meta', 'SELECT')
     OR has_column_privilege('authenticated', 'public.campanhas', 'access_token_meta', 'UPDATE')
     OR has_column_privilege('authenticated', 'public.campanhas', 'access_token_meta', 'INSERT') THEN
    erros := erros || 'authenticated ainda acessa campanhas.access_token_meta; ';
  END IF;
  IF has_function_privilege('authenticated', 'public.buscar_campanha_por_utm(uuid, text, text)', 'EXECUTE') THEN
    erros := erros || 'authenticated ainda executa buscar_campanha_por_utm; ';
  END IF;
  IF (SELECT provolatile FROM pg_proc WHERE oid = 'public.buscar_campanha_por_utm(uuid, text, text)'::regprocedure) <> 'v' THEN
    erros := erros || 'buscar_campanha_por_utm não é VOLATILE; ';
  END IF;
  IF has_function_privilege('authenticated', 'public.mesclar_leads(uuid,uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.mesclar_leads(uuid,uuid,uuid)', 'EXECUTE') THEN
    erros := erros || 'mesclar_leads executável por anon/authenticated; ';
  END IF;
  IF erros <> '' THEN
    RAISE EXCEPTION 'Migration 167: %', erros;
  END IF;
END $$;
