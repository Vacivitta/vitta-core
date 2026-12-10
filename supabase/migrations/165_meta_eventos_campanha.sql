-- ============================================================
-- VITTA CORE CRM — Migration 165: campanha no evento Meta da fila
-- ============================================================
-- A função processarFilaMeta buscava evt.campanha_id para pegar pixel/token,
-- mas a coluna não existia e o evento era descartado sem envio.

ALTER TABLE public.meta_eventos_fila
  ADD COLUMN IF NOT EXISTS campanha_id uuid REFERENCES public.campanhas (id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_meta_eventos_fila_campanha
  ON public.meta_eventos_fila(campanha_id) WHERE campanha_id IS NOT NULL;
