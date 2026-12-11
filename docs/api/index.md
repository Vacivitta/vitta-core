# API do VittaDesk

Duas peças (V2.0-F):

- **API** (`/api/mcp/*`): outro sistema lê leads, conversas, orçamentos e números da unidade, cria lead e move etapa, com o **token de um usuário**.
- **Webhooks de saída**: a unidade avisa outro sistema quando algo acontece (lead ganho, orçamento aceito...).

Os dois se configuram em **Configurações › Integrações**, só por gestor ou admin.

## Autenticação

Crie um token em Configurações › Integrações › Tokens de API. Ele aparece **uma vez só**: guarde num cofre de segredos.

```
Authorization: Bearer vd_...
```

- O token é **seu e da unidade ativa** quando você o criou. A API vê o que você vê na tela: a mesma regra de acesso (RLS) do banco, e toda consulta é filtrada pela unidade do token.
- Se você sair da unidade, o token para de funcionar (403). Revogado ou vencido: 401.
- Validade de 30 a 365 dias; no máximo 5 tokens ativos por pessoa.
- Limite: 120 chamadas por minuto por token (429 depois disso).
- O banco guarda só o hash do token.

Erros vêm como `{ "erro": "mensagem" }` com o status HTTP.

## Leitura

### `GET /api/mcp/leads`

Leads da unidade, do mais novo para o mais antigo.

| Parâmetro | |
|---|---|
| `status` | `aberto`, `ganho` ou `perdido` |
| `funnel_id`, `stage_id` | filtra por funil ou etapa |
| `desde`, `ate` | data de criação (ISO 8601) |
| `arquivados=1` | inclui arquivados (padrão: não) |
| `limite` | 1 a 100 (padrão 50) |
| `pagina` | a partir de 1 |

Resposta: `{ dados: Lead[], pagina, limite, total }`. Cada lead traz `valor`, o valor do negócio pela mesma regra do card do funil: negociado, senão proposta, senão a soma dos orçamentos ativos.

```bash
curl -H "Authorization: Bearer $TOKEN" "https://vittadesk.com.br/api/mcp/leads?status=ganho&desde=2026-12-01"
```

### `GET /api/mcp/leads/{id}`

O lead, com `tags`, `historico_etapas`, `orcamentos` (sem o link público do paciente) e `conversas`.

### `GET /api/mcp/conversas/{id}`

A conversa e as mensagens, da mais antiga para a mais nova. Use `limite` (1 a 200, padrão 50) para as últimas N, e `antes=<ISO>` para paginar para trás.

### `GET /api/mcp/orcamentos/{id}`

O orçamento e os itens.

### `GET /api/mcp/metricas`

Números da unidade no período (`desde` e `ate`; padrão: últimos 30 dias):
- `leads`: novos, ganhos, perdidos, abertos e taxa de ganho;
- `valor_ganho`: total, ganhos com valor e ganhos sem valor;
- `orcamentos_criados_por_status`.

## Escrita

### `POST /api/mcp/leads`

```json
{ "nome": "Maria", "telefone": "11987654321", "email": "maria@exemplo.com", "origem": "Site", "funnel_id": "...", "stage_id": "..." }
```

`nome` e `telefone` são obrigatórios. Sem funil e etapa, o lead vai para a primeira etapa do primeiro funil ativo da unidade, e quem criou o token fica como responsável. Se o telefone já é de um contato da unidade, a resposta é 409. O lead criado dispara o evento `lead_criado`, que roda as automações e os webhooks. Resposta 201: `{ dados: { id, funnel_id, stage_id } }`.

### `POST /api/mcp/leads/{id}/etapa`

```json
{ "stage_id": "..." }
```

A etapa tem que ser da unidade. O histórico registra `api` como origem, e o movimento dispara `etapa_movida`. Etapas de ganho ou de perda mudam o status do negócio, como no quadro. Um lead arquivado não se move pela API (409).

```javascript
await fetch(`https://vittadesk.com.br/api/mcp/leads/${id}/etapa`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ stage_id }),
})
```

Ainda não existem: etiquetas, criar orçamento e enviar mensagem pela API.

## Webhooks de saída

Em Configurações › Integrações › Webhooks, cadastre:
- um endereço **https** público (endereços da rede interna são recusados, e a checagem se repete a cada envio);
- os eventos que quer receber.

O segredo de assinatura aparece uma vez só.

**Eventos:**
- `lead_criado`, `lead_ganho`, `lead_perdido`, `lead_reaberto`, `lead_arquivado`, `lead_desarquivado`, `etapa_movida`;
- `orcamento_criado`, `orcamento_enviado`, `orcamento_visualizado`, `orcamento_em_negociacao`, `orcamento_aceito`, `orcamento_recusado`, `orcamento_expirado`;
- `mensagem_recebida`, `mensagem_enviada`;
- `tarefa_criada`, `tarefa_concluida`, `tarefa_reaberta`;
- `compareceu_sim`, `compareceu_nao`.

**Corpo** (POST, JSON). Leva ids e status, **nunca dados do paciente**: nem nome, nem telefone, nem texto de mensagem, nem título de tarefa. Para o detalhe, consulte a API com um token.

```json
{
  "evento": "etapa_movida",
  "ocorrido_em": "2026-12-11T15:04:05.000Z",
  "unidade_id": "…",
  "lead_id": "…",
  "conversa_id": null,
  "dados": { "de_stage_id": "…", "para_stage_id": "…", "movido_via": "manual" }
}
```

**Cabeçalhos:**
- `X-VittaDesk-Evento`
- `X-VittaDesk-Entrega`: o id da entrega. Use-o para descartar repetidas, porque a mesma entrega pode chegar mais de uma vez.
- `X-VittaDesk-Timestamp`
- `X-VittaDesk-Assinatura`

**Conferir a assinatura.** O valor é `sha256=` seguido do HMAC-SHA256, em hex, de `"<timestamp>.<corpo cru>"`, calculado com o segredo do webhook. Recuse timestamps com mais de 5 minutos.

```javascript
import { createHmac, timingSafeEqual } from 'node:crypto'
const esperado = 'sha256=' + createHmac('sha256', segredo).update(`${timestamp}.${corpoCru}`).digest('hex')
const ok = esperado.length === assinatura.length && timingSafeEqual(Buffer.from(esperado), Buffer.from(assinatura))
```

**Retry.** Qualquer resposta 2xx conta como entregue. Redirecionamentos não são seguidos, e o envio desiste depois de 10 segundos.
- Se falhar, o envio tenta de novo depois de 1, 5 e 30 minutos.
- Depois de 4 tentativas, a entrega fica como `falhou` e a unidade recebe um aviso.
- Depois de 20 entregas seguidas com falha, o webhook é desligado. Ele volta a funcionar quando alguém o liga de novo na tela.
- A tela mostra as últimas 50 entregas. O histórico é guardado por 30 dias.

## Para a Infra

- **`SUPABASE_JWT_SECRET`**: o segredo JWT do Supabase da VPS. A API assina com ele um JWT de 5 minutos do usuário do token, para o banco aplicar a RLS desse usuário. Sem ele, a API responde 503.
- **`WEBHOOK_SAIDA_CHAVE`**: 64 caracteres hex (`openssl rand -hex 32`). Cifra o segredo dos webhooks. Sem ele, não se cadastra webhook.
- Job do pg_cron **`v2-webhooks-saida`**, que roda a cada minuto em `/api/cron/webhooks-saida`. Está em `scripts/migracao-vps/07-crons-v2.sql`.
- Migração **170**.
