# VittaDesk 2.0 — Auditoria e plano de correção

> 11/12/2026. Revisão do que subiu para a `main` entre `737f0ce` (08/12) e `f4f1ce1` (10/12): 32 commits, 126 arquivos, cerca de 10 mil linhas, quase tudo sem PR. Base: leitura do código, comparação com `docs/vittadesk-2-0-plano.md` e conferência somente leitura da produção.
>
> **Veredito:** nenhuma fase da V2 está pronta para uso em produção. A V2.0-A é a mais adiantada, mas tem defeitos que impedem ligar a flag. B, C e D estão implementadas pela metade e com falhas de segurança. E e F não começaram.

## 1. Estado da produção (10–11/12)

| Item | Estado |
|------|--------|
| App | Imagem `latest` de 10/12, com todo o código da V2 |
| Migrações aplicadas | até a 156, mais a 159 (versão **antiga**; o arquivo foi editado depois). **157, 160–166 não aplicadas** |
| Flags | `AUTOMACAO_V2_ATIVA` só na unidade Teste. `IA_ATIVA` em nenhuma |
| Fluxos V2 | 0 fluxos, 0 execuções |
| Crons novos (`07-crons-v2.sql`) | não criados |

**O que isso quebra hoje, para todas as unidades:**
- A página do orçamento do paciente abre sem o orçamento: o `orcamento.js` cai no login. **Corrigido na PR 72.**
- O status do orçamento não grava ao copiar o link, ao enviar pelo WhatsApp e ao criar um orçamento: três chamadas recebem 400. **Corrigido na PR 72.**
- A tela `/agendamentos` e tudo o que lê `leads.agendado_para` falham, porque a 157 não está no banco. Isso vem da Fatia 3, não da V2, mas está no ar.
- Tudo o que depende das tabelas da 160–166 (agentes, campanhas, webhook de fluxo) quebra no primeiro uso.

**Processo:**
- O push direto na `main` sobe para produção sem CI. O lint da `main` está vermelho (dois erros em `FluxosClient.tsx`).
- O "fix" do Turbopack (`NEXT_TURBOPACK=0`) não tem efeito no Next 16.

## 2. Situação por fase

### V2.0-A — Motor de automação

**Existe e funciona:**
- engine, condições, lock, espera que retoma de onde parou, corte de loop e guardas de arquivado e ganho;
- `ramificar`, que agora roda o ramo escolhido;
- telas de fluxo;
- cron com `CRON_SECRET`;
- com a flag desligada, o motor novo não faz nada.

**Defeitos:**
1. **A 159 foi editada depois de aplicada.** O CHECK de gatilhos da produção não aceita `mensagem_enviada`, `lead_ganho`, `lead_perdido` e `lead_reaberto`. Nem o arquivo atual aceita `webhook` e `tarefa_reaberta`, que estão nos tipos.
2. **O despacho feito pelo navegador nunca executa.** `leads.ts`, Agenda e TarefasPanel chamam `despacharEvento` com o cliente do navegador, que não tem permissão em `automacao_locks`. Resultado: `trava_ativa`, sem rastro. Afeta `lead_criado`, `ganho`, `perdido`, `reaberto`, `etapa_movida` manual, arquivar e tarefas.
3. **Com a flag ligada, os dois motores rodam juntos.** O motor antigo não olha a flag. `moverLeadDeEtapa` despacha de novo com profundidade 0, então a cascata escapa de `PROFUNDIDADE_MAXIMA`.
4. **As ações novas furam as regras de status:**
   - `reabrirLead` grava `status` direto, em vez de passar por `reabrir()`;
   - `marcar_perdido` e `abrir_ganho` mexem em negócio ganho;
   - `abrir_perdido` aparece duplicado no `switch`.
5. **Gatilho `webhook` impossível**, por quatro motivos:
   - o CHECK não aceita o gatilho;
   - `gerar_webhook_token` está fechada para `authenticated` e chama `gen_random_bytes` sem schema;
   - o token muda a cada salvamento;
   - a rota de entrada usa o cliente com cookie, então o chamador externo nunca acha o fluxo. Se for trocado pelo cliente admin, o `lead_id` do corpo não é conferido contra a unidade.
   - Além disso, a 166 ficou fora da ordem pós-restore e o cabeçalho dela diz "164".
6. **A ação `webhook` permite SSRF:** aceita `http` e qualquer host, inclusive interno, e envia os dados do lead.
7. **Operação:**
   - job duplicado (`v2-automacoes-v2` e `automacoes-v2` para a mesma rota);
   - o cron não limita os leads por rodada;
   - o `check-expiring` despacha com `lead_id ''`;
   - a Agenda usa a unidade do usuário, não a do lead.
8. **Pendente do plano:** A5 (rodar no Teste o script que migra as regras atuais).

### V2.0-B — Agentes de IA

**Existe:** schema, telas, rotas autenticadas que conferem a unidade, trava de `enviar_modelo` e `executar_fluxo` em `sugerir` no banco, RLS dos modelos (quem adota só lê).

**Defeitos (não ligar `IA_ATIVA` antes de corrigir os itens 1 a 7):**
1. **Mensagem ao paciente sem aprovação, pela cascata.** O agente move a etapa, o fluxo de `etapa_movida` envia um modelo e nada marca que a origem foi o agente. Os monitores também rodam de novo sobre os eventos que eles mesmos geraram.
2. **Chave de IA em texto puro**, que qualquer atendente lê e troca pelo navegador (`unidade_configs`). Não há criptografia.
3. **O nome real do paciente vai para o LLM.** Dados de saúde vão "com aviso". Nada deixa o envio desligado por padrão.
4. **O monitor nunca lê a conversa.** Ele busca colunas que não existem em `wa_messages` (`corpo`, `criado_em`, `de_ou_para`, `lead_id`). Paga o LLM para analisar uma lista vazia, e a ordem pegaria as mensagens mais antigas.
5. **Aprovar uma sugestão pode repetir a ação** (vencida, recusada ou com duplo clique). `expira_em` nunca é lido, e nenhum cron expira as sugestões.
6. **A sugestão aprovada roda sem as travas do motor** (o contexto vai sem `lead`) e com os parâmetros do LLM sem validação.
7. **Os parâmetros do LLM não são conferidos contra a unidade.** Dá para mover para uma etapa de outra unidade ou notificar um usuário de fora. A saída do LLM também não é validada.
8. **O limite de custo é fixo** (US$ 50/dia, no fuso do servidor). Não existe janela de horário. As chamadas com erro não contam no custo.
9. **O cron reanalisa sempre as mesmas conversas**, sem registro da última análise.
10. **A configuração não chega ao prompt:** instruções, regras e modelo adotado ficam de fora. O provedor e o modelo estão fixos no código. Não há lock nem `estado_antes`/`estado_depois`.
11. **Desfazer não funciona:** depende de campos que ninguém grava e deixa o lead em estado incoerente. As ações em `executar` não podem ser desfeitas.
12. **Telas quebradas por falta de grant:** o PUT de ações e o botão que liga a IA.
13. **Adotar modelo:**
    - lê uma tabela que não existe (`ia_modelo_acoes`);
    - grava o campo errado;
    - ignora o compartilhamento por licenciado;
    - o agente adotado nasce aprovado e com as instruções editáveis;
    - `aprovado_por` vem do body da requisição.
14. **As notificações nunca são gravadas:** os nomes de coluna estão errados.
15. ~~O atendente edita o conhecimento do agente~~ — **corrigido na revisão:** a policy passa por `ia_agentes`, que só o gestor vê; o atendente não lê nem grava.
16. **A unidade com quem o modelo é compartilhado não lê o modelo**, só as versões. Uma policy direta entra em recursão com a policy de autor dos compartilhamentos.
17. **Mesclar contatos quebra com a 160 e a 161 aplicadas**: `ia_sugestoes.lead_id` e `lead_campanhas.lead_id` não estão na lista de `mesclar_leads`, que recusa toda mesclagem (já acontece no Teste). Corrigido na PR 74.

### V2.0-C — Campanhas e Meta Conversions API

**Existe:** schema, UTM, tela de campanhas, fila com retry e cron, `meta_eventos_fila` só para `service_role`.

**Defeitos:**
1. **O dashboard de campanhas sempre mostra zero:** a query pede `lead_id` em `leads`, e o filtro de nulo está errado. Além disso, o atendente vê a receita.
2. **Os eventos da Meta estão em formato inválido:**
   - `fbclid`/`click_id` em vez de `fbc`;
   - falta `client_user_agent`;
   - não há `em`/`ph` com hash;
   - `orcamento_recusado` é enviado como `AddToCart`;
   - erro 4xx tenta de novo 5 vezes;
   - não há verificação de consentimento.
3. **O token da Meta fica em texto puro.**
4. **Webhook de entrada:**
   - o segredo é comparado sem tempo constante;
   - o funil e a etapa não são conferidos contra a unidade;
   - o erro do Postgres volta para o chamador.
5. **`buscar_campanha_por_utm` é `STABLE` mas faz INSERT**, então falha quando tenta criar a campanha "Sem origem".
6. **Faltam testes de banco da 161** e campos nos tipos (`campanha_id`, `webhook_token`).

### V2.0-D — Orçamento online

**Existe:** página HTML sem PDF, dados escapados, sem custo nem margem, só o primeiro nome do paciente, token UUID.

**Defeitos e lacunas em relação ao plano:**
1. **Corrigidos na PR 72:** o proxy bloqueava o script, as três chamadas mandavam `token` e havia dados internos em `public/`.
2. **Decidido em 11/12: o paciente não aceita, recusa nem marca dúvida na página.** Ele responde na conversa do WhatsApp e a equipe muda o status à mão (negociação, aceito, recusado). A página só tem o botão do WhatsApp, o que substitui o D3 do plano. Consequência: a equipe precisa conseguir desfazer um status final marcado por engano (hoje a rota devolve 409).
3. **Faltam:**
   - o visualizado por JS (D4), com a rota `/api/orcamento/visualizado`;
   - a página de link expirado e a extensão de validade (D2);
   - o reenvio de link (D6);
   - o domínio `orc.vittadesk.com.br` (D5);
   - os status em todo o código (D7), sem `em_analise` vindo do paciente.
4. **A 162 foi reescrita várias vezes.** Um ambiente que rodou a versão antiga (o Teste) pode ter ficado com triggers que quebram UPDATE em `units`/`products`.
5. **A 163 apaga `quote_templates.age_group`:** é destrutiva e exige aprovação específica e backup.
6. **Fallback entre unidades:** se a unidade não tem produtos, a página busca produtos de qualquer unidade.

### V2.0-E — Assistente e Dashboard 2.0

**Não começou.** Só existe o painel de campanhas, que vem da C. A E1 (fonte única de receita) não foi feita: `valorGanho` ainda lê o orçamento aceito, não `lead_negotiation.valor_negociado`. O Assistente (E7/E8) depende da B estar corrigida.

### V2.0-F — API de integração

**Não começou.** A única peça é a ação `webhook` do motor, que tem o problema de SSRF. Não há webhooks de saída por unidade, nem MCP, nem tokens de API.

## 3. Problemas que atravessam as fases

- **Segredos:** a chave de IA e o token da Meta não podem ficar em coluna lida pelo app. Proposta: um segredo cifrado no banco (Supabase Vault/pgsodium, se existir na VPS; senão AES-GCM no servidor com uma chave de ambiente), lido só pelo servidor com o cliente admin, nunca devolvido ao navegador. Decidir com a Infra.
- **Migrações:**
  - devolver a 159 ao conteúdo aplicado e levar as mudanças para uma migração nova;
  - corrigir a 160/161/166 também numa migração nova, porque nenhuma delas foi aplicada em produção, mas a 160 e a 162 rodaram no Teste;
  - pôr a 166 na ordem pós-restore;
  - escrever os testes de banco que faltam (161, 166, `unidade_configs`).
- **Disparo de eventos:** todo disparo vindo do navegador passa por uma rota do servidor que autentica o usuário e confere a unidade do lead.
- **Processo:**
  - só PR na `main`;
  - proteção de branch com o CI obrigatório;
  - migração aplicada em produção **antes** do deploy do código que a usa.

## 4. Plano de correção

Cada etapa é uma PR, validada na unidade Teste. Itu e Salto não mudam até a virada.

| # | Etapa | O que entra | Depende de |
|---|-------|-------------|-----------|
| 0 | Urgente | **PR 72** (orçamento). Aplicar a **157** em produção. Ligar a proteção de branch | aprovação para a 157 |
| 1 | Base do banco (**PR 74**) | Restaurar a 159 e criar uma migração nova com CHECK de gatilhos completo, `gerar_webhook_token` corrigida, grants e policies (`unidade_configs`, conhecimento, ações, `unit_features` por rota do servidor), `buscar_campanha_por_utm` VOLATILE, 166 na ordem pós-restore, testes de banco que faltam, tipos | — |
| 2 | Motor A | Rota de eventos no servidor; um motor por unidade conforme a flag; origem e profundidade na cascata; ações novas pelas regras de `leads.ts`; webhook de entrada com cliente admin e lead da unidade; SSRF; cron único e com limite; lint e build (`--webpack` ou remover) | 1 |
| 3 | Orçamento D | Visualizado por JS, expirado e extensão de validade, reenvio, status, desfazer status final pela equipe. Sem ação do paciente na página. Domínio próprio depois, com a Infra | PR 72 |
| 4 | Campanhas C | Dashboard, payload correto da Meta com hash e consentimento, token cifrado, webhook de entrada seguro | 1, 2 |
| 5 | Agentes B | Os 15 itens acima, na ordem de risco (cascata, chave, LGPD, leitura da conversa, sugestões, validação, custo e janela, prompt, desfazer, telas, adoção) | 1, 2, decisão do parecer LGPD |
| 6 | Dashboard E | E1 primeiro (fonte única), depois os painéis; Assistente só depois da B | 4, 5 |
| 7 | API F | Webhooks de saída (reaproveitando a fila com retry), tokens de API por usuário e MCP de leitura; escrita depois | 2 |

## 5. Decisões pendentes

- [ ] Aplicar a 157 em produção agora (a tela de agendamentos já está no ar quebrada) ou retirar a tela até a virada.
- [ ] Onde guardar segredos (chave de IA, token da Meta): Vault no banco ou cifra no servidor.
- [x] Página do orçamento: só o WhatsApp; a equipe muda o status à mão (11/12).
- [ ] Com `AUTOMACAO_V2_ATIVA` ligada, o motor antigo para por completo naquela unidade (recomendado) ou só nos gatilhos que a V2 cobre.
- [ ] Parecer LGPD antes de enviar qualquer conversa ao LLM (B) e qualquer dado à Meta (C).
- [ ] A 163 (apaga `age_group`): aplicar com backup ou desistir.
