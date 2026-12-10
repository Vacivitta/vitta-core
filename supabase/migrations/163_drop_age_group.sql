-- ============================================================
-- VITTA CORE CRM — Migration 163: remove age_group dos templates
-- O orçamento online usa a foto da unidade como capa; o conceito
-- de Infantil/Adulto/Idoso deixou de existir no fluxo.
-- ============================================================

-- Antes da 162 o código ainda enviava age_group nos inserts de template.
-- Depois da V2.0-D nenhum insert/update envia a coluna; o default 'todos'
-- mantinha os inserts antigos válidos. Agora a coluna sai.
ALTER TABLE quote_templates DROP COLUMN IF EXISTS age_group;
