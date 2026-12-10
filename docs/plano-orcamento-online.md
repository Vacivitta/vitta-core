# Plano: Orçamento Online HTML (V2.0-D)

## Objetivo do usuário
Substituir a página pública de orçamento (que hoje renderiza um PDF via React e tem botões Aceitar/Recusar) pela página HTML aprovada pelo design — mobile-first, com capa dinâmica (foto da unidade), catálogo de vacinas interativo e sem PDF/aceite. O link `/orcamento/ver/<token>` continua o mesmo.

## Problema que resolve
O fluxo atual obriga a vendedora a gerar PDF, baixar e enviar pelo WhatsApp. Com a mudança, o próprio link do orçamento passa a ser a experiência do cliente — abre no celular, mostra as vacinas, valores, condições e botões de contato direto com a unidade.

## Menor mudança esperada
- Servir o HTML do design com dados embutidos na rota existente
- Remover `age_group` dos templates (capas por faixa-etária) e usar a foto da unidade
- Remover botões Aceitar/Recusar e Baixar PDF da página pública
- Popular banco com o catálogo de vacinas e dados estendidos das unidades

---

## Formato dos dados

### `window.VACIVITTA_DADOS` (objeto global no HTML)
```ts
{
  orcamento: {
    numero: string;          // "0246"
    status: QuoteStatus;
    emitido_em: string;      // "AAAA-MM-DD"
    valido_ate: string;      // "AAAA-MM-DD"
    unidade_slug: string;
    paciente_nome: string;   // primeiro nome só
    responsavel_nome: string;
    itens: Array<{
      produto: string;       // nome exato do produto no VittaDesk
      quantidade: number;
      valor_unitario: number;
    }>;
    condicoes_pagamento: Array<{
      titulo: string;
      detalhe: string;
      desconto: number;      // 0.10 = 10%
      parcelas_max?: number;
    }>;
  };
  catalogo: Array<{
    produto_vittadesk: string;
    slug: string;
    nome: string;
    marca: string;
    categoria: string;
    cor: string;
    descricao: string;
    protege_contra: string[];
    aplicacao: string;
    tipo: string;
    imagem: string | null;
    imagem_fit: 'contain' | 'white' | 'cover';
  }>;
  unidades: {
    central: { telefone, telefone_link, whatsapp_numero };
    unidades: Array<{
      slug, nome, cidade, uf, endereco, complemento, bairro, cep,
      telefone, telefone_link, whatsapp, whatsapp_numero,
      usa_central_whatsapp, email, mapa_link, foto, cnpj
    }>;
  };
}
```

### Estrutura que organiza os dados
- **`catalogo-vacinas.json`** → vira seed na tabela `products` (novas colunas)
- **`unidades.json`** → vira seed na tabela `units` (novas colunas)
- **Cruzamento item↔catálogo** → por `produto_vittadesk` (nome exato do produto)

---

## Checkpoint de vazão

### Fase 1: Banco (bloqueia tudo)
1.1 Migration 162: adicionar colunas novas em `products` e `units`
1.2 Seed script: popular `products` com `catalogo-vacinas.json` e `units` com `unidades.json`

### Fase 2: Assets
2.1 Copiar `orcamento-online/assets/` para `public/orcamento-online/assets/`

### Fase 3: Rota pública (depende de Fase 1)
3.1 Reescrever `ver/[token]/page.tsx` para servir o HTML com dados embutidos
3.2 Manter lógica de "visualizado" (com privacidade: não marcar se usuário está logado)
3.3 Remover botões Aceitar/Recusar e PDF da página pública
3.4 OG tags dinâmicas

### Fase 4: Telas internas
4.1 `OrcamentosClient.tsx`: botão "Copiar link" e "Enviar pelo WhatsApp"
4.2 Remover `age_group` de `quote_templates` (migration + código)
4.3 Atualizar `QuoteModal` e `PdfButton` (PDF continua existindo internamente, mas não é o padrão)

---

## Decisões em aberto

| Decisão | Opção A | Opção B |
|---------|---------|---------|
| Página pública: HTML cru ou React? | HTML cru (guia Passo 3) — exato ao design aprovado | React portado — mais integração, risco de drift visual |
| `template` na tabela `quotes` | Remover coluna | Manter como fallback (opcional) |
| Capa da página | Foto da unidade (`units.foto`) | Gradiente azul/verde como fallback |

**Recomendação**: Opção A para página pública (HTML cru serve via Response), remover `age_group` e `template` de quotes, usar foto da unidade com fallback gradiente.
