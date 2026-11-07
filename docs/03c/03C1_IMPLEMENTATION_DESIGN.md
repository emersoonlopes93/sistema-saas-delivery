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

---

## Revisão Técnica e Visual da PR #3 (Correções Finais)

### 1. Resolução Determinística de Rotas no Admin Shell
- **Remoção de redundância:** A entrada `/settings/orders` foi removida da barra lateral, mantendo apenas a entrada principal `/settings` ("Configurações"). A subrota `/settings/orders` permanece diretamente acessível através da página `/settings` e por URLs diretas.
- **Correspondência canônica de navegação:** Implementado cálculo determinístico de `activeNav` no `MerchantAdminShell` que seleciona a rota exata primeiro e, caso ausente, a rota ancestral mais específica (`b.href.length - a.href.length`). Garante que **estritamente uma única opção** receba `aria-current="page"`.
- **Breadcrumb dinâmico e contextual:** Mapeamento `PAGE_BREADCRUMBS` e função `getBreadcrumbLabel(pathname)` garantem identificação precisa no cabeçalho do shell (ex.: `/settings/orders` exibe "Atendimento e entrega", `/settings` exibe "Configurações", `/orders` exibe "Central de pedidos").
- **Acessibilidade reforçada:** Adicionado `aria-label` para a navegação em modo compacto e `onCancel` explícito no elemento `<dialog>` mobile para fechamento nativo por Escape.

### 2. Padronização Integral dos Cabeçalhos Administrativos (`PageHeader`)
Todas as telas do painel utilizam uniformemente o componente `PageHeader` de `@saas/ui`:
- **Dashboard:** `<PageHeader eyebrow="Visão geral" title="Painel do estabelecimento" ... />`
- **Produtos:** `<PageHeader eyebrow="Cardápio" title="Produtos" ... />`
- **Categorias:** `<PageHeader eyebrow="Cardápio" title="Categorias" ... />`
- **Complementos:** `<PageHeader eyebrow="Cardápio" title="Grupos e complementos" ... />`
- **Central de Pedidos:** `<PageHeader eyebrow="Operação" title="Central de pedidos" description="Polling autenticado a cada 5 segundos na loja ativa." action={...} />`
- **Configurações:** `<PageHeader eyebrow="Administração" title="Configurações da loja" ... />`
- **Atendimento e Entrega:** `<PageHeader eyebrow="Operação" title="Atendimento e entrega" ... />`
- **Manutenção:** `<PageHeader eyebrow="Ferramentas avançadas" title="Manutenção" ... />`
*Nota:* Nenhuma regra de negócio, máquina de estados ou endpoints foram modificados. Formulários permanecem em modais no contexto das ações.

### 3. Matriz de Evidências Visuais DEV
Armazenadas em `test-results/03c-1/evidence/`:
- **42 capturas** geradas no ambiente real:
  - 7 páginas: Dashboard, Produtos, Categorias, Complementos, Pedidos, Configurações e Atendimento/Entrega.
  - 3 viewports: Mobile (390×844), Tablet (768×1024), Desktop (1280×800).
  - 2 temas: Light e Dark.
- **Validação de layout:** Inspeção programática confirmou zero overflow horizontal (`scrollWidth <= innerWidth`) e ausência de sobreposição entre `<aside>` e `<main>`.
