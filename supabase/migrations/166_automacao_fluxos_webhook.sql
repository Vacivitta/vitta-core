-- 164_automacao_fluxos_webhook.sql
-- Adiciona webhook_token à automacao_fluxos para webhooks públicos.
--
-- Por quê: cada fluxo com gatilho "webhook" precisa de um token único
-- para que sistemas externos possam dispará-lo sem autenticação de usuário.
-- O token é gerado no momento da criação do fluxo e não muda.

-- Coluna webhook_token
ALTER TABLE public.automacao_fluxos
  ADD COLUMN IF NOT EXISTS webhook_token text UNIQUE;

-- Índice para lookup rápido pelo token
CREATE INDEX IF NOT EXISTS idx_automacao_fluxos_webhook_token
  ON public.automacao_fluxos (webhook_token)
  WHERE webhook_token IS NOT NULL AND ativo = true;

-- Garante que fluxos com gatilho webhook sempre tenham token
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.automacao_fluxos'::regclass
      AND conname = 'automacao_fluxos_webhook_token_check'
  ) THEN
    ALTER TABLE public.automacao_fluxos
      ADD CONSTRAINT automacao_fluxos_webhook_token_check
      CHECK (
        gatilho <> 'webhook' OR webhook_token IS NOT NULL
      );
  END IF;
END $$;

-- Gera token para fluxos existentes com gatilho webhook que não têm token
UPDATE public.automacao_fluxos
SET webhook_token = encode(gen_random_bytes(24), 'hex')
WHERE gatilho = 'webhook' AND webhook_token IS NULL;

-- Se não houver service_role no Supabase nativo, cria uma função para gerar token
CREATE OR REPLACE FUNCTION public.gerar_webhook_token()
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT encode(gen_random_bytes(24), 'hex');
$$;

REVOKE ALL ON FUNCTION public.gerar_webhook_token() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gerar_webhook_token() TO service_role;
