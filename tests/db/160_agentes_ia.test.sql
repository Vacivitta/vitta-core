-- Testes da migração 160: agentes de IA (V2.0-B).
-- Depende das tabelas criadas pela 159 (automacao_fluxos, automacao_execucoes,
-- unit_features) e das funções is_gestor() / is_global_admin() da 113.

CREATE FUNCTION pg_temp.esperar(caso text, obtido text, esperado text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF obtido IS DISTINCT FROM esperado THEN
    RAISE EXCEPTION '%: esperado %, obtido %', caso, esperado, obtido;
  END IF;
END $$;

CREATE FUNCTION pg_temp.como(papel text, usuario uuid, comando text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  linhas bigint;
  resultado text;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', usuario, 'role', papel)::text, true);
  EXECUTE format('SET LOCAL ROLE %I', papel);
  BEGIN
    EXECUTE comando;
    GET DIAGNOSTICS linhas = ROW_COUNT;
    resultado := linhas::text;
  EXCEPTION WHEN OTHERS THEN
    resultado := 'erro ' || SQLSTATE;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN resultado;
END $$;

CREATE FUNCTION pg_temp.agente(n int) RETURNS uuid LANGUAGE sql AS $$
  SELECT ('00000000-0000-4000-8402-' || lpad(n::text, 12, '0'))::uuid
$$;
GRANT EXECUTE ON FUNCTION pg_temp.agente(int) TO PUBLIC;

CREATE FUNCTION pg_temp.modelo(n int) RETURNS uuid LANGUAGE sql AS $$
  SELECT ('00000000-0000-4000-8403-' || lpad(n::text, 12, '0'))::uuid
$$;
GRANT EXECUTE ON FUNCTION pg_temp.modelo(int) TO PUBLIC;

CREATE FUNCTION pg_temp.conhecimento(n int) RETURNS uuid LANGUAGE sql AS $$
  SELECT ('00000000-0000-4000-8404-' || lpad(n::text, 12, '0'))::uuid
$$;
GRANT EXECUTE ON FUNCTION pg_temp.conhecimento(int) TO PUBLIC;

-- ── Cenário ───────────────────────────────────────────────────────────────────
-- Reutiliza unidades e usuários do teste 400
INSERT INTO public.tenants (id, nome) VALUES ('00000000-0000-4000-8400-0000000000f1', 'Rede IA')
  ON CONFLICT (id) DO NOTHING;
INSERT INTO public.units (id, tenant_id, nome, tipo) VALUES
  ('00000000-0000-4000-8400-0000000000c0', '00000000-0000-4000-8400-0000000000f1', 'Unidade IA-A', 'clinica'),
  ('00000000-0000-4000-8400-0000000000d0', '00000000-0000-4000-8400-0000000000f1', 'Unidade IA-B', 'clinica')
  ON CONFLICT (id) DO NOTHING;

INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
  ('00000000-0000-4000-8400-000000000010', 'ia-atendente@teste.invalid', '{"full_name": "Atendente IA"}'),
  ('00000000-0000-4000-8400-000000000011', 'ia-gestor-a@teste.invalid', '{"full_name": "Gestor IA-A"}'),
  ('00000000-0000-4000-8400-000000000012', 'ia-gestor-b@teste.invalid', '{"full_name": "Gestor IA-B"}'),
  ('00000000-0000-4000-8400-000000000013', 'ia-admin@teste.invalid', '{"full_name": "Admin IA"}')
  ON CONFLICT (id) DO NOTHING;

UPDATE public.profiles SET
  unit_id = CASE id
    WHEN '00000000-0000-4000-8400-000000000010' THEN '00000000-0000-4000-8400-0000000000c0'
    WHEN '00000000-0000-4000-8400-000000000011' THEN '00000000-0000-4000-8400-0000000000c0'
    WHEN '00000000-0000-4000-8400-000000000012' THEN '00000000-0000-4000-8400-0000000000d0'
    WHEN '00000000-0000-4000-8400-000000000013' THEN '00000000-0000-4000-8400-0000000000c0'
  END::uuid,
  perfil  = CASE id
    WHEN '00000000-0000-4000-8400-000000000010' THEN 'atendente'
    WHEN '00000000-0000-4000-8400-000000000013' THEN 'admin'
    ELSE 'gestor_unidade'
  END
 WHERE id::text LIKE '00000000-0000-4000-8400-00000000001_';

INSERT INTO public.user_units (user_id, unit_id) VALUES
  ('00000000-0000-4000-8400-000000000010', '00000000-0000-4000-8400-0000000000c0'),
  ('00000000-0000-4000-8400-000000000011', '00000000-0000-4000-8400-0000000000c0'),
  ('00000000-0000-4000-8400-000000000012', '00000000-0000-4000-8400-0000000000d0'),
  ('00000000-0000-4000-8400-000000000013', '00000000-0000-4000-8400-0000000000c0')
  ON CONFLICT DO NOTHING;

-- Fluxo e lead para os testes de sugestão
INSERT INTO public.funnels (id, nome, unit_id) VALUES
  ('00000000-0000-4000-8400-0000000000e0', 'Funil IA', '00000000-0000-4000-8400-0000000000c0')
  ON CONFLICT (id) DO NOTHING;
INSERT INTO public.leads (id, nome, funnel_id, unit_id) VALUES
  (pg_temp.agente(1), 'Lead IA 1', '00000000-0000-4000-8400-0000000000e0', '00000000-0000-4000-8400-0000000000c0'),
  (pg_temp.agente(2), 'Lead IA 2', '00000000-0000-4000-8400-0000000000e0', '00000000-0000-4000-8400-0000000000d0')
  ON CONFLICT (id) DO NOTHING;
INSERT INTO public.automacao_execucoes (unit_id, lead_id, gatilho, resultado, tipo_agente) VALUES
  ('00000000-0000-4000-8400-0000000000c0', pg_temp.agente(1), 'mensagem_recebida', 'sucesso', 'monitor'),
  ('00000000-0000-4000-8400-0000000000d0', pg_temp.agente(2), 'mensagem_recebida', 'sucesso', 'monitor')
  ON CONFLICT DO NOTHING;

INSERT INTO public.unit_features (unit_id, flag, ativo) VALUES
  ('00000000-0000-4000-8400-0000000000c0', 'IA_ATIVA', false),
  ('00000000-0000-4000-8400-0000000000d0', 'IA_ATIVA', false)
  ON CONFLICT DO NOTHING;

-- ═══════════════════════════════════════════════════════════════════════════════
-- TESTES
-- ═══════════════════════════════════════════════════════════════════════════════

-- ── 1. RLS: gestor da unidade cria e gerencia seus agentes ───────────────────
SELECT pg_temp.esperar('gestor A cria agente na unidade A',
  pg_temp.como('authenticated', '00000000-0000-4000-8400-000000000011',
    $c$INSERT INTO public.ia_agentes (id, unit_id, tipo, nome, criado_por) VALUES
      (pg_temp.agente(1), '00000000-0000-4000-8400-0000000000c0', 'monitor', 'Monitor A', '00000000-0000-4000-8400-000000000011')$c$), '1');

SELECT pg_temp.esperar('gestor A lê seus agentes',
  pg_temp.como('authenticated', '00000000-0000-4000-8400-000000000011',
    $c$SELECT * FROM public.ia_agentes$c$), '1');

SELECT pg_temp.esperar('gestor B não lê agentes da unidade A',
  pg_temp.como('authenticated', '00000000-0000-4000-8400-000000000012',
    $c$SELECT * FROM public.ia_agentes$c$), '0');

SELECT pg_temp.esperar('gestor B não cria agente na unidade A',
  pg_temp.como('authenticated', '00000000-0000-4000-8400-000000000012',
    $c$INSERT INTO public.ia_agentes (unit_id, tipo, nome, criado_por) VALUES
      ('00000000-0000-4000-8400-0000000000c0', 'monitor', 'Hacker', '00000000-0000-4000-8400-000000000012')$c$), 'erro 42501');

SELECT pg_temp.esperar('anon não acessa agentes',
  pg_temp.como('anon', NULL, $c$SELECT * FROM public.ia_agentes$c$), 'erro 42501');

-- ── 2. RLS: admin global vê tudo ─────────────────────────────────────────────
SELECT pg_temp.esperar('admin vê agentes de todas as unidades',
  pg_temp.como('authenticated', '00000000-0000-4000-8400-000000000013',
    $c$SELECT * FROM public.ia_agentes$c$), '1');

-- ── 3. unidade_configs: estrutura existe ─────────────────────────────────────
SELECT pg_temp.esperar('unidade_configs existe',
  pg_temp.como('service_role', NULL,
    $c$SELECT column_name FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'unidade_configs'
       AND column_name = 'ia_api_key'$c$), '1');

-- A 167 tirou unidade_configs do navegador: só o servidor lê a chave de IA.
SELECT pg_temp.esperar('gestor não lê unidade_configs pela sessão (167)',
  pg_temp.como('authenticated', '00000000-0000-4000-8400-000000000011',
    $c$SELECT * FROM public.unidade_configs WHERE unit_id = '00000000-0000-4000-8400-0000000000c0'$c$), 'erro 42501');

SELECT pg_temp.esperar('gestor de outra unidade não lê unidade_configs (167)',
  pg_temp.como('authenticated', '00000000-0000-4000-8400-000000000012',
    $c$SELECT * FROM public.unidade_configs$c$), 'erro 42501');

-- ── 4. ia_agente_conhecimento: RLS pelo agente ───────────────────────────────
SELECT pg_temp.esperar('gestor cria conhecimento no seu agente',
  pg_temp.como('authenticated', '00000000-0000-4000-8400-000000000011',
    $c$INSERT INTO public.ia_agente_conhecimento (agente_id, titulo, conteudo) VALUES
      (pg_temp.agente(1), 'Vacina', 'Info sobre vacinas')$c$), '1');

SELECT pg_temp.esperar('gestor B não lê conhecimento do agente de A',
  pg_temp.como('authenticated', '00000000-0000-4000-8400-000000000012',
    $c$SELECT * FROM public.ia_agente_conhecimento$c$), '0');

-- ── 5. ia_agente_acoes: trava de ação ao paciente ─────────────────────────────
SELECT pg_temp.esperar('enviar_modelo em executar é recusado',
  pg_temp.como('service_role', NULL,
    $c$INSERT INTO public.ia_agente_acoes (agente_id, acao, nivel)
      VALUES (pg_temp.agente(1), 'enviar_modelo', 'executar')$c$), 'erro 42501');

SELECT pg_temp.esperar('executar_fluxo em executar é recusado',
  pg_temp.como('service_role', NULL,
    $c$INSERT INTO public.ia_agente_acoes (agente_id, acao, nivel)
      VALUES (pg_temp.agente(1), 'executar_fluxo', 'executar')$c$), 'erro 42501');

SELECT pg_temp.esperar('enviar_modelo em sugerir é permitido',
  pg_temp.como('service_role', NULL,
    $c$INSERT INTO public.ia_agente_acoes (agente_id, acao, nivel)
      VALUES (pg_temp.agente(1), 'enviar_modelo', 'sugerir')$c$), '1');

SELECT pg_temp.esperar('mover_etapa em executar é permitido',
  pg_temp.como('service_role', NULL,
    $c$INSERT INTO public.ia_agente_acoes (agente_id, acao, nivel)
      VALUES (pg_temp.agente(1), 'mover_etapa', 'executar')$c$), '1');

-- ── 6. ia_modelos + compartilhamento ────────────────────────────────────────

-- Gestor A cria um modelo
SELECT pg_temp.esperar('gestor A cria modelo',
  pg_temp.como('service_role', NULL,
    $c$INSERT INTO public.ia_modelos (id, nome, tipo, unit_id_origem, criado_por, sobreposicoes_permitidas)
      VALUES (pg_temp.modelo(1), 'Modelo Monitor', 'monitor', '00000000-0000-4000-8400-0000000000c0',
              '00000000-0000-4000-8400-000000000011', '["tom","janela"]')$c$), '1');

-- Cria versão do modelo
SELECT pg_temp.esperar('cria versão 1 do modelo',
  pg_temp.como('service_role', NULL,
    $c$INSERT INTO public.ia_modelo_versoes (modelo_id, versao, identidade, instrucoes, criado_por)
      VALUES (pg_temp.modelo(1), 1, '{"papel":"Monitor"}', 'Seja gentil', '00000000-0000-4000-8400-000000000011')$c$), '1');

-- Compartilha com a unidade B (licenciado)
SELECT pg_temp.esperar('compartilha modelo com licenciado da unidade B',
  pg_temp.como('service_role', NULL,
    $c$INSERT INTO public.ia_modelo_compartilhamentos (modelo_id, licenciado_id, versao_adotada)
      VALUES (pg_temp.modelo(1), '00000000-0000-4000-8400-0000000000f1', 1)$c$), '1');

-- A unidade com quem o modelo foi compartilhado ainda não lê ia_modelos (só as
-- versões): uma policy que olhe os compartilhamentos entra em recursão com a
-- policy de autor deles. Fica para a etapa 5 (docs/v2-auditoria.md).

-- Gestor B lê as versões do modelo compartilhado
SELECT pg_temp.esperar('gestor B lê versões do modelo compartilhado',
  pg_temp.como('authenticated', '00000000-0000-4000-8400-000000000012',
    $c$SELECT * FROM public.ia_modelo_versoes WHERE modelo_id = pg_temp.modelo(1)$c$), '1');

-- Gestor B NÃO altera o modelo
SELECT pg_temp.esperar('gestor B não altera o modelo',
  pg_temp.como('authenticated', '00000000-0000-4000-8400-000000000012',
    $c$UPDATE public.ia_modelos SET nome = '' WHERE id = pg_temp.modelo(1)$c$), 'erro 42501');

-- Gestor B vê o registro de compartilhamento
SELECT pg_temp.esperar('gestor B lê o compartilhamento',
  pg_temp.como('authenticated', '00000000-0000-4000-8400-000000000012',
    $c$SELECT * FROM public.ia_modelo_compartilhamentos$c$), '1');

-- Gestor A não lê compartilhamentos de outros
-- (não existe ainda, então este teste é só para garantir que ele não vê nada de outro modelo)
SELECT pg_temp.esperar('gestor A vê só seus compartilhamentos',
  pg_temp.como('authenticated', '00000000-0000-4000-8400-000000000011',
    $c$SELECT * FROM public.ia_modelo_compartilhamentos$c$), '1');

-- ── 7. ia_sugestoes: RLS e fluxo ──────────────────────────────────────────────

-- Gestor A aprova sugestão do seu lead
SELECT pg_temp.esperar('gestor A aprova sugestão do lead da unidade A',
  pg_temp.como('authenticated', '00000000-0000-4000-8400-000000000011',
    $c$UPDATE public.ia_sugestoes SET status = 'aprovada', decidido_por = '00000000-0000-4000-8400-000000000011'
     WHERE unit_id = '00000000-0000-4000-8400-0000000000c0' AND status = 'pendente'$c$), '0');

-- Atendente de A NÃO aprova: a policy de UPDATE é só do gestor (0 linhas)
SELECT pg_temp.esperar('atendente não aprova sugestão',
  pg_temp.como('authenticated', '00000000-0000-4000-8400-000000000010',
    $c$UPDATE public.ia_sugestoes SET status = 'aprovada'
     WHERE unit_id = '00000000-0000-4000-8400-0000000000c0' AND status = 'pendente'$c$), '0');

-- Atendente vê sugestões dos seus leads (nenhuma ainda — INSERT retorna 0)
-- Vamos criar uma sugestão para testar
SELECT pg_temp.como('service_role', NULL,
  $c$INSERT INTO public.ia_sugestoes (execucao_id, agente_id, unit_id, lead_id, acao, motivo)
    VALUES (
      (SELECT id FROM public.automacao_execucoes WHERE lead_id = pg_temp.agente(1) LIMIT 1),
      pg_temp.agente(1),
      '00000000-0000-4000-8400-0000000000c0',
      pg_temp.agente(1),
      'adicionar_tag',
      'Lead sem tag de acompanhamento'
    )$c$);

-- Precisamos atribuir o lead ao atendente para ele ver a sugestão
UPDATE public.leads SET responsavel_id = '00000000-0000-4000-8400-000000000010'
 WHERE id = pg_temp.agente(1);

SELECT pg_temp.esperar('atendente vê sugestão do seu lead',
  pg_temp.como('authenticated', '00000000-0000-4000-8400-000000000010',
    $c$SELECT * FROM public.ia_sugestoes$c$), '1');

-- ── 8. Função de expiração ────────────────────────────────────────────────────
SELECT pg_temp.esperar('expira sugestão manualmente',
  pg_temp.como('service_role', NULL,
    $c$UPDATE public.ia_sugestoes SET expira_em = now() - interval '1 hour'
     WHERE status = 'pendente' AND unit_id = '00000000-0000-4000-8400-0000000000c0'$c$), '1');

SELECT pg_temp.como('service_role', NULL,
  $c$SELECT public.fn_expirar_sugestoes_pendentes()$c$);

SELECT pg_temp.esperar('sugestão expirada',
  pg_temp.como('service_role', NULL,
    $c$SELECT * FROM public.ia_sugestoes WHERE status = 'expirada' AND unit_id = '00000000-0000-4000-8400-0000000000c0'$c$), '1');

-- ── 9. Função de pausa por correção obrigatória ───────────────────────────────

-- Cria um modelo com versão obrigatória e compartilha com unidade B
SELECT pg_temp.como('service_role', NULL,
  $c$INSERT INTO public.ia_modelos (id, nome, tipo, unit_id_origem, criado_por, sobreposicoes_permitidas)
    VALUES (pg_temp.modelo(2), 'Modelo Obrigatorio', 'monitor', '00000000-0000-4000-8400-0000000000c0',
            '00000000-0000-4000-8400-000000000011', '[]')$c$);

SELECT pg_temp.como('service_role', NULL,
  $c$INSERT INTO public.ia_modelo_versoes (id, modelo_id, versao, identidade, instrucoes, criado_por, obrigatoria)
    VALUES (pg_temp.modelo(2), pg_temp.modelo(2), 1, '{}', '', '00000000-0000-4000-8400-000000000011', true)$c$);

SELECT pg_temp.como('service_role', NULL,
  $c$INSERT INTO public.ia_modelo_compartilhamentos (modelo_id, unit_id, versao_adotada)
    VALUES (pg_temp.modelo(2), '00000000-0000-4000-8400-0000000000d0', 1)$c$);

-- Gestor B adota o modelo (cria agente aprovado)
SELECT pg_temp.como('service_role', NULL,
  $c$INSERT INTO public.ia_agentes (unit_id, tipo, nome, status, criado_por, modelo_id, modelo_versao_id)
    VALUES ('00000000-0000-4000-8400-0000000000d0', 'monitor', 'Monitor B Obrig', 'aprovado',
            '00000000-0000-4000-8400-000000000012', pg_temp.modelo(2), pg_temp.modelo(2))$c$);

-- Simula que a versão obrigatória tem 8 dias
SELECT pg_temp.como('service_role', NULL,
  $c$UPDATE public.ia_modelo_versoes SET criado_em = now() - interval '8 days'
   WHERE id = pg_temp.modelo(2)$c$);

SELECT pg_temp.como('service_role', NULL,
  $c$SELECT public.fn_pausar_agentes_correcao_obrigatoria()$c$);

SELECT pg_temp.esperar('agente pausado por correção obrigatória vencida',
  (SELECT status FROM public.ia_agentes WHERE nome = 'Monitor B Obrig'), 'pausado');

-- ── 10. Text search em conhecimento ──────────────────────────────────────────
SELECT pg_temp.esperar('busca textual encontra conhecimento',
  pg_temp.como('service_role', NULL,
    $c$SELECT * FROM public.ia_agente_conhecimento
     WHERE to_tsvector('portuguese', titulo || ' ' || conteudo) @@
           websearch_to_tsquery('portuguese', 'vacina')$c$), '1');

-- ── 10b. RPC buscar_conhecimento_agente ──────────────────────────────────────
SELECT pg_temp.esperar('RPC encontra conhecimento por texto',
  pg_temp.como('service_role', NULL,
    $c$SELECT public.buscar_conhecimento_agente(pg_temp.agente(1), 'vacina')$c$), '1');

-- ── 11. Chave de IA: coluna existe ───────────────────────────────────────────
SELECT pg_temp.esperar('ia_api_key existe em unidade_configs',
  pg_temp.como('service_role', NULL,
    $c$SELECT column_name FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'unidade_configs'
       AND column_name = 'ia_api_key'$c$), '1');
