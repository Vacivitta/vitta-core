# Migração do vitta-core para a VPS (Coolify)

> Status: **migrado em 26/10/2026, 08h31–08h51**. Produção em https://vittadesk.com.br (VPS/Coolify).
> Vercel congelada (página de manutenção + repasse do webhook) e jobs do pg_cron da origem pausados.
> Decisão: opção 1 do diagnóstico de out/2026 — VPS atual (2 vCPU / 8 GB), build fora da VPS,
> Supabase próprio enxuto. Se a VPS ficar no limite, usar este documento como argumento para o upgrade.

## Arquitetura no destino

| Peça | Onde | Observação |
|---|---|---|
| App Next.js | Coolify, imagem `ghcr.io/vacivitta/vitta-core` | Build no GitHub Actions (`.github/workflows/docker-image.yml`); a VPS só baixa a imagem |
| Supabase | Coolify, projeto `vitta-core` (`p0jxdegikezc9buim8pu870l`), serviço `supabase-vitta-core` (`myrjepecxmbz7ji3melnzfia`) | Só: db, kong, auth, rest, **realtime**, storage + minio, meta, studio. Removidos do compose: analytics, vector, edge-functions, supavisor, imgproxy |
| Banco | Postgres **15.8** (imagem padrão do Coolify, igual a Gestão e VittaMaster) | A origem é 17: o dump usa `pg_dump` 17 com `--no-owner --no-privileges` e o script remove `SET transaction_timeout`. Testar no ensaio |
| Domínio do app | `vittadesk.com.br` (na troca) / `vittadesk.app.vacivitta.com.br` (teste) | DNS do `vittadesk.com.br` hoje é da **Vercel** (ns1/ns2.vercel-dns.com) |
| Domínio do Supabase | `api-vittadesk.app.vacivitta.com.br` | Coberto pelo wildcard `*.app.vacivitta.com.br` |

Orçamento de memória do vitta-core: ~1,0–1,3 GB (Supabase enxuto) + ~0,3–0,5 GB (app). Studio pode ficar parado quando não estiver em uso.

## Etapas

### 1. Preparar o repositório — feito
- `next.config.ts` com `output: 'standalone'`, `Dockerfile`, `.dockerignore`.
- Workflow do GitHub: só roda quando a variável `VPS_SUPABASE_URL` existir.
- Webhook do WhatsApp já responde na hora e processa em `after()` (funciona em `next start`).

### 2. Subir o Supabase do vitta-core na VPS (vazio) — feito em 23/10/2026
- Serviço criado pela API do Coolify a partir do template Supabase; compose enxuto enviado via
  `PATCH /services/{uuid}` (`docker_compose_raw`): sem analytics, vector, edge-functions, supavisor e imgproxy;
  storage sem transformação de imagem; cadastro público e por telefone desligados (usuários só via API de admin).
- Domínio do Kong: `https://api-vittadesk.app.vacivitta.com.br` (HTTPS ok).
- Auth: `GOTRUE_SITE_URL=https://vittadesk.com.br`, `API_EXTERNAL_URL` = domínio da API,
  `ADDITIONAL_REDIRECT_URLS` = `https://vittadesk.com.br/**,https://vittadesk.app.vacivitta.com.br/**`.
- Consumo medido: ~1,14 GB (10 containers); VPS com ~3,4 GB livres depois de subir.
- Chaves (anon, service role, JWT) geradas pelo Coolify: ver no painel do serviço → Environment Variables
  (`SERVICE_SUPABASEANON_KEY`, `SERVICE_SUPABASESERVICE_KEY`, `SERVICE_PASSWORD_JWT`). Não copiar para o chat.
- **Pendente:** SMTP para os e-mails de autenticação (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`,
  `SMTP_ADMIN_EMAIL`, `SMTP_SENDER_NAME`).
- O Studio (~170 MB) pode ser parado quando não estiver em uso.

### 3. Ensaio com cópia dos dados — feito em 23/10/2026

Resultado:
- App de teste: `https://vittadesk.app.vacivitta.com.br` (Coolify app `vitta-core-ensaio`, `oicsvqqwkb9mwvxfww7ce8lj`,
  imagem `ghcr.io/vacivitta/vitta-core:latest`, ~55 MB de RAM). Login ~0,1 s; orçamento público ~0,3 s.
- Contagens iguais à origem (leads 2.854, conversas 3.900, mensagens 28 mil, orçamentos 272, 10 usuários, 65 policies,
  views com security_invoker, Realtime nas 7 tabelas).
- Storage: 2.900 arquivos / 279 MB (cópia leva ~35 min; a 2ª execução copia só o delta). 4.759 links reescritos.
- **No ensaio o WhatsApp fica desativado**: `wa_config.access_token = 'ENSAIO-DESATIVADO'`, `is_active = false`,
  e nenhum job do pg_cron foi criado (só a parte de links do `05-pos-migracao.sql` foi aplicada).
  O app de teste tem `CRON_SECRET` e `WHATSAPP_APP_SECRET` próprios.

Problemas encontrados e já corrigidos nos scripts:
- pg_dump 17.6+ gera `\restrict`/`\unrestrict`, que o psql 15 não entende → removidos no dump.
- `CREATE SCHEMA public` no dump → removido.
- `storage.buckets` da origem tem colunas que o storage da VPS não tem → buckets exportados como INSERT com colunas comuns.
- Links de arquivos também em colunas JSON (`quote_templates.paginas_imagens`) → `05-pos-migracao.sql` trata json/jsonb.
- Connection string: a senha não pode ficar entre colchetes (o `[YOUR-PASSWORD]` do painel inclui os colchetes).
- O endpoint de deploy do Coolify 4.4 é POST (workflow ajustado).
- Credenciais usadas no ensaio ficam em `/root/vitta-migracao/.origem*` (modo 600) e foram apagadas ao final.

Roteiro original do ensaio:
1. Na VPS: `export SRC_DB_URL=...` (connection string do Supabase de origem, *session pooler*) e
   `bash scripts/migracao-vps/01-dump-origem.sh`.
2. `bash scripts/migracao-vps/02-restaurar-destino.sh /root/vitta-migracao/<pasta> <container-supabase-db>`.
3. `node scripts/migracao-vps/04-copiar-storage.mjs` com `SRC_*`/`DST_*` (~3 mil arquivos, ~250 MB).
4. `05-pos-migracao.sql` com `app_url` = domínio de **teste** (no ensaio, os jobs devem chamar o app de teste).
5. App no Coolify (Docker image `ghcr.io/vacivitta/vitta-core:latest`, porta 3000, domínio de teste) com as variáveis:
   `NEXT_PUBLIC_*` (também como Variables no GitHub), `SUPABASE_SERVICE_ROLE_KEY`, `CRON_SECRET`,
   `WHATSAPP_APP_SECRET`, `WHATSAPP_*` (fallback), `NEXT_PUBLIC_APP_URL`.
6. Testar no domínio de teste: login, funil (ordem, 1.380+ leads), atendimento (mensagens, áudio, mídia),
   orçamento + link público + PDF, dashboard, agenda, chat interno, realtime (abrir duas abas).
   **Não** apontar o webhook da Meta para o teste — o ensaio não recebe mensagens novas.
7. Medir memória com tudo rodando.

### 4. Backups (antes da troca)
- Coolify → banco do Supabase do vitta-core → Scheduled backups para um S3 externo (diário, reter 14 dias).
- Testar uma restauração do backup num banco descartável.

### 4.1 Backups — feito em 23/10/2026
- `/root/backups/vitta-core/backup.sh` (cron `/etc/cron.d/backup-vitta-core`, todo dia 06:30): pg_dump + Storage,
  enviados ao R2 (`vacivitta-backups/vitta-core/`), 14 dias diários + 8 semanas semanais; local 7 dias.
- Chaves do R2 em `/root/backups/r2.env` (modo 600). Restauração testada: contagens idênticas.
- Gestão e VittaMaster continuam só com backup local (decisão: R2 só para o vitta-core).

### 5. Preparar a troca — agendada para **segunda 26/10/2026, 9h** (equipe não será avisada; usuário presente — não fazer a troca sem ele)
Até domingo 25/10 (usuário):
- Coolify → app `vitta-core-ensaio` → Environment Variables: colar os valores **reais** da Vercel de
  `WHATSAPP_APP_SECRET` (sem ele o webhook rejeita toda mensagem da Meta), `WHATSAPP_VERIFY_TOKEN`,
  `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_WABA_ID`, `WHATSAPP_APP_ID`.
- Corrigir a variável de usuário `SUPABASE_ORIGEM_DB_URL` no Windows (senha sem colchetes, session pooler).

Segunda 8h–9h (Claude):
- Variável `VPS_APP_URL` do GitHub e `NEXT_PUBLIC_APP_URL` do app → `https://vittadesk.com.br`; novo build.
- Adicionar `https://vittadesk.com.br` aos domínios do app no Coolify (mantendo o de teste).
- Connection string da origem: já corrigida e testada em 23/10 (/root/vitta-migracao/.origem, modo 600).

### 6. Troca (janela de ~30 min)
1. Pausar os jobs do pg_cron na origem (para não processar agendadas em dobro).
2. Dump final + restauração num Supabase de destino limpo (ou recriar o do ensaio) — etapas 3.1 a 3.3.
3. `05-pos-migracao.sql` com `app_url = https://vittadesk.com.br`.
4. App de produção no Coolify com domínio `vittadesk.com.br`.
5. Vercel: remover `vittadesk.com.br` do projeto e criar registro A → `200.141.17.224` no DNS da Vercel
   (ou mover o DNS para outro provedor).
6. Mensagens que chegarem à Vercel entre o dump e a propagação do DNS ficam só na origem:
   copiar o delta (`created_at > horário do dump`) de `wa_messages`, `wa_conversations`, `leads`,
   `lead_stage_history`, `wa_message_costs` e rodar de novo o `04-copiar-storage.mjs` (é idempotente).
7. O webhook da Meta não muda (continua `https://vittadesk.com.br/api/whatsapp/webhook`).

### 6.1 Como foi a troca (26/10/2026)
- 08:30 push do congelamento (`src/lib/migracao.ts`): na Vercel, telas em manutenção e webhook repassado à VPS.
- 08:31 jobs da origem pausados com `cron.alter_job(..., active := false)` (UPDATE direto em cron.job dá permissão negada).
- 08:32–08:33 dump (49 s) + `06-recarregar-dados.sh` (estrutura idêntica à do ensaio) + delta do storage + `05-pos-migracao.sql`.
  Contagens iguais à origem (2.882 leads, 28.252 mensagens, 3.926 conversas, 272 orçamentos, 10 usuários).
- 08:38 DNS trocado (A → 200.141.17.224). O 1º pedido de certificado falhou (DNS ainda na Vercel); um redeploy resolveu.
- O DNS da Hostinger (153.92.2.6, usado pela VPS) segurou o IP antigo por mais tempo: os jobs do pg_cron passaram a chamar
  `https://vittadesk.app.vacivitta.com.br` (mesmo app, sem depender do DNS da Vercel).
- `CRON_SECRET` trocado depois da troca (app + jobs).
- GitHub Actions: o passo de deploy pode estourar o tempo se a VPS estiver ocupada; nesse caso, deploy manual pela API.

### 7. Depois da troca
- Acompanhar 48 h: webhook, realtime, jobs (`SELECT * FROM cron.job_run_details ORDER BY start_time DESC`).
- Manter o Supabase gerenciado em pausa (não apagar) por 2 semanas como contingência.
- Desligar o projeto na Vercel.

## Rollback
Até o passo 6.5, basta não trocar o DNS. Depois: reapontar o DNS para a Vercel e reativar os jobs na origem;
copiar para a origem o delta gerado na VPS.

## Pendências
- Nenhuma. Tudo pronto para a troca de 26/10.

Resolvidas: `WHATSAPP_APP_ID`/`WHATSAPP_APP_SECRET` no Coolify (validados na Meta em 23/10), connection string da origem (testada 23/10), backup no R2 (etapa 4.1), SMTP do Auth via Brevo, token do Coolify só de deploy no GitHub Actions.

## Registro de migrações e restauração (desde 28–29/10/2026)
- **Registro de versões:** `supabase_migrations.schema_migrations` não existia na VPS. É criado uma vez por `docs/migracao-vps/registro-migracoes.sql` (Infra, com aprovação, como `supabase_admin`), com uma linha de base `089` para 001–089. Não registrar 001–089 uma a uma: a 085 foi aplicada só em parte e algumas migrações antigas não rodam num banco do zero.
- **Cada migração nova** (090 em diante): aplicar com `--single-transaction`, registrar a versão **como `supabase_admin`** (`INSERT ... (version, name) VALUES ('0NN', '<nome>') ON CONFLICT DO NOTHING`) e rodar `notify pgrst, 'reload schema'`. No Postgres 15.8 da produção, `postgres` não é superusuário e não grava no registro, de propósito (só lê, por ser membro de `pg_read_all_data`).
- **Nunca usar a CLI do Supabase contra a produção** (`db push`, `migration repair`, `db reset`): ela tentaria aplicar 001–089.
- **Papel:** migração com GRANT/REVOKE ou que substitui função `SECURITY DEFINER` roda como `supabase_admin`. Como `postgres`, o REVOKE não tem efeito e só gera aviso.
- **Depois de qualquer restauração do backup (OBRIGATÓRIO): ordem pós-restore.** O restore recria as funções com o privilégio padrão (EXECUTE para `authenticated`; `anon` fechado pela 091) e sem os REVOKE das migrações; o teste de restauração de 29/10 mostrou isso nas 12 funções restritas da 118. Reaplicar, como `supabase_admin`, cada uma com `--single-transaction` (registrar versão não precisa: já estão no registro), **nesta ordem exata: 113, 115, 121, 123, 124, 126, 127, 128, 129, 130, 131, 132, 133, 134, 135, 137, 138, 141, 143, 144, 145, 146, 148, 149, 150, 151, 152, 153, 154, 156, 157, 159, 164, 167, 168, 169, 118** — a mesma do CLAUDE.md, e o `tests/db/run.sh` simula o restore, aplica essa ordem e confere que privilégios e definições de toda função e view do `public` voltam ao estado de antes. Por quê:
  - **118 por último**: a guarda dela aborta se alguma `SECURITY DEFINER` estiver aberta para `authenticated` fora da lista dela, e depois do restore estão abertas as de 121–133 (`mesclar_leads`, `registrar_erro_app`, funções de `lead_tags`, `lead_anexos` e de tags por tipo). A 090 não serve mais (a guarda dela é anterior à `is_gestor()`).
  - **113 e 115** fecham de novo as funções de trigger `fn_guard_lead_unit_change` e `fn_guard_unit_tipo`; **123** e **124** fecham `reservar_destinatarios_campanha` e `registrar_erro_app`.
  - **121 → 126 → 127 → 128 → 129**: cada uma recria `mesclar_leads` inteira a partir da anterior; a 129 tem de ser a última delas (parar antes traz uma versão que perde o status, recusa toda mesclagem ou perde os campos do lead removido).
  - **126 → 131 → 132 → 134**: 126 recria `leads_kanban`/`leads_arquivados` e `execute_quote_automation` com as regras antigas; 131 traz de volta a versão da automação que leva o perdido à etapa de perda; 132 recria as duas views com a regra do arquivamento (a 131 depois dela aborta: reaplicar a 132 de novo); 134 acrescenta `campos` à `leads_kanban` e só roda sobre a forma da 132. A 126 reaplicada não mexe em arquivamentos (`arquivado` é gerada).
  - **130** depois da 129 (depende dela), **133** depois da 132 e antes da 118, **135** depois da 132 (fecha as funções de trigger dela e o `anon` de `criar_campanha`), **137** em qualquer ponto antes da 118 (fecha o `authenticated` de `reservar_mensagens_agendadas` e `reservar_disparo_por_tempo`), **138** em qualquer ponto antes da 118 (fecha `fn_quote_expirado_automacao`), **141** em qualquer ponto antes da 118 (fecha as funções de trigger `fn_valida_fuso` e `fn_horario_mesma_unidade`), **143** em qualquer ponto antes da 118 (fecha `fn_conexao_dona`, `fn_wa_config_conexao` e `fn_conversa_conexao`), **144** em qualquer ponto antes da 118 (fecha o `authenticated` de `reservar_envio_conexao`), **145** depois da 121 e da 143 (recria `auto_link_wa_conversation` e `fn_conversa_conexao`; fecha `fn_conexao_limite`), **146** em qualquer ponto antes da 118 (fecha `fn_exige_modulo`), **147** fora da ordem (a 156 apaga as tabelas e as funções dela; reaplicá-la as criaria de novo), **148** em qualquer ponto antes da 118 (fecha as funções do espelho de contatos), **149** depois da 148 (recria `fn_lead_contato_espelho` com o filtro de "mudou de fato"; fecha `fn_contato_espelho` e `fn_contato_atualizado`; refaz o GRANT por coluna de `contatos`), **150** depois da 145 e da 149 (recria `auto_link_wa_conversation`, `fn_lead_contato`, `fn_lead_contato_espelho` e `fn_lead_contato_apaga`), **151** depois da 130, da 134 e da 150 (recria `fn_campo_lead`, `fn_lead_campos`, `fn_lead_obrigatorios`, `fn_lead_contato` e a `leads_kanban`; fecha `fn_contato_campos`), **152** depois da 150 (recria `trg_lead_contato_espelho` com status e stage_id; fecha `fn_lead_contato_troca`, `fn_lead_dependentes_ficam` e `abrir_negocio_da_mensagem`), **153** depois da 152 (recria `abrir_negocio_da_mensagem` com a recusa a JWT do app; fecha `mesclar_contatos`), **154** antes da 118 (recria `mesclar_leads` levando `lead_eventos`; fecha a função de trigger `fn_lead_evento_arquivo`), **156** depois da 154 e antes da 118 (recria `mesclar_leads` sem empresas e tickets; fecha `fn_ticket_notifica` e as funções de trigger dela), **159** depois da 157 e antes da 118 (recria `mesclar_leads` com as tabelas do motor V2.0 na lista de chaves estrangeiras para leads que ela trata).
  Conferir depois com `has_function_privilege`: `anon` = `false` em todas as funções `SECURITY DEFINER` e `authenticated` = `true` só em `is_global_admin`, `is_admin`, `is_gestor`, `get_agent_stats` e nas duas `record_stage_history`. Migração nova que crie função com REVOKE, recrie função ou view destas entra nesta ordem (e no `ordem_pos_restore` do `tests/db/run.sh`, que confere que este texto e o CLAUDE.md trazem a mesma sequência).

## Campanhas de WhatsApp: migração 123 e job `process-wa-campaigns` (passo manual, [H])
Desde a 123 as campanhas andam sozinhas: o botão Disparar só marca a campanha como `enviando` e o job
`process-wa-campaigns` (a cada minuto) inicia as agendadas, retoma as pausadas por limite diário à meia-noite
de São Paulo e envia um lote por campanha. Sem o job, campanha agendada nunca dispara e as demais param depois
do primeiro lote. Ordem:

1. Aplicar `123_campanhas_agendamento.sql` como `supabase_admin`, com `--single-transaction`; registrar a versão
   `123` e rodar `notify pgrst, 'reload schema'`. Conferir:
   `SELECT has_function_privilege('authenticated', 'public.reservar_destinatarios_campanha(uuid,int)', 'EXECUTE');` → `false`.
   Depois de um restore, reaplicar a 123 também (é idempotente e fecha o EXECUTE de novo).
2. Deploy do app com a rota `/api/whatsapp/process-campaigns` (antes disso o job receberia 404).
3. Campanhas `agendada` criadas antes desta versão têm `scheduled_at` 3 h adiantado (a tela gravava o horário
   digitado sem fuso e o banco lia como UTC). Assim que o job existir, elas disparam nesse horário adiantado, ou
   na hora, se ele já passou. Listar (só leitura) e decidir com o responsável antes do passo 4:
   ```sql
   SELECT id, nome, total_recipients,
          scheduled_at AT TIME ZONE 'America/Sao_Paulo' AS como_esta_sp,
          (scheduled_at + interval '3 hours') AT TIME ZONE 'America/Sao_Paulo' AS provavel_horario_digitado
     FROM public.wa_campaigns WHERE status = 'agendada' ORDER BY scheduled_at;
   ```
   Opções (com aprovação): corrigir as escolhidas com
   `UPDATE public.wa_campaigns SET scheduled_at = scheduled_at + interval '3 hours' WHERE id IN (...) AND status = 'agendada';`
   ou voltar para rascunho (`SET status = 'rascunho'`) para alguém disparar à mão.
4. Criar o job copiando URL e cabeçalho do job de agendadas, sem digitar o segredo:
   ```sql
   SELECT cron.schedule('process-wa-campaigns', '* * * * *',
          replace(command, '/api/whatsapp/process-scheduled', '/api/whatsapp/process-campaigns'))
     FROM cron.job WHERE jobname = 'process-wa-scheduled-messages';
   ```
   Equivalente com os valores explícitos (`<app_url>` e `<cron_secret>` como no `05-pos-migracao.sql`):
   ```sql
   SELECT cron.schedule('process-wa-campaigns', '* * * * *',
     $c$SELECT net.http_post(url := '<app_url>/api/whatsapp/process-campaigns',
        headers := jsonb_build_object('Authorization', 'Bearer <cron_secret>', 'Content-Type', 'application/json'),
        body := '{}'::jsonb)$c$);
   ```
5. Conferir: `SELECT jobname, schedule, active FROM cron.job;` e, depois de 2 min,
   `SELECT status, return_message, start_time FROM cron.job_run_details WHERE jobid = (SELECT jobid FROM cron.job WHERE jobname = 'process-wa-campaigns') ORDER BY start_time DESC LIMIT 3;`
   e `SELECT status_code, created FROM net._http_response ORDER BY created DESC LIMIT 5;` (200; 401 = segredo errado).

Reversão: `SELECT cron.unschedule('process-wa-campaigns');` (as campanhas em `enviando` param onde estão).

## Anexos do lead: migração 128 e bucket privado `lead-anexos` ([H])
Primeiro bucket privado do projeto: guarda carteira de vacinação, pedido médico, contrato e proposta (dado de saúde,
LGPD). Não tem policy em `storage.objects`: só o servidor (service_role) lê e grava, e o navegador recebe uma URL
assinada de 5 minutos pela rota `GET /api/leads/[id]/anexos/[anexoId]`, depois de a rota conferir o acesso ao lead.

1. Antes (só leitura): `\d storage.buckets` precisa ter `public`, `file_size_limit` e `allowed_mime_types`; e
   `SELECT policyname, qual, with_check FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects';`
   não pode ter policy sem filtro de `bucket_id` (policies se somam e alcançariam o bucket novo). A guarda da 128
   aborta nos dois casos.
2. Aplicar `128_lead_anexos.sql` como `supabase_admin`, com `--single-transaction`, **depois da 126 e da 127** (a guarda
   recusa rodar sem elas); registrar a versão `128` e rodar
   `notify pgrst, 'reload schema'`. Conferir: `SELECT public, file_size_limit FROM storage.buckets WHERE id = 'lead-anexos';`
   → `f`, `20971520`; `SELECT has_function_privilege('authenticated', 'public.mesclar_leads(uuid,uuid,uuid)', 'EXECUTE');` → `false`.
   Depois de um restore, seguir a ordem pós-restore (seção de migrações acima): fecha de novo o EXECUTE e deixa
   vigente a `mesclar_leads` completa.
3. Deploy do app. A ordem importa pouco: sem a 128 a aba Anexos mostra erro ao carregar; sem o deploy ninguém usa o bucket.
   A 126, a 127 e a 128 recriam `mesclar_leads` inteira, cada uma partindo do corpo da anterior; a última aplicada é a
   que vale. Reaplicar a 126 ou a 127 depois da 128 traz de volta uma versão sem `lead_anexos` (toda mesclagem aborta
   com "chave estrangeira para leads sem tratamento"): nesse caso, reaplicar em seguida a 128 e a 129.

O que muda na operação:
- **Backup:** o `backup.sh` não está no repositório; pela etapa 4.1 ele copia "pg_dump + Storage". O storage do
  Supabase da VPS grava os objetos de todos os buckets no mesmo volume do MinIO, com o id do bucket no caminho, então
  copiar o volume inteiro inclui o bucket novo sem mudar o script (privado ou público não muda nada para o backup).
  Não deu para confirmar pela leitura do script: o Infra confere uma vez, depois do primeiro anexo, que o arquivo do
  dia tem `lead-anexos`
  (a cópia de dados de saúde para o R2 fica sob as mesmas chaves e retenção dos demais dados). Num restore, a tabela
  `lead_anexos` (pg_dump) e os objetos (volume) precisam vir do **mesmo** dia; um anexo sem objeto abre com
  "Arquivo indisponível".
- **Copiar storage entre ambientes** (`04-copiar-storage.mjs`): cria o bucket no destino com o `public` da origem, então o
  bucket continua privado.
- **Apagar lead:** a rota `api/leads/delete` apaga os arquivos antes do lead. Lead apagado por fora da rota (SQL,
  Studio, PostgREST direto) deixa os arquivos no bucket: o `ON DELETE CASCADE` leva só as linhas. Para achar sobras
  (só leitura): objetos de `lead-anexos` cujo `name` não está em `public.lead_anexos.caminho`.
- **Transferir lead:** `lead_anexos.unit_id` acompanha o lead no mesmo `UPDATE` (trigger); a rota `api/leads/transfer`
  move os arquivos para `<unidade nova>/<lead>/`. Se mover falhar, o anexo continua com o caminho antigo (válido) e o
  log diz quantos ficaram. Depois de mesclar leads, os anexos do lead removido continuam no prefixo dele; `caminho` é
  a fonte da verdade, não o prefixo.
- **Tamanho do corpo:** `next.config.ts` sobe `experimental.proxyClientMaxBodySize` para 21 MB. Com o `src/proxy.ts`,
  o Next entrega à rota só os primeiros 10 MB do corpo (padrão), sem erro. Se houver limite de corpo no proxy da VPS
  (Traefik do Coolify não tem por padrão) ou no Kong/storage (`FILE_SIZE_LIMIT`, padrão 50 MB), ele precisa ser ≥ 21 MB.

Reversão: ver o fim da `128_lead_anexos.sql` (os objetos do bucket precisam ser apagados pela API do storage antes).

## Campos personalizados do lead: migração 129 ([H])
Cria `campos_lead` (definição por unidade, com funil opcional; escrita só gestor/admin) e `leads.campos` (jsonb validado
por trigger: chave de campo ativo da unidade e do funil do lead, valor do tipo certo, senão erro 23514).

1. Aplicar `129_campos_personalizados.sql` como `supabase_admin`, com `--single-transaction`, **depois da 126, 127 e 128**
   (a guarda recusa rodar sem elas); registrar a versão `129` e rodar `notify pgrst, 'reload schema'`. O `ADD COLUMN` com
   default constante não reescreve `leads`. Conferir: `SELECT has_function_privilege('authenticated', 'public.mesclar_leads(uuid,uuid,uuid)', 'EXECUTE');`
   → `false`; `SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid = 'public.mesclar_leads(uuid,uuid,uuid)'::regprocedure;`
   → `supabase_admin` (o trigger não valida o que o dono junta na mesclagem; a guarda final da 129 confere).
2. Deploy do app. Sem a 129 a seção Informações da ficha mostra erro ao carregar; sem o deploy ninguém usa os campos.
3. A 129 recria `mesclar_leads` a partir do corpo da 128 (mais a fusão de `campos`). Depois de um restore, seguir a
   ordem pós-restore (seção de migrações acima). Reaplicar uma anterior depois da 129 traz de volta uma versão que perde os
   campos do lead removido: nesse caso, reaplicar a 129 em seguida.

Reversão: ver o cabeçalho da `129_campos_personalizados.sql` (perde os valores gravados).

## Campos obrigatórios por etapa: migração 130 ([H])
Cria `funnel_stages.campos_obrigatorios` (o gestor escolhe, por etapa, campos fixos `lead:*` e campos personalizados
exigidos para entrar) e o trigger `fn_lead_obrigatorios`, que barra só quem grava como `authenticated` (pessoa no app)
com o SQLSTATE `VC001`. Automações, webhook, importação pelo servidor e transferência (service_role) movem sem exigir.

1. Aplicar `130_obrigatorios_etapa.sql` como `supabase_admin`, com `--single-transaction`, **depois da 129** (a guarda
   recusa rodar sem ela) e **antes do deploy** (a tela de funis lê a coluna nova); registrar a versão `130` e rodar
   `notify pgrst, 'reload schema'`. O `ADD COLUMN` com default constante não reescreve `funnel_stages`. Conferir:
   `SELECT count(*) FROM funnel_stages WHERE campos_obrigatorios <> '{}';` → `0` (ninguém exige nada até o gestor configurar);
   `SELECT has_function_privilege('authenticated', 'public.fn_lead_obrigatorios()', 'EXECUTE');` → `false`.
2. Deploy do app.
3. A 130 não recria `mesclar_leads` (a mesclagem não muda etapa). Depois de um restore, reaplicá-la depois da 129 só
   fecha de novo o EXECUTE das funções dela (idempotente).

Reversão: ver o cabeçalho da `130_obrigatorios_etapa.sql` (perde a configuração das etapas).

## Perdido na etapa de perda: migração 131 ([H])
Corrige o "perdido some do funil" da 126: `leads_kanban` volta a mostrar os perdidos que estão na etapa de perda do funil
(`funnel_stages.resultado = 'perdido'`), e os perdidos fora dela vão para ela quando o funil tem uma. Funil sem etapa de
perda continua como antes (o lead fica só no painel Perdidos). O app novo (`marcarPerdido`) passa a mover para a etapa de
perda no mesmo update do status e grava o histórico com `movido_via = 'perdido'`.

1. Aplicar `131_perdido_na_etapa.sql` como `supabase_admin`, com `--single-transaction`, **depois da 130** (a guarda recusa
   rodar sem ela); registrar a versão `131` e rodar `notify pgrst, 'reload schema'`. Os NOTICEs dizem quantos perdidos
   foram movidos e quantos ficaram no quadro e só no painel. `status`, `perdido_em` e o motivo não mudam (a migração
   aborta se mudarem). Conferir: `SELECT has_table_privilege('anon', 'public.leads_kanban', 'SELECT');` → `false`.
2. Ordem com o deploy: tanto faz, mas o melhor é **deploy primeiro, 131 depois**. Com a 131 antes do deploy, o app antigo
   ainda marca perdido sem mudar a etapa, e esses leads somem do quadro até o deploy; reaplicar a 131 depois do deploy
   (idempotente) os leva para a etapa de perda. Com o deploy antes da 131, quem é marcado perdido já vai para a etapa de
   perda, mas só aparece no quadro depois da 131 (até lá, só no painel Perdidos, como hoje).
3. A 131 também recria `execute_quote_automation` (corpo da 126): o ramo `archive` move o lead para a etapa de perda
   e grava o histórico (`movido_via = 'perdido'`). Conferir: `SELECT has_function_privilege('authenticated',
   'public.execute_quote_automation(uuid,uuid,text,text)', 'EXECUTE');` → `false`. Não recria `mesclar_leads`. Depois
   de um restore, reaplicá-la **depois da 126** (a 126 recria `leads_kanban` escondendo todos os perdidos e a
   automação sem mover a etapa) e antes da 132; a 118 reaplicada depois dela passa.

Reversão: ver o cabeçalho da `131_perdido_na_etapa.sql`.

## Arquivar separado de Perdido: migração 132 ([H])
Arquivar volta a ser uma ação própria: tira o lead do quadro (spam, engano, fornecedor, funcionário, duplicado...) com
motivo, sem mudar o negócio. `leads.arquivado` continua coluna gerada, agora por `arquivado_em IS NOT NULL`
(arquivar = gravar `arquivado_em` + `arquivado_motivo`); `leads_kanban` esconde só os arquivados e `leads_arquivados`
lista só eles (painel Arquivados do funil). Os antigos arquivados (perdidos antes da 126 que a 131 levou para a etapa de
perda, ou que continuam fora de uma etapa de perda) voltam a ser arquivados, com o motivo da perda; status, motivo e
etapa não mudam.

1. Aplicar `132_arquivar.sql` como `supabase_admin`, com `--single-transaction`, **depois da 131** (a guarda recusa
   rodar sem ela); registrar a versão `132` e rodar `notify pgrst, 'reload schema'`. O NOTICE diz quantos voltaram a
   ser arquivados (esperado: 34 levados pela 131, mais os antigos arquivados de funis sem etapa de perda, se houver).
   Reescreve `leads` (DROP/ADD COLUMN STORED, como a 126), rápido. Conferir:
   `SELECT has_table_privilege('anon', 'public.leads_arquivados', 'SELECT');` → `false`;
   `SELECT has_function_privilege('authenticated', 'public.fn_lead_arquivado()', 'EXECUTE');` → `false`.
2. Ordem com o deploy: **132 primeiro, deploy logo depois**. O app novo grava/lê `arquivado_em` e `arquivado_motivo`
   (sem a 132: arquivar dá erro, a exportação falha e `.eq('arquivado', false)` ainda tira todos os perdidos do
   dashboard). O app de hoje não grava `arquivado` nem as colunas novas e continua funcionando com a 132; até o deploy,
   o painel "Perdidos" dele mostra os arquivados e mensagem recebida reabre o negócio mas não desarquiva.
3. Não recria `mesclar_leads` nem `execute_quote_automation` (o ramo `archive` da automação de orçamento continua
   PERDENDO o lead). Na mesclagem o lead mantido conserva o próprio arquivamento. Depois de um restore, reaplicá-la
   **depois da 126 e da 131** (as duas recriam `leads_kanban`; a 126 também `leads_arquivados`) e antes da 134: ordem
   pós-restore na seção de migrações acima. A 131 reaplicada depois da 132 aborta (a view tem mais colunas): reaplicar a 132 de novo. A 126
   reaplicada depois da 132 não mexe nos arquivamentos (`arquivado` continua gerada, a parte de dados dela é pulada).
   Reaplicar a 132 não rearquiva quem foi desarquivado.

Reversão: ver o cabeçalho da `132_arquivar.sql` (perde os arquivamentos).

## Tags de cliente e de conversa: migração 133 ([H])
Cada tag passa a ter um tipo (`wa_tags.tipo`): **cliente** (`lead`, aplicada na ficha) ou **conversa** (aplicada no
Atendimento). A ficha só oferece tags de cliente, a conversa só as de conversa, e o banco recusa (23514) aplicar tag do
tipo errado ou trocar o tipo de uma tag já aplicada. Tags existentes viram de conversa; a usada em lead e em conversa
ganha uma cópia de cliente (mesmo nome e cor) com as aplicações dos leads; a usada só em leads vira de cliente.

1. Aplicar `133_tags_por_tipo.sql` como `supabase_admin`, com `--single-transaction`, **depois da 132** (a guarda
   recusa rodar sem ela); registrar a versão `133` e rodar `notify pgrst, 'reload schema'`. O NOTICE diz quantas
   tags ficaram de conversa, quantas cópias de cliente foram criadas, quantas aplicações em leads foram repontadas e
   quantas tags passaram a ser de cliente (em 04/11: 17 tags e 39 aplicações em leads, todas da 127; as 39 em conversas
   não mudam). Conferir: `SELECT has_function_privilege('authenticated', 'public.tag_aplicada_tipo()', 'EXECUTE');` e o
   mesmo para `public.wa_tags_troca_tipo()` → `false`.
2. Ordem com o deploy: **133 primeiro, deploy logo depois**. O app novo lê e grava `wa_tags.tipo` (sem a 133 as telas
   de tag dão erro). O app de hoje continua criando tags (o padrão da coluna é `conversa`), mas até o deploy mostra as
   duas listas juntas (as cópias de cliente aparecem como nomes repetidos) e aplicar tag do tipo errado dá erro.
3. Depois de um restore, reaplicar a 133 **antes da 118** (a guarda da 118 recusa as funções de trigger dela abertas
   para `authenticated`). Reaplicar não refaz as cópias. Reaplicar a 127 ou a 092 não mexe nos triggers da 133.

Reversão: ver o cabeçalho da `133_tags_por_tipo.sql`.

## Campos personalizados no kanban: migração 134 ([H])
`leads_kanban` passa a trazer `leads.campos` (última coluna), para o filtro do funil por campo personalizado (seleção,
múltipla e sim/não). Só a definição da view muda (a da 132 + `l.campos`); não mexe em dados.

1. Aplicar `134_kanban_campos.sql` como `supabase_admin`, com `--single-transaction`, **depois da 132** (a guarda
   recusa rodar sem `arquivado_em` na view); registrar a versão `134` e rodar `notify pgrst, 'reload schema'`.
   Conferir: `SELECT has_table_privilege('anon', 'public.leads_kanban', 'SELECT');` → `false`.
2. Ordem com o deploy: tanto faz, o melhor é **134 primeiro**. O app lê `leads_kanban` com `select('*')`: sem a 134 o
   filtro por campo aparece, mas não encontra nenhum lead; o app de hoje ignora a coluna nova.
3. Depois de um restore, reaplicá-la **depois da 132** (a 132 faz DROP + CREATE da view e tira `campos`): ordem
   pós-restore na seção de migrações acima. A 132 reaplicada depois da 134 passa, mas tira a coluna: reaplicar a 134 em seguida.

Reversão: ver o cabeçalho da `134_kanban_campos.sql`.

## Pendências das fases 1 e 2: migração 135 ([H])
Protege no banco o que o app já fazia e fecha duas brechas:
- Etapa ou funil com algum lead (aberto, perdido ou arquivado) não exclui mais (`leads.stage_id` e `leads.funnel_id`
  `ON DELETE RESTRICT`, erro 23503). Excluir etapa vazia mantém o histórico de quem passou por ela
  (`lead_stage_history.para_stage_id` aceita NULL, `ON DELETE SET NULL`; gravar movimento continua exigindo destino).
  Funil vazio exclui como antes (etapas em cascata); os campos personalizados dele ficam na unidade, desativados, em
  vez de serem apagados.
- Etapa ou funil usado como filtro de automação por tempo (`wa_timed_automations.filter_stage_id`/`filter_funnel_id`,
  antes `SET NULL`) também não exclui (`ON DELETE RESTRICT`, 23503): com `SET NULL` a automação perdia o filtro e
  passava a valer para todos os leads da unidade. O app novo diz qual automação usa; o de hoje mostra o erro do banco.
- `criar_campanha` (SECURITY INVOKER, sob RLS) cria campanha e destinatários de uma vez; o app novo chama pela rota
  `/api/whatsapp/campaign-create`.
- `sales_goals`: `UNIQUE NULLS NOT DISTINCT (unit_id, user_id, month)`; a meta do mês da unidade não duplica mais.

1. Aplicar `135_pendencias.sql` como `supabase_admin`, com `--single-transaction`, **depois da 132**; registrar a versão
   `135` e rodar `notify pgrst, 'reload schema'`. Aborta se houver metas repetidas em `sales_goals` (a mensagem diz
   quantos grupos; apagar as repetidas, com aprovação, e aplicar de novo). Conferir:
   `SELECT has_function_privilege('anon', 'public.criar_campanha(uuid,text,uuid,timestamptz,integer,jsonb)', 'EXECUTE');`
   → `false`.
2. Ordem com o deploy: **135 primeiro, deploy depois**. O app novo cria campanha por `criar_campanha` (sem a 135, criar
   campanha dá erro). O app de hoje funciona com a 135: não exclui etapa nem funil com leads e cria campanha pelas
   tabelas.
3. Não recria função SECURITY DEFINER: a 118 reaplicada depois passa. Depois de um restore, reaplicar a 135 (idempotente,
   na ordem pós-restore) fecha de novo o EXECUTE das funções de trigger dela e o de `anon` em `criar_campanha`.

Reversão: ver o cabeçalho da `135_pendencias.sql` (volta a apagar histórico ao excluir etapa).

## Notificações por pessoa: migração 136 ([H])
A notificação pessoal (menção, orçamento aceito, recusado, vencendo, vencido) passa a ser lida só por quem a recebe; o
aviso da unidade continua para quem está nela e para o admin da marca. A leitura passa a ser por pessoa
(`notification_reads`), e o app deixa de alterar `notifications`.

1. Aplicar `136_notificacoes_por_pessoa.sql` como `supabase_admin`, com `--single-transaction`; registrar a versão
   `136` e rodar `notify pgrst, 'reload schema'`. Converte o que já estava lido (pessoal: leitura do destinatário;
   aviso da unidade: leitura de quem está na unidade). Conferir:
   `SELECT count(*) FROM public.notification_reads;` → igual a
   `SELECT count(*) FILTER (WHERE user_id IS NOT NULL) + (SELECT count(*) FROM public.notifications n JOIN public.user_units u USING (unit_id) WHERE n.lida AND n.user_id IS NULL) FROM public.notifications WHERE lida;`.
2. Ordem com o deploy: **136 primeiro, deploy depois**. O sino novo lê e grava `notification_reads`. Entre a 136 e o
   deploy, o sino de hoje continua listando, já sem as notificações de colegas, mas não consegue marcar como lida (o
   PATCH em `notifications` dá 403 e o sino ignora o erro).
3. Não cria função: fora da ordem pós-restore.

Reversão: ver o cabeçalho da `136_notificacoes_por_pessoa.sql`.

## Envio sem duplicata: migração 137 ([H])
`process-scheduled` e `process-timed-automations` passam a reservar o que vão enviar antes de chamar a Meta:
- `reservar_mensagens_agendadas(limite)`: reserva agendadas vencidas com `FOR UPDATE SKIP LOCKED`
  (`wa_scheduled_messages.reservado_em`); reserva com mais de 10 min sem envio volta a ser pega. O status fica
  `pending` até o envio.
- `reservar_disparo_por_tempo(automação, lead, conversa)`: grava a linha de `wa_timed_automation_log` antes da ação,
  com `UNIQUE (automation_id, alvo_chave)`; devolve NULL se o alvo já foi disparado. O app apaga a linha quando o
  disparo não se consuma.

1. Aplicar `137_reserva_envios.sql` como `supabase_admin`, com `--single-transaction`; registrar a versão `137` e
   rodar `notify pgrst, 'reload schema'`. Aborta se `wa_timed_automation_log` tiver dois disparos para o mesmo alvo
   (em 05/11/2026 o log estava vazio). Conferir:
   `SELECT has_function_privilege('authenticated', 'public.reservar_mensagens_agendadas(int)', 'EXECUTE');` → `false`.
2. Ordem com o deploy: **137 primeiro, deploy depois**. O app novo chama as duas funções (sem a 137, agendadas e
   automações por tempo param com erro). O app de hoje funciona com a 137: ignora `reservado_em` e grava o log sem
   `alvo_chave` (NULL não colide no UNIQUE).
3. Depois de um restore, reaplicar a 137 (idempotente, na ordem pós-restore) fecha de novo o EXECUTE das duas funções.

Reversão: ver o cabeçalho da `137_reserva_envios.sql`.

## Orçamento expirado dispara automação: migração 138 ([H])
Trigger `trg_quote_expirado_automacao` em `quotes`: na passagem para `expirado` (cron `check-expiring`, página
`/orcamento` ou qualquer outro caminho), se a unidade tem regra ativa de expirado em `quote_automations`, chama
`execute_quote_automation` e grava a execução em `automation_runs` (gatilho `quote_expirado`). Falha da automação é
registrada e não desfaz a expiração. Os orçamentos que já estão expirados não disparam.

1. Aplicar `138_orcamento_expirado_automacao.sql` como `supabase_admin`, com `--single-transaction`; registrar a
   versão `138` e rodar `notify pgrst, 'reload schema'`. Conferir:
   `SELECT has_function_privilege('authenticated', 'public.fn_quote_expirado_automacao()', 'EXECUTE');` → `false`.
2. Não depende de deploy: o app de hoje já dispara a regra ao expirar. O app desta versão só mostra as execuções de
   orçamento com nome na tela de Automações.
3. Depois de um restore, reaplicar a 138 (idempotente, na ordem pós-restore) fecha de novo o EXECUTE da função.

Reversão: ver o cabeçalho da `138_orcamento_expirado_automacao.sql`.

## Cor da unidade: migração 139 ([H])
`units.cor` (#RRGGBB) para a caixa de entrada e o sino de quem atende várias unidades. Preenche as unidades sem cor
com a paleta do app (`src/lib/unidades.ts`), na ordem de criação.

1. Aplicar `139_cor_da_unidade.sql` como `supabase_admin`, com `--single-transaction`; registrar a versão `139` e rodar
   `notify pgrst, 'reload schema'`. Conferir: `SELECT count(*) FROM public.units WHERE cor IS NULL;` → `0`.
2. Pode ir antes ou depois do deploy: o app desta versão usa a paleta pela posição quando a unidade não tem cor, e o de
   hoje ignora a coluna.
3. Não cria função: fora da ordem pós-restore.

Reversão: ver o cabeçalho da `139_cor_da_unidade.sql`.

## Regras pelas unidades vinculadas: migração 140 ([H])
As 13 tabelas que liberavam só a unidade ativa (`profiles.unit_id`) passam a liberar as unidades vinculadas
(`user_units`) e o admin da marca: `internal_channels`, `internal_channel_messages`, `sales_goals`, `unit_payment_fees`,
`wa_automations`, `wa_campaigns`, `wa_campaign_recipients`, `wa_message_costs`, `wa_message_templates`, `wa_queues`,
`wa_queue_agents`, `wa_quick_replies` e `wa_template_folders`.

1. Ordem com o deploy: **deploy do app desta versão primeiro, 140 depois**. O app desta versão filtra explicitamente
   pela unidade ativa as telas que contavam com a regra (modelos e respostas rápidas no Atendimento e no LeadModal,
   lista e Realtime de campanhas). Aplicar a 140 com o app anterior faz essas telas misturarem unidades.
2. Aplicar `140_rls_unidades_vinculadas.sql` como `supabase_admin`, com `--single-transaction`; registrar a versão
   `140` e rodar `notify pgrst, 'reload schema'`. A própria migração falha se sobrar regra com `profiles.unit_id`.
   Conferir: `SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND qual ~ 'profiles.unit_id';` → `0`.
3. Não cria função: fora da ordem pós-restore.

Reversão: ver o cabeçalho da `140_rls_unidades_vinculadas.sql`.

## Horário de atendimento: migração 141 ([H])
`units.fuso` (padrão São Paulo, só o admin da marca altera), `horarios_atendimento` (da unidade e exceções por fila
ou funil), `horario_faixas` e `feriados` (nacionais com `unit_id` NULL, só o admin da marca altera), mais
`dentro_do_horario` e `proxima_abertura`. Ninguém consome ainda: os fluxos (3·3) vão usar.

1. Aplicar `141_horario_atendimento.sql` como `supabase_admin`, com `--single-transaction`; registrar a versão `141`
   e rodar `notify pgrst, 'reload schema'`. Conferir:
   `SELECT public.dentro_do_horario(id, now()) FROM public.units LIMIT 1;` → `true` (sem horário configurado, aberta).
2. Ordem com o deploy: **141 primeiro, deploy depois** (a tela nova lê as tabelas). O app de hoje ignora a 141.
3. Funil com exceção de horário não exclui (23503, `ON DELETE RESTRICT`, como os outros vínculos a funis da 135).
4. Depois de um restore, reaplicar a 141 (idempotente, na ordem pós-restore) fecha de novo o EXECUTE das funções de
   trigger dela.

Reversão: ver o cabeçalho da `141_horario_atendimento.sql`.

## search_path fixo nas SECURITY DEFINER: migração 142 ([H])
As 10 funções SECURITY DEFINER do `public` sem `search_path` (`is_global_admin`, `is_admin`, `get_agent_stats`,
`increment_wa_unread` e 6 funções de trigger) passam a ter `SET search_path TO 'public'` e tabelas qualificadas, com o
mesmo corpo. Sem isso, `is_global_admin()` chamada com `search_path ''` falha com 42P01 (e as políticas de RLS que a
usam junto), e uma tabela temporária `profiles` de quem chama era lida no lugar da verdadeira.

1. Antes: conferir que o `pg_get_functiondef` de produção das 10 bate com o corpo da 142 (fora o `SET search_path` e o
   `public.`); se divergir, não aplicar.
2. Aplicar `142_security_definer_search_path.sql` como `supabase_admin`, com `--single-transaction`; registrar a versão
   `142` e rodar `notify pgrst, 'reload schema'`. Conferir que volta vazio:
   `SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND NOT EXISTS (SELECT 1 FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%');`
3. Independe do deploy. Não muda privilégios (CREATE OR REPLACE mantém dono e EXECUTE) nem recria função da ordem
   pós-restore: o restore traz o `search_path` junto com a função, então não entra nela.

Reversão: ver o cabeçalho da `142_security_definer_search_path.sql`.

## Conexões de WhatsApp: migração 143 ([H])
A conversa passa a pertencer a uma conexão (`conexoes`: oficial ou QR Code), e não ao número da unidade. Uma
conexão oficial por `wa_config` (trigger mantém número e ativo em dia); unidade com conversa e sem `wa_config` ganha
uma oficial desconectada. `wa_conversations.conexao_id` NOT NULL, preenchida com a oficial da unidade quando vem vazia.
Conversa de conexão pessoal (QR Code da CS, [ADR 0007](../adr/0007-conversas-de-conexao-pessoal.md)) só para a dona e o
admin da marca, com mensagens, notas e agendadas.

1. Aplicar `143_conexoes.sql` como `supabase_admin`, com `--single-transaction`; registrar a versão `143` e rodar
   `notify pgrst, 'reload schema'`. Conferir: `SELECT count(*) FROM public.wa_conversations WHERE conexao_id IS NULL;`
   → `0` e `SELECT count(*) FROM public.conexoes;` → número de `wa_config` (2 em 06/11/2026).
2. Ordem com o deploy: **143 primeiro, deploy depois**. O app desta versão faz upsert de conversa por
   `(conexao_id, wa_phone)` e envia pela conexão da conversa; o app de hoje funciona com a 143 (o trigger preenche a
   conexão e o UNIQUE `(unit_id, wa_phone)` continua). Esse UNIQUE antigo sai na entrega 2 (QR Code).
3. Depois de um restore, reaplicar a 143 (idempotente, na ordem pós-restore) fecha de novo o EXECUTE das três
   funções de trigger.

Reversão: ver o cabeçalho da `143_conexoes.sql`.

## Conexão por QR Code: migração 144 ([H])
Limite de envio por minuto da conexão (`conexoes.limite_por_minuto`, padrão 20) com `reservar_envio_conexao` (trava a
linha da conexão, então envios simultâneos não passam do limite) e o fim do UNIQUE `(unit_id, wa_phone)` da conversa:
o mesmo cliente pode ter uma conversa em cada número da unidade.

1. Só depois do deploy da 143 (o app anterior faz upsert pelo UNIQUE antigo). Aplicar `144_conexao_qrcode.sql` como
   `supabase_admin`, com `--single-transaction`; registrar a versão `144` e rodar `notify pgrst, 'reload schema'`.
   Conferir: `SELECT has_function_privilege('authenticated', 'public.reservar_envio_conexao(uuid)', 'EXECUTE');` → `false`.
2. Ordem com o deploy: **144 primeiro, deploy depois** (o envio por QR Code chama a função).
3. O conector (Evolution API) é um serviço à parte: ver "Conector de QR Code" abaixo.

Reversão: ver o cabeçalho da `144_conexao_qrcode.sql`.

## Grupos no Atendimento: migração 145 ([H])
Conversa individual ou de grupo (`wa_conversations.tipo`; grupo só em conexão QR Code), autor da mensagem de grupo
(`wa_messages.autor_telefone`, `autor_nome`) e grupo sem vínculo automático com lead. O limite por minuto passa a
existir só no QR Code: nulo nas conexões oficiais.

1. Aplicar `145_grupos.sql` como `supabase_admin`, com `--single-transaction`; registrar a versão `145` e rodar
   `notify pgrst, 'reload schema'`. Conferir: `SELECT count(*) FROM public.conexoes WHERE tipo = 'oficial' AND
   limite_por_minuto IS NOT NULL;` → `0`.
2. Ordem com o deploy: **145 primeiro, deploy depois** (o webhook grava tipo e autor). O app de hoje a ignora.
3. Depois de um restore, reaplicar a 145 depois da 121 e da 143 (ordem pós-restore).

Reversão: ver o cabeçalho da `145_grupos.sql`.

## Módulos por unidade: migração 146 ([H])
`unidade_modulos` guarda só a exceção ao padrão: Orçamentos, Catálogo e Campanhas ligados; QR Code, Empresas e
Tickets desligados. Criar orçamento, item de catálogo, campanha ou conexão por QR Code numa unidade com o módulo
desligado é recusado (23514); o que já existe continua. Só a marca liga e desliga (Configurações › Módulos).

1. Aplicar `146_modulos.sql` como `supabase_admin`, com `--single-transaction`; registrar a versão `146` e rodar
   `notify pgrst, 'reload schema'`. Não muda nada para as unidades de hoje.
2. Ordem: **146 primeiro, deploy depois** (o menu lê `unidade_modulos`). Para o QR Code de uma unidade, a marca liga
   o módulo antes (sem ele, criar conexão por QR Code dá 23514).

## Empresas e tickets: migração 147 ([H])
`funnels.objeto` (negócio ou ticket), `empresas`, `empresa_vinculos`, `wa_conversations.empresa_id` e `tickets`, com
aviso pessoal ao responsável (`notifications.ticket_id`, tipo `ticket_atribuido`). Recria `mesclar_leads` para mover
vínculos e tickets.

> **Substituída pela 156** (02/12/2026): o módulo Empresas e Tickets saiu do produto. A 156 apaga o que a 147 criou. A 147
> sai da ordem pós-restore (reaplicá-la recriaria as tabelas apagadas).

1. Depois da 146. Aplicar `147_empresas_tickets.sql` como `supabase_admin`, com `--single-transaction`; registrar a
   versão `147` e rodar `notify pgrst, 'reload schema'`. Conferir: `SELECT has_function_privilege('authenticated',
   'public.fn_ticket_notifica()', 'EXECUTE');` → `false`.
2. Ordem: **147 primeiro, deploy depois**. O app de hoje a ignora (todos os funis nascem `negocio`).
3. **Não reaplicar no pós-restore**: a 147 saiu da ordem (a 156 apaga o que ela criou; reaplicá-la recriaria as
   tabelas e as funções apagadas). A ordem pós-restore tem a 156 depois da 154.

Reversão: ver os cabeçalhos da `146_modulos.sql` e da `147_empresas_tickets.sql`.

## Contatos, etapa 5a: migração 148 ([H])
`contatos` (a pessoa) ao lado de `leads` (o negócio, [ADR 0001](../adr/0001-contato-e-negocio-separados.md)). Backfill 1:1 com o mesmo id (`leads.contato_id = leads.id`);
dependentes (`lead_contacts`) viram contatos com `responsavel_id`; `wa_conversations.contato_id` vem do lead. Enquanto o app
grava a pessoa no lead, triggers SECURITY DEFINER espelham no contato (lead novo, alteração, transferência, lead apagado ou
mesclado, dependentes, conversa).

1. Aplicar `148_contatos.sql` como `supabase_admin`, com `--single-transaction`; registrar a versão `148` e rodar
   `notify pgrst, 'reload schema'`. A própria migração confere que todo lead e dependente tem contato. Conferir:
   `SELECT count(*) FROM public.contatos WHERE responsavel_id IS NULL;` → número de leads.
2. Pode ir antes ou depois do deploy: nada no app lê contatos ainda (5b).
3. Depois de um restore, reaplicar a 148 (idempotente, na ordem pós-restore).

Reversão: ver o cabeçalho da `148_contatos.sql`.

## Contatos, etapa 5c1: migração 149 ([H])
O app passa a gravar a pessoa no contato titular (GRANT de UPDATE só nas colunas de pessoa; unidade, cliente, responsável e
relação continuam do banco). Espelho nos dois sentidos, cada um gravando só quando algo mudou: contato → todos os negócios
dele; lead → contato (webhook, importação e obrigatórios ainda gravam no lead). Dependentes continuam por `lead_contacts`.

1. Aplicar `149_contato_grava.sql` como `supabase_admin`, com `--single-transaction`, **antes do deploy** do app (o app
   novo grava em `contatos`); registrar a versão `149` e rodar `notify pgrst, 'reload schema'`. Conferir:
   `has_column_privilege('authenticated','public.contatos','telefone','UPDATE')` → true e
   `has_column_privilege('authenticated','public.contatos','unit_id','UPDATE')` → false.
2. Depois de um restore, reaplicar a 149 depois da 148 (ordem pós-restore).

Reversão: ver o cabeçalho da `149_contato_grava.sql`.

## Contatos, etapa 5c2: migração 150 ([H])
Um contato pode ter vários negócios. Sai o índice único `uq_leads_unit_telefone_norm` (o telefone é único no contato,
`uq_contatos_unit_telefone`); o lead novo sem `contato_id` se liga ao contato titular do mesmo telefone na unidade (ou cria
um); `cliente` = algum negócio do contato convertido; mudar a unidade de um negócio cujo contato tem outros é recusado
(23514); `auto_link_wa_conversation` prefere o negócio aberto. O webhook novo abre negócio novo quando a pessoa escreve e
todos os negócios dela estão ganhos ou perdidos (antes reabria o antigo).

1. Aplicar `150_varios_negocios.sql` como `supabase_admin`, com `--single-transaction`, **antes do deploy** do app;
   registrar a versão `150` e rodar `notify pgrst, 'reload schema'`. Conferir:
   `SELECT to_regclass('public.uq_leads_unit_telefone_norm');` → nulo.
2. Depois de um restore, reaplicar a 150 depois da 145 e da 149 (ordem pós-restore).

Reversão: só enquanto nenhum contato tiver dois negócios (a 122 recusa telefone repetido em leads): ver o cabeçalho da
`150_varios_negocios.sql`. Contar antes: `SELECT count(*) FROM (SELECT contato_id FROM public.leads GROUP BY 1 HAVING count(*) > 1) x;`

## Campos da pessoa e do negócio: migração 151 ([H])
`campos_lead.objeto` (`negocio` | `contato`); `contatos.campos` validado como `leads.campos`; `leads.campos` recusa campo da
pessoa (menos no INSERT: `fn_lead_contato` leva os campos da pessoa do lead novo ao contato); obrigatórios por etapa leem o
contato; `leads_kanban.campos` = negócio || pessoa. Em 09/11 a produção não tinha nenhum campo personalizado.

1. Aplicar `151_campos_da_pessoa.sql` como `supabase_admin`, com `--single-transaction`, **antes do deploy** do app;
   registrar a versão `151` e rodar `notify pgrst, 'reload schema'`. Conferir:
   `has_column_privilege('authenticated','public.contatos','campos','UPDATE')` → true.
2. Depois de um restore, reaplicar a 151 depois da 130, da 134 e da 150 (ordem pós-restore). A 132 ou a 134 reaplicadas
   depois dela tiram os campos da pessoa da `leads_kanban`.

Reversão: ver o cabeçalho da `151_campos_da_pessoa.sql`.

## Correções da conferência de 148–151: migração 152 ([H])
Achadas na conferência (blast radius) de 10/11: (1) trocar `leads.contato_id` só para um titular da mesma unidade — antes
quem grava leads podia, pelo espelho, sobrescrever a pessoa de outra unidade; (2) `contatos.cliente` acompanha o ganho
(espelho dispara também por `status` e `stage_id`) e backfill; (3) apagar um negócio passa os dependentes para outro
negócio da pessoa; (4) `abrir_negocio_da_mensagem` (service_role) abre o negócio novo do webhook com trava por contato.

1. Aplicar `152_correcoes_contato.sql` como `supabase_admin`, com `--single-transaction`, **antes do deploy** do app;
   registrar a versão `152` e rodar `notify pgrst, 'reload schema'`. A própria migração confere que nenhum contato
   ficou com `cliente` divergente.
2. Depois de um restore, reaplicar a 152 depois da 150 (ordem pós-restore).

Reversão: ver o cabeçalho da `152_correcoes_contato.sql`.

## Mesclar contatos: migração 153 ([H])
`mesclar_contatos(manter, remover, por)` (SECURITY DEFINER, só `service_role`, recusa JWT do app): negócios, dependentes,
conversas e campos da pessoa de `remover` vão para `manter`, que completa o que não tem; telefone e e-mail diferentes vão
para as observações; opt-out mais antigo vence; `remover` é apagado. Chamada por `/api/contatos/mesclar` (gestor/admin da
unidade). `abrir_negocio_da_mensagem` (152) ganha a mesma recusa a JWT do app.

1. Aplicar `153_mesclar_contatos.sql` como `supabase_admin`, com `--single-transaction`, **antes do deploy** do app;
   registrar a versão `153` e rodar `notify pgrst, 'reload schema'`.
2. Depois de um restore, reaplicar a 153 depois da 152 (ordem pós-restore).

Reversão: ver o cabeçalho da `153_mesclar_contatos.sql`.

## Conector de QR Code (Evolution API) na produção ([H], a fazer)
Serviço à parte no Coolify, com aprovação: `evoapicloud/evolution-api:v2.3.7` e um Postgres próprio (nunca o banco do
Supabase), na mesma rede Docker do app, sem domínio nem porta pública. Variáveis da Evolution como em
`scripts/ambiente-teste/evolution.yml` (só a sessão é guardada; mensagens, contatos e conversas não). No app:
`EVOLUTION_URL` (endereço interno do serviço), `EVOLUTION_API_KEY`, `EVOLUTION_WEBHOOK_SECRET` (aleatório, 48+
caracteres) e `EVOLUTION_WEBHOOK_URL` (endereço interno do app + `/api/whatsapp/qr/webhook`). Sem essas variáveis a
tela de Conexões mostra que o conector não está ligado e nada mais muda. A sessão do WhatsApp fica no banco da
Evolution: entra no backup diário como banco à parte.

## Erros do servidor no log do container
`src/instrumentation.ts` (`onRequestError`) grava cada erro não tratado em `app_errors` (migração 124), com telefone,
e-mail, token e UUID mascarados, e é ali que se investiga. O Next 16 continua imprimindo o erro cru no stdout do
container (`docker logs`/Coolify), com a mensagem inteira, que pode trazer dados pessoais: quem imprime é o próprio Next
(`RouteModule.onRequestError` faz `console.error(err)`, ou `logError` do servidor, logo antes de chamar o nosso
`onRequestError`). Não há opção suportada para desligar isso no modo standalone que a imagem usa (`node server.js`):
`logging` do `next.config` só vale para o modo dev, e a opção `quiet` (que esconde esses erros) é do servidor
customizado (`next({ quiet: true })`), que a documentação do Next diz não funcionar junto com o standalone; trocar seria
mudar a imagem e o deploy, fora do escopo. Também não trocamos o `console.error` global (não suportado, e esconderia os
nossos logs). Por isso: o log do container é dado sensível (acesso só do Infra, retenção curta), e os logs que o próprio
app escreve usam `resumoErro` (`src/lib/log-seguro.ts`), que não imprime o objeto do erro.

## Eventos do negócio: migração 154 ([H])

Arquivar e desarquivar passam a ficar em `lead_eventos` (aba Histórico do negócio).

1. Depois da 153 e antes da 156 (a 147 saiu da ordem pós-restore; a 154 recria `mesclar_leads`, que passa a levar os
   eventos do lead removido, e a 156 recria de novo sem empresas e tickets). Aplicar `154_eventos_do_negocio.sql`
   como `supabase_admin`, com `--single-transaction`; pode ser antes ou
   depois do deploy (o app de hoje ignora a tabela). Registrar a versão `154` e rodar `notify pgrst, 'reload schema'`.
2. Conferir: `select has_function_privilege('authenticated', 'public.fn_lead_evento_arquivo()', 'EXECUTE')` → `f`.
3. Depois de um restore, reaplicar a 154 antes da 156 e da 118 (ordem pós-restore).

Reversão: ver o cabeçalho da `154_eventos_do_negocio.sql`.

## Novas ações nas automações: migração 155 ([H])

`wa_timed_automations.motivo_perda_id` dá à regra por tempo a ação "Marcar perdido" (ex.: 7 dias sem resposta →
perdido como "Sem retorno"): a coluna guarda o motivo escolhido, e os motivos são por funil — o app troca pelo
mesmo nome do funil do negócio (`src/lib/automacoes/perder-lead.ts`). `quote_automations.template_id` deixa a regra
de orçamento enviar um modelo da Meta para a conversa do contato (só nos eventos que passam pelo app: criado,
enviado, aceito, recusado; o expirado roda no banco, pela 138, e ignora a coluna).

1. Aplicar `155_acoes_automacao.sql` como `supabase_admin`, com `--single-transaction`; registrar a versão `155`
   e rodar `notify pgrst, 'reload schema'`. Pode ir antes do deploy (o app de antes ignora as colunas).
2. Não entra na ordem pós-restore: não recria função nem muda privilégio, e o dump do restore já traz as colunas.

Reversão: ver o cabeçalho da `155_acoes_automacao.sql`.

## Remoção de empresas e tickets: migração 156 ([H])

O módulo Empresas e Tickets saiu do produto (decisão de 02/12/2026). A 156 apaga do banco o que a 147 criou: as
tabelas `empresas`, `empresa_vinculos` e `tickets`; as colunas `wa_conversations.empresa_id` e
`notifications.ticket_id`; as funções `fn_empresa_vinculo_unidade`, `fn_conversa_empresa`, `fn_ticket_consistente`,
`fn_ticket_notifica`, `fn_funil_objeto_fixo` e `fn_lead_funil_negocio`; e o funil de ticket que sobrou (com as etapas e
os motivos de perda dele, em cascata). `funnels.objeto` passa a aceitar só `negocio` (a coluna fica: 17 lugares do
app filtram funis por ela, e a função do banco `abrir_negocio_da_mensagem` valida a etapa contra ela).
`unidade_modulos` fica com os quatro módulos que restam (orçamentos, catálogo, campanhas e QR Code).
`mesclar_leads` é recriada sem empresas e tickets — sem isto, toda mesclagem de lead passaria a recusar.

1. Depois da 154 e da 155 (a 154 recria `mesclar_leads`; a 156 recria de novo, sem empresas e tickets). Aplicar
   `156_remove_empresas_tickets.sql` como `supabase_admin`, com `--single-transaction`; registrar a versão `156` e
   rodar `notify pgrst, 'reload schema'`.
2. **MIGRAÇÃO DESTRUTIVA**: precisa de backup do dia confirmado e de aprovação específica do Infra. Antes de
   aplicar, conferir o que será apagado: `SELECT count(*) FROM public.empresas;` e `SELECT count(*) FROM
   public.tickets;` (em produção, 1 e 1 — dados de teste da CS, na unidade Teste).
3. Ordem: **deploy do app primeiro, migração depois**. O app novo não lê nenhuma dessas tabelas; o app antigo quebraria
   (ele seleciona `notifications.ticket_id` e `wa_conversations.empresa_id`, que a 156 apaga).
4. Conferir depois: `SELECT to_regclass('public.tickets');` → `null`; `select
   has_function_privilege('authenticated', 'public.mesclar_leads(uuid,uuid,uuid)', 'EXECUTE')` → `f`.
5. Depois de um restore, reaplicar a 156 depois da 154 (ordem pós-restore). A 147 sai da ordem: reapplicá-la
   recriaria as tabelas que a 156 apaga.

Reversão: ver o cabeçalho da `156_remove_empresas_tickets.sql`.

## Agendamento e comparecimento: migração 157 ([H])

A Fatia 3 do diagnóstico. A 157 dá ao negócio duas colunas — `leads.agendado_para` (o instante do agendamento) e
`leads.compareceu` (compareceu: sim/não) — e cria `funnels.config`, a configuração de agendamento do funil: o rótulo
que o gestor quiser ver ("Agendado para", "Próxima dose"), a etapa que recebe o negócio agendado, se o comparecimento
é obrigatório e quantos dias antes sai o lembrete. A migração também aceita o tipo novo `data_hora` em
`campos_lead` (a `data` de hoje é só `YYYY-MM-DD`) e recria `campo_valor_valido` e a view `leads_kanban`.

Regras que o banco garante: reagendar zera o comparecimento; a etapa de agendamento tem de ser uma etapa do próprio
funil; só gestor muda a configuração do funil (a policy de `funnels` deixa qualquer membro da unidade atualizar a
tabela, então a trava é no trigger).

1. Depois da 156. Aplicar `157_agendamento.sql` como `supabase_admin`, com `--single-transaction`; registrar a
   versão `157` e rodar `notify pgrst, 'reload schema'`.
2. Ordem: **deploy do app depois**. O app novo lê `agendado_para`/`compareceu` e grava `funnels.config`; o app de
   antes ignora as colunas, mas a view `leads_kanban` recriada já traz as duas — o app de antes faz `select *` na
   view e segue funcionando.
3. Não é destrutiva: só acrescenta coluna, cria índice e recria função e view. Bastam o backup do dia e a aprovação
   padrão do Infra.
4. Conferir depois: `select column_name from information_schema.columns where table_name = 'leads' and
   column_name in ('agendado_para','compareceu');` → as duas; `select
   has_function_privilege('anon', 'public.campo_valor_valido(text,jsonb,jsonb)', 'EXECUTE')` → `f`.
5. Depois de um restore, reaplicar a 157 depois da 156 e antes da 118 (ordem pós-restore): ela recria
   `campo_valor_valido` e `leads_kanban`, que estão na lista da 129 e da 151.

Reversão: ver o cabeçalho da `157_agendamento.sql`.

## Campanhas V2.0: variáveis do app (passo manual, [H])
- `META_TOKEN_CHAVE`: chave de 32 bytes em hexadecimal (64 caracteres) que cifra o token da Meta de cada campanha
  (`src/lib/meta/token.ts`). Gerar uma por ambiente com `openssl rand -hex 32` e guardar no Coolify. Sem ela, a tela
  de campanhas não grava token (503). **Trocar a chave invalida os tokens já gravados**: o gestor precisa salvar de novo.
- `IA_TOKEN_CHAVE`: mesma forma, cifra a chave de IA de cada unidade (`unidade_configs.ia_api_key`, `src/lib/agentes/chave.ts`).
  Sem ela a tela de agentes não grava a chave. Trocar a chave invalida as chaves gravadas: o gestor salva de novo.
- `WEBHOOK_SAIDA_CHAVE`: mesma forma, cifra o segredo de assinatura dos webhooks de saída (`webhooks_saida.segredo`, `src/lib/webhooks/fila.ts`). Sem ela, a tela não cadastra webhook.
- `SUPABASE_JWT_SECRET`: o `JWT_SECRET` do serviço `supabase-vitta-core` (o mesmo que assina as sessões). A API de integração (`/api/mcp/*`, `docs/api/index.md`) assina com ele um JWT de 5 minutos do usuário do token, para o banco aplicar a RLS dele. Sem ela, a API responde 503. Como abre a leitura do banco com a identidade de qualquer usuário, guarde-a só no app (nunca em variável `NEXT_PUBLIC_`).
- `WEBHOOK_ENTRADA_SECRET`: segredo de `/api/webhooks/entrada` (entrada de leads de campanha), longo e aleatório.
- A flag `META_CONVERSOES_ATIVA` (`unit_features`, por unidade) começa desligada e só liga depois do parecer LGPD:
  com ela desligada nenhum evento vai para a fila da Meta.

## Motor de automação V2.0: migração 159 e job `automacoes-v2` (passo manual, [H])
O motor novo (fluxos: gatilho → condições → ações) convive com o motor atual. Cada unidade liga o novo com a flag
`AUTOMACAO_V2_ATIVA` em `unit_features`; com a flag desligada, o motor atual continua dono dos eventos. A 159 cria
`automacao_fluxos` (o fluxo por unidade), `automacao_execucoes` (o rastro de cada execução), `automacao_locks` (a
trava por lead + fluxo, dada e tirada pelo servidor) e `unit_features` (as flags). Ela também recria `mesclar_leads`
com as duas tabelas novas na lista de chaves estrangeiras de lead — sem isso, toda mesclagem de lead passa a ser
recusada. Ordem:

1. Depois da 157. Aplicar `159_automacao_fluxos.sql` como `supabase_admin`, com `--single-transaction`; registrar a
   versão `159` em `supabase_migrations.schema_migrations` e rodar `notify pgrst, 'reload schema'`. A guarda da 159
   aborta se rodar fora de `--single-transaction`, fora do `supabase_admin` ou sem a 113 (a função `is_gestor`).
2. Não é destrutiva: só cria tabelas, índices, policies e recria `mesclar_leads` (mesma função da 156, com a lista de
   chaves maior). Bastam o backup do dia e a aprovação padrão do Infra. A recriação da função exige `supabase_admin`
   (é o dono dela).
3. Deploy do app **antes** do passo 4 (a rota `/api/cron/automacoes-v2` precisa existir, senão o job recebe 404).
4. Criar o job copiando URL e cabeçalho do job de agendadas, sem digitar o segredo:
   ```sql
   SELECT cron.schedule('automacoes-v2', '* * * * *',
          replace(command, '/api/whatsapp/process-scheduled', '/api/cron/automacoes-v2'))
     FROM cron.job WHERE jobname = 'process-wa-scheduled-messages';
   ```
   Equivalente com os valores explícitos (`<app_url>` e `<cron_secret>` como no `05-pos-migracao.sql`):
   ```sql
   SELECT cron.schedule('automacoes-v2', '* * * * *',
     $c$SELECT net.http_post(url := '<app_url>/api/cron/automacoes-v2',
        headers := jsonb_build_object('Authorization', 'Bearer <cron_secret>', 'Content-Type', 'application/json'),
        body := '{}'::jsonb)$c$);
   ```
5. Conferir: `SELECT jobname, schedule, active FROM cron.job;` e, depois de 2 min,
   `SELECT status, return_message, start_time FROM cron.job_run_details WHERE jobid = (SELECT jobid FROM cron.job WHERE jobname = 'automacoes-v2') ORDER BY start_time DESC LIMIT 3;`
   e `SELECT status_code, created FROM net._http_response ORDER BY created DESC LIMIT 5;` (200; 401 = segredo errado;
   307 = o proxy redirecionou para /login, ou seja, a rota não está na lista pública de `src/proxy.ts` — o job recebe o
   redirecionamento e o motor nunca roda).
6. A flag ainda está desligada: o job roda, limpa as travas vencidas e não acha fluxo nenhum. Para ligar o motor novo
   numa unidade, rodar o script de migração das regras e depois ligar a flag:
   ```sql
   INSERT INTO public.unit_features (unit_id, flag, ativo)
     VALUES ('<unit_id>', 'AUTOMACAO_V2_ATIVA', true)
     ON CONFLICT (unit_id, flag) DO UPDATE SET ativo = true;
   ```
   Só o `service_role` grava a flag (o `authenticated` só lê) — o insert acima é feito pelo servidor.
7. Depois de um restore, reaplicar a 159 **depois da 157 e antes da 118** (ordem pós-restore): ela recria
   `mesclar_leads`, que precisa conhecer as tabelas novas, e a 118 fecha os EXECUTE depois.

Reversão: ver o cabeçalho da `159_automacao_fluxos.sql`.
