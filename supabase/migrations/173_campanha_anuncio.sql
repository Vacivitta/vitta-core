-- ============================================================
-- VITTA CORE CRM — Migration 173: anúncio do WhatsApp e disparos separados
-- ============================================================
-- 1. Disparos separados das campanhas de marketing.
--    leads.campanha_id nasceu na 041 para o disparo em massa (wa_campaigns) que
--    o lead respondeu. A 161 reaproveitou a coluna para as campanhas de
--    marketing (campanhas), sem chave estrangeira porque ela já existia. Agora:
--      leads.disparo_id  → wa_campaigns (o disparo que o lead respondeu)
--      leads.campanha_id → campanhas    (a campanha de marketing que o trouxe)
--    Os valores antigos que são de disparo mudam de coluna; o que não for nem
--    disparo nem campanha vira NULL antes da chave estrangeira.
--    mesclar_leads não é recriada: ao mesclar, o disparo do lead removido não
--    passa para o que fica (é só a estatística do disparo; a campanha passa).
--
-- 2. Anúncio que trouxe a conversa.
--    O anúncio "Enviar mensagem" da Meta (click-to-WhatsApp) manda, na primeira
--    mensagem, o objeto referral (id do anúncio, título, texto, link, ctwa_clid).
--      wa_messages.anuncio  → esse objeto, só com as chaves conhecidas
--      campanhas.meta_ad_ids → ids de anúncio da Meta que pertencem à campanha
--      lead_campanhas.origem → aceita 'anuncio'
--
-- 3. Quem é da unidade lê campanhas (o Atendimento mostra o nome); o token da
--    Meta sai do alcance do navegador (privilégio por coluna).
--
-- Sem função nova nem SECURITY DEFINER: fora da ordem pós-restore.
-- Aplicar como supabase_admin, com --single-transaction. Idempotente.

SET LOCAL lock_timeout = '5s';
DO $$
BEGIN
  IF current_setting('lock_timeout') <> '5s' THEN
    RAISE EXCEPTION '173: rode com --single-transaction e lock_timeout = 5s';
  END IF;
  IF to_regclass('public.campanhas') IS NULL THEN
    RAISE EXCEPTION '173: aplique a 161 antes';
  END IF;
END $$;

-- ── 1. Disparos separados ─────────────────────────────────────────────────────

ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS disparo_id uuid NULL REFERENCES public.wa_campaigns (id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS leads_disparo_id ON public.leads (disparo_id) WHERE disparo_id IS NOT NULL;

UPDATE public.leads l
   SET disparo_id  = l.campanha_id,
       campanha_id = NULL
 WHERE l.campanha_id IS NOT NULL
   AND EXISTS (SELECT 1 FROM public.wa_campaigns w WHERE w.id = l.campanha_id);

UPDATE public.leads l
   SET campanha_id = NULL
 WHERE l.campanha_id IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM public.campanhas c WHERE c.id = l.campanha_id);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'leads_campanha_id_fkey') THEN
    ALTER TABLE public.leads
      ADD CONSTRAINT leads_campanha_id_fkey
      FOREIGN KEY (campanha_id) REFERENCES public.campanhas (id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS leads_campanha_id ON public.leads (campanha_id) WHERE campanha_id IS NOT NULL;

-- ── 2. Anúncio ────────────────────────────────────────────────────────────────

ALTER TABLE public.campanhas
  ADD COLUMN IF NOT EXISTS meta_ad_ids text[] NOT NULL DEFAULT '{}';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'campanhas_meta_ad_ids_limite') THEN
    ALTER TABLE public.campanhas
      ADD CONSTRAINT campanhas_meta_ad_ids_limite CHECK (cardinality(meta_ad_ids) <= 200);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS campanhas_meta_ad_ids ON public.campanhas USING gin (meta_ad_ids);

ALTER TABLE public.wa_messages
  ADD COLUMN IF NOT EXISTS anuncio jsonb NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'wa_messages_anuncio_objeto') THEN
    ALTER TABLE public.wa_messages
      ADD CONSTRAINT wa_messages_anuncio_objeto CHECK (anuncio IS NULL OR jsonb_typeof(anuncio) = 'object');
  END IF;
END $$;

ALTER TABLE public.lead_campanhas DROP CONSTRAINT IF EXISTS lead_campanhas_origem_check;
ALTER TABLE public.lead_campanhas
  ADD CONSTRAINT lead_campanhas_origem_check CHECK (origem IN ('utm', 'pixel', 'qr_code', 'direto', 'anuncio'));

-- ── 3. Quem lê campanhas ──────────────────────────────────────────────────────
-- A atendente precisa ver de que campanha veio a conversa (lista e painel do
-- Atendimento), mas campanhas_rw (161) só deixava o gestor ler. Ler passa a
-- valer para quem é da unidade; gravar continua só do gestor (campanhas_rw).
-- Com mais gente lendo, o token da Meta sai do alcance do navegador, como a 167
-- faz: privilégio por coluna, sem access_token_meta, e meta_conectada no lugar.
-- (Quando a 167 vier, o REVOKE/GRANT dela precisa incluir meta_ad_ids.)

ALTER TABLE public.campanhas
  ADD COLUMN IF NOT EXISTS meta_conectada boolean
  GENERATED ALWAYS AS (pixel_id IS NOT NULL AND access_token_meta IS NOT NULL) STORED;

REVOKE ALL ON public.campanhas FROM PUBLIC, anon, authenticated;
GRANT SELECT (id, unit_id, nome, plataforma, utm_source, utm_medium, utm_campaign,
              utm_content, utm_term, pixel_id, gasto_diario, ativa, criado_em,
              atualizado_em, meta_conectada, meta_ad_ids)
  ON public.campanhas TO authenticated;
GRANT INSERT (unit_id, nome, plataforma, utm_source, utm_medium, utm_campaign,
              utm_content, utm_term, pixel_id, gasto_diario, ativa, meta_ad_ids)
  ON public.campanhas TO authenticated;
GRANT UPDATE (nome, plataforma, utm_source, utm_medium, utm_campaign,
              utm_content, utm_term, pixel_id, gasto_diario, ativa, meta_ad_ids)
  ON public.campanhas TO authenticated;
GRANT DELETE ON public.campanhas TO authenticated;
GRANT ALL ON public.campanhas TO service_role;

DROP POLICY IF EXISTS campanhas_leitura_unidade ON public.campanhas;
CREATE POLICY campanhas_leitura_unidade ON public.campanhas
  FOR SELECT TO authenticated
  USING (unit_id IN (SELECT uu.unit_id FROM public.user_units uu WHERE uu.user_id = (SELECT auth.uid())));

-- ── Guarda ────────────────────────────────────────────────────────────────────

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.leads l
              WHERE l.campanha_id IS NOT NULL
                AND EXISTS (SELECT 1 FROM public.wa_campaigns w WHERE w.id = l.campanha_id)) THEN
    RAISE EXCEPTION '173: ainda há disparo em leads.campanha_id';
  END IF;
  IF has_table_privilege('anon', 'public.campanhas', 'SELECT') THEN
    RAISE EXCEPTION '173: anon lê campanhas';
  END IF;
  IF has_column_privilege('authenticated', 'public.campanhas', 'access_token_meta', 'SELECT')
     OR has_column_privilege('authenticated', 'public.campanhas', 'access_token_meta', 'UPDATE')
     OR has_column_privilege('authenticated', 'public.campanhas', 'access_token_meta', 'INSERT') THEN
    RAISE EXCEPTION '173: o navegador ainda alcança campanhas.access_token_meta';
  END IF;
  IF NOT has_column_privilege('authenticated', 'public.campanhas', 'meta_ad_ids', 'SELECT') THEN
    RAISE EXCEPTION '173: authenticated não lê campanhas.meta_ad_ids';
  END IF;
END $$;
