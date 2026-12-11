# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

@AGENTS.md

## Commands

```bash
npm run dev      # dev server at http://localhost:3000
npm run dev:teste # app on :3001 against the disposable test Supabase on the VPS (docs/ambiente-de-teste.md)
npm run build    # production build (runs tsc + Next.js compilation)
npm run lint     # eslint; old errors are frozen in eslint-suppressions.json, new ones fail
npm run typecheck # tsc --noEmit --skipLibCheck
npm run test:db  # builds the database from scratch in Docker and runs tests/db (Linux + Docker; see tests/db/README.md)
npm test         # node --test tests/*.test.mjs (no deps; Node strips the TS types of src/lib files it imports)
```

CI (`.github/workflows/ci.yml`) runs typecheck, lint, `npm test` and the database tests on every PR. Phone normalization has one rule in two places (`src/lib/telefone.ts` and SQL `normalizar_telefone`, migration 121), both checked against `tests/db/telefone_casos.json`: change the cases and both implementations together. Run the typecheck after every change that touches `src/types/database.ts` or any shared type, and add a case to `tests/db/` for any migration that changes RLS, privileges or guards.

## Architecture

### Stack
- **Next.js 16** (App Router) — server components fetch data and pass as props to a single `*Client.tsx` file per page. No mixing of server/client code in the same file.
- **Self-hosted Supabase on the VPS** (Coolify, service `supabase-vitta-core`, API at `https://api-vittadesk.app.vacivitta.com.br`) — PostgreSQL 15 + Auth + Realtime + Storage. Lean stack: no analytics, edge functions or supavisor. It is not supabase.com.
- **Production:** `https://vittadesk.com.br`, on the VPS since 2026-10-26. GitHub Actions builds the `ghcr.io/vacivitta/vitta-core` image on every push to `main` and Coolify deploys it. Details and history in `docs/migracao-vps/runbook.md`.
- **Tailwind CSS v4** — utility classes plus inline `style={}` for dynamic values
- **Meta Graph API v20.0** — WhatsApp Business messaging

### Multi-tenant model
Every resource in the database has a `unit_id` column (a clinic/franchise unit). Row-Level Security (RLS) on Supabase restricts reads to the user's own unit. API routes that need cross-unit access (webhooks, cron jobs, admin operations) use the **service-role client** from `src/lib/supabase/admin.ts`, which bypasses RLS. Never use the service-role client in browser code or in response to unauthenticated requests.

### Lead status (migration 126)
`leads.status` is the deal: `aberto | ganho | perdido`. Write it only through `marcarGanho`/`marcarPerdido`/`reabrir` (`src/lib/leads.ts`). A lost lead goes to its funnel's loss stage and stays on the board (131). `is_converted` means "is a client" and never goes back. The trigger `fn_lead_status` derives the status from `funnel_stages.resultado` when a lead changes stage and fills `ganho_em`/`perdido_em`. Lost reasons live in `motivos_perda` (per funnel). Funnels, stages and lost reasons are editable only by gestor/admin (RLS). An inbound WhatsApp message picks the contact's deal with `acaoDaMensagem` (`src/lib/negocios.ts`): the open one; an archived open one is unarchived (`reaberturaPorMensagem`, `src/lib/status-lead.ts`); a deal won in the last `DIAS_ATENDIMENTO_APOS_GANHO` days keeps the message and stays won (scheduling the doses is not a new sale; automations never move a won deal); otherwise a new deal is opened (150). Won deals leave the funnel board `DIAS_GANHO_NO_QUADRO` days after the win (`ganhoForaDoQuadro`).

**Archiving (migration 132)** is separate from the status: it takes a lead off the board (spam, wrong contact, supplier, employee, duplicate…) with a reason from `MOTIVOS_ARQUIVAMENTO`, whatever its status. Archive/unarchive only through `arquivar`/`desarquivar` (`src/lib/leads.ts`), which write `arquivado_em` + `arquivado_motivo`; `leads.arquivado` is a generated column (`arquivado_em IS NOT NULL`) and rejects writes; the trigger `fn_lead_arquivado` sets the date and author. `leads_kanban` hides archived leads; `leads_arquivados` lists them (funnel's Arquivados panel). Lists of leads to act on (automations, campaigns, round-robin, lead pickers, Clientes, dashboard, export by default) filter `arquivado = false`.

### Valor do negócio (V2.0-E1)
One rule for the value of a deal, in `src/lib/valor-negocio.ts` (`valorDoNegocio`): the negotiated value (`lead_negotiation.valor_negociado`, confirmed when the deal is won), else the proposal value, else the sum of the active quotes (enviado, visualizado, em_negociacao, aceito — the same as `leads_kanban.valor_orcamentos`). The funnel card and column, the sort, the automation engine, the dashboard ("Valor ganho", ticket, goals chart), the campaigns dashboard and the CSV export all use it; never sum accepted quotes as revenue. Opening a page never writes: expired quotes are marked by the `check-expiring` cron.

### Agendamento (migration 157)
The date and time of a return live on the business: `leads.agendado_para` (an instant) and `leads.compareceu` (`null` = not answered, `true` = the patient showed up, `false` = they didn't). Write them only through `agendarLead`/`marcarCompareceu` (`src/lib/leads.ts`); rescheduling clears `compareceu` (trigger `fn_lead_agendamento`). What each funnel shows and how it behaves lives in `funnels.config` (`FunnelConfig`, `src/types/database.ts`): the label ("Agendado para", "Próxima dose"), the stage a scheduled deal sits in, the stage it returns to when the patient doesn't show up, whether attendance is required, and how many days before the reminder goes out. The rules are pure functions in `src/lib/agendamento.ts` (`etapaDoAgendamento`, `etapaDoRetorno`, `faixaDoDia`, `instanteNoDia`). The reminder is the timed condition `agendado_amanha` in `/api/whatsapp/process-timed-automations` — the day comes from the unit's timezone (`units.fuso`, migration 141), never from the server's. Custom fields also have a `data_hora` type (an ISO instant; the wall time is Brasília's, converted by `inputBRParaISO`).

### Motor de automação V2.0 (migration 159)
The new engine runs **flows** (trigger → conditions → actions) per unit, alongside the current engine. Tables: `automacao_fluxos` (the flow; `gatilho` is a generated column read from `definicao->>'trigger'`, so there is no second source of truth), `automacao_execucoes` (the trail of every run), `automacao_locks` (the lock per lead + flow, TTL 30s) and `unit_features` (the flags per unit). Code in `src/lib/automacoes-v2/` (`engine.ts` runs it, `condicoes.ts` evaluates the chain, `acoes.ts` does the actions, `lock.ts` locks, `contexto.ts` gathers the lead, `despacho.ts` fans an event out to the flows). The lock is taken and released by the server in two atomic steps (insert ignoring the conflict, then update only an expired lock) — no database function, so migration 159 stays out of the post-restore order on function-privilege grounds. A unit opts in with the `AUTOMACAO_V2_ATIVA` flag (`src/lib/feature-flags.ts`); with the flag off the current engine keeps the events, and with it on the current engine stops for that unit (`motorAntigoAtivo`: `wa_automations`, `wa_timed_automations` and `quote_automations` in `/api/orcamento/respond`) — one engine per unit. The engine only runs on the server: the browser reports an event with `avisarEvento` (`src/lib/automacoes-v2/evento-do-navegador.ts`) to `POST /api/automacoes-v2/eventos`, which reads the lead with the user's session, checks the lead is in the state the event claims and dispatches with the admin client. Every event carries a depth and an origin (`usuario`, `sistema`, `fluxo`, `agente`, `agente_aprovado`): a cascade stops past `PROFUNDIDADE_MAXIMA`, monitors only look at depth-0 events from a person or the system, and in a cascade an agent caused, `enviar_modelo` and `executar_fluxo` never run. The cron runs a date or `lead_verificado` flow once per lead per occurrence (per day, or since the last stage change, message or task change). The `webhook` action only calls public https hosts (`webhook-seguro.ts`). A wait (`aguardar`) leaves the trail open with the time to come back **and the index of the next action**: the cron resumes the same trail row from there, so it repeats neither the earlier actions nor the wait itself. The day of the date triggers comes from the unit's timezone (`units.fuso`), never from the server's.

### Campanhas e Meta Conversions API (migration 161)
A lead's campaign comes from the UTM (`processarUTM`, `atribuirCampanha`) into `lead_campanhas` and `leads.campanha_id`. Events for the Meta Conversions API are built in `src/lib/meta/payload.ts` (SHA-256 of e-mail, phone and lead id; `fbc` from the `fbclid`; `action_source: system_generated`; no event for a refused quote) and queued in `meta_eventos_fila` only when the unit has the `META_CONVERSOES_ATIVA` flag on — it starts off and is turned on only after the LGPD opinion. A 4xx from Meta (other than 429) is permanent and not retried. The Meta token (`campanhas.access_token_meta`) is stored encrypted with AES-256-GCM (`src/lib/meta/token.ts`, key in `META_TOKEN_CHAVE`); the browser never reads or writes it (167). The campaigns dashboard (`/api/dashboard/campanhas`) shows revenue only to gestor/admin.

### Agentes de IA (migration 160)
Run only where the unit has the `IA_ATIVA` flag on (default off; turn on only after the LGPD opinion). The monitor (`src/lib/agentes/monitor/executar.ts`, cron `/api/cron/agentes-monitor`) reads the last messages of a conversation, sends them to the LLM with no patient or attendant name and no contact data, and skips (records as `pulado`) any conversation with health data. The pure rules are in `src/lib/agentes/monitor/regras.ts`: the LLM output is validated, an action outside the agent's configured ones is dropped, the level comes from the configuration, and `enviar_modelo`/`executar_fluxo` never run without approval. Every action of an agent runs through `executarAcaoDoAgente` (`src/lib/agentes/executar-acao.ts`) with origin `agente` or `agente_aprovado`. A suggestion is approved once (conditional update: pending and not expired); the cron expires the late ones. Executed actions keep the state before, so they can be undone once. Provider, model, daily cost limit (in the unit's timezone), interval and time window come from `ia_agentes.funcionamento`. The unit's AI key is stored encrypted (`IA_TOKEN_CHAVE`, `src/lib/cifra.ts`) and only the server reads it.

### API de integração (V2.0-F, migration 170)
`/api/mcp/*` is the API for other systems, documented in `docs/api/index.md`. It authenticates with a **user's** token (`api_tokens`: the database keeps only the SHA-256; the token belongs to a user and a unit). `autenticarApi` (`src/lib/api/autenticar.ts`) checks the token, that the user still belongs to the unit, and a limit of 120 calls per minute. It then builds a Supabase client with a 5-minute JWT of that user, signed with `SUPABASE_JWT_SECRET`, so RLS applies as on screen; every query also filters by the token's unit.

Only gestor/admin create tokens. Tokens and outbound webhooks are managed in Configurações › Integrações, through `/api/integracoes/*`, which uses the admin client after checking the role.

**Outbound webhooks.** `despacharEvento` enqueues a `webhook_entregas` row for every active webhook of the unit that subscribes to the event, with either engine. The body carries ids and status, never patient data (`corpoDoEvento`).

The cron `v2-webhooks-saida` (`processarEntregas`, `src/lib/webhooks/fila.ts`):
- claims deliveries with a conditional update;
- checks the URL against the internal network on every send;
- signs with HMAC (the secret is encrypted with `WEBHOOK_SAIDA_CHAVE`);
- retries after 1, 5 and 30 minutes, then gives up and notifies the unit;
- turns a webhook off after 20 failed deliveries in a row.

### Supabase clients
| File | Usage |
|------|-------|
| `src/lib/supabase/server.ts` | Server components and API route handlers — uses `@supabase/ssr` with cookies |
| `src/lib/supabase/client.ts` | `'use client'` components — browser singleton |
| `src/lib/supabase/admin.ts` | Service-role client — bypasses RLS, server-only |

In API routes the pattern is: use `createServerClient()` to authenticate the calling user, then `adminClient()` (or the inline equivalent) to perform the actual DB operations with elevated privileges.

### Page pattern
Each page follows a consistent two-file pattern:
- `src/app/<route>/page.tsx` — **server component** only: auth check, DB fetches via `createClient()`, passes typed props to the client component. No UI here.
- `src/app/<route>/<Name>Client.tsx` — **`'use client'` component**: all state, Realtime subscriptions, event handlers, and JSX. Self-contained and large (hundreds to 1000+ lines is normal).

### Auth & roles
Roles are stored in `profiles.perfil`: `admin | gestor_vacivitta | gestor_unidade | atendente`. The `ProfileContext` (`src/context/ProfileContext.tsx`) makes `{ profile, perfil, isGestor, isAdmin }` available anywhere under `AppShell`. Server-side role checks are done by querying `profiles` after `supabase.auth.getUser()`.

Auth flow: email/password via `supabase.auth.signInWithPassword`. Password reset goes through `/auth/callback` (PKCE + token_hash) → `/auth/reset-password`. The callback detects `type=recovery` and redirects to `/auth/reset-password` instead of `/funil`.

### WhatsApp integration
Credentials live in the `wa_config` table (one row per unit). `src/lib/whatsapp/credentials.ts` → `getWaCredentials(unitId)` reads from DB first, falls back to env vars (`WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ACCESS_TOKEN`, etc.). All outbound calls use Meta Graph API v20.0.

Key API routes under `src/app/api/whatsapp/`:
- `webhook/route.ts` — receives Meta events (messages + status updates), calls `runAutoAssign`
- `send/route.ts` — sends text or template messages
- `schedule/route.ts` — creates/lists/cancels scheduled messages (`wa_scheduled_messages` table)
- `process-scheduled/route.ts` — cron target; called every minute via pg_cron + pg_net; needs `Authorization: Bearer <CRON_SECRET>` header. All cron routes check it with `cronAutorizado()` (`src/lib/auth/cron.ts`), which rejects every call when `CRON_SECRET` is unset
- `process-campaigns/route.ts` — cron target (`process-wa-campaigns`, every minute, `CRON_SECRET`): starts due scheduled campaigns, resumes those paused by the daily limit at São Paulo midnight and sends one batch per `enviando` campaign via `src/lib/whatsapp/campanha.ts`. Recipients are claimed with `reservar_destinatarios_campanha` (migration 123), so the cron and the Disparar button never double-send; the daily limit is per unit (number), summing all its campaigns
- `campaign-create/route.ts` — creates a campaign and its recipients in one transaction via `criar_campanha` (migration 135, SECURITY INVOKER, called with the user's session so RLS applies); never insert into `wa_campaigns`/`wa_campaign_recipients` in separate steps
- `meta-templates/route.ts` — CRUD for WhatsApp Business templates against Meta API

### WhatsApp template variables
Templates with `{{N}}` variables require:
1. `example.body_text` in the Meta API payload (required by Meta, array-of-arrays)
2. `variable_order JSONB` stored in `wa_message_templates` — maps position index → semantic name (`nome_cliente`, `nome_atendente`, `data`, `horario`)
3. At send time, `variable_order` is read to build the `components` parameter with resolved values

### Database migrations
Migrations live in `supabase/migrations/` as plain SQL files numbered sequentially (e.g., `057_*.sql`). Never edit a migration that has already been applied; create a new one.

- **There is no local database and no supabase.com SQL Editor.** Never run anything against production to test: write the migration, check syntax and logic by reading, and open a PR. The self-hosted Supabase Studio exists on the VPS (a Coolify service container that is normally stopped to save memory); it is not for applying migrations — ask Infra if you need it.
- **Applying in production requires explicit human approval** (with the file reviewed beforehand) and is done by Infra or the human, over SSH on the VPS, running `psql` inside the Postgres container of the `supabase-vitta-core` service in a single transaction (`--single-transaction`, `ON_ERROR_STOP=1`; no `BEGIN`/`COMMIT` inside the file). Afterwards, record the version and run `notify pgrst, 'reload schema'`. Procedure in the `supabase-vps` skill.
- **Run as `supabase_admin`** any migration that grants/revokes privileges or replaces a `SECURITY DEFINER` function: it owns those functions and granted their privileges, so a `REVOKE` run as `postgres` silently does nothing (that is why 085's revokes never took effect).
- **Version registry:** `supabase_migrations.schema_migrations`, created by `docs/migracao-vps/registro-migracoes.sql`. Migrations 001–089 are covered by a single baseline row (`089`); from 090 on, each applied migration inserts its own row (`version` = number only, e.g. `090`). **Insert the row as `supabase_admin`**: in production (Postgres 15.8) `postgres` is not a superuser and cannot write to the registry, on purpose (it can only read it, through `pg_read_all_data`).
- **Never use the Supabase CLI against production** (`db push`, `migration repair`, `db reset`): it does not see 001–089 in the registry and would try to apply them.
- **`SECURITY DEFINER` functions:** revoke `EXECUTE` from `PUBLIC` and `anon` explicitly (and from `authenticated` unless the browser calls it), and prove it after applying with `has_function_privilege(...)`, not by reading the migration. Only `is_global_admin`, `is_admin`, `is_gestor`, `record_stage_history` and `get_agent_stats` are executable by `authenticated` today (migrations 090, 113 and 118); `tests/db/020_privilegios.test.sql` checks this list.
- **After any database restore, re-apply the post-restore order — mandatory.** The restore recreates functions with the default privileges (EXECUTE for `authenticated`; `anon` stays closed thanks to 091) and without the migrations' REVOKEs (restore test of 2026-10-29: `authenticated` came back on 118's 12 restricted functions). Re-apply, as `supabase_admin`, each with `--single-transaction`, **in exactly this order: 113, 115, 121, 123, 124, 126, 127, 128, 129, 130, 131, 132, 133, 134, 135, 137, 138, 141, 143, 144, 145, 146, 148, 149, 150, 151, 152, 153, 154, 156, 157, 159, 164, 167, 168, 169, 118**, then check `has_function_privilege`. `tests/db/run.sh` simulates the restore, applies this order and checks that the privileges and definitions of every function and view in `public` come back as before; it also fails if this text or the runbook stop carrying the same sequence (`ordem_pos_restore`). Why this order:
  - **118 last** (never 090: its guard predates `is_gestor()`): its guard aborts while any `SECURITY DEFINER` function outside its allowed list is executable by `authenticated`, and right after a restore the ones from 121–133 are (`mesclar_leads`, `registrar_erro_app`, the `lead_tags`/`lead_anexos` and tag-type trigger functions). 133's header says the same.
  - **113, 115, 123, 124** only close EXECUTE again (`fn_guard_lead_unit_change`, `fn_guard_unit_tipo`, `reservar_destinatarios_campanha`, `registrar_erro_app`).
  - **121 → 126 → 127 → 128 → 129** each recreate the whole `mesclar_leads` from the previous body (status, `lead_tags`, `lead_anexos`, `leads.campos`); 129 must be the last of them, or merging loses the status, refuses every merge or drops the removed lead's custom fields.
  - **126 → 131 → 132 → 134**: 126 recreates `leads_kanban`/`leads_arquivados` and `execute_quote_automation` with the lost-lead rules; 131 brings back the automation whose `archive` branch moves the lead to the loss stage (and the lost leads in that stage on the board); 132 recreates both views with the archive rule (re-applying 131 after 132 aborts on purpose: re-apply 132 again); 134 adds `campos` at the end of 132's `leads_kanban` and its guard refuses any other shape. Re-applying 126 after 132 is safe: `arquivado` stays generated, so 126's one-time data step is skipped.
  - **130** after 129 (depends on it), **133** after 132 and before 118, **135** after 132 (closes its trigger functions and `anon` on `criar_campanha`), **137** anywhere before 118 (closes `authenticated` on `reservar_mensagens_agendadas` and `reservar_disparo_por_tempo`), **138** anywhere before 118 (closes `fn_quote_expirado_automacao`), **141** anywhere before 118 (closes its trigger functions `fn_valida_fuso` and `fn_horario_mesma_unidade`), **154** before 118 (recreates `mesclar_leads` moving `lead_eventos`; closes the trigger function `fn_lead_evento_arquivo`), **156** after 154 and before 118 (recreates `mesclar_leads` without empresas and tickets; closes `fn_ticket_notifica` and its trigger functions), **159** after 157 and before 118 (recreates `mesclar_leads` with the V2.0 engine tables in the list of lead FKs it handles). **164** before 118 (closes the V2.0 helper functions again; 160 and 161 cannot be re-run for that). **167** after 159 and before 118 (recreates `mesclar_leads` with `ia_sugestoes` and `lead_campanhas` in the list). **168** after 138 and 167, before 118 (recreates `fn_quote_expirado_automacao` with the V2 flag exit; re-applying 138 after it brings back the version without the exit, so re-apply 168 again). **169** anywhere before 118 (closes `authenticated` on `atribuir_campanha_lead`). **147** is out of this order: 156 drops the tables and functions it created, so re-applying 147 would bring them back.
  A new migration that REVOKEs EXECUTE on a function, or recreates a function or view of this list, joins this order (CLAUDE.md, runbook and `ordem_pos_restore` in `tests/db/run.sh`).
- Before applying, confirm with Infra that today's backup exists and that restoring it has been tested (see the runbook); do not assume it. Destructive migrations (DROP, DELETE, ALTER that loses data) also need a fresh backup and specific approval.
- **Production queries are read-only**: SSH + `psql` with `set default_transaction_read_only = on`. Prefer counts and aggregates; never pull personal data (LGPD).
- After changing the schema, update `src/types/database.ts` and run the typecheck.
- RLS is on for every `public` table, scoped by `unit_id`; never disable it to test.

### Public routes
Routes without a logged-in user (e.g. the public quote link) use the service-role client on the server with their own checks (e.g. by `token_publico`). `src/proxy.ts` lets these paths through **without a session**: `/orcamento/ver` (the patient's quote page, by `token_publico`), `/orcamento-online/` (that page's static template, script and images — no data), `/api/whatsapp*` (all of it), `/api/orcamento/check-expiring`, `/api/orcamento/visualizado` (the page's script reports the patient opened it, by `token_publico`; the GET of the page marks nothing, because WhatsApp's link preview also fetches it), `/api/cron`, `/api/automacoes-v2/executar`, `/api/automacoes-v2/webhook` and `/api/webhooks/entrada`. The patient changes no quote status (decided on 2026-12-11): `/api/orcamento/respond` requires a logged-in user and the quote's `id` (`quote_id`), takes only the team's statuses and lets them undo accepted or refused (rules in `src/lib/orcamento/status.ts`); `/api/orcamento/validade` extends the validity with the same link. Any new route under those paths must authenticate by itself (user session, `CRON_SECRET`, webhook signature or public token). Do not rely on the `anon` key reading tables or calling RPCs: helper functions such as `is_global_admin()` are no longer executable by `anon`, so those calls now fail instead of returning empty results.

### Types
`src/types/database.ts` is the single source of truth for all entity shapes. It exports both interfaces and utility types (`displayName`, `QUOTE_STATUS_LABELS`, etc.). Supabase query results are cast to these types at the server component layer before being passed to clients.

### AppShell & layout
`src/components/layout/AppShell.tsx` wraps every authenticated page with `ProfileProvider`, `AppSidebar`, and `TaskReminder`. Public paths (`/login`, `/orcamento/ver/`, `/termos`, `/privacidade`) skip this wrapper entirely.

### Key large client components
- `src/app/atendimento/AtendimentoClient.tsx` — the WhatsApp inbox: conversation list, chat panel, lead context sidebar, quick replies, templates, scheduling, notes. Uses Supabase Realtime for live updates.
- `src/components/leads/LeadModal.tsx` — full lead detail sheet (notes, tasks, contacts, quotes, stage history).
- `src/app/orcamento/OrcamentosClient.tsx` — quote builder with product selector, PDF generation, and public share link.
- `src/app/agenda/AgendaClient.tsx` — unified calendar for `lead_tasks` and `wa_scheduled_messages` using a discriminated union `AgendaItem = { kind: 'task' } | { kind: 'message' }`.
- `src/app/agendamentos/AgendamentosClient.tsx` — the day's returns (today and tomorrow): "Responder agora", "Retornar hoje", "Confirmar amanhã" and "Compareceu?".
- `src/app/tarefas/TarefasClient.tsx` — standalone task list (all users see all tasks by default).

### Scheduled messages processing
`wa_scheduled_messages` stores pending messages with `scheduled_for`. The cron job (`pg_cron` calling `net.http_post`) fires `/api/whatsapp/process-scheduled` every minute. The route fetches due messages, resolves WhatsApp credentials per unit (cached in a `Map`), sends to Meta, and writes results back to `wa_messages`. Templates are sent with their stored `components` payload; text messages use the `content` field.
