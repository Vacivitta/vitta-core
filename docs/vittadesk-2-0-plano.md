# VittaDesk 2.0 — Plano de Execução

> **Status:** aprovado em 04/12/2026. Execução começa após P1 (Fatias 1–5) e virada de chave em Itu e Salto.

## Visão geral

```
P1 (Fatias 1-5) ──▶ Virada ──▶ V2.0-A ──▶ V2.0-B ──▶ V2.0-C ──▶ V2.0-D ──▶ V2.0-E ──▶ V2.0-F
                   (Itu+Salto)         (motor)    (monitor)  (campanha) (orc.inter) (dashboard+IA) (integração)
```

| Fase | Entregue | Para quem | Tempo (1 dev) |
|------|----------|-----------|---------------|
| **V2.0-A** | Motor de automação n8n-like | Gestor/Admin | 3 semanas |
| **V2.0-B** | Agente Monitor + base de conhecimento | Gestor/Admin | 4 semanas |
| **V2.0-D** | Página de orçamento interativa | Paciente (público) | 2 semanas |
| **V2.0-C** | Rastreamento Meta + dashboard de campanhas | Gestor | 3 semanas |
| **V2.0-E** | Agente Assistente + Dashboard 2.0 completo | Todos | 4 semanas |
| **V2.0-F** | API webhooks + MCP para integração externa | Desenvolvedores | 3 semanas |

**Total: ~21 semanas (~5 meses) com 1 dev. Com 2 devs: ~13 semanas (~3 meses).**

---

# V2.0-A: Motor de Automação n8n-like

## Objetivo

Substituir o motor atual (`src/lib/automacoes/`) por um sistema de fluxos com gatilhos, condições, ações e ramificações. Roda paralelo ao motor antigo até todos os fluxos serem migrados.

## Decisões arquiteturais

| Decisão | Escolha |
|---------|---------|
| Execução | Híbrido: webhook (eventos instantâneos) + cron (gatilhos de data/tempo) |
| Motor antigo | Paralelo primeiro, feature flag por unidade. Remover após migração completa. |
| Loop prevention | 10 execuções por hora do mesmo fluxo para o mesmo lead; a 11ª é cortada. Só contam execuções que fizeram trabalho — uma execução pulada por condição não é iteração de loop. |
| Concorrência | Lock por `lead_id` + `fluxo_id` com TTL de 30s, dada e tirada pelo servidor em duas etapas atômicas (sem função no banco) |
| Profundidade | No máximo 3 níveis: um fluxo que chama outro que chama outro |
| Espera | A linha de rastro guarda onde o fluxo parou; a retomada continua a mesma linha, sem repetir as ações anteriores |
| Editor MVP | Formulário de blocos empilhados (gatilho → condições → ações). Editor visual arrastar é P2. |

## Tasks

### A1 — Schema do banco

**Arquivo:** `supabase/migrations/159_automacao_fluxos.sql` (aplicada como `supabase_admin`, com `--single-transaction`; entra na ordem pós-restore depois da 157 e antes da 118).

O DDL original deste plano (`unidade_id`, `users(id)`, `unidade_configs`) foi escrito contra um schema que não é o do VittaCore: aqui toda tabela tem `unit_id` e o perfil do usuário é `profiles`. A migração real:

```sql
-- Fluxos: o fluxo (gatilho → condições → ações) por unidade
CREATE TABLE public.automacao_fluxos (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  unit_id       uuid        NOT NULL REFERENCES public.units (id) ON DELETE CASCADE,
  nome          text        NOT NULL CHECK (length(btrim(nome)) > 0),
  ativo         boolean     NOT NULL DEFAULT true,
  definicao     jsonb       NOT NULL,
  gatilho       text        GENERATED ALWAYS AS (definicao ->> 'trigger') STORED,
  versao        integer     NOT NULL DEFAULT 1 CHECK (versao > 0),
  criado_por    uuid        REFERENCES public.profiles (id) ON DELETE SET NULL,
  criado_em     timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  origem        text,   -- a regra do motor atual de onde o fluxo veio
  origem_id     uuid
);

-- Rastro de cada execução
CREATE TABLE public.automacao_execucoes (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  fluxo_id        uuid        REFERENCES public.automacao_fluxos (id) ON DELETE SET NULL,
  unit_id         uuid        NOT NULL REFERENCES public.units (id) ON DELETE CASCADE,
  lead_id         uuid        REFERENCES public.leads (id) ON DELETE SET NULL,
  conversation_id uuid        REFERENCES public.wa_conversations (id) ON DELETE SET NULL,
  gatilho         text        NOT NULL,
  resultado       text        NOT NULL CHECK (resultado IN
                     ('executando','sucesso','pulado','falhou','loop_detectado','aguardando')),
  erro            text,
  contexto        jsonb,
  tipo_agente     text        CHECK (tipo_agente IN ('fluxo','monitor','assistente')),
  tokens_input    integer,
  tokens_output   integer,
  custo_estimado  numeric(12,6),
  profundidade    integer     NOT NULL DEFAULT 0,
  iniciado_em     timestamptz NOT NULL DEFAULT now(),
  finalizado_em   timestamptz
);

-- Trava de concorrência por lead + fluxo
CREATE TABLE public.automacao_locks (
  lead_id   uuid        NOT NULL REFERENCES public.leads (id) ON DELETE CASCADE,
  fluxo_id  uuid        NOT NULL REFERENCES public.automacao_fluxos (id) ON DELETE CASCADE,
  expira_em timestamptz NOT NULL,
  criado_em timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (lead_id, fluxo_id)
);

-- Feature flag por unidade
CREATE TABLE public.unit_features (
  unit_id uuid    NOT NULL REFERENCES public.units (id) ON DELETE CASCADE,
  flag    text    NOT NULL CHECK (flag ~ '^[A-Z0-9_]+$'),
  ativo   boolean NOT NULL DEFAULT false,
  PRIMARY KEY (unit_id, flag)
);
```

Decisões que mudaram em relação ao plano original:

- **`gatilho` é coluna gerada** a partir de `definicao ->> 'trigger'`: o cron filtra por ela sem varrer o jsonb e não há duas verdades sobre o gatilho do fluxo.
- **A definição tem CHECK**: precisa dizer o gatilho e ter pelo menos uma ação; um fluxo sem ação não entra no banco.
- **`automacao_locks` não usa RPC**: a trava é dada e tirada pelo servidor em duas etapas atômicas (insert ignorando conflito e update só de trava vencida). Sem função nova, a 159 não entra na ordem pós-restore por causa de privilégio de função.
- **`unit_features`**: a flag por unidade precisa de uma tabela; o plano só falava em variável de ambiente.
- **`mesclar_leads` foi recriada** (a da 156) com `automacao_execucoes` e `automacao_locks` na lista de chaves estrangeiras para leads que ela trata — sem isso, toda mesclagem de lead passa a ser recusada.

RLS: gestor/admin da unidade lê, escreve e liga os fluxos; das execuções e das flags ele só lê; lock e rastro de execução são do servidor (service_role).

---

### A2 — Modelo de dados do fluxo

**Arquivo:** `src/lib/automacoes-v2/tipos.ts` (os rótulos) e `src/types/database.ts` (os tipos, fonte única do app).

O DDL original falava em `unidade_id` e `users(id)`; o app real usa `unit_id` e `profiles`. O modelo que existe:

```typescript
// Gatilhos (19) — o que dispara o fluxo
type TriggerAutomacao =
  | 'mensagem_recebida' | 'etapa_movida'
  | 'orcamento_criado' | 'orcamento_enviado' | 'orcamento_visualizado'
  | 'orcamento_aceito' | 'orcamento_recusado' | 'orcamento_expirado'
  | 'orcamento_em_analise'
  | 'data_chegou' | 'data_dia_anterior'
  | 'lead_criado' | 'lead_arquivado' | 'lead_desarquivado' | 'lead_verificado'
  | 'compareceu_sim' | 'compareceu_nao'
  | 'tarefa_criada' | 'tarefa_concluida';

// Condições (16) — o que precisa valer para o fluxo rodar
type TipoCondicaoAutomacao =
  | 'etapa_eq' | 'etapa_in' | 'funil_eq'
  | 'valor_gt' | 'valor_lt'
  | 'campo_eq' | 'campo_gt' | 'campo_lt'
  | 'tempo_parado_dias'
  | 'sem_resposta_paciente_horas' | 'sem_resposta_atendente_horas'
  | 'sem_tarefa_pendente'
  | 'orcamento_status' | 'campanha_eq' | 'usuario_eq' | 'tag_presente';

interface CondicaoAutomacao {
  tipo: TipoCondicaoAutomacao;
  valor: string | number | string[];
  logica?: 'AND' | 'OR';   // como esta se junta com a ANTERIOR (default AND)
  campo?: string;          // só para campo_eq/campo_gt/campo_lt
  etapa_id?: string;       // só para tempo_parado_dias
}

// Ações (13)
type TipoAcaoAutomacao =
  | 'mover_etapa' | 'marcar_perdido' | 'enviar_modelo'
  | 'adicionar_tag' | 'remover_tag' | 'atribuir' | 'notificar'
  | 'abrir_ganho' | 'abrir_perdido' | 'criar_tarefa'
  | 'aguardar' | 'ramificar' | 'executar_fluxo';

interface DefinicaoFluxoAutomacao {
  trigger: TriggerAutomacao;
  condicoes: CondicaoAutomacao[];
  acoes: AcaoAutomacao[];
  config: { loop_max: number; paralelo: boolean };
}
```

Três decisões que o plano original não previa e que mudam o comportamento:

- **`logica` une a condição com a ANTERIOR, não com a seguinte.** A primeira condição vale sozinha; a segunda diz como se junta à primeira. Com AND, a cadeia para na primeira condição falsa.
- **`tempo_parado_dias` carrega a etapa.** A condição "parado na etapa X há 7 dias" é uma só: o `etapa_id` mora dentro dela, não como condição separada.
- **"Sem resposta do paciente" e "sem resposta do atendente" são espelhadas.** A de quem calou é a que não falou por último: sem resposta do paciente = a última mensagem foi nossa; sem resposta do atendente = a última mensagem foi do paciente. Sem isso, as duas condições mediam a mesma coisa e o cron mandava candidatos pelo lado errado.

---

### A3 — Engine de execução

**Arquivo:** `src/lib/automacoes-v2/engine.ts`

```
executarFluxo(fluxo, contexto, gatilho):
  1. Cortar o loop: quantas vezes o mesmo fluxo rodou para o mesmo lead na
     última hora. Estourou o limite (10 por padrão) → registra 'loop_detectado'
     e para. Só contam as execuções que fizeram trabalho (sucesso, falha,
     espera): uma execução pulada por condição não satisfeita não é iteração
     de loop — senão um fluxo que quase nunca se aplica bateria sozinho.
  2. Travar (lead + fluxo), a menos que o fluxo peça paralelo
  3. Abrir o rastro em automacao_execucoes (resultado 'executando')
  4. Lead arquivado → o fluxo nem começa (spam, fornecedor, contato errado...)
  5. Conferir o gatilho contra o evento
  6. Avaliar as condições (cadeia AND/OR)
  7. Executar as ações em ordem:
     - mover_etapa → moverLeadDeEtapa (o mesmo caminho do motor atual)
     - marcar_perdido → perderLeadPorAutomacao (com motivo) ou o caminho em
       texto, espelhando o ramo 'archive' da 131
     - enviar_modelo → enviarModeloParaConversa (o mesmo do motor atual)
     - adicionar_tag/remover_tag → lead_tags, com o catálogo wa_tags
     - atribuir → UPDATE leads.responsavel_id
     - notificar → INSERT em notifications
     - abrir_ganho/abrir_perdido → etapa de resultado do funil + status
     - criar_tarefa → INSERT em lead_tasks
     - aguardar → o fluxo para aqui; a hora de volta fica na linha de rastro
     - ramificar → primeiro ramo cujas condições valem (ou o padrão)
     - executar_fluxo → outro fluxo, com profundidade +1 (máximo 3)
  8. Fechar o rastro ('sucesso' / 'pulado' / 'falhou' / 'aguardando')
  9. Soltar a trava
```

Três guardas que o motor atual tem e o novo precisa ter também:

- **Lead arquivado** não entra em fluxo nenhum.
- **Negócio ganho** não muda de etapa (sair da etapa de ganho reabriria o negócio).
- **Um modelo por vez na janela de 24 h.** Sem isso, um fluxo de cron ("48 h sem resposta → avisar") manda a mesma mensagem a cada minuto. O rastro registra a ação como pulada, e o fluxo segue.

**A espera ("aguardar")** é o ponto que mais mudou em relação ao plano original: a linha de rastro guarda **onde** o fluxo parou (`proxima_acao`) e **o que já tinha rodado** (`acoes`). Quando o cron volta, ele continua a mesma linha a partir da próxima ação — sem repetir as ações anteriores e sem refazer a própria espera. A espera também reavalia as condições: só faz sentido continuar se o motivo da espera ainda estiver valendo.

**Despacho de evento:** `src/lib/automacoes-v2/despacho.ts` — `despacharEvento(supabase, {gatilho, unit_id, lead_id, conversation_id})`. Confere a flag da unidade, acha os fluxos ativos daquele gatilho (`gatilho` é coluna gerada, então o filtro é barato) e roda cada um em paralelo, cada um com sua trava.

**Entrada pela webhook:** `src/app/api/whatsapp/webhook/route.ts` chama o despacho depois do `runWaAutomation` do motor atual, dentro de um `try/catch` — falha do motor novo não derruba a resposta do webhook.

**Cron:** `src/app/api/cron/automacoes-v2/route.ts` (roda a cada minuto)
- Limpa as travas vencidas
- `data_chegou`: o dia do agendamento chegou
- `data_dia_anterior`: falta um dia — ou os dias que o **funil** configurou
  (`funnels.config.antecedencia_dias`), como no motor atual
- `lead_verificado`: lead parado na etapa, sem resposta do paciente, sem
  resposta do atendente, sem tarefa pendente
- Retoma as execuções "aguardando" cujo prazo venceu

O dia é sempre o **fuso da unidade** (`units.fuso`, migração 141), nunca o do servidor: um negócio agendado às 22h de Brasília é amanhã no fuso e hoje no UTC.

---

### A4 — Trava de concorrência

**Arquivo:** `src/lib/automacoes-v2/lock.ts`

```typescript
interface ResultadoLock {
  adquiriu: boolean;
  expira_em?: string;
}

async function adquirirLock(supabase, leadId, fluxoId, ttlMs = 30000): Promise<ResultadoLock>
async function liberarLock(supabase, leadId, fluxoId, expiraEm?): Promise<void>
async function limparLocksExpirados(supabase): Promise<number>  // chamado pelo cron
```

A aquisição é feita em **duas etapas atômicas**, sem função no banco:

1. `INSERT ... ON CONFLICT DO NOTHING` — se a linha não existia, a trava é nossa.
2. `UPDATE ... WHERE expira_em < now()` — só rouba a trava de quem já venceu. Se não devolveu linha, há trava viva de outro worker e a gente não entra.

Por isso a trava vive na tabela e não em uma função `SECURITY DEFINER`: a 159 não entra na ordem pós-restore por causa de privilégio de função. A liberação só apaga a trava que é nossa (mesma validade) — se outro worker já roubou a vencida, não há o que soltar.

---

### A5 — Migração dos fluxos existentes

Script: `scripts/migrar-automacoes-v2.ts`. Lê as regras de onde elas vivem hoje e grava o fluxo equivalente em `automacao_fluxos`, com `origem`/`origem_id` de onde veio. Rodar de novo **atualiza** o fluxo da mesma regra (índice único em `(unit_id, origem, origem_id)`), então o script pode ser rodado quantas vezes for preciso. `--dry-run` mostra o que faria sem gravar.

| Fonte atual | Condição na regra | Gatilho V2.0 | Condições V2.0 | Ações V2.0 |
|-------------|------------------|--------------|----------------|------------|
| `wa_timed_automations.lead_stuck_stage` | lead parado na etapa | `lead_verificado` | `tempo_parado_dias` (com `etapa_id`) | `enviar_modelo`, `mover_etapa`, `marcar_perdido` |
| `wa_timed_automations.no_patient_reply` | paciente não responde | `lead_verificado` | `sem_resposta_paciente_horas` | idem |
| `wa_timed_automations.no_agent_reply` | atendente não responde | `lead_verificado` | `sem_resposta_atendente_horas` | idem |
| `wa_timed_automations.lead_no_task` | lead sem tarefa | `lead_verificado` | `sem_tarefa_pendente` | idem |
| `wa_timed_automations.agendado_amanha` | agendado para amanhã | `data_dia_anterior` | (a antecedência vem do funil) | idem |
| `quote_automations` (7 status) | ação do orçamento | `orcamento_criado` … `orcamento_expirado` | `orcamento_status` | `mover_etapa`, `marcar_perdido`, `enviar_modelo` |
| Arquivamento | — | `lead_arquivado` | — | — |

O que o script **não** migra, e por quê:

- **Regra de lead parado sem etapa**: no motor atual ela não age em ninguém (o filtro de etapa é obrigatório). Virar um fluxo que age em todo mundo seria pior.
- **Regra sem ação configurada** ou **de marcar perdido sem motivo**: não há fluxo equivalente; o script avisa qual regra ficou de fora.
- **Arquivamento**: o motor atual não tem regra de arquivamento — o arquivamento é um botão na ficha do lead. O gatilho `lead_arquivado` fica para o gestor montar o fluxo na tela.

Dois detalhes do esquema real que mudam o mapeamento:

- Na regra de **orçamento**, o modelo é um campo à parte (`template_id`), não uma ação: o app grava `action='none'` quando o gestor escolhe "Enviar template". O script trata o modelo como uma ação `enviar_modelo` que sai junto com a ação escolhida.
- O ramo **`archive`** da regra de orçamento não arquiva: no motor atual ele marca o negócio como perdido (migração 131) com o motivo em texto. O script vira `marcar_perdido` com o texto.

E uma diferença de comportamento, que vale a pena saber antes de ligar a flag:

- A regra "lead sem tarefa" do motor atual olha só as tarefas com prazo ainda por vir; o motor novo conta qualquer tarefa não concluída. Um negócio com tarefa vencida e não concluída deixa de receber o aviso de "sem tarefa" — o comportamento novo é o esperado, mas muda.

A feature flag começa `false` — execução pelo motor antigo. O script não liga a flag: quem liga é o gestor, depois de olhar.

---

### A6 — Tela de edição de fluxos

**Arquivo:** `src/app/configuracoes/automacoes/AutomacoesV2Client.tsx`

Layout:
- Lista de fluxos da unidade (nome, trigger, ativo/inativo, data)
- Botão "Novo fluxo"
- Editor: seletor de gatilho → lista de condições (add/remove, AND/OR toggle) → lista de ações (add/remove, reorder)
- Validação antes de salvar: pelo menos um gatilho e uma ação
- Toggle ativo/inativo por fluxo
- Log de execuções recentes por fluxo (últimas 20)

---

### A7 — Testes

**Diretório:** `tests/automacoes-v2/` (rode com `npm test` — sem dependências, o Node tira os tipos do TypeScript).

```
engine.test.mjs:
  - gatilho diferente do evento → pula e deixa rastro
  - condição não satisfeita → pula
  - ações rodam em ordem e o rastro fecha como sucesso
  - ação que falha → o rastro fica como falhou
  - concorrência: 2 chamadas simultâneas no mesmo lead → só uma entra
  - a trava é solta no fim
  - loop: 10 execuções na hora → a 11ª é cortada
  - execuções puladas por condição não contam como loop
  - cascade além da profundidade 3 → recusada
  - aguardar: registra a hora de volta e onde parou
  - retomar: continua de onde parou, sem repetir as ações anteriores
  - fluxo paralelo não trava

lock.test.mjs:
  - adquire quando não existe
  - não adquire quando já existe e não expirou
  - adquire quando a trava anterior venceu
  - duas chamadas ao mesmo tempo → só uma entra
  - trava de outro lead não atrapalha
  - liberar só solta a trava que é nossa
  - limpar tira só as vencidas

condicoes.test.mjs:
  - cada condição isolada (etapa, funil, valor, campo, campanha, tag,
    tempo parado, sem resposta, sem tarefa, status do orçamento)
  - AND e OR na cadeia
  - sem lead no contexto, nada é satisfeito

migracao.test.mjs:
  - cada regra do motor atual → fluxo equivalente
  - regra sem equivalente → null com o motivo
  - modelo da regra de orçamento sai junto com a ação

tipos.test.mjs:
  - todo gatilho, condição e ação tem rótulo (e a lista bate com a do app)
```

**Teste de banco:** `tests/db/400_automacao_fluxos.test.sql` — o gatilho vem da definição, o gestor lê e escreve os fluxos da unidade (e não os alheios), o anon não lê nada, execuções e flags o gestor só lê, o lock é do servidor, o `resultado` e a flag fora da lista são recusados, e a mesclagem de leads move o rastro para o lead mantido.

---

### A8 — Deploy paralelo

**Arquivo:** `src/lib/feature-flags.ts`

```typescript
const FLAGS = {
  AUTOMACAO_V2_ATIVA: {
    descricao: 'Usar o motor de automação V2.0 (no lugar do motor atual)',
    padrao: false,
    por_unidade: true,
  },
  // ... outras flags
};
```

A flag por unidade vive em `unit_features` (migração 159). O servidor liga e desliga (`setFlagAtiva`); o navegador só lê a flag da própria unidade (o RLS restringe). Sem linha na tabela, vale a variável de ambiente com o mesmo nome; sem as duas, vale o padrão (desligado).

Quando `AUTOMACAO_V2_ATIVA = false`:
- Eventos de automação usam o motor antigo (`src/lib/automacoes/`)
- `automacao_fluxos` e `automacao_execucoes` são ignorados

Quando `true`:
- Eventos de automação usam o engine V2.0
- Motor antigo continua no código (não removido) para rollback

Migração:
1. Deploy no Teste com a flag desligada
2. Rodar o script A5 no Teste (`--dry-run` primeiro, para ver o que ele migra)
3. Ligar a flag no Teste → validar
4. Ligar a flag em Itu → validar
5. Ligar a flag em Salto → validar
6. Remover motor antigo (PR separada)

**Critério de migração:** quando 100% dos fluxos de uma unidade estão no V2.0 e executando corretamente por 7 dias.

---

## Critérios de pronto (Definition of Done)

- [ ] Migração 159 aplicada no banco (arquivo pronto; falta o Infra aplicar em produção)
- [x] Engine executa fluxo completo (gatilho → condições → ações)
- [x] Loop prevention funciona (a 11ª execução do mesmo fluxo para o mesmo lead na hora é cortada)
- [x] Lock de concorrência funciona (2 chamadas simultâneas = 1 execução)
- [x] Webhook + cron executam o engine V2.0
- [x] A espera retoma de onde parou, sem repetir o que já rodou
- [x] O dia dos gatilhos de data é o fuso da unidade, não o do servidor
- [x] Lead arquivado não entra em fluxo; negócio ganho não muda de etapa; um modelo por vez em 24 h
- [ ] Regras de tempo existentes rodam no motor novo (falta rodar o script A5 no Teste e ligar a flag)
- [ ] Regras de orçamento existentes rodam no motor novo (idem)
- [ ] Tela de edição de fluxos funciona (V2.0-B)
- [x] Feature flag funciona (por unidade, em `unit_features`)
- [x] Testes passam (engine, lock, condições, migração, tipos; e o teste de banco)
- [ ] Validado no Teste: fluxo de ponta a ponta (mensagem → condição → ação)

**O que a flag desligada garante:** com `AUTOMACAO_V2_ATIVA` desligada, o despacho não faz nada e o motor atual (`src/lib/automacoes/`) continua dono dos eventos. O código do motor novo fica pronto, sem risco, até alguém ligar.

---

# V2.0-B: Agente Monitor + Base de Conhecimento

## Objetivo

Assistência inteligente para a equipe. O agente monitor analisa conversas, pontua e alerta. A base de conhecimento alimenta o agente assistente (V2.0-E).

## Decisões arquiteturais

| Decisão | Escolha |
|---------|---------|
| Base de conhecimento | Vetorial (pgvector) por unidade. Fallback: busca por palavras-chave (`to_tsvector`). |
| Compartilhamento | Botão de compartilhar com unidades específicas |
| Agente Monitor | Janela configurável (horários ativos + intervalo). Fora da janela: só bloqueios graves. |
| Custo | Registrado por execução. Limite configurável por unidade. |
| Ações | Sugere (todos os níveis) + bloqueia (gravidade alta). Sempre notifica atendente e/ou supervisor. |

---

## Tasks

### B1 — Schema: base de conhecimento

**Arquivo:** `supabase/migrations/160_conhecimento.sql`

```sql
CREATE TABLE conhecimento_documentos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  unidade_id UUID NOT NULL REFERENCES units(id) ON DELETE CASCADE,
  titulo TEXT NOT NULL,
  conteudo TEXT NOT NULL,
  embedding vector(1536),           -- pgvector
  versao INT NOT NULL DEFAULT 1,
  aprovado_por UUID REFERENCES users(id),
  aprovado_em TIMESTAMPTZ,
  criado_por UUID NOT NULL REFERENCES users(id),
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE conhecimento_compartilhamentos (
  documento_id UUID REFERENCES conhecimento_documentos(id) ON DELETE CASCADE,
  unidade_id UUID NOT NULL REFERENCES units(id) ON DELETE CASCADE,
  compartilhado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (documento_id, unidade_id)
);

CREATE TABLE automacao_execucoes_extras (
  execucao_id UUID REFERENCES automacao_execucoes(id) ON DELETE CASCADE,
  tipo_agente TEXT NOT NULL,        -- 'monitor', 'assistente'
  pontuacao JSONB,                  -- { atendente: 7.5, tom: "adequado", flags: [] }
  acao_tomada TEXT,                 -- 'notificou_atendente', 'notificou_supervisor', 'bloqueou'
  PRIMARY KEY (execucao_id)
);

-- Para busca semântica
CREATE INDEX idx_conhecimento_embedding ON conhecimento_documentos
  USING ivfflat (embedding vector_cosine_ops) WITH (lists = 100);

CREATE INDEX idx_conhecimento_unidade ON conhecimento_documentos(unidade_id);
CREATE INDEX idx_conhecimento_compartilhamentos ON conhecimento_compartilhamentos(unidade_id);
```

---

### B2 — Embeddings

**Arquivo:** `src/lib/ia/embeddings.ts`

```typescript
interface EmbeddingResult {
  vetor: number[];
  tokens: number;
  custo: number;
}

async function gerarEmbedding(texto: string, config: IAConfig): Promise<EmbeddingResult>
```

- Lê a chave API da unidade (`unidade_configs.ia_api_key`)
- Usa o modelo configurado (default: `text-embedding-3-small` da OpenAI, 1536 dims)
- Se a API falhar → lança erro (chamador decide fallback)
- Custo por token registrado

---

### B3 — Busca semântica

**Arquivo:** `src/lib/ia/busca-conhecimento.ts`

```typescript
interface ResultadoBusca {
  documento_id: string;
  titulo: string;
  conteudo: string;
  similaridade: number;  // 0-1
}

async function buscarConhecimento(
  unidadeId: string,
  query: string,
  limite: number = 5
): Promise<ResultadoBusca[]>
```

Passos:
1. Gerar embedding da query
2. Buscar por similaridade de cosseno (`<=>` do pgvector) em `conhecimento_documentos`
3. Filtrar: `unidade_id = X` OR `id IN (SELECT documento_id FROM conhecimento_compartilhamentos WHERE unidade_id = X)`
4. Filtrar aprovados (`aprovado_por IS NOT NULL`)
5. Retornar top-k

Fallback: se embedding falhar, usar `to_tsvector('portuguese', conteudo)` + `plainto_tsquery`.

---

### B4 — CRUD de conhecimento

**Arquivo:** `src/app/configuracoes/conhecimento/`

Tela para gestor/admin:
- Lista de documentos (título, versão, aprovado, data)
- Criar/editar documento (título + conteúdo em textarea)
- Aprovar documento (botão "Aprovar")
- Versionar: ao editar documento aprovado, cria nova versão (versão anterior fica como está)
- Compartilhar: seletor de unidades para compartilhar
- Excluir (apenas se não aprovado, ou admin)

Regra: documento não aparece para o agente de IA até aprovado por gestor/admin.

---

### B5 — Agente Monitor: regras de análise

**Arquivo:** `src/lib/agentes/monitor/regras.ts`

```typescript
interface RegraMonitor {
  id: string;
  unidade_id: string;
  nome: string;
  ativa: boolean;
  condicoes: {
    campo: 'tom' | 'informacao' | 'tempo_resposta' | 'etapa' | 'tag';
    operador: 'eq' | 'neq' | 'gt' | 'lt' | 'contem';
    valor: any;
  }[];
  acao: 'notificar_atendente' | 'notificar_supervisor' | 'bloquear' | 'sugerir';
  gravidade: 'baixa' | 'media' | 'alta';
  prompt_ia: string;  // prompt estruturado para a IA analisar
  janela_inicio?: string;  // HH:MM
  janela_fim?: string;     // HH:MM
  intervalo_minutos: number; // 5, 15, 30
}
```

Regras padrão (criadas na primeira configuração):
- `tom_inadequado`: detecta palavrões, tom agressivo, desrespeito → notificar atendente + supervisor, gravidade alta
- `informacao_incorreta`: detecta dados errados sobre vacinas, preços, horários → notificar supervisor, gravidade média
- `sem_resposta_ha_15min`: paciente esperando > 15min → sugerir retorno, gravidade baixa
- `nao_perguntou_necessidades`: primeiro atendimento sem perguntar nome/telefone/necessidade → sugerir, gravidade baixa

---

### B6 — Agente Monitor: execução

**Arquivo:** `src/lib/agentes/monitor/executar.ts`

```typescript
interface ResultadoMonitor {
  pontuacao: number;       // 0-10
  flags: string[];         // ['tom_inadequado', 'info_incorreta']
  acoes_tomadas: string[];
  detalhes: Record<string, any>;
}
```

Função `analisarConversa(conversaId: string, regras: RegraMonitor[])`:
1. Buscar últimas N mensagens da conversa (configurável: 5, 10, 20)
2. Montar prompt estruturado com as regras + histórico da conversa
3. Chamar API de IA da unidade
4. Parsear resposta: pontuação, flags, ações recomendadas
5. Gravar em `automacao_execucoes_extras` (tipo = 'monitor')
6. Executar ações:
   - `notificar_atendente` → INSERT em notifications (user_id = responsável)
   - `notificar_supervisor` → INSERT em notifications (user_id = gestor da unidade)
   - `bloquear` → registrar bloqueio + notificar supervisor + atendente
   - `sugerir` → criar tarefa ou widget no atendimento

Janela de execução:
- Fora da janela: executa apenas regras com gravidade = alta (bloqueio)
- Dentro da janela: executa todas as regras, respeitando intervalo_minutos

**Custo:** cada execução registra tokens_input, tokens_output, custo_estimado.

---

### B7 — Interface do monitor

**Arquivo:** `src/app/configuracoes/monitor/`

Para gestor/admin:
- Lista de regras ativas (toggle on/off, editar)
- Histórico de alertas (filtro por data, atendente, gravidade)
- Pontuação média por atendente (últimos 7/30 dias)
- Custo de IA por período

Para atendente:
- Widget no atendimento: "Seus alertas" (lista de notificações do monitor)
- Pontuação pessoal (auto-consulta)

---

### B8 — Custo de IA

**Arquivo:** `src/lib/ia/custo.ts`

```typescript
interface CustoIA {
  unidade_id: string;
  periodo: { inicio: Date; fim: Date };
  total_tokens: number;
  total_custo: number;
  por_agente: { monitor: number; assistente: number };
  limite_configurado: number;
  alerta_ativado: boolean;
}
```

- Cada execução de IA grava tokens + custo em `automacao_execucoes`
- Query agregada por unidade + período
- Alerta quando `total_custo > limite_configurado * 0.8` (80% do limite)
- Quando atinge 100% → bloqueia execuções não-críticas (monitor deixa de rodar, assistente avisa que está limitado)

---

## Critérios de pronto

- [ ] Migração 160 aplicada no banco
- [ ] Embedding funciona (gerar + armazenar)
- [ ] Busca semântica retorna resultados relevantes
- [ ] Gestor consegue cadastrar e aprovar documento de conhecimento
- [ ] Agente Monitor detecta tom inadequado e notifica atendente
- [ ] Agente Monitor notifica supervisor de informação incorreta
- [ ] Custo de IA é registrado e visível
- [ ] Validado no Teste: documento aprovado + análise de conversa real

---

# V2.0-C: Rastreamento de Campanha + Meta Conversions API

## Objetivo

Saber exatamente de onde veio cada paciente, com dados reais da Meta (Facebook/Instagram).

## Decisões arquiteturais

| Decisão | Escolha |
|---------|---------|
| Rastreamento | Meta Conversions API + UTM. Serviço próprio no VittaDesk. |
| Eventos | Começar com lead + orçamento. Otimização de campanha (CPA) vem depois. |
| Dados de custo | Entrada manual ou via API (Meta Ads API). Começar manual. |
| Domínio | Serviço rodando no mesmo Next.js (não separado). |

---

## Tasks

### C1 — Schema: campanhas

**Arquivo:** `supabase/migrations/161_campanhas.sql`

```sql
CREATE TABLE campanhas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  unidade_id UUID NOT NULL REFERENCES units(id) ON DELETE CASCADE,
  nome TEXT NOT NULL,
  plataforma TEXT NOT NULL DEFAULT 'meta',  -- meta, google, direto, outro
  utm_source TEXT,
  utm_medium TEXT,
  utm_campaign TEXT,
  utm_content TEXT,
  utm_term TEXT,
  pixel_id TEXT,
  access_token_meta TEXT,        -- criptografado
  gasto_diario NUMERIC(10,2),    -- custo por dia (preenchido manualmente ou via API)
  ativa BOOLEAN NOT NULL DEFAULT true,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE lead_campanhas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id UUID NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  campanha_id UUID REFERENCES campanhas(id) ON DELETE SET NULL,
  origem TEXT NOT NULL,           -- 'utm', 'pixel', 'qr_code', 'direto'
  fbclid TEXT,
  click_id TEXT,
  data_primeiro_contato TIMESTAMPTZ NOT NULL DEFAULT now(),
  dados_extras JSONB
);

CREATE TABLE meta_eventos_fila (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  unidade_id UUID NOT NULL REFERENCES units(id) ON DELETE CASCADE,
  evento_tipo TEXT NOT NULL,      -- 'lead', 'orcamento_enviado', 'orcamento_aceito', 'orcamento_recusado'
  payload JSONB NOT NULL,
  tentativas INT NOT NULL DEFAULT 0,
  max_tentativas INT NOT NULL DEFAULT 5,
  proxima_tentativa TIMESTAMPTZ,
  erro TEXT,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_campanhas_unidade ON campanhas(unidade_id);
CREATE INDEX idx_lead_campanhas_lead ON lead_campanhas(lead_id);
CREATE INDEX idx_lead_campanhas_campanha ON lead_campanhas(campanha_id);
CREATE INDEX idx_meta_eventos_fila_proxima ON meta_eventos_fila(proxima_tentativa);
```

---

### C2 — Webhook de entrada (UTM)

**Arquivo:** `src/lib/campanhas/utm.ts`

```typescript
interface UTMResult {
  campanha_id: string | null;
  origem: string;
}

async function processarUTM(unidadeId: string, params: URLSearchParams): Promise<UTMResult>
```

- Recebe parâmetros UTM do request de entrada (webhook, landing page, link direto)
- Busca campanha cadastrada que bate com `utm_source` + `utm_campaign`
- Se encontra: retorna `campanha_id`
- Se não encontra: cria campanha automática "Direto — {utm_source}" ou atribui a campanha "Sem origem"
- Grava em `lead_campanhas` quando o lead é criado

Integração: `src/app/api/webhooks/entrada/route.ts` chama `processarUTM` antes de criar o lead.

---

### C3 — Meta Conversions API

**Arquivo:** `src/lib/meta/conversoes.ts`

```typescript
interface EventoMeta {
  unidadeId: string;
  evento: 'lead' | 'orcamento_enviado' | 'orcamento_aceito' | 'orcamento_recusado';
  leadId: string;
  campanhaId?: string;
  valor?: number;
  moeda?: string;
  fbclid?: string;
  clickId?: string;
}

async function enviarEventoMeta(evento: EventoMeta): Promise<void>
async function processarFilaMeta(): Promise<void>  // cron
```

Fluxo:
1. Evento acontece (orçamento enviado, lead aceito, etc.)
2. Sistema grava em `meta_eventos_fila`
3. Cron a cada 5 minutos: `processarFilaMeta()`:
   - Busca eventos pendentes (`proxima_tentativa <= now()`)
   - Para cada evento: envia para Meta via server-side API
   - Sucesso: remove da fila
   - Falha: incrementa `tentativas`, calcula `proxima_tentativa` (backoff exponencial: 5min, 15min, 1h, 6h, 24h)
   - Se `tentativas >= max_tentativas`: marca como falha permanente, notifica gestor

Payload Meta:
```
{
  "event_name": "Lead",
  "event_time": 1234567890,
  "action_source": "website",
  "user_data": { "fbclid": "..." },
  "custom_data": { "lead_id": "...", "campanha": "..." },
  "event_source_url": "https://orc.vittadesk.com.br/orc/abc"
}
```

---

### C4 — Configuração de campanhas

**Arquivo:** `src/app/configuracoes/campanhas/`

Tela para gestor/admin:
- Lista de campanhas (nome, plataforma, UTM, ativa)
- Criar/editar campanha (nome, plataforma, UTM params, pixel_id, access_token)
- Botão "Testar conexão": envia evento de teste para Meta, verifica resposta
- Gastos: input manual de gasto diário/semanal/mensal
- Status: conexão ativa/inativa, último evento enviado, taxa de sucesso

---

### C5 — Atribuição automática

**Arquivo:** `src/lib/campanhas/atribuicao.ts`

```typescript
async function atribuirCampanha(leadId: string, utmParams: URLSearchParams): Promise<void>
```

- Quando um lead é criado com UTM params:
  1. Buscar campanha correspondente
  2. Registrar em `lead_campanhas` com `origem = 'utm'`
  3. Primeiro negócio aberto herda `campanha_id`
- Se o paciente voltar por outra campanha:
  1. Novo lead é criado (não sobrescreve o anterior)
  2. Histórico mantido em `lead_campanhas`
- Se `fbclid` está presente: registrar para correlação com eventos do browser

---

### C6 — Relatório de campanhas

**Arquivo:** Dashboard component em `src/app/dashboard/campanhas/`

Tabela:
| Campanha | Plataforma | Leads | Orçamentos enviados | Aceites | Recusas | Taxa aceite | Receita | Tempo fechamento |
|----------|-----------|-------|---------------------|---------|---------|-------------|---------|------------------|

Filtros: período, unidade, plataforma.
Exportação CSV.

---

### C7 — Testes

**Diretório:** `tests/campanhas.test.mjs`

```
- UTM params → campanha correta atribuída
- UTM sem campanha cadastrada → cria "Sem origem"
- Evento Meta → enviado corretamente (mock)
- Retry com backoff → tenta 5 vezes
- Fila cheia → processa em lotes
```

---

## Critérios de pronto

- [ ] Migração 161 aplicada no banco
- [ ] UTM processa e atribui campanha ao lead
- [ ] Evento Meta enviado com sucesso (testado com campanha real)
- [ ] Retry funciona (falha → backoff → sucesso)
- [ ] Relatório de campanhas mostra dados corretos
- [ ] Validado no Teste: lead criado via UTM + evento Meta enviado

---

# V2.0-D: Página de Orçamento Interativa

## Objetivo

Substituir o PDF por uma página HTML estilizada, com link temporário e ações do paciente. **Independe das outras fases — pode começar em paralelo.**

## Decisões arquiteturais

| Decisão | Escolha |
|---------|---------|
| PDF | Abolido definitivamente. Sem fallback. |
| Link | Reutilizar `token_publico` existente. Atendente pode reenviar. |
| Validade | Configurável por unidade (7/15/30 dias). Atendente pode estender. |
| Domínio | `orc.vittadesk.com.br` (domínio próprio) |
| Tracking | Visualizado via JS (fetch para API), não SSR |
| Status | `enviado`, `visualizado`, `em_analise`, `aceito`, `recusado`, `expirado` |

---

## Tasks

### D1 — Design e estilização

**Arquivos:** `src/app/orcamento/ver/[token]/page.tsx`, `PublicQuoteClient.tsx`

- Estrutura HTML atual já é boa: header, itens, total, condições, ações
- Estilização: CSS próprio (não Tailwind genérico), mobile-first
- Layout: max-width 600px, cards com sombra sutil, tipografia limpa
- Cores: primária = cor da clínica (`template.cor_primaria`)
- Botões grandes para mobile (min 44px altura, touch-friendly)
- Loading states em todas as ações

---

### D2 — Link temporário com expiração

```typescript
// Na página server-side
const validoAte = new Date(quote.criado_em);
validoAte.setDate(validoAte.getDate() + (quote.template?.validade_dias ?? 7));

if (new Date() > validoAte && !['aceito', 'recusado'].includes(quote.status)) {
  // Mostrar "Orçamento expirado — entre em contato"
}
```

- `valido_ate` calculado a partir de `criado_em` + `validade_dias` (da unidade ou do template)
- Página verifica expiração no cliente também (não confia só no servidor)
- Atendente pode estender: ação no atendimento que atualiza `criado_em` (ou adiciona `valido_ate`)

---

### D3 — "Tenho dúvidas"

- Substitui botão "Recusar"
- Clica → status → `em_analise`
- Notifica atendente da unidade
- Atendente vê no chat: "Paciente clicou 'Tenho dúvidas' no orçamento #1234"
- Atendente pode: responder, estender validade, cancelar orçamento

---

### D4 — Tracking de visualizado via JS

**Arquivo:** `src/app/api/orcamento/visualizado/route.ts`

```typescript
// POST /api/orcamento/visualizado
// Body: { token }
// Retorna: { visualizado: true }
// Marca visualizado_em + status = 'visualizado'
// Apenas se status atual for 'enviado' ou 'rascunho'
// Apenas uma vez por token (idempotente)
```

No cliente:
```typescript
useEffect(() => {
  fetch('/api/orcamento/visualizado', {
    method: 'POST',
    body: JSON.stringify({ token }),
  });
}, [token]);
```

Não marca no SSR (resolve o problema de preview do WhatsApp contando como visualização).

---

### D5 — Domínio próprio

**Infra:**
- Coolify: adicionar domínio `orc.vittadesk.com.br` apontando para o mesmo app
- `next.config.ts`: adicionar `orc.vittadesk.com.br` aos domínios permitidos
- Cookies/sessão: `cookiesSameSite: 'lax'` para funcionar no domínio diferente

Links:
```
https://orc.vittadesk.com.br/orc/{token}
```

---

### D6 — Reenvio de link

- Atendente clica "Reenviar orçamento" no atendimento
- Gera link com o mesmo `token_publico` (não cria novo)
- Envia modelo de mensagem com o link
- Paciente pode abrir quantas vezes quiser (dentro da validade)

---

### D7 — Novos status

**Arquivo:** `src/types/database.ts`

```typescript
export const QUOTE_STATUS = {
  RASCUNHO: 'rascunho',
  ENVIADO: 'enviado',
  VISUALIZADO: 'visualizado',
  EM_ANALISE: 'em_analise',
  ACEITO: 'aceito',
  RECUSADO: 'recusado',
  EXPIRADO: 'expirado',
} as const;

export const QUOTE_STATUS_LABELS = {
  rascunho: 'Rascunho',
  enviado: 'Enviado',
  visualizado: 'Visualizado',
  em_analise: 'Em análise',
  aceito: 'Aceito',
  recusado: 'Recusado',
  expirado: 'Expirado',
};

export const QUOTE_STATUS_COLORS = {
  rascunho: 'bg-gray-100 text-gray-700',
  enviado: 'bg-blue-100 text-blue-700',
  visualizado: 'bg-yellow-100 text-yellow-700',
  em_analise: 'bg-orange-100 text-orange-700',
  aceito: 'bg-emerald-100 text-emerald-700',
  recusado: 'bg-red-100 text-red-700',
  expirado: 'bg-gray-100 text-gray-500',
};
```

Atualizar todas as referências a status de orçamento no código.

---

## Critérios de pronto

- [ ] Página estilizada funciona em mobile (WhatsApp) e desktop
- [ ] Paciente abre link → vê orçamento → "Aceitar" funciona
- [ ] Paciente clica "Tenho dúvidas" → atendente é notificado
- [ ] Link expirado mostra página correta
- [ ] Visualizado é marcado por JS, não SSR
- [ ] Atendente consegue reenviar link
- [ ] Atendente consegue estender validade
- [ ] Domínio `orc.vittadesk.com.br` funcionando
- [ ] Validado no Teste: fluxo completo (enviar → paciente abre → aceita → atendente vê)

---

# V2.0-E: Agente Assistente + Dashboard 2.0

## Objetivo

Dashboard completo com métricas de campanha, atendente, SLA e fechamento. Agente assistente sugere respostas no atendimento.

## Tasks

### E1 — Fonte única de receita

**Arquivo:** `src/lib/dashboard/negocios.ts`

- Corrigir `valorGanho` para ler `lead_negotiation.valor_negoiado` (não `total_calculado` do orçamento)
- Funil e Dashboard usam a mesma função `valorGanho`
- Exportação CSV inclui o valor correto

---

### E2 — Dashboard: Visão Geral

**Arquivo:** `src/app/dashboard/`

Métricas:
- Receita do período (soma de `valor_negoiado` dos ganhos)
- Leads criados no período
- Taxa de conversão (ganhos / leads)
- Tempo médio de fechamento (ganho.criado_em - lead.criado_em)
- Leads por etapa (funil visual)

Filtros: período (7d, 30d, 90d, custom), unidade.

---

### E3 — Dashboard: Campanhas

Métricas (ver V2.0-C):
- Leads por campanha
- Taxa de aceite de orçamento
- Receita por campanha
- Custo por lead (se Meta Ads API integrada)

---

### E4 — Dashboard: Atendentes

Métricas:
- Tempo médio de resposta (diferença entre mensagem do paciente e resposta do atendente)
- Tempo online (soma de `online_duration` da sessão)
- Leads atendidos (conversas onde o atendente enviou pelo menos 1 mensagem)
- Taxa de fechamento (ganhos / leads atendidos)
- Avaliação do agente monitor (pontuação média)

Formato: ranking anônimo (sem nome, só iniciais ou "Atendente A") para transparência sem exposição.

---

### E5 — Dashboard: Orçamentos

Métricas:
- Taxa de aceite (aceitos / enviados)
- Tempo médio até resposta (enviado → aceito/recusado/em_analise)
- Taxa de expiração (expirados / enviados)
- Taxa de "tenho dúvidas" (em_analise / enviados)

---

### E6 — Dashboard: SLA

Métricas:
- % de leads respondidos dentro do SLA
- Tempo médio por etapa
- Alertas de SLA estourado
- Usa `horarios_atendimento` + `lead_stage_history`

---

### E7 — Agente Assistente: sugestão de resposta

**Arquivo:** `src/lib/ia/assistente.ts`

```typescript
interface SugestaoResposta {
  texto: string;
  confianca: number;
  fonte: string;  // documento de conhecimento usado
}

async function sugerirResposta(
  conversaId: string,
  unidadeId: string
): Promise<SugestaoResposta>
```

Fluxo:
1. Pegar últimas N mensagens da conversa
2. Buscar na base de conhecimento (similaridade > threshold)
3. Montar prompt: "Você é um assistente de atendimento. Aqui estão as regras da clínica: [base de conhecimento]. Aqui está a conversa: [histórico]. Sugira uma resposta profissional e objetiva."
4. Chamar API de IA
5. Retornar sugestão + fonte
6. Mostrar em painel lateral no atendimento

Atendente edita e envia (não envia automaticamente).

---

### E8 — Agente Assistente: primeiro atendimento

**Arquivo:** `src/lib/atendimento/primeiro-contato.ts`

```typescript
interface ConfigPrimeiroContato {
  ativo: boolean;
  template_id?: string;      -- modelo de mensagem para usar
  usar_base_conhecimento: boolean;
  aguardar_aprovacao: boolean; -- gestor aprova antes de enviar
}

async function processarPrimeiroContato(leadId: string): Promise<void>
```

- Configurável por unidade (gestor liga/desliga)
- Quando novo lead chega e não tem mensagem de atendente:
  1. Buscar regra de primeiro contato da unidade
  2. Se `ativo`:
     a. Buscar contexto (campanha, vinda de onde)
     b. Se `usar_base_conhecimento`: buscar info relevante
     c. Gerar resposta via IA
     d. Se `aguardar_aprovacao`: criar tarefa para gestor aprovar
     e. Se não: enviar mensagem (registrado como "assistente", não atendente)
- Se `!ativo`: nada acontece (comportamento atual)

---

### E9 — Visões diferentes

- **Atendente:** vê só seus dados (tempo de resposta, leads atendidos, suas pontuações)
- **Gestor/Admin:** vê tudo + métricas de custo de IA + configuração de agentes
- RLS garante isolamento por unidade
- Filtros no dashboard respeitam o perfil

---

## Critérios de pronto

- [ ] Dashboard mostra receita igual no funil e no dashboard
- [ ] Painel de campanhas funciona
- [ ] Painel de atendentes funciona (métricas + ranking)
- [ ] Painel de orçamentos funciona
- [ ] Painel de SLA funciona
- [ ] Agente Assistente sugere resposta no atendimento
- [ ] Primeiro atendimento automático funciona (se configurado)
- [ ] Visões diferentes (atendente vs gestor) funcionam

---

# V2.0-F: API de Integração (Webhooks, MCP)

## Objetivo

O VittaDesk fala com o resto do ecossistema. Webhooks para eventos internos e MCP para acesso programático.

## Tasks

### F1 — Webhooks de eventos

**Arquivo:** `src/app/api/webhooks/`

Tela para configurar webhooks por unidade:
- URL de destino
- Eventos selecionados (checkbox)
- Headers customizados
- Status: ativo/inativo, último envio, taxa de sucesso

Eventos disponíveis:
```
lead_criado, lead_ganho, lead_perdido, lead_arquivado, lead_desarquivado
orcamento_enviado, orcamento_aceito, orcamento_recusado, orcamento_expirado
mensagem_recebida, mensagem_enviada
tarefa_criada, tarefa_concluida
agendamento_criado, agendamento_compareceu, agendamento_faltou
```

Retry: 3 tentativas com backoff (1min, 5min, 30min). Após 3 falhas, notifica gestor.

**Arquivo:** `src/lib/webhooks/dispatcher.ts`

```typescript
async function dispararWebhook(
  unidadeId: string,
  evento: string,
  dados: Record<string, any>
): Promise<void>
```

---

### F2 — MCP de leitura

**Arquivo:** `src/app/api/mcp/`

Endpoints (sempre respeitam RLS + perfil do usuário):
```
GET /api/mcp/leads            — lista de leads (filtros: unidade, etapa, status, data)
GET /api/mcp/leads/{id}       — detalhe do lead + histórico
GET /api/mcp/conversas/{id}   — mensagens da conversa
GET /api/mcp/orcamentos/{id}  — detalhe do orçamento
GET /api/mcp/metricas         — métricas agregadas
```

Autenticação: token de API por usuário (não por integração). Cada usuário tem seu token, com suas permissões.

---

### F3 — MCP de escrita

```typescript
POST /api/mcp/leads           — criar lead
POST /api/mcp/leads/{id}/etapa — mover etapa
POST /api/mcp/leads/{id}/tag  — adicionar/remover tag
POST /api/mcp/orcamentos      — criar orçamento
POST /api/mcp/mensagens       — enviar mensagem
```

Validação: todas as escritas passam pelas mesmas validações da interface (RLS, permissões, consistência).

---

### F4 — Documentação da API

**Arquivo:** `/docs/api/index.md` + endpoint docs

- Guia de autenticação (token, rate limit)
- Referência de endpoints
- Exemplos de uso (curl, JavaScript)
- Guia de webhooks (como configurar, formato do payload, retry)

---

## Critérios de pronto

- [ ] Webhook dispara quando lead é ganho
- [ ] Retry funciona (falha → backoff → sucesso)
- [ ] MCP permite listar leads de uma unidade
- [ ] MCP permite criar lead e mover etapa
- [ ] Documentação disponível
- [ ] Validado: webhook → sistema externo recebe evento correto

---

# Ordem de implementação

```
V2.0-A ──▶ V2.0-B ──┐
                    ├──▶ V2.0-C ──▶ V2.0-E ──▶ V2.0-F
V2.0-D (paralelo) ──┘           ▲
                                │
                    V2.0-D pode ficar disponível
                    assim que terminar, independente
```

| Ordem | Fase | Motivo |
|-------|------|--------|
| 1 | V2.0-A | Motor de automação é a base para B, C e E |
| 2 | V2.0-B | Base de conhecimento é usada pelo agente assistente (E) |
| 3 | V2.0-D | Página de orçamento não depende de nada — entrega valor rápido |
| 4 | V2.0-C | Campanhas alimentam o dashboard (E) |
| 5 | V2.0-E | Dashboard e agente assistente usam A, B e C |
| 6 | V2.0-F | Integração é a porta de saída — vem depois que tudo funciona |

---

# Riscos e Mitigações

| Risco | Mitigação |
|-------|-----------|
| Motor novo quebra automações em produção | Rodar paralelo com feature flag. Migrar fluxo por fluxo. |
| IA alucinando resposta ao paciente | Agente Assistente NUNCA envia ao paciente sem aprovação humana. |
| Custo de API de IA por uso | Limite configurável por unidade + alerta em 80% + bloqueio em 100%. |
| Meta mudando API de conversões | Camada de abstração. Eventos armazenados localmente primeiro (`meta_eventos_fila`). |
| Motor antigo nunca é removido | Critério de remoção: 0 fluxos usando motor antigo por 30 dias → PR de remoção. |
| pgvector indisponível no Supabase | Fallback: `to_tsvector` (busca por palavras-chave). Decisão já tomada. |
| Orçamento interativa quebrada no WhatsApp | Testar com user-agent real de WhatsApp. CSS mobile-first. |

---

# Decisões tomadas

| # | Decisão | Confirmação |
|---|---------|-------------|
| 1 | Motor híbrido (webhook + cron) | Confirmado |
| 2 | Agente Monitor com janela configurável | Confirmado |
| 3 | Base de conhecimento vetorial (pgvector) | Confirmado |
| 4 | Motor paralelo, migração gradual | Confirmado |
| 5 | Domínio próprio (`orc.vittadesk.com.br`) | Confirmado |
| 6 | Chave API de IA por unidade | Confirmado |
| 7 | Meta: eventos de lead + orçamento | Confirmado |
| 8 | PDF abolido definitivamente | Confirmado |
| 9 | Motor substitui o atual (não paralelo permanente) | Confirmado |
| 10 | "Tenho dúvidas" → notifica atendente + status `em_analise` | Confirmado |
| 11 | Link reutiliza token existente | Confirmado |
| 12 | Atendente pode estender validade | Confirmado |
| 13 | Custo de IA registrado, não exibido no dashboard | Confirmado |
| 14 | Dashboard para todos (transparência) | Confirmado |
| 15 | Motor desligável unidade por unidade (rollback) | Confirmado |
| 16 | Faturamento entra no 2.0 | Confirmado |
