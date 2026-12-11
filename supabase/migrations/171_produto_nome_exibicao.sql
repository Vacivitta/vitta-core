-- ============================================================
-- VITTA CORE CRM — Migration 171: nome de exibição e marca da vacina
-- ============================================================
-- A página do orçamento online mostra a vacina pelo nome curto ("VSR") e
-- pela marca ("Pfizer · Abrysvo"); o nome do produto no VittaDesk
-- ("Abrysvo - Pfizer (VSR)") continua sendo a chave dos itens do orçamento.
-- Sem nome de exibição, a página usa o nome do produto.
--
-- Preenche os dois campos das 36 vacinas do catálogo do orçamento online
-- (scripts/orcamento-online/catalogo-vacinas.json), só onde estão vazios.
-- Editáveis pelo gestor em Configurações › Orçamento online.
--
-- Só acrescenta colunas e preenche vazios. Sem função: fora da ordem
-- pós-restore. Aplicar como supabase_admin, com --single-transaction.

SET LOCAL lock_timeout = '5s';
DO $$
BEGIN
  IF current_setting('lock_timeout') <> '5s' THEN
    RAISE EXCEPTION '171: rode com --single-transaction e lock_timeout = 5s';
  END IF;
END $$;

ALTER TABLE public.products ADD COLUMN IF NOT EXISTS nome_exibicao text
  CHECK (nome_exibicao IS NULL OR length(btrim(nome_exibicao)) BETWEEN 1 AND 80);
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS marca text
  CHECK (marca IS NULL OR length(marca) <= 120);

UPDATE public.products p
   SET nome_exibicao = COALESCE(p.nome_exibicao, c.nome_exibicao),
       marca         = COALESCE(p.marca, c.marca)
  FROM (VALUES
  ('Abrysvo - Pfizer (VSR)', 'VSR', 'Pfizer · Abrysvo'),
  ('Anti-RhD', 'Imunoglobulina Anti-RhD', 'Imunoglobulina humana anti-D'),
  ('Arexvy - GSK (VSR)', 'VSR', 'GSK · Arexvy'),
  ('Beyfortus - Sanofi (VSR)', 'VSR', 'Sanofi · Beyfortus'),
  ('Dengue - Takeda (Qdenga)', 'Dengue', 'Takeda · Qdenga'),
  ('DTPa - GSK (Refortrix)', 'Tríplice Bacteriana (dTpa)', 'GSK · Refortrix'),
  ('DTPa+IPV - GSK (Refortrix IPV)', 'Tríplice Bacteriana + Pólio', 'GSK · Refortrix IPV'),
  ('DTPa+IPV - SANOFI (Tetraxim IPV)', 'Tríplice Bacteriana + Pólio', 'Sanofi · Tetraxim'),
  ('DTPa - Sanofi (Adacel)', 'Tríplice Bacteriana (dTpa)', 'Sanofi · Adacel'),
  ('Febre Amarela - SANOFI (Stamaril)', 'Febre Amarela', 'Sanofi · Stamaril'),
  ('Febre Tifóide - SANOFI (Typhim)', 'Febre Tifoide', 'Sanofi · Typhim Vi'),
  ('Hepatite A Adulto - MSD (Vaqta)', 'Hepatite A', 'MSD · Vaqta Adulto'),
  ('Hepatite A+B - GSK (Twinrix)', 'Hepatite A e B', 'GSK · Twinrix'),
  ('Hepatite A Infantil - GSK (Havrix)', 'Hepatite A Infantil', 'GSK · Havrix'),
  ('Hepatite A Infantil - MSD (Vaqta)', 'Hepatite A Infantil', 'MSD · Vaqta Pediátrico'),
  ('Hepatite B Infantil - GSK (Engerix)', 'Hepatite B Infantil', 'GSK · Engerix-B'),
  ('Herpes Zoster - GSK (Shingrix)', 'Herpes-Zóster', 'GSK · Shingrix'),
  ('Hexavalente - GSK (Infanrix Hexa)', 'Hexavalente', 'GSK · Infanrix Hexa'),
  ('Hexavalente - Sanofi (Hexaxim)', 'Hexavalente', 'Sanofi · Hexaxim'),
  ('HPV Nonavalente - MSD (Gardasil)', 'HPV Nonavalente', 'MSD · Gardasil 9'),
  ('Meningite ACWY - GSK (Menveo)', 'Meningite ACWY', 'GSK · Menveo'),
  ('Meningite ACWY - Pfizer (Nimenrix)', 'Meningite ACWY', 'Pfizer · Nimenrix'),
  ('Meningite ACWY - Sanofi (Menquadfi)', 'Meningite ACWY', 'Sanofi · MenQuadfi'),
  ('Meningite B - GSK (Bexsero)', 'Meningite B', 'GSK · Bexsero'),
  ('Palivizumabe - (VSR)', 'Palivizumabe', 'Anticorpo monoclonal · Synagis'),
  ('Pentavalente - GSK (Infanix Penta)', 'Pentavalente', 'GSK · Infanrix Penta'),
  ('Pentavalente - Sanofi (Pentaxim)', 'Pentavalente', 'Sanofi · Pentaxim'),
  ('Pneumocócica 13 - Pfizer (Prevenar 13V)', 'Pneumocócica 13', 'Pfizer · Prevenar 13'),
  ('Pneumocócica 15 - MSD (Vaxneuvance)', 'Pneumocócica 15', 'MSD · Vaxneuvance'),
  ('Pneumocócica 20 - Pfizer (Prevenar 20)', 'Pneumocócica 20', 'Pfizer · Prevenar 20'),
  ('Pneumocócica 23 - MSD (Pneumovax)', 'Pneumocócica 23', 'MSD · Pneumovax 23'),
  ('Rotavirus Pentavalente - (Rotateq)', 'Rotavírus Pentavalente', 'MSD · RotaTeq'),
  ('Tetraviral - MSD (Proquad)', 'Tetraviral', 'MSD · ProQuad'),
  ('Tríplice Viral - MSD (MMR)', 'Tríplice Viral', 'MSD · M-M-R II'),
  ('Vacina Gripe', 'Gripe (Influenza)', 'Vacina da gripe'),
  ('Varicela - MSD (Varivax)', 'Varicela', 'MSD · Varivax')
  ) AS c(nome, nome_exibicao, marca)
 WHERE p.nome = c.nome
   AND (p.nome_exibicao IS NULL OR p.marca IS NULL);
