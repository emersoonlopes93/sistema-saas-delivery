# Design System e matriz de testes

## Padrões

Manter tokens semânticos existentes e avaliar antes de reconstruir. Escala base: 4/8/12/16/24/32px; texto 12/14/16/20/30px; uma ação primária por contexto; botões destrutivos exigem confirmação contextual. Modais servem a formulários curtos; jornadas densas usam tela dedicada/bottom sheet no celular. Tabelas ganham cartões ou detalhe expansível abaixo de 768px. Skeleton preserva estrutura, empty state explica benefício/CTA e feedback usa `role=status`/`role=alert` conforme gravidade.

Light/Dark usam tokens, nunca cor literal para significado. Estados não dependem só de cor. Inputs mantêm label, ajuda, erro e foco; dialogs prendem/restauram foco e fecham por Escape quando seguro.

## Matriz mínima

| Camada | Verificação |
| --- | --- |
| unitária | schemas, preço, regras de cobertura, prioridade/bloqueio, permissões |
| API/conectada | tenant/store cruzado negado, RLS, RBAC, snapshot de taxa, idempotência, concorrência |
| E2E comercial | produto rascunho/publicação, endereço, carrinho, checkout, acompanhamento e Kanban |
| E2E operacional | dois usuários, troca de loja, offline/retry, polling/alerta único |
| visual | 390/768/1280, Light/Dark, loading/vazio/erro/sucesso, sem overflow horizontal |
| acessibilidade | teclado, foco, nomes acessíveis, contraste AA, leitor de tela nos fluxos críticos |

Não usar dados fictícios em telas comerciais. Fixtures conectados são exclusivos, descartáveis e nunca imprimem segredo.

## Aprovação visual por tela

Dashboard: informação operacional acima de métricas, sem faturamento fictício. Produtos: CTA único e filtros preservados em URL/estado. Editor: não abandona jornada para criar dependência. Empresa/loja: selo visível de escopo. Central: ação de status confirma resultado/409 e não perde cartões. Geografia: alternativa sem mapa. Checkout: cada mudança de endereço invalida a cotação anterior e explica a nova decisão.

Antes de liberar cada subfase, realizar revisão com teclado sem mouse, leitor de tela em campos/diálogos, zoom 200%, conexões lenta/offline e capturas 390/768/1280 em ambos os temas. A aprovação exige zero overflow horizontal funcional, foco restaurado após modal, CTA não duplicável e erros recuperáveis.
