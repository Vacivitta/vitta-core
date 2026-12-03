# Plano de implementação: melhorias do diagnóstico

Exportado em 02/12/2026 do doc https://claude.ai/artifact/XMV7oD24LcjTApGT8ZXLUX (rev 14), com o estado atual no topo. A resposta ao diagnóstico está em https://claude.ai/artifact/Cadbwiij7NM8kuqjrbAhPC. O cruzamento com o plano Clint + HubSpot está na seção "Os dois planos juntos".

**Revisto em 03/12/2026** contra o código, as migrações e a produção (leitura). As correções ficaram marcadas neste texto; o que mudou de fato está em "O que mudou nesta revisão", no fim.

---

## Onde paramos (03/12/2026)

### Regra que vale para tudo
**Não mexer na configuração de Itu e Salto em produção.** Tudo é implementado e validado na unidade Teste. Na virada de chave (depois da Fatia 5) as duas unidades são configuradas de uma vez e já operam no novo modelo.

### PRs desta fase (Vacivitta/vitta-core)

Todas as PRs desta fase foram mescladas em 03/12/2026, na ordem 62 → 63 → 64 → 66 → 65 → 67.

| PR | Branch | O que é | Estado (03/12) |
| --- | --- | --- | --- |
| [62](https://github.com/Vacivitta/vitta-core/pull/62) | `fuso-tarefas` | Hora das tarefas no fuso de Brasília | Mesclada |
| [63](https://github.com/Vacivitta/vitta-core/pull/63) | `fatia-1-ajustes` | Fatia 1: ajustes rápidos | Mesclada |
| [64](https://github.com/Vacivitta/vitta-core/pull/64) | `fatia-2-desfechos` | Fatia 2: desfechos, arquivamento e ações de automação | Mesclada |
| [65](https://github.com/Vacivitta/vitta-core/pull/65) | `remover-vercel` | Remove o que sobrou da Vercel e do supabase.com | Mesclada |
| [66](https://github.com/Vacivitta/vitta-core/pull/66) | `remocao-empresas-tickets` | Remoção do módulo Empresas e Tickets (migração 156) | Mesclada |
| [67](https://github.com/Vacivitta/vitta-core/pull/67) | `corrige-contagem-objeto` | Corrige a contagem de `funnels.objeto` e documenta a 155 | Mesclada |

A 66 foi a única empilhada: a base dela era `fatia-2-desfechos`, e ela **continha** os três commits da 64 (`6e3788c`, `19f9ffd`, `79fac1f`). Antes de mesclar, a branch foi rebased sobre a `main` já com a 64 e a base da PR foi retargetada para `main` — a diferença de conteúdo ficou idêntica à original (só a base mudou), com 172 testes do app e os 38 de banco passando.

**Em curso (03/12/2026):** a **Fatia 3** (agendamento e comparecimento) está na branch `fatia-3-agendamento`, com a migração 157, a tela `/agendamentos` e a condição "Agendado para amanhã" da regra por tempo. Detalhe em "Fatia 3".

### Banco: migrações aplicadas em produção (03/12/2026)

As três foram aplicadas na VPS como `supabase_admin`, com `--single-transaction`, backup do dia confirmado e aprovação. Depois de cada uma: registrar a versão em `supabase_migrations.schema_migrations` e rodar `notify pgrst, 'reload schema'`.

**Ordem aplicada:** a 154 e a 155 foram **antes do deploy da PR 64** (o app novo lê `lead_eventos`, `motivo_perda_id` e `template_id`); a 156 foi **depois** do deploy da PR 66, porque a migração é destrutiva e o app novo precisa estar no ar antes (o app antigo quebraria). A ordem de aplicação em produção foi 154 → 155 → 156, todas com a versão registrada.

- `154_eventos_do_negocio.sql`: tabela `lead_eventos` (histórico de arquivar, desarquivar e trocar o motivo), trigger `fn_lead_evento_arquivo` e `mesclar_leads` recriada para levar os eventos. Entra na ordem pós-restore **depois da 153, antes da 156 e da 118** (a 147 está fora da ordem: a 156 apaga o que ela criou). CLAUDE.md, runbook e `ordem_pos_restore` já estão com essa ordem.
- `155_acoes_automacao.sql`: colunas `wa_timed_automations.motivo_perda_id` e `quote_automations.template_id` (FK com `ON DELETE SET NULL`). Não entra na ordem pós-restore — não recria função nem muda privilégio, e o dump do restore já traz as colunas (o mesmo caso da 136 e da 140).
- `156_remove_empresas_tickets.sql`: **remoção de empresas e tickets** (decisão de 02/12/2026). Apaga as tabelas `empresas`, `empresa_vinculos` e `tickets`; as colunas `wa_conversations.empresa_id` e `notifications.ticket_id`; as funções `fn_empresa_vinculo_unidade`, `fn_conversa_empresa`, `fn_ticket_consistente`, `fn_ticket_notifica`, `fn_funil_objeto_fixo` e `fn_lead_funil_negocio`; e o funil de ticket que sobrou (com as etapas e os motivos de perda dele, em cascata). `funnels.objeto` passa a aceitar só `negocio`; `unidade_modulos` fica com os quatro módulos que restam; `mesclar_leads` é recriada sem empresas e tickets. Entra na ordem pós-restore **depois da 154 e antes da 118**; a **147 sai** da ordem (reaplicá-la recriaria as tabelas que a 156 apaga). **MIGRAÇÃO DESTRUTIVA**: precisa de backup do dia e aprovação específica do Infra. Deploy do app **antes** dela.

**O que a 156 apagou em produção:** 1 empresa, 1 ticket e 1 funil de ticket — todos na unidade Teste (dados de teste da CS, sem valor de produção). Verificado depois de aplicar: as três tabelas não existem mais, `funnels` não tem nenhum funil de objeto diferente de `negocio`, `unidade_modulos` não tem linha de `empresas` nem `tickets`, e `mesclar_leads` continua sem privilégio de `anon` nem de `authenticated`.

**Numeração:** no plano original, a 154 era `mark_lost` e a 155 o histórico. Na implementação ficou o contrário (154 = histórico, 155 = ações). A **156** ficou com a remoção de empresas e tickets; as próximas fatias começam na **157** (Fatia 3) e **158** (Fatia 4). Confira `ls supabase/migrations` antes de numerar.

### O que a Fatia 2 entregou (PR 64)
- Arquivado como Spam, Fornecedor ou parceiro ou Funcionário não volta ao quadro com mensagem nova; os outros motivos desarquivam como antes.
- Regras de mover etapa pulam negócio arquivado.
- Histórico de arquivamento na ficha do lead (autor, motivo, data).
- Modelo (template) enviado não conta como "Atendente respondeu".
- Regra por tempo com ação **Marcar perdido** e motivo; pula ganho, já perdido e arquivado.
- Regras de orçamento: `archive` preservado ao salvar, linha "Orçamento expirado", modelo opcional por evento.
- Quadro: soltar em Ganho abre modal de valor (`GanhoModal`); o modal de Perdido tem "Não era negócio (spam, engano, fornecedor)? Arquivar".

Testado no ambiente de teste (tudo passou depois das correções), exceto **envio de modelo pelos eventos de orçamento**: o ambiente de teste não tem modelos da Meta nem token. Validar isso na unidade Teste depois do deploy.

### Achados para tratar nas próximas fatias
- A regra "Lead parado" só funciona com filtro de etapa (`filter_stage_id`), mas a tela deixa criar sem: `processLeadStuckStage` faz `if (!auto.filter_stage_id) return 0`, e `AutomacoesClient` salva `filter_stage_id: newFilterStageId || null`. Comportamento antigo; vale exigir a etapa na tela.
- O motivo de perda do seed "Não é cliente (erro, spam, fornecedor)" se sobrepõe à opção de arquivar. Na virada, tirar esse motivo dos funis de Itu e Salto e usar o arquivamento.
- O valor do desfecho (Fatia 2) nasce de `valor_negoiado ?? valor_proposta ?? valor_orcamentos`, e `valor_orcamentos` é a soma dos orçamentos **ativos** (`083`), não só dos aceitos — quem fecha o card pode ver um valor maior que o do orçamento aceito.

### Ambiente de teste descartável
- Resetar: `bash scripts/ambiente-teste/subir.sh resetar` (aplica todas as migrações da árvore atual).
- Rodar: `npm run dev:teste` (porta 3001). Usuários `gestor@teste.invalid` e outros; senha em `.env.ambiente-teste.local` (`AMBIENTE_TESTE_SENHA`).
- Conflito de porta: se a 54321 local estiver ocupada (ex.: container `supabase_kong_plataforma-licenciados` de outro projeto), o túnel falha e o login não funciona. Pare o outro container ou use outra porta temporariamente, sem commitar a troca.

### Ações externas pendentes (fora do código)
- [ ] Remover o projeto da Vercel ou desinstalar o app da Vercel no GitHub. Sem isso ele continua comentando nas PRs e recriando os environments (os 3 environments foram apagados em 02/12, mas a PR 65 ainda recebeu checks da Vercel).
- [ ] Apagar o projeto antigo do supabase.com (`kewupumnkvglodidwuqz`), depois de confirmar com a Infra.
- [x] Aplicar 154 e 155 em produção — feito em 03/12/2026, antes do deploy da PR 64.
- [x] Aplicar 156 (remoção de empresas e tickets) em produção — feito em 03/12/2026, depois do deploy da PR 66.
- [ ] Validar na unidade Teste o **envio de modelo pelos eventos de orçamento** (o ambiente de teste não tem modelos da Meta nem token).

### Remoção de empresas e tickets (decisão de 02/12/2026)
O módulo Empresas e Tickets saiu do produto. A PR 66 (branch `remocao-empresas-tickets`, mesclada em 03/12/2026) apagou as telas `/empresas` e `/tickets`, o modal de novo ticket, o seletor "Empresa do grupo" do chat, o botão "Abrir ticket" no cabeçalho da conversa, a opção "Funil de ticket" na tela de funis, as entradas do menu e o roteamento das notificações de ticket. A migração 156 apagou no banco as tabelas `empresas`, `empresa_vinculos` e `tickets`, as colunas `wa_conversations.empresa_id` e `notifications.ticket_id`, as seis funções da 147 e o funil de ticket que sobrou (1 na unidade Teste, com 3 etapas e 7 motivos de perda). `funnels.objeto` continua existindo — **17 lugares do app filtram funis por `objeto = 'negocio'`** (16 na `main` antes da PR 66, mais o `listFunnels` que ela somou), e uma função do banco lê a coluna: `abrir_negocio_da_mensagem` (152, recriada pela 153, que só aceita etapa de funil de negócio). Mas passa a aceitar só `negocio`. A 147 sai da ordem pós-restore.

**Confirmação no app implantado:** o manifesto de rotas do container em produção traz `/atendimento`, `/dashboard` e `/funil` — e nenhum `/tickets` nem `/empresas`. O bundle do servidor também não referencia `ticket_id`, `empresa_id`, `empresa_vinculos` nem a tabela `tickets`.

### Entregue em novembro e fora deste plano
O código de 13–25/11 (migrações 143–153) é de outra frente ("Fase 3·2", Clint + HubSpot) e este plano mal o cita. O que ficou de fora:
- **149**: a pessoa passou a morar no contato (o `LeadModal` grava nome/telefone/CPF/opt-in no contato; o banco espelha para o lead) e o opt-in/opt-out migrou para `contatos`. O plano assume a pessoa no lead — a Fatia 4 precisa considerar `GRANT UPDATE (tipo)` em `contatos`.
- **151**: `campos_lead.objeto` (negócio ou pessoa, imutável), `contatos.campos` e a tela "De quem é (da pessoa / do negócio)". O plano só conhece o modelo antigo de campo personalizado; a Fatia 3 (tipo `data_hora`) e a Fatia 4 ("Tipo de pessoa") precisam ser escritas contra esse estado.
- **150 + `43843d3`**: um contato pode ter vários negócios (telefone único no contato), e o webhook passa a **abrir negócio novo** em ganhos/perdidos, com 180 dias após o ganho. A Fatia 4 não cria a regra de recompra — ela **troca** uma regra já viva, e a tag "Recompra" ainda não existe.
- **153**: `mesclar_contatos` (negocios, dependentes, conversas e campos da pessoa vão para o mantido) e a tela "Mesclar com outra pessoa" na ficha do contato. O item 26 da tabela citava a 154 (que é `mesclar_leads`, de negócios) — corrigido.
- **`bcb2b8b`**: envio de orçamento com texto editável. **`54e5a03`**: coluna "Valor Unit." no PDF. Nenhum dos dois está registrado no plano.
- **143**: conexão pessoal (conversa de número pessoal visível só para a dona e o admin da marca, ADR 0007). O item 20 marca "Conexões de WhatsApp (API oficial)" como "sem mudança", mas a 143 construiu um modelo de privacidade a parte, sem linha no plano.
- **`/app/contatos/[id]`**: rota sem entrada no menu (só links profundos). Não há lista de contatos — o índice de pessoas é `/clientes`, que é por negócio.

### Entregue, mas inerte em produção
- **Conexão por QR Code**: o conector Evolution não está implantado e o módulo `qrcode` está **desligado por padrão** (`modulo_ativo` só liga `orcamentos`, `catalogo` e `campanhas`); `fn_exige_modulo('qrcode')` recusa qualquer `INSERT` em `conexoes` com `tipo='qrcode'` enquanto o módulo estiver desligado. Só o admin global mexe em `unidade_modulos`, então nenhuma unidade nova cria conexão por QR Code. A tela de conexões mostra "o conector ainda não está ligado neste ambiente". **Exceção em produção:** a unidade Teste tem `qrcode` ligado explicitamente (`unidade_modulos.ativo = true`), então o gatilho não a impede — o que segura é o conector não existir. As 2 conexões de produção são as duas `oficial`.
- **Grupos no Atendimento**: `GrupoView` só aparece em conversa com `tipo='grupo'`, e grupo só existe em conexão QR Code. Em produção (03/12): 2 conexões (ambas `oficial`), 4827 conversas, **0 de grupo**. O botão "Criar contato" a partir de participante de grupo e a função `participantesDoGrupo` (`src/lib/grupos.ts`) são inalcançáveis — **mas o resto do arquivo não é**: `corDoAutor`, `nomeDaConversa` e `telefoneDoParticipante` são usados em conversa individual (AtendimentoClient, lista de conversas, cabeçalho e perfil do autor).
- **"Funil de ticket (suporte)"** no dropdown de criar funil não era filtrado pelo módulo tickets: um gestor podia criar um funil de ticket com o módulo desligado. Removido junto com o módulo.
- **`qrcode.json` na raiz do repo** (`{"count":0}`, em UTF-16): resíduo de commit antigo, sem relação com as migrações 143–155. **Removido** (o arquivo também não era referenciado por nada do código).

### Próximo passo
**Fatia 3: agendamento e comparecimento** (detalhe abaixo), em branch nova a partir da `main` (a PR 64 já está mesclada), com migração 157.

**Decisões que a revisão de 03/12 deixou em aberto — como ficaram:**
- A 157 é o próximo número livre — **conferido**: a 156 é a última escrita e já foi aplicada em produção.
- Data com hora (campo `data_hora` × colunas `agendado_para`/`compareceu`): **decidido em 03/12/2026** — colunas fixas na mecânica + `funnels.config` para a apresentação e as regras + tipo `data_hora` em `campos_lead` para as outras datas com hora de cada unidade. Detalhe em "Fatia 3".
- Os prazos da recompra (7 dias pós-venda, 30 dias para reabrir perda, X dias para "Sem retorno") ainda são proposta, não decisão. **Atrasa a Fatia 4, não a Fatia 3.**

---

## Os dois planos juntos: diagnóstico × Clint + HubSpot

O plano Clint + HubSpot (47 itens e 9 tarefas de implantação, no painel https://claude.ai/artifact/DpNRH1kvs7HiP6q23K2Ckn, contagens de 19/11/2026) continua valendo. O diagnóstico mudou a ordem: **as 5 fatias P1 vêm primeiro**, e os itens do Clint + HubSpot que ainda faltam entram depois delas, exceto os que uma fatia já absorveu. Nada foi descartado.

### Ordem única de trabalho
1. **Fatias P1 (diagnóstico):** 1 e 2 feitas (PRs 62, 63 e 64); faltam 3, 4 e 5. Cada uma absorve itens do Clint + HubSpot (tabela abaixo).
2. **Virada de chave em Itu e Salto:** junta a configuração do diagnóstico com as tarefas de implantação 1, 4, 5, 6 e 7 do painel.
3. **Fase 3·3 do Clint + HubSpot (motor de fluxos):** itens 28 a 33. O motor novo precisa herdar o que as fatias puseram no motor atual: a ação "Marcar perdido" (Fatia 2), a condição "agendado para amanhã" (Fatia 3) e o modelo nas regras de orçamento (Fatia 2).
4. **Fila P2/P3 do diagnóstico, intercalada com o resto do Clint + HubSpot** (3·4, itens soltos, Comercial de licenças, fases 4 a 7). Onde um item P2 e um item do painel são o mesmo trabalho, vira uma entrega só (coluna "Junta com").

### Os 47 itens do painel e onde cada um ficou

Estados do painel em 19/11 (coluna 3, como o painel registrou); "Agora" diz o que mudou desde então ou em que etapa da ordem acima o item entra. Onde o painel e o código divergem, quem está certo é o código — sinalizado na coluna "Agora".

| # | Item (painel) | Estado em 19/11 | Agora | Junta com |
| --- | --- | --- | --- | --- |
| 1 | Testes de banco no CI | Em uso | Sem mudança. Fatia 2 ganhou os casos 360 e 370; a remoção de empresas e tickets ganhou o 380 | — |
| 2 | Registro de execução das automações | Em uso (orçamento não registrava) | Fatia 2: o envio de modelo das regras de orçamento passou a registrar. Mover e marcar perdido de orçamento pela função do banco (`execute_quote_automation`, 131) **ainda não registra** — ela só escreve `lead_stage_history`. A exceção é a expiração: o gatilho `fn_quote_expirado_automacao` (138) grava em `automation_runs` com `resultado` `etapa_movida`/`lead_perdido`/`pulado`/`falhou` | Fatia 3 ou motor 3·3 |
| 3 | Monitoramento de erros | Em uso | Sem mudança | — |
| 4 | Telefone normalizado e mesclagem | Em uso | Sem mudança | — |
| 5 | Campanhas agendadas e limite diário | Sem uso | Depois do P1 (piloto) | P2 #6 Campanhas recorrentes |
| 6 | Status ganho/perdido/aberto e motivos | Em uso | Base da Fatia 2 (modal de Ganho, Marcar perdido por tempo) | Fatia 2 ✔ |
| 7 | Arquivar lead | Em uso | Fatia 2: Spam/Fornecedor/Funcionário não voltam; histórico (migração 154) | Fatia 2 ✔ |
| 8 | Campos personalizados | Sem uso | Fatia 3 decide data com hora (campo `data_hora` ou colunas `agendado_para`/`compareceu`); Fatia 4 troca o campo "Tipo de pessoa" por coluna | Fatias 3 e 4 |
| 9 | Campos obrigatórios por etapa | Sem uso | Na virada (tarefa 4). "Exigir orçamento aceito" não é campo: vira código | P2 #3 Orçamento obrigatório |
| 10 | Tags no lead | Em uso | Fatia 4 usa a tag "Recompra" | Fatia 4 |
| 11 | Anexos na ficha | Sem uso | Sem mudança (combinar uso com as clínicas) | — |
| 12 | Dashboard pelo status | Uso não medido | Fatia 5 (fonte única de receita, filtro de período no Funil) | Fatia 5 |
| 13 | Importar e exportar leads | Uso não medido | Sem mudança | — |
| 14 | Notificações sem vazar entre unidades | Em uso | "Lead transferido" cria **duas** notificações, uma por unidade (`src/app/api/leads/transfer/route.ts`): a de destino ("transferido para sua unidade") e a de origem ("transferido para outra unidade"), ambas com `user_id = null`. Não vaza entre unidades — a política `notifications_select` (136) filtra por `unit_id` — mas o gestor da origem vê o nome do negócio e da unidade de destino | P2 #4 Notificações |
| 15 | Envio sem duplicar | Em uso | Sem mudança | — |
| 16 | Orçamento expirado dispara automação | Sem uso | Fatia 2: a linha "Expirado" apareceu na tela. Decidir na virada se Itu e Salto querem a regra | Fatia 2 ✔ + virada |
| 17 | Caixa de entrada de várias unidades | Em uso | Sem mudança | — |
| 18 | Unidade por aba e no login | Uso não medido | Sem mudança | — |
| 19 | Horário de atendimento e feriados | Em uso | O cadastro **já existe e é usado**: `/configuracoes/horario` lê e grava `horarios_atendimento` e `feriados` (migração 141). O que falta é o SLA usar isso (chegar na Fatia 5) | Fatia 5 + virada |
| 20 | Conexões de WhatsApp (API oficial) | Em uso | Sem mudança | — |
| 21 | Conexão por QR Code e grupos | Sem uso | Sem mudança (número da CS, tarefa 9) | — |
| 22 | Módulos ligáveis por unidade | Sem uso | Sem mudança | — |
| 23 | Empresas e tickets | Removido | **Removido do produto** (decisão de 02/12/2026). Migração 156 apaga as tabelas, colunas, funções e o funil de ticket; a 147 sai da ordem pós-restore | PR própria |
| 24 | Contato separado do negócio | Em uso | Base da Fatia 4 (coluna `tipo` em `contatos`) | Fatia 4 |
| 25 | Vários negócios por contato | Em uso | Fatia 4 muda a regra de recompra | Fatia 4 |
| 26 | Mesclar contatos | Uso não medido | Migração 153 (`mesclar_contatos`): os negócios, dependentes, conversas e campos da pessoa vão para o contato mantido — **não move funis**; a 154 recriou `mesclar_leads` (negócios) para levar o histórico | — |
| 27 | Mensagem após ganho recente fica no ganho | Em uso | Fatia 4 troca os 180 dias fixos por prazos do funil (7 dias pós-venda, 30 para reabrir perda) | Fatia 4 |
| 28 | Motor novo rodando as 3 telas | Falta | Depois do P1 e da virada | — |
| 29 | Gatilho por etapa e por data, espera, tarefa | Falta | Depois do P1. O gatilho por data usa a data do agendamento da Fatia 3 e o campo "próxima dose" | — |
| 30 | Condições, horário, aguardar resposta | Falta | Depois do P1. Depende do horário cadastrado (item 19) | — |
| 31 | Ações novas (tag, campo, responsável, notificar, ganho/perdido) | Falta | **Parcial:** "Marcar perdido" com motivo já existe na regra por tempo (Fatia 2). O resto fica para o motor | — |
| 32 | Retomada e agendador a cada minuto | Falta | Depois do P1. O D-1 da Fatia 3 funciona com a regra por tempo de hora em hora | — |
| 33 | Editor visual, versões, modo de teste | Falta | Depois do P1 | — |
| 34 | Modelos de unidade e clonar unidade | Falta | Depois do P1. Útil na virada para copiar a configuração do Teste | — |
| 35 | Catálogo de serviços com tipos | Falta | Depois do P1 | P2 #7 (modelo de PDF pela vacina) |
| 36 | Anonimizar contato (LGPD) | Falta | Depois do P1 | P2 #8 (mesmo parecer LGPD) |
| 37 | Só os meus negócios | Falta | Depois do P1 | P2 #5 (filtro "Minhas") |
| 38 | Notificações: atribuído, etapa parada, tarefa vencendo | Falta | Depois do P1 | P2 #4 Notificações |
| 39 | Campanhas segmentadas | Falta | Depois do P1 | P2 #6 Campanhas recorrentes |
| 40 | Saúde dos modelos de mensagem | Falta | Depois do P1. Fica mais importante: Fatias 2 e 3 dependem de modelos aprovados | — |
| 41 | Entrada de interessados (formulário/webhook) | Falta | Comercial de licenças, depois do P1 | — |
| 42 | Checagem de cidade já vendida | Falta | Idem (falta a lista de cidades) | — |
| 43 | Webhook para o VittaMaster | Falta | Idem | — |
| 44 | Formulários, base de conhecimento, pesquisa, portal | Falta | Fase 4, depois | P2 #10 Ajuda (parte) |
| 45 | Agendador por link, previsão, painéis, metas | Falta | Fase 5, depois. A Fatia 5 cobre só a medição básica | Fatia 5 (parte) |
| 46 | Pedidos, contratos, cobrança, e-mail | Falta | Fase 6, depois | — |
| 47 | IA copiloto e agentes | Falta | Fase 7, depois | P2 #11 MCP e #12 Copiloto |

### As 9 tarefas de implantação do painel

| # | Unidade | Tarefa | Agora |
| --- | --- | --- | --- |
| 1 | Itu, Salto e Comercial | Horário de atendimento e feriados | Na virada (Fatia 5 usa no SLA). Pede o horário real de cada unidade |
| 2 | Itu e Salto | Campos "próxima dose" e "vacina de interesse" | Depois da Fatia 3, para o gatilho por data do motor 3·3 |
| 3 | Comercial | Campos do candidato | Fora do congelamento de Itu e Salto, mas a unidade Comercial espera decisão da gestão |
| 4 | Itu, Salto e Comercial | Campos obrigatórios das etapas | Na virada |
| 5 | Itu e Salto | "Conversa resolvida → Finalizados" | Na virada: passa para "não mover" (é o P1 "Resolver ≠ Ganho") |
| 6 | Itu | "Orçamento recusado → Perdido" sem motivo | A Fatia 2 corrigiu a tela que apagava a ação: na `main`, `initQuoteRows` trocava `archive` por `none` e o `payload` mandava `action: 'none'` para `send_template`; a 64 preserva a ação e o modelo. Na virada, revisar a regra: o motivo gravado é o texto que o paciente escreveu ao recusar |
| 7 | Salto | Regras de orçamento aceito e recusado | Na virada, igual ao Teste (Aceito → "Aceito, a agendar", com modelo opcional) |
| 8 | Comercial | Automações do Funil Licenças | Junto com os itens 41 a 43, depois do P1 |
| 9 | CS | Criar unidade, QR Code e Tickets | Sem mudança; independe do diagnóstico |

---

## Resumo

Os P1 do diagnóstico viraram 5 fatias de código em 6 semanas (até meados de janeiro de 2027), mas **não uma PR por fatia**: a Fatia 1 saiu em duas (62 e 63) e há duas PRs fora das fatias (65, remoção da Vercel; 66, remoção de empresas e tickets). Depois vem a virada de chave: a configuração de Itu e Salto para o novo modelo. As migrações já escritas vão do **154 ao 156** (154 e 155 são da Fatia 2; a 156 é a remoção) e as três já estão aplicadas em produção; as próximas fatias começam na **157** (Fatia 3) e **158** (Fatia 4).

- **Virada de chave:** Itu e Salto não serão configuradas até a Fatia 5 terminar (decisão de 02/12). Tudo é preparado e validado na unidade Teste. Na virada, as duas unidades são configuradas de uma vez e já operam no novo modelo.
- **Fatia 1, fuso e ajustes rápidos:** feitas e mescladas (PRs 62 e 63). Não precisa de ajuste de dados: só existem 8 tarefas em produção, todas com prazo no passado (conferido em 03/12).
- **Fatia 2:** feita e mergeada (PR 64), com as migrações 154 e 155 aplicadas em produção.
- **Remoções:** PR 65 (Vercel) e PR 66 (Empresas e Tickets, migração 156) — as duas mergeadas e a 156 aplicada.
- **Fatias 3 a 5:** cada uma depende da anterior. Depois do agendamento, vem o tipo de pessoa e a recompra, e por fim a medição.
- **P2 e P3** entram depois, numa fila priorizada, sem data fixa.

Cada fatia é testada primeiro na unidade Teste e só depois liberada para Itu e Salto.

## Como cada entrega é feita

Toda fatia segue os mesmos passos. Nenhuma mudança vai para Itu e Salto sem passar pelo Teste e sem aprovação.

1. Branch a partir da `main` e uma PR por fatia (a Fatia 1 acabou em duas: 62 e 63). O CI roda typecheck, lint, `npm test` e os testes de banco.
2. Regra nova de negócio fica numa função pura em `src/lib/`, com teste em `tests/*.test.mjs`. Migração que muda RLS, privilégios ou travas ganha um caso em `tests/db/`.
3. Migração nova é revisada e aplicada pela Infra na VPS, com aprovação explícita e backup do dia confirmado. Função `SECURITY DEFINER` nova ou recriada entra na ordem pós-restore — e, se ela **recria** uma função ou view que já está na lista, a ordem muda (`ordem_pos_restore` no `tests/db/run.sh`, que confere que este texto, o CLAUDE.md e o runbook trazem a mesma sequência).
4. O deploy sai pelo merge na `main`, que gera a imagem e o Coolify publica.
5. A configuração é feita no Teste, que é validado com um card de ponta a ponta. Depois a mesma configuração é replicada em Itu e Salto, com aprovação.
6. Cada fatia gera uma nota curta de "Novidades" para a equipe.

## Cronograma

As fatias 2, 3 e 4 se sobrepõem em uma semana: enquanto uma é validada no Teste, a próxima começa. O prazo de 45 dias conta a partir de 03/12. As semanas de Natal e Ano-Novo podem empurrar as fatias 3 e 4.

| Semana | Fatia |
| --- | --- |
| 1 | Fatia 1: fuso e ajustes rápidos (feita) |
| 2–3 | Fatia 2: desfechos e automações (feita, PR 64) |
| 3–4 | Fatia 3: agendamento e comparecimento |
| 4–5 | Fatia 4: tipo de pessoa e recompra |
| 6 | Fatia 5: medição |
| depois | Virada de chave em Itu e Salto |

## Fatias P1 em detalhe

Cada fatia diz o que muda, onde mexe e quando está pronta. Os arquivos citados são o ponto de partida, conferidos no código em 02/12.

### Virada de chave: configuração de Itu e Salto (depois da Fatia 5)

- Automações de WhatsApp: "Conversa resolvida" passa para "não mover". "Mensagem enviada" também não move mais.
- Funil: etapa Perdido com resultado perdido. SLA desligado nas etapas de resultado. Motivos de perda iguais aos do Teste (sem o "Não é cliente", que vira arquivamento).
- Filas Interna, Financeiro/Fornecedores e Parcerias. Horário real de cada unidade.
- **Pronto quando:** um "Resolver" em Itu fecha a conversa e o card continua na etapa em que estava.
- **Até a virada:** Itu e Salto seguem como estão. Não editar regras de orçamento lá antes do deploy da Fatia 2, porque a tela antiga apaga a ação ao salvar: na `main`, `initQuoteRows` converte `archive` em `none` e o `payload` manda `action: 'none'` sempre que a ação é `send_template` (a PR 64 conserta os dois). A virada inclui um roteiro passo a passo e uma nota de "Novidades" para a equipe.

### Fatia 1: fuso e ajustes rápidos (feita: PRs 62 e 63)

- **Fuso:** helpers `inputBRParaISO` e `isoParaInputBR` em `src/lib/datas-br.ts`, com teste. Tela do lead, Agenda e agendamento no chat gravam no fuso de Brasília; tarefas, painel, lembrete e Atendimento exibem a hora de Brasília.
- **Seletor de hora:** `DateTimePicker.tsx` aceita a hora digitada (helper `lerHora` em `src/lib/hora.ts`, que entende "16", "16:30", "16h30", "1630", "9.15") e tem **cinco** atalhos: 08h, 09h, 10h, 14h e 16h (`HORARIOS_RAPIDOS`). Continua emitindo o string local `yyyy-MM-ddTHH:mm`.
- **Salvamento nos funis:** `FunisConfig.tsx` mostra "Salvo" ou o erro. Etapa de resultado não aceita SLA, e o card ganho não fica vermelho.
- **Perfil Atendente:** custo e margem escondidos em Produtos e no orçamento.
- **Pronto quando:** tarefa criada para 16h aparece 16h no card, na Agenda e no lembrete, mesmo com o navegador em outro fuso.
- **Ponto de atenção (não é bug, mas é um contrato):** o seletor devolve o que o usuário digitou como hora de parede, e quem decide se isso é Brasília ou hora do navegador é quem grava (`inputBRParaISO`). O `DateTimePicker` faz as contas com `new Date(...)` do navegador, então ele serve para *mostrar* um instante já gravado, mas não sabe convertê-lo. Quem edita uma tarefa existente passa o instante por `isoParaInputBR` antes de jogar no seletor (Agenda, linha 651). Se algum dia um lugar novo preencher o seletor com um `Date` cru, ele grava a hora do navegador como se fosse de Brasília.

### Fatia 2: desfechos e automações (feita: PR 64)

Ver "O que a Fatia 2 entregou" no topo. Migrações reais: 154 (histórico/eventos) e 155 (ações de automação).

- **Pronto quando:** no Teste, um card parado X dias vai sozinho para Perdido "Sem retorno", e um contato arquivado como Fornecedor manda mensagem e não volta ao funil. (Validado no ambiente de teste.)

### Fatia 3: agendamento e comparecimento (semanas 3 e 4) — implementada na branch `fatia-3-agendamento`

- **Data com hora (decidido em 03/12/2026):**
  - **Mecânica em colunas fixas no negócio:** `leads.agendado_para timestamptz` e `leads.compareceu boolean` (migração 157). O lembrete D-1, a lista do dia e as métricas leem a coluna — com índice, faixa de data e fuso do Brasil, o que o `jsonb` dos campos não dá barato.
  - **Apresentação e regras configuráveis por funil:** `funnels.config jsonb`, com o rótulo que o gestor quiser ver ("Agendado para", "Próxima dose"), a etapa que recebe o negócio agendado, a etapa de retorno quando o paciente não compareceu, se o comparecimento é obrigatório e a antecedência do lembrete.
  - **E o tipo `data_hora` em `campos_lead` mesmo assim**, para as *outras* datas com hora de cada unidade — é a tarefa 2 do plano de implantação (Itu e Salto pedem "próxima dose" e "vacina de interesse"). `data_hora` é tipo novo no CHECK de `campos_lead.tipo` **e** na validação `campo_valor_valido` (129).
  - O CHECK de `campos_lead.tipo` (129) aceita hoje **nove** tipos — `texto`, `numero`, `data`, `selecao`, `multipla`, `sim_nao`, `telefone`, `email` e `moeda`. Uma revisão anterior deste plano listava sete (esquecia `telefone` e `email`).
- **Botão "Agendar" no chat:** o painel de contexto do negócio ganhou o cartão de agendamento (data e hora, comparecimento) e o botão "Agendar" (antes era "Agendar tarefa", que segue indo para a Agenda de tarefas). Grava `agendado_para` e move o card para a etapa de agendamento configurada no funil.
- **Comparecimento:** "Compareceu?" no chat e na lista do dia. **Sim** abre o modal de desfecho (`GanhoModal`, Fatia 2) e leva o card a Ganho com o valor informado; **Não** devolve o card para a etapa de retorno do funil.
- **Lista do dia do Atendente:** nova tela `/agendamentos` (menu "Agendamentos") com os retornos de hoje e de amanhã e as ações "Responder agora", "Retornar hoje", "Confirmar amanhã" e "Compareceu?".
- **Lembrete D-1:** condição nova na automação por tempo, `agendado_amanha`, que envia um modelo (reusar `src/lib/automacoes/enviar-modelo.ts`). A antecedência vem da configuração do funil (padrão: um dia antes) e o dia é calculado no fuso da unidade (`units.fuso`), nunca no do servidor.
- **Onde está:** migração `157_agendamento.sql`; regras puras em `src/lib/agendamento.ts` (com teste em `tests/agendamento.test.mjs`); tela de configuração em `src/app/configuracoes/funis/FunisConfig.tsx` (seção "Agendamento"); chat em `src/app/atendimento/AtendimentoClient.tsx`; lista do dia em `src/app/agendamentos/`.
- **Pronto quando:** aceitar um orçamento, agendar pelo chat, receber o D-1 e marcar "Compareceu: Sim" leva o card a Ganho com o valor do orçamento, sem arrastar nada.

**Falta na Fatia 3 (não bloqueia a virada, mas anota):**
- O lembrete D-1 usa a reserva por alvo da regra por tempo (migração 137), que é **permanente por negócio**: um paciente que é reagendado **não** recebe um segundo lembrete na nova data (a reserva devolve "pulado" e nem aparece em `automation_runs`). Para o D-1 valer a cada agendamento, a chave da reserva precisa considerar a data do agendamento.
- A regra por tempo roda de hora em hora e leva no máximo 50 negócios por rodada: uma fila grande leva mais de uma hora para limpar.
- A lista do dia não tem paginação nem filtro por responsável (hoje são os agendamentos da unidade).
- Validar na unidade Teste: agendar pelo chat, receber o D-1 (o ambiente de teste não tem modelo da Meta nem token — como na Fatia 2) e marcar comparecimento.

### Fatia 4: tipo de pessoa e recompra (semanas 4 e 5)

- **Tipo de pessoa:**
  - Coluna `tipo` em `contatos` (migração 158), com Paciente como padrão. Telefone de usuário da equipe vira Interno.
  - Mensagem de contato que não é Paciente vai para a fila do tipo, sem abrir negócio.
  - Botão "Mudar tipo" na conversa.
  - O campo personalizado "Tipo de pessoa" do Teste é substituído pela coluna. Ele existe hoje em `campos_lead` com `objeto = 'contato'` e tipo `selecao` (migração 151), junto do "Conferencia pessoa"; a migração 158 tem de substituir um e manter o outro.
- **Recompra:**
  - Os prazos saem das constantes globais (`DIAS_ATENDIMENTO_APOS_GANHO` = 180 e `DIAS_GANHO_NO_QUADRO` = 7) e passam a ser colunas do funil.
  - Ganho há até 7 dias ou com agendamento futuro vira pós-venda. Perdido há até 30 dias reabre o negócio e registra "Reaberto". Nos outros casos abre um negócio novo com a tag "Recompra".
  - Atenção à regra nova da Fatia 2: arquivado como Spam/Fornecedor/Funcionário fica no negócio arquivado (`arquivadoForaDoFunil` em `src/lib/negocios.ts`).
- **Testes:** cada linha da regra vira um caso em `tests/negocios.test.mjs`.
- **Pronto quando:** o CEO manda mensagem e não aparece no funil, e um paciente perdido há 10 dias volta para o mesmo card.

### Fatia 5: medição (semana 6)

- **Fonte única de receita:** o valor ganho passa a ser o informado no desfecho (`lead_negotiation.valor_negoiado`, gravado pelo `GanhoModal`). Hoje cada tela tira o valor de um jeito: o quadro usa `valor_negoiado ?? valor_proposta ?? valor_orcamentos` (soma dos orçamentos **ativos**, não só dos aceitos) e o Dashboard soma o `total_calculado` do orçamento **aceito** mais recente de cada ganho (`src/lib/dashboard/negocios.ts`, `valorGanho`). Funil e Dashboard passam a ler o mesmo campo. **Não existe tela de "relatório"** no app hoje (a exportação CSV sai sem valor), então essa parte da Fatia 5 é criar o que não existe, não ligar o que já existe.
- **Filtro de período no Funil**, igual ao do Dashboard. Indicadores "% de ganhos com orçamento" e "ganhos sem orçamento" para o gestor.
- **SLA em horário comercial**, usando `horarios_atendimento`. O SLA estourado gera notificação ao responsável.
- **Status "Visualizado":** a página pública (`orcamento/ver/[token]/page.tsx`) deixa de marcar na renderização do servidor e passa a marcar por uma chamada do navegador. Assim a prévia de link do WhatsApp não conta como visualização.
- **Pronto quando:** o Dashboard de dezembro mostra a mesma receita que o Funil mostra nos mesmos cartões, e um orçamento enviado fica "Enviado" até o paciente abrir.

## Depois do P1: P2 e P3

Os itens P2 e P3 entram nesta ordem quando os P1 estiverem em uso. Tamanho estimado: P = até 2 dias, M = até 1 semana, G = mais de 1 semana.

| Ordem | Item | O que fazer | Tam. | Depende de |
| --- | --- | --- | --- | --- |
| 1 | Busca | Extensão `unaccent` e uma função de busca única. Telefone só por dígitos. Mostrar em qual campo achou. Avisar de duplicidade ao criar contato | M | — |
| 2 | Preço rápido | Botão "Enviar preço" no chat: escolhe a vacina, monta a mensagem e cria o orçamento. Base: `NovoOrcamentoRapido` | M | Fatia 2 |
| 3 | Orçamento obrigatório | Agendado e Ganho só com orçamento aceito. Ganho sem orçamento exige valor e motivo e entra num relatório | M | Preço rápido |
| 4 | Notificações | "Lead transferido" só na unidade de destino. Novos avisos: conversa atribuída, orçamento vencendo, tarefa vencendo, falha de envio. Preferências por usuário | M | Fatia 5 (SLA) |
| 5 | Atendimento | Abas "Aguardando resposta", "Aguardando cliente" e "Encerradas". Prévia legível de campanha e áudio. Filtro "Minhas" e avatar do responsável | M | — |
| 6 | Campanhas recorrentes | Aniversário e confirmação, registradas no histórico do card | M | Fatia 3 (D-1) |
| 7 | Orçamento: link e PDF | Tirar o selo "Visualizado" da tela do paciente. "Tenho dúvidas" no lugar de "Recusar". Doses e duas condições de pagamento (o "pacote" já existe). Modelo de PDF pela vacina. Data, número e atendente no PDF | G | — |
| 8 | Contato único entre unidades | Contato da organização, negócio da unidade. Aviso de negócio aberto na outra unidade. Relatório de duplicados | G | Parecer LGPD |
| 9 | Margem de contribuição | Impostos, insumos e comissão configuráveis, com alerta de margem mínima. A taxa da forma de pagamento já existe | M | Percentuais do contador |
| 10 | Ajuda | "?" nos botões críticos, guia das etapas, "Relatar problema" (a tela de erros já existe) e "Novidades" | M | Fatias 1 a 5 |
| 11 | MCP de leitura | Acesso só leitura, por usuário e respeitando os perfis | G | Parecer LGPD |
| 12 | Copiloto de IA | Resumo da conversa e sugestão de resposta, sempre enviada por uma pessoa | G | MCP + LGPD |

## Riscos e aprovações

O maior risco é mudar o comportamento do funil com a equipe em operação. Por isso cada fatia passa pelo Teste e é liberada com uma nota de "Novidades".

| Risco | Efeito | Como evitar |
| --- | --- | --- |
| Editar regras de orçamento antes do deploy da Fatia 2 | A tela antiga apaga a ação "Marcar perdido" ao salvar | Não salvar regras de orçamento em Itu e Salto até a PR 64 estar em produção |
| Desligar "Resolver → Finalizados" | Cards que antes "sumiam" ficam no funil | Avisar a equipe no mesmo dia e ensinar o modal de desfecho (Fatia 2) |
| Ganhos antigos sem orçamento | O histórico continua inflado (283 em Salto e 212 em Itu em 03/12: ganhos não arquivados sem orçamento **aceito**; com arquivados, 326 e 212) | Decisão da gestão: manter ou reclassificar em lote, com migração aprovada |
| Inatividade marcando Perdido em massa | Na primeira execução, muitos cards antigos podem cair de uma vez | Ligar primeiro no Teste e começar com prazo longo (ex.: 30 dias) |
| Mudança na regra de mensagem nova | Mensagem vai para o negócio errado | Uma linha de teste por regra em `tests/negocios.test.mjs` |
| Dependência de um só dev | Atraso ou parada | Documentar acessos e o processo de migração para uma segunda pessoa |

**Precisam de aprovação:**

- [ ] Data da virada de chave em Itu e Salto.
- [ ] Cada migração (154 em diante), aplicada pela Infra com backup confirmado.
- [ ] Destino dos ganhos antigos sem orçamento.
- [ ] Prazos da recompra e da inatividade: 7 dias de pós-venda, 30 dias para reabrir perda, X dias para "Sem retorno".
- [ ] Parecer LGPD antes do contato único, do MCP e da IA.

---

## O que mudou nesta revisão (03/12/2026)

Conferido contra o código das branches `fuso-tarefas`, `fatia-1-ajustes`, `fatia-2-desfechos`, `remover-vercel` e `remocao-empresas-tickets` (todas mescladas em 03/12/2026), contra as migrações 001–156 e contra a produção (somente leitura).

**Corrigido (o texto estava errado):**

| Onde | Estava | Agora |
| --- | --- | --- |
| Banco: 154 | "depois da 147 e antes da 118" | "depois da 153, antes da 156 e da 118" — a 147 **não está** na ordem (a 156 apaga o que ela criou). O cabeçalho da própria 154 e o runbook já diziam certo; só este plano divergia |
| Banco: ordem de aplicação | "Aplicar antes do deploy da PR 64" para as três | 154 e 155 antes do deploy da PR 64; **156 depois** do deploy da PR 66 (é destrutiva) |
| Remoção de empresas e tickets | "12 lugares do app e funções do banco filtram por ela" | 17 lugares (16 na `main` antes da PR 66 + o `listFunnels` que ela somou) e 1 função do banco (`abrir_negocio_da_mensagem`) — que **valida** a etapa, não filtra uma lista |
| Grupos no Atendimento | "`src/lib/grupos.ts` inteiro são inalcançáveis" | Só `participantesDoGrupo` é; `corDoAutor`, `nomeDaConversa` e `telefoneDoParticipante` são usados em conversa individual |
| Grupos no Atendimento | "4819 conversas, todas individuais" | 4827 (03/12), 0 de grupo |
| Item 19 (horário) | "Sem uso; cadastro na virada" | O cadastro **existe e é usado** (`/configuracoes/horario`, migração 141, com `horarios_atendimento` e `feriados`); falta o SLA ler |
| Item 26 (mesclar contatos) | "`mesclar_contatos`, funis e dependentes" | Move negócios, dependentes, conversas e campos — **não move funis** |
| Item 2 (registro) | "mover e marcar perdido de orçamento ainda não registram" | `execute_quote_automation` (131) não registra mesmo, mas o gatilho de expiração (138) **registra** em `automation_runs` |
| Resumo | "5 fatias, cada uma com sua PR; migrações começam no 154" | A Fatia 1 saiu em duas PRs (62 e 63), há duas PRs fora das fatias (65 e 66) e as migrações vão do 154 ao 156 |
| Fatia 1 | atalhos "9h, 14h, 16h" | São **cinco**: 08h, 09h, 10h, 14h, 16h (`HORARIOS_RAPIDOS`); o parser é `src/lib/hora.ts` |
| Fatia 5 | "que vem do orçamento aceito… Funil, Dashboard e **relatório** passam a ler o mesmo campo" | O quadro usa `valor_negoiado ?? valor_proposta ?? valor_orcamentos` (orçamentos **ativos**) e o Dashboard soma o `total_calculado` do orçamento **aceito** mais recente (`src/lib/dashboard/negocios.ts`) — são duas fontes diferentes; e **não existe tela de relatório** no app (a exportação CSV sai sem valor) |
| Riscos | "317 em Salto, 207 em Itu" | 283 e 212 (ganhos não arquivados sem orçamento aceito), medido em 03/12 |
| Conflitos entre PRs | só 62×64 e 64×65 | Faltavam 62×66, 63×66 e 65×66 — os dez pares mesclam limpos |
| Item 14 (notificações) | "ainda sai em dobro" | São duas notificações, uma por unidade; não vaza, mas a origem vê o nome da unidade de destino |

**Ajustado (o texto estava certo, faltava o porquê):**

- Módulo `qrcode`: o plano dizia "desligado por padrão" sem dizer que a **unidade Teste o tem ligado** em produção — o gatilho não a impede; o que segura é o conector não existir.
- `data_hora` (Fatia 3): não existe no CHECK de `campos_lead.tipo` — é tipo novo na tabela **e** em `campo_valor_valido` (129).
- "Tipo de pessoa" (Fatia 4): existe hoje como `campos_lead` com `objeto = 'contato'`, tipo `selecao` (151), junto do "Conferencia pessoa".
- Fuso (Fatia 1): o `DateTimePicker` trabalha com hora do navegador; quem decide Brasília é quem grava (`inputBRParaISO`). Um lugar novo que preencher o seletor com um `Date` cru grava a hora errada.
- Valor do desfecho: `valor_orcamentos` soma orçamentos **ativos** (083), então o valor padrão do modal pode ser maior que o do orçamento aceito.

**Conferido e mantido como estava:** as seis funções da 147 e o funil de ticket que a 156 apaga (1 na Teste, 3 etapas, 7 motivos de perda); as regras de arquivamento da Fatia 2; o `fn_exige_modulo` e as políticas de `unidade_modulos`; a ordem pós-restore (`ordem_pos_restore` do `tests/db/run.sh`, CLAUDE.md e runbook, com a 154 e a 156 e sem a 147); a empilhagem real da 66 sobre a 64; o caso de teste 380 da remoção; e o seed "Não é cliente (erro, spam, fornecedor)".
