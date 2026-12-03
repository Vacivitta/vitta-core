-- 155_acoes_automacao.sql
-- Novas ações nas automações (diagnóstico de 27/11/2026, P1 "Desfechos e
-- automações"; Fatia 2 do plano de implementação).
--
-- O que faz:
--   1. wa_timed_automations.motivo_perda_id: a regra por tempo ganha a ação
--      'mark_lost' ("Marcar perdido", ex.: 7 dias sem resposta → perdido como
--      "Sem retorno"). A coluna guarda o motivo escolhido. Os motivos são por
--      funil: o app troca pelo motivo de mesmo nome do funil do negócio
--      (src/lib/automacoes/perder-lead.ts). Apagar o motivo deixa NULL e a regra
--      passa a ser registrada como mal configurada.
--   2. quote_automations.template_id: além de mover ou marcar perdido, a regra
--      de orçamento pode enviar um modelo da Meta para a conversa do contato
--      (ex.: orçamento enviado → modelo de acompanhamento). Só para os eventos
--      que passam pelo app (criado, enviado, aceito, recusado); o expirado roda
--      no banco (138) e ignora a coluna.
--
-- Não recria funções nem muda privilégios: não entra na ordem pós-restore.
--
-- Aplicar em produção é [H]: o Infra aplica, com aprovação e backup do dia, como
-- supabase_admin, com --single-transaction; depois registra a versão '155' e roda
-- notify pgrst, 'reload schema'. Sem BEGIN/COMMIT. Idempotente. Pode ir antes do
-- deploy do app (o app de hoje ignora as colunas).
--
-- Reversão:
--   ALTER TABLE public.wa_timed_automations DROP COLUMN IF EXISTS motivo_perda_id;
--   ALTER TABLE public.quote_automations DROP COLUMN IF EXISTS template_id;

SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF current_setting('lock_timeout') <> '5s' THEN
    RAISE EXCEPTION '155: rode com --single-transaction (lock_timeout atual: %)', current_setting('lock_timeout');
  END IF;
  IF current_user <> 'supabase_admin' THEN
    RAISE EXCEPTION '155: rodar como supabase_admin (atual: %)', current_user;
  END IF;
END $$;

ALTER TABLE public.wa_timed_automations
  ADD COLUMN IF NOT EXISTS motivo_perda_id uuid REFERENCES public.motivos_perda (id) ON DELETE SET NULL;

ALTER TABLE public.quote_automations
  ADD COLUMN IF NOT EXISTS template_id uuid REFERENCES public.wa_message_templates (id) ON DELETE SET NULL;
