# Editor integrado de produtos

## Fluxo

1. **Essencial:** foto, nome, descrição, categoria e status rascunho/ativo.
2. **Venda:** ao menos uma variação/tamanho e preço em centavos; a prévia mostra o menor preço real.
3. **Personalização:** selecionar grupos existentes ou abrir modal “novo grupo”; configurar mínimo, máximo, opções e adicionais.
4. **Disponibilidade:** matriz por loja, com herança explícita e alteração em lote opcional.
5. **Revisar e publicar:** checklist progressivo, prévia comercial e confirmação. Falha salva campos locais e explica a seção afetada.

Desktop usa painel lateral de seções e prévia à direita; tablet usa acordeões; celular usa uma seção por vez em tela cheia, rodapé fixo “Salvar rascunho”/“Publicar” e progresso. Não haverá formulário longo sem agrupamento, nem salto para outra página para criar categoria ou complemento.

## Wireframe lógico

```
[Voltar] Produto novo              [Salvar rascunho] [Publicar]
 Progresso: Essencial — Venda — Personalização — Disponibilidade — Revisão
 [campos da seção]                                  [prévia do cardápio]
```

No celular: cabeçalho com progresso, conteúdo rolável, CTAs fixos; modais contextuais viram bottom sheet acessível.

## Contratos e dados previstos

Reutilizar produtos, categorias, variantes, grupos/opções, relações e disponibilidade por loja existentes. Antes de criar persistência nova, confirmar se o rascunho pode ser representado pelo status atual `draft`; se não, propor contrato transacional único `saveProductDraft`/`publishProduct` com `tenantId` e `storeId` inferidos do servidor, nunca do corpo confiável. Upload continua privado e validado no backend.

## Aceite e testes

Criar rascunho, recuperar falha de rede, criar categoria/grupo no contexto, bloquear publicação sem variante/preço/regras válidas, publicar com prévia consistente e comprovar isolamento por loja/tenant. E2E cobre 390, 768 e 1280px, teclado, leitor de tela básico, Light/Dark e duplicação acidental de submit.

## Persistência definitiva e autorização

O produto nasce como `draft`, mas a categoria é obrigatória no contrato atual. A primeira ação é uma criação idempotente de rascunho com nome temporário validado e categoria escolhida; se não existir categoria adequada, o modal contextual cria-a primeiro e devolve seu `id` ao formulário. A UI nunca inventa uma categoria “sem categoria”.

Contratos existentes reutilizados: `POST/PUT /catalog/products`, variantes (`GET/POST /catalog/products/:id/variants`, `PUT /catalog/variants/:id`), relações de grupos, disponibilidade por loja, preço efetivo e upload privado de imagem. A implementação deve avaliar apenas dois contratos novos: `POST /catalog/products/:id/draft-save` para salvar seção/versão e `POST /catalog/products/:id/publish` para validar e publicar atomicamente. Se o `PUT` existente puder receber o agregado com versão, nenhum contrato novo é criado.

| Operação | Regra no servidor | RBAC |
| --- | --- | --- |
| iniciar/reabrir rascunho | tenant/store do guard; produto deve pertencer ao tenant | `catalog:create` / `catalog:update` |
| salvar seção | valida somente a seção, preserva rascunho e versão | `catalog:update` |
| criar categoria/grupo contextual | mesma transação lógica, retorno do ID criado | `catalog:create` / `catalog:manage_modifiers` |
| imagem | somente após existir `product_id`; valida MIME/tamanho e ownership | `catalog:update` |
| disponibilidade | cada alteração leva `store_id` autorizado; não herda sem confirmação | `catalog:update` |
| publicar | valida agregado inteiro, status e revisão esperada; tudo ou nada | `catalog:update` |

O cliente gera uma chave de intenção por ação, desabilita o CTA enquanto há requisição e envia `revision`/`If-Match`. Timeout mantém o rascunho local e oferece “tentar novamente”/“recarregar”; resposta desconhecida consulta o recurso antes de reenviar. Mudanças não salvas são serializadas localmente por usuário+produto+loja, avisadas ao sair e removidas somente após confirmação de persistência. Publicação falha sem alterar `active`; erros retornam por seção/campo. Reabrir rascunho recupera agregado do servidor e propõe restaurar o backup local apenas se sua revisão for mais nova.

### Wireframes anotados

```text
DESKTOP: [Voltar] Produto · Rascunho        [Salvar] [Publicar]
          (1 Essencial) (2 Venda) (3 Extras) (4 Lojas) (5 Revisão)
          ┌──────── formulário da seção ────────┐ ┌─ prévia real ─┐
          │ + Criar categoria  + Criar grupo    │ │ preço/faixa   │
          └─────────────────────────────────────┘ └──────────────┘

MOBILE: [← Produto] [Rascunho]   progresso 2/5
        conteúdo de uma seção; links “criar agora” em bottom sheet
        [Salvar rascunho]                     [Continuar/Publicar]
```
