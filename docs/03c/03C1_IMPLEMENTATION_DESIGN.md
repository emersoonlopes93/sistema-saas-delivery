# 03C.1 — proposta visual antes da implementação

## Navegação

Sidebar por tarefas: **Visão geral**, **Operação** (Central de pedidos), **Cardápio** (Produtos, Categorias, Complementos), **Configurações** (visão de entrada e Atendimento/entrega) e **Ferramentas avançadas** (Manutenção, quando autorizada). O shell continua filtrando links por entitlement e RBAC; backend continua sendo a autoridade.

Desktop usa sidebar expansível; tablet, rail compacto; mobile, drawer nativo com diálogo, Escape, clique no backdrop e foco previsível. O cabeçalho identifica empresa, loja ativa e página atual. Toda mudança de loja zera a visualização dependente no consumidor e mantém o evento `saas:store-change` existente.

## Componentes

Reutilizar `@saas/ui`: Button, Card, Input, Label, ModalForm, EmptyState, ErrorState e LoadingState. Criar somente composição administrativa: `PageHeader` e `SettingsLanding`, evitando uma biblioteca paralela. Estados semânticos continuam `role=status`/`role=alert`.

## Páginas e riscos

Dashboard recebe organização de contexto e atalhos reais, sem métricas comerciais. Catálogo conserva endpoints e modais atuais; Central mantém polling/transições e altera apenas apresentação. A rota `/settings` expõe exclusivamente Atendimento e entrega já existente. Risco principal: uma mudança de shell ocultar links/estado de loja; mitigação: testes de navegação, RBAC e troca de loja em viewport desktop/mobile.

## Validação visual

Capturas reais em 390, 768 e 1280px, temas claro/escuro, além de navegação por teclado, drawer/escape, logout, loading/vazio/erro e ausência de overflow horizontal.
