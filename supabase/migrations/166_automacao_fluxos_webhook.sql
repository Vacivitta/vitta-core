-- ============================================================
-- VITTA CORE CRM — Migration 166: token do gatilho webhook
-- ============================================================
-- Cada fluxo com gatilho "webhook" tem um token único na URL que o sistema
-- externo chama. O token é gerado pelo servidor (Node, crypto.randomBytes) na
-- criação do fluxo e não muda ao salvar: nada aqui gera token.
--
-- O gatilho 'webhook' entra no CHECK de automacao_fluxos.gatilho na 167.
-- Ordem pós-restore: não cria função; fica fora.

ALTER TABLE public.automacao_fluxos
  ADD COLUMN IF NOT EXISTS webhook_token text UNIQUE;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.automacao_fluxos'::regclass
      AND conname = 'automacao_fluxos_webhook_token_check'
  ) THEN
    ALTER TABLE public.automacao_fluxos
      ADD CONSTRAINT automacao_fluxos_webhook_token_check
      CHECK (gatilho <> 'webhook' OR webhook_token IS NOT NULL);
  END IF;
END $$;

-- O token tem 48 caracteres hexadecimais (24 bytes).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.automacao_fluxos'::regclass
      AND conname = 'automacao_fluxos_webhook_token_formato'
  ) THEN
    ALTER TABLE public.automacao_fluxos
      ADD CONSTRAINT automacao_fluxos_webhook_token_formato
      CHECK (webhook_token IS NULL OR webhook_token ~ '^[0-9a-f]{48}$');
  END IF;
END $$;
