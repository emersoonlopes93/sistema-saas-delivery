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
