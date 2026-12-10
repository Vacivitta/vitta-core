-- ============================================================
-- VITTA CORE CRM — Migration 162: Orçamento Online (catálogo + unidades)
-- Campos para a página pública de orçamento em HTML
-- ============================================================

-- ── 1. Catálogo de vacinas em products ─────────────────────────────────────

ALTER TABLE products ADD COLUMN IF NOT EXISTS slug            TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS categoria       TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS cor             TEXT DEFAULT '#1673e6';
ALTER TABLE products ADD COLUMN IF NOT EXISTS descricao       TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS protege_contra  TEXT[] DEFAULT '{}';
ALTER TABLE products ADD COLUMN IF NOT EXISTS aplicacao       TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS tipo            TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS imagem          TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS imagem_fit      TEXT DEFAULT 'contain'
  CHECK (imagem_fit IS NULL OR imagem_fit IN ('contain', 'white', 'cover'));
CREATE INDEX IF NOT EXISTS idx_products_slug ON products(slug);

-- ── 2. Dados estendidos de unidades ───────────────────────────────────────

ALTER TABLE units ADD COLUMN IF NOT EXISTS slug               TEXT;
ALTER TABLE units ADD COLUMN IF NOT EXISTS endereco           TEXT;
ALTER TABLE units ADD COLUMN IF NOT EXISTS whatsapp           TEXT;
ALTER TABLE units ADD COLUMN IF NOT EXISTS mapa_link          TEXT;
ALTER TABLE units ADD COLUMN IF NOT EXISTS complemento        TEXT;
ALTER TABLE units ADD COLUMN IF NOT EXISTS bairro             TEXT;
ALTER TABLE units ADD COLUMN IF NOT EXISTS cep                TEXT;
ALTER TABLE units ADD COLUMN IF NOT EXISTS email              TEXT;
ALTER TABLE units ADD COLUMN IF NOT EXISTS foto               TEXT;
ALTER TABLE units ADD COLUMN IF NOT EXISTS cnpj               TEXT;
ALTER TABLE units ADD COLUMN IF NOT EXISTS usa_central_whatsapp BOOLEAN DEFAULT FALSE;

-- Telefones com formato de link (tel: / wa.me)
ALTER TABLE units ADD COLUMN IF NOT EXISTS telefone_link      TEXT;
ALTER TABLE units ADD COLUMN IF NOT EXISTS whatsapp_numero    TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_units_slug ON units(slug) WHERE slug IS NOT NULL;

-- ── 3. Remover age_group de quote_templates (opcional, prepara remoção) ─

-- Não deletamos a coluna ainda para não quebrar dados existentes.
-- Marcamos como deprecated. O código novo não usa mais.
-- Quando os templates forem limpos manualmente, podemos dropar a coluna.

-- ── 4. Trigger de atualização ─────────────────────────────────────────────

CREATE TRIGGER products_updated_at
  BEFORE UPDATE ON products
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER units_updated_at
  BEFORE UPDATE ON units
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
