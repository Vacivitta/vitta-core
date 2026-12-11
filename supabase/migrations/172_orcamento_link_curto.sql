-- ============================================================
-- VITTA CORE CRM — Migration 172: link curto do orçamento
-- ============================================================
-- O paciente recebia https://<app>/orcamento/ver/<uuid> (36 caracteres de
-- token). Agora recebe https://vittadesk.com.br/o/<codigo>, com um código de
-- 10 caracteres [A-Za-z0-9] sorteado pelo banco (cerca de 59 bits: não dá para
-- adivinhar o orçamento de outro paciente). O link longo continua valendo.
--
-- O código vem de gen_random_uuid() (gerador forte do Postgres, sem pgcrypto).
-- Uma coluna nova com DEFAULT volátil é preenchida linha a linha, então os
-- orçamentos que já existem ganham cada um o seu código.
--
-- Sem função: fora da ordem pós-restore. Aplicar como supabase_admin, com
-- --single-transaction. Idempotente.

SET LOCAL lock_timeout = '5s';
DO $$
BEGIN
  IF current_setting('lock_timeout') <> '5s' THEN
    RAISE EXCEPTION '172: rode com --single-transaction e lock_timeout = 5s';
  END IF;
END $$;

ALTER TABLE public.quotes ADD COLUMN IF NOT EXISTS codigo text
  DEFAULT substr(translate(encode(uuid_send(gen_random_uuid()), 'base64'), '+/=', ''), 1, 10);

-- Garante o código também em linhas criadas antes do DEFAULT (reaplicação)
UPDATE public.quotes
   SET codigo = substr(translate(encode(uuid_send(gen_random_uuid()), 'base64'), '+/=', ''), 1, 10)
 WHERE codigo IS NULL;

ALTER TABLE public.quotes ALTER COLUMN codigo SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'quotes_codigo_formato') THEN
    ALTER TABLE public.quotes ADD CONSTRAINT quotes_codigo_formato CHECK (codigo ~ '^[A-Za-z0-9]{8,16}$');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'quotes_codigo_unico') THEN
    ALTER TABLE public.quotes ADD CONSTRAINT quotes_codigo_unico UNIQUE (codigo);
  END IF;
END $$;
