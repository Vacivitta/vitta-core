# VittaDesk 2.0 — Plano de Execução

> **Status:** aprovado em 04/12/2026. Execução começa após P1 (Fatias 1–5) e virada de chave em Itu e Salto.

## Visão geral

```
P1 (Fatias 1-5) ──▶ Virada ──▶ V2.0-A ──▶ V2.0-B ──▶ V2.0-C ──▶ V2.0-D ──▶ V2.0-E ──▶ V2.0-F
                   (Itu+Salto)         (motor)    (agentes)  (campanha) (orc.inter) (dashboard+IA) (integração)
```

| Fase | Entregue | Para quem | Tempo (1 dev) |
|------|----------|-----------|---------------|
| **V2.0-A** | Motor de automação n8n-like | Gestor/Admin | 3 semanas |
| **V2.0-B** | Agentes de IA configuráveis (Monitor) + modelos compartilhados | Gestor/Admin | 4 semanas |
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
- [ ] Tela de edição de fluxos funciona
- [x] Feature flag funciona (por unidade, em `unit_features`)
- [x] Testes passam (engine, lock, condições, migração, tipos; e o teste de banco)
- [ ] Validado no Teste: fluxo de ponta a ponta (mensagem → condição → ação)

**O que a flag desligada garante:** com `AUTOMACAO_V2_ATIVA` desligada, o despacho não faz nada e o motor atual (`src/lib/automacoes/`) continua dono dos eventos. O código do motor novo fica pronto, sem risco, até alguém ligar.

---

# V2.0-B: Agentes de IA configuráveis (Monitor) + modelos compartilhados

> **Revisado em 08/12/2026.** A versão anterior tratava a "base de conhecimento" como documentos soltos da clínica, o compartilhamento como cópia de documento por documento e o agente como alguém que só pontua e grava. O entendimento correto está abaixo:
> - a base de conhecimento é **a configuração do agente**;
> - compartilhar é **reaproveitar um agente aprovado** em outras unidades;
> - o agente **age** pelo motor V2.0-A, com autonomia controlada.

## Objetivo

Dar à equipe uma camada de inteligência configurável. Cada unidade monta seus agentes de IA como se monta um agente em qualquer plataforma: papel, instruções, regras, conhecimento e ações permitidas.
- O **Monitor** (esta fase) observa o atendimento, aponta problemas e corrige o que tiver permissão para corrigir.
- O **Assistente** (V2.0-E) usa a mesma configuração para sugerir respostas.

Um agente aprovado numa unidade vira um modelo que as outras adotam sem refazer o trabalho.

## Os três conceitos

### 1. Base de conhecimento = configuração do agente

Não é um repositório de documentos da clínica. É o que define o agente e o que ele consulta a cada execução:

| Parte | O que é | Exemplo |
|-------|---------|---------|
| Identidade | Tipo (monitor, assistente), nome, papel, tom de voz | "Supervisor de qualidade do atendimento da clínica" |
| Instruções | O prompt do sistema: como o agente pensa e responde | "Analise a conversa do ponto de vista do paciente…" |
| Regras | O que sempre fazer, o que nunca fazer, quando escalar para uma pessoa, e a gravidade de cada uma | "Nunca informar preço diferente da tabela" (alta) |
| Conhecimento | Material que o agente consulta: protocolos, procedimentos, perguntas frequentes, políticas | Protocolo de intervalo entre doses da vacina X |
| Ações permitidas | Quais ações do motor ele pode usar e com que autonomia (conceito 3) | `adicionar_tag`: executar; `mover_etapa`: sugerir |
| Funcionamento | Janela de horário, intervalo entre análises, quantas mensagens lê, limite de custo | 8h–18h, a cada 15 min, últimas 20 mensagens |

**Dados que já existem no banco não viram texto copiado.** Preços (produtos), horário de atendimento (`horarios_atendimento`), etapas e motivos de perda do funil, nome da unidade e responsáveis: o agente os lê na hora, como contexto montado pelo servidor ou como ferramenta de consulta. Assim não nasce uma segunda fonte da verdade que fica desatualizada quando o preço muda.

### 2. Compartilhar = reaproveitar um agente aprovado

Quando uma unidade monta e aprova um agente, ele pode virar um **modelo** que outras unidades adotam:

- **Vai junto:** o agente inteiro (identidade, instruções, regras, conhecimento, ações permitidas e níveis de autonomia), e não documento por documento.
- **Fica com cada unidade:** preço, horário, nome da clínica e responsáveis. Esses dados vêm sempre da unidade que adotou, por variáveis nas instruções (`{{unidade.nome}}`, `{{unidade.horario}}`) ou pelas ferramentas de consulta.
- **Ajustes locais:** a unidade que adota pode sobrepor pontos permitidos pelo modelo (por exemplo: tom, janela, ligar ou desligar uma regra, reduzir a autonomia de uma ação). A sobreposição não altera o modelo de origem.
- **Versões:** uma versão nova do modelo não muda sozinha o agente de quem adotou. A unidade vê "nova versão disponível", compara e aceita ou não.
- **Quem pode:** só gestor/admin cria, aprova, compartilha e adota. Só se adota modelo aprovado. O alcance segue a ADR 0006:
  - o admin da marca compartilha com qualquer unidade;
  - o gestor do licenciado compartilha entre as unidades do seu licenciado.

### 3. Ações do agente = poder de agir, não só registro

O agente não apenas pontua e grava. Conforme a permissão de cada ação, ele modifica, altera, alerta e corrige, por exemplo:
- mover etapa;
- preencher ou corrigir campo;
- aplicar ou remover tag;
- atribuir responsável;
- criar tarefa;
- notificar atendente ou supervisor;
- marcar perdido com motivo;
- sinalizar informação errada dada ao paciente.

- **Mesmo caminho do motor V2.0-A.** As ações passam por `src/lib/automacoes-v2/acoes.ts`, com as mesmas validações (arquivado não entra, ganho não muda de etapa, um modelo por vez em 24 h), o mesmo lock por lead e o mesmo rastro em `automacao_execucoes` (`tipo_agente = 'monitor'`). Nenhum caminho de escrita novo.
- **Autonomia por ação, em três níveis:**
  - `observar`: só registra o que faria;
  - `sugerir`: cria uma proposta que uma pessoa aprova ou recusa com um clique, e aí a ação roda pelo motor;
  - `executar`: o agente faz sozinho e avisa.

  **O padrão de toda ação é `sugerir`.** Subir para `executar` é decisão do gestor, ação por ação.
- **Mensagem ao paciente nunca sai sem uma pessoa aprovar**, qualquer que seja o nível configurado. `enviar_modelo` e qualquer texto ao paciente ficam presos em `sugerir`.
- **Tudo é auditável e reversível.** Cada execução guarda:
  - a análise (pontuação, flags e o motivo de cada uma, com a regra que a disparou);
  - as ações propostas e as executadas, com o nível em que rodaram;
  - quem aprovou ou recusou cada sugestão, e quando;
  - o estado antes e depois do que foi alterado, para desfazer pela tela;
  - tokens e custo.

## Decisões arquiteturais

| Decisão | Escolha |
|---------|---------|
| O que é configurado | O agente (identidade, instruções, regras, conhecimento, ações, funcionamento), por unidade |
| Dados da unidade | Lidos na hora (contexto ou ferramenta). Nunca copiados para o conhecimento |
| Compartilhamento | Modelo aprovado adotado por outras unidades. Sobreposições permitidas: tom, janela/intervalo, ligar/desligar regra, reduzir autonomia, conhecimento local. Não pode: instruções centrais e texto de regras. Subida de autonomia: sim, por gestor/admin, com registro. |
| Versões | Sem prazo para recusar. Correção obrigatória: 7 dias, depois pausa. Gestor do modelo vê quem não atualizou. |
| Ações | Pelo motor V2.0-A, com lista de ações permitidas e autonomia `observar`/`sugerir`/`executar` (padrão `sugerir`) |
| Ações ao paciente | `enviar_modelo` e `executar_fluxo` presos em `sugerir`. Origem `"agente"` pela cascata inteira. |
| Sugestão | 24h padrão (configurável). Expira se lead mudar de etapa/status ou ação já foi feita. |
| Mensagem ao paciente | Sempre com aprovação humana |
| Busca no conhecimento | Texto (`to_tsvector('portuguese')`) primeiro. `pgvector` só depois de confirmado no Supabase da VPS (stack enxuta) e se o volume pedir |
| Janela do Monitor | Horário e intervalo configuráveis. Fora da janela, só regras de gravidade alta |
| Custo | Registrado por execução; limite por unidade, alerta em 80% e corte das execuções não críticas em 100% |
| Dados de paciente no LLM | Anonimização por marcadores no servidor. Dados de saúde sensíveis: parecer jurídico pendente. Não enviar: anexos, áudios, imagens. |
| Chave de IA | Opção B: tabela própria por unidade, valor criptografado, key do servidor em env var |
| Ligar | Flag por unidade (`unit_features`), como `AUTOMACAO_V2_ATIVA` |

---

## Tasks

### B1 — Schema: agentes, modelos e detalhe da execução

**Arquivo:** `supabase/migrations/<próximo número livre>_agentes_ia.sql` (confira com `ls supabase/migrations`; o plano original dizia 160).

Convenções do repositório: `unit_id`, usuários em `profiles`, RLS em toda tabela, nada de `SECURITY DEFINER` sem necessidade (se houver, entra na ordem pós-restore).

Tabelas (esboço; nomes e colunas finais na PR, com as decisões em aberto respondidas):

- `ia_agentes`: o agente de uma unidade.
  - Colunas: `unit_id`, `tipo` (`monitor` | `assistente`), `nome`, `identidade` (papel e tom), `instrucoes`, `funcionamento` (jsonb: janela, intervalo, mensagens lidas, limite de custo), `ativo`.
  - Status (`rascunho` | `aprovado` | `pausado` | `desativado`), `aprovado_por`/`aprovado_em` (`profiles`), `versao`.
  - `pausado_em`/`pausado_motivo`: quando a unidade deixou de atualizar uma correção obrigatória após 7 dias.
  - Origem, quando adotado de um modelo: `modelo_id`, `modelo_versao_id` e `sobreposicoes` (jsonb, só os pontos que o modelo permite sobrepor — nunca instruções centrais nem texto de regras). Subida de autonomia local é permitida, registrada em `sobreposicoes` com `quem_subiu` e `quando`.
  - Aprovar edição: editar um agente aprovado cria nova versão em rascunho; a anterior continua rodando até a nova ser aprovada.
- `ia_agente_conhecimento`: material que o agente consulta.
  - Colunas: `agente_id` (FK), `titulo`, `conteudo`, `tipo` (protocolo, procedimento, pergunta frequente, política), `ativo`.
  - Índice de texto em português (`to_tsvector` + `websearch_to_tsquery`).
- `ia_agente_conhecimento_link`: junção many-to-many entre agentes e itens de conhecimento (para compartilhamento futuro de conhecimento entre agentes).
- `ia_agente_acoes`: lista de ações permitidas. Uma linha por ação do motor (`acao`, igual ao nome em `acoes.ts`) e seu nível (`observar` | `sugerir` | `executar`).
  - Uma trava no banco impede `executar` em ação que fala com o paciente.
- `ia_modelos` e `ia_modelo_versoes`: o agente aprovado publicado como modelo.
  - Cada versão guarda uma fotografia imutável da configuração (identidade, instruções, regras, conhecimento e ações).
  - Também guarda a lista do que quem adota pode sobrepor e `obrigatoria` (boolean): se `true`, unidades adotantes têm 7 dias para aceitar ou o agente delas é pausado.
  - Unidade de origem, quem publicou.
- `ia_modelo_compartilhamentos`: com quem o modelo é compartilhado (unidades específicas, ou todas as unidades de um licenciado).
  - A RLS deixa a unidade de destino **ler** o modelo e nunca alterá-lo.
  - Cada compartilhamento registra `versao_adotada` (a versão que a unidade aceitou) e `versoes_atraso` (int: quantas versões a unidade está atrás).
- `automacao_execucoes_detalhe` (o `automacao_execucoes_extras` do plano anterior), 1:1 com `automacao_execucoes`:
  - `agente_id` e a versão do agente que rodou;
  - `analise` (jsonb: pontuação, flags com regra e motivo);
  - `acoes_propostas` e `acoes_executadas` (jsonb, com nível);
  - `estado_antes` e `estado_depois` (jsonb, só o que mudou);
  - tokens e custo ficam nas colunas que `automacao_execucoes` já tem.
- `ia_sugestoes`: ações em nível `sugerir` esperando uma pessoa.
  - Colunas: `execucao_id`, `agente_id`, `unit_id`, `lead_id`, `acao`, `parametros`, `motivo`, `status` (`pendente` | `aprovada` | `recusada` | `expirada` | `executada`), `decidido_por`, `decidido_em`, `expira_em` (timestamptz, default `now() + 24h`, configurável por agente).
  - Expira antes se: lead mudou de etapa/status (ganho/perdido/arquivado) ou outra pessoa já executou a mesma ação.
  - Ao aprovar, a ação roda pelo motor e grava o próprio rastro.

**Chave de IA (Opção B):**
- Se `unidade_configs` não existir, criá-la com `unit_id` (FK única para `units`) e `ia_api_key` (text, criptografado no servidor). A chave de criptografia vem de env var do servidor — a migração cria a estrutura, não a define.
- Se `unidade_configs` já existir, adicionar a coluna `ia_api_key`.

**Expiração de correção obrigatória:**
- Um `ia_modelo_versoes.obrigatoria = true` dá 7 dias para as unidades adotantes aceitarem.
- Um cron diário verifica: se a versão obrigatória tem mais de 7 dias e a unidade ainda não atualizou, marca o agente da unidade como `pausado` e registra `pausado_em` + `pausado_motivo`.
- O gestor da unidade vê o aviso e pode reativar o agente (voltando para `rascunho` para editar) ou adotar a nova versão.

Testes de banco (`tests/db/`):
- RLS por unidade;
- a unidade que adota lê o modelo e não o altera;
- o alcance do compartilhamento segue a ADR 0006;
- a trava de `executar` em ação ao paciente;
- a sugestão de outra unidade fica invisível;
- uma ação `enviar_modelo` proposta pelo agente cria `ia_sugestoes`, não envia mensagem.

---

### B2 — Montagem do contexto do agente

**Arquivo:** `src/lib/agentes/contexto.ts`

Função pura que monta o que o agente recebe em cada execução:
1. A configuração efetiva: o modelo adotado (na versão aceita), com as sobreposições da unidade aplicadas, ou o agente próprio.
2. As variáveis da unidade resolvidas (`{{unidade.nome}}`, `{{unidade.horario}}`…) a partir do banco.
3. As regras ativas e a lista de ações permitidas, com o nível de cada uma.
4. O conhecimento relevante para a conversa (B3).
5. As últimas N mensagens e o estado do lead (etapa, status, tags, campos), via `src/lib/automacoes-v2/contexto.ts`.

Testes em `tests/*.test.mjs`:
- uma sobreposição vence o modelo;
- uma sobreposição não permitida é ignorada;
- uma variável sem dado na unidade fica explícita como ausente, e não vazia em silêncio.

---

### B3 — Consulta ao conhecimento

**Arquivo:** `src/lib/agentes/conhecimento.ts`

- Busca por texto em `ia_agente_conhecimento` do agente efetivo (`to_tsvector('portuguese')` + `websearch_to_tsquery`), com top-k configurável.
- Para dados vivos da unidade (preço de um produto, horário de um dia, etapas do funil), oferecer **ferramentas de consulta** ao LLM, somente leitura e sempre filtradas pela unidade do agente.
- Busca vetorial (`pgvector` + embeddings) fica como evolução: só depois de confirmar a extensão no Supabase da VPS e se a busca por texto não bastar. Onde guardar a chave do provedor de embeddings é a mesma decisão da chave de IA (B6).
- **Anonimização:** antes de enviar ao LLM, o servidor substitui por marcadores (nome → `[PACIENTE]`, telefone/CPF/etc. → `[TELEFONE]`, etc.). Dados de saúde sensíveis (diagnóstico, gestação, condição clínica, alergia) dependem de parecer jurídico — por enquanto, removidos. O mapa de marcadores para dados reais fica só no servidor.

---

### B4 — Tela de agentes

**Arquivo:** `src/app/configuracoes/agentes/`

Para gestor/admin:
- **Lista de agentes** da unidade: tipo, status, origem (próprio ou modelo X vN), "N versões atrás" se for adotado.
- **Editor do agente**, em abas: Identidade, Instruções, Regras, Conhecimento, Ações (nível por ação), Funcionamento.
- **Aprovar:** só o agente aprovado roda. Editar um agente aprovado cria uma nova versão em rascunho, e a anterior continua rodando até a nova ser aprovada. Instruções centrais e texto de regras: bloqueados para edição local em modelo adotado.
- **Testar** antes de aprovar: roda o agente contra uma conversa escolhida, sem executar nada, e mostra análise, flags e ações que proporia.
- **Publicar como modelo** e escolher com quem compartilhar. O autor pode marcar uma versão como correção obrigatória.
- **Modelos disponíveis:** adotar, ver o que pode ser sobreposto, comparar e aceitar versões novas. O gestor do modelo vê quem não atualizou.

---

### B5 — Agente Monitor: execução

**Arquivo:** `src/lib/agentes/monitor/executar.ts`

`analisarConversa(conversaId, agente)`:
1. Montar o contexto (B2) e consultar o conhecimento (B3).
2. Chamar o LLM pedindo **saída estruturada**: pontuação (0–10), flags (cada uma com regra e motivo) e ações propostas (ação do motor + parâmetros + motivo).
3. Validar a saída. Descartar ação fora da lista permitida, parâmetro inválido ou lead de outra unidade, e registrar o descarte.
4. Para cada ação, conforme o nível:
   - `observar`: só registra;
   - `sugerir`: cria `ia_sugestoes` e notifica o responsável. A sugestão expira em 24h (configurável), ou antes se o lead mudar de etapa, status (ganho/perdido/arquivado) ou se outra pessoa já executou a ação;
   - `executar`: roda pelo motor V2.0-A (`acoes.ts`, com lock), guardando o antes e depois.
5. Gravar `automacao_execucoes` (`tipo_agente = 'monitor'`, tokens, custo) e `automacao_execucoes_detalhe`.

**Origem `"agente"` pela cascata:** toda execução que nasce de uma ação do agente carrega essa origem. Qualquer envio ao paciente nessa cadeia (`enviar_modelo`, gatilhos de `executar_fluxo`) vira sugestão, não saída direta.

Quando roda:
- **Gatilho:** mensagem nova na conversa, com o intervalo do agente como teto (não analisa a mesma conversa duas vezes no intervalo), mais uma varredura pelo cron para conversas paradas.
- **Fora da janela:** só regras de gravidade alta.
- **Limite de custo atingido:** não roda, e registra `pulado` com o motivo.

Regras iniciais sugeridas, para o primeiro agente Monitor da unidade Teste. Todas começam em `sugerir` ou `observar`.

| Regra | Gravidade | O que faz |
|-------|-----------|-----------|
| Tom inadequado | alta | notificar atendente e supervisor |
| Informação incorreta (preço, vacina, horário diferentes do banco) | média | notificar supervisor e sugerir a correção ao atendente |
| Paciente esperando há mais de 15 min | baixa | sugerir retorno |
| Primeiro atendimento sem perguntar nome ou necessidade | baixa | sugerir |
| Card na etapa errada para o que a conversa mostra | média | sugerir mover etapa |
| Campo obrigatório vazio que a conversa responde | baixa | sugerir preencher o campo |

---

### B6 — Provedor de IA e chave

**Arquivo:** `src/lib/ia/cliente.ts`

- Um cliente único para chamar o LLM, com provedor e modelo configuráveis por agente e registro de tokens e custo.
- **Chave por unidade, em tabela própria com valor criptografado** (Opção B). A chave de criptografia fica em variável de ambiente do servidor — nunca no código do app. O app nunca lê a coluna em texto plano.
- Sem chave configurada, o agente fica inativo e a tela diz por quê.

---

### B7 — Interface do Monitor no dia a dia

Para gestor/admin (`src/app/configuracoes/agentes/`, aba Monitor):
- **Sugestões pendentes:** aprovar ou recusar, em lote.
- **Histórico:** alertas e ações, com filtro por data, atendente, regra e gravidade, e **desfazer** nas ações executadas.
- **Pontuação** média por atendente (7/30 dias).
- **Custo** de IA por período.

Para o atendente:
- **No atendimento:** widget "Sugestões e alertas" da conversa aberta, para aprovar ou recusar com um clique.
- **Pontuação** pessoal (só a própria).

---

### B8 — Custo de IA

**Arquivo:** `src/lib/ia/custo.ts`

- Cada execução grava tokens e custo em `automacao_execucoes` (colunas da 159).
- Agregação por unidade, período e agente.
- Alerta em 80% do limite da unidade. Em 100%, corta as execuções não críticas: o Monitor só roda regras de gravidade alta, e o Assistente avisa que está limitado.

---

## Decisões resolvidas

1. **Chave de IA:** Opção B — tabela `unidade_configs` com coluna criptografada. Custo por unidade.
2. **O que um modelo permite sobrepor:** tom, janela e intervalo, ligar/desligar regra, reduzir autonomia de uma ação, acrescentar conhecimento local. Não pode: instruções centrais e texto das regras. Subir autonomia localmente: sim, por gestor/admin, ação por ação, com registro de quem subiu. O teto continua sendo a trava de "fala com o paciente".
3. **Recusar versão nova:** sem prazo. A unidade continua na versão antiga. A tela mostra "N versões atrás" e o gestor do modelo vê quem não atualizou. Exceção: o autor pode marcar uma versão como correção obrigatória — nesse caso a unidade tem 7 dias; depois, o agente dela é pausado (não atualizado à força).
4. **Validade de sugestão:** 24h, configurável por agente. Expira antes se o lead mudar de etapa, status (ganho/perdido/arquivado) ou se outra pessoa já fez a ação. Sugestão expirada não roda. Fica no histórico como `expirada`.
5. **Ações que falam com o paciente:** `enviar_modelo` e `executar_fluxo` ficam presas em `sugerir`. Toda execução que nasce de uma ação do agente carrega a origem `"agente"` pela cascata inteira. Qualquer envio ao paciente nessa cadeia vira sugestão. `notificar` fica livre (é interno). `aguardar` e `ramificar` não entram na lista de ações do agente.
6. **Anonimização para o LLM (proposta para o jurídico):**
   - Substituir antes de enviar: nome → `[PACIENTE]`, `[PESSOA_N]`; telefone/e-mail/CPF/RG/SUS/endereço/CEP → `[TELEFONE]`, `[CPF]`, etc.; data de nascimento → idade, se a regra precisar.
   - Manter: valores, vacinas, doses, datas de agendamento.
   - Dados de saúde sensíveis (diagnóstico, gestação, condição clínica, alergia): o jurídico decide — enviar com base legal e contrato com o provedor, ou remover.
   - Não enviar: anexos, áudios, imagens. Só texto.
   - Lado do provedor: contrato sem uso para treino e sem retenção. O mapa de marcadores para dados reais fica só no servidor.

## Critérios de pronto

- [ ] Migração aplicada no Teste, com casos em `tests/db/` (RLS, compartilhamento, trava de ação ao paciente)
- [ ] Gestor cria, testa e aprova um agente Monitor no Teste
- [ ] O agente consulta o conhecimento e lê preço e horário do banco, não de texto copiado
- [ ] O Monitor detecta tom inadequado e notifica atendente e supervisor
- [ ] Uma ação em `sugerir` aparece para o atendente, é aprovada e roda pelo motor V2.0-A com rastro
- [ ] Uma ação em `executar` roda sozinha e pode ser desfeita pela tela
- [ ] Mensagem ao paciente nunca sai sem aprovação, mesmo configurada como `executar`
- [ ] Agente aprovado no Teste é publicado como modelo e adotado por outra unidade de teste, com preço e horário dela
- [ ] Custo de IA é registrado e o limite corta as execuções não críticas
- [ ] Tudo atrás da flag por unidade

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
  fonte: string;  // item de conhecimento do agente usado
}

async function sugerirResposta(
  conversaId: string,
  unidadeId: string
): Promise<SugestaoResposta>
```

Fluxo:
1. Pegar últimas N mensagens da conversa
2. Montar o contexto do agente Assistente da unidade (B2: instruções, regras, conhecimento relevante, preço e horário lidos do banco)
3. Pedir ao LLM uma sugestão de resposta seguindo essa configuração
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
| 2 | V2.0-B | A configuração de agentes (instruções, regras, conhecimento, ações) é a base do agente assistente (E) |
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
| pgvector indisponível no Supabase | O conhecimento do agente começa com busca por texto (`to_tsvector`); vetor só depois de confirmar a extensão. |
| Agente de IA alterando dados errado | Ações só pelo motor V2.0-A, autonomia padrão `sugerir`, antes/depois gravado para desfazer, mensagem ao paciente sempre com aprovação. |
| Orçamento interativa quebrada no WhatsApp | Testar com user-agent real de WhatsApp. CSS mobile-first. |

---

# Decisões tomadas

| # | Decisão | Confirmação |
|---|---------|-------------|
| 1 | Motor híbrido (webhook + cron) | Confirmado |
| 2 | Agente Monitor com janela configurável | Confirmado |
| 3 | Base de conhecimento = configuração do agente; busca por texto primeiro, vetor depois (revisto em 08/12) | Confirmado |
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
