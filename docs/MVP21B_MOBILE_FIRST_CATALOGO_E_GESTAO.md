# MVP-21B — Mobile First: Redesign, Catálogo Completo, Pedidos Multicanal e Configurações

> [!IMPORTANT]
> **Implementado localmente na branch `feat/mvp21b-mobile-first-catalog-and-store-management`.**
> Não houve push, abertura de PR, merge na `main`, alteração de banco remoto, deploy ou ativação comercial/financeira. Homologação física no APK DEV pendente.

- **Baseline confirmada:** `main` `e504e6b006bf7ea44df8122ad09623cf8701654a` (árvore `2f1997e3572aca58a122db7a6f89594ccd644e65`), CI pós-merge `48477660127`, PRs #71–#74, 63/63 migrations no DEV.
- **Worktree:** `C:\Projetos\Sistema-SaaS-MVP21B` (árvore principal preservada intacta).

---

## 1. Bloco A — Inventário de Paridade
- Documento permanente criado e atualizado: [MATRIZ_PARIDADE_WEB_MOBILE.md](MATRIZ_PARIDADE_WEB_MOBILE.md).
- Cobre `apps/merchant-web`, `apps/merchant-mobile`, `apps/api`, `packages/contracts`, `packages/permissions`, `packages/ui`, Storage e recursos nativos, além da jornada completa do novo Owner e planejamento para o MVP-21C.

## 2. Bloco B — Redesign Profissional
- **Navegação principal:** barra inferior fixa (`Início | Pedidos | Cardápio | Vendas | Mais`) em celular/tablet retrato e rail lateral adaptativo em telas largas (`>= 1024px`).
- **Cabeçalho:** marca PedeHub, seletor rápido de unidade (`UnitSwitcher` em bottom sheet) e sino da Central de Alertas (`AlertBell`) com contador de não lidos.
- **Telas e design system (`src/ui/kit.tsx`, `src/ui/kit.css`, `src/shell-screens.tsx`, `src/style.css`):**
  - Login com alternância de visibilidade de senha, safe areas e suporte a teclado virtual.
  - Skeletons na carga inicial, barra discreta durante revalidação silenciosa (`DataState`), preservação de dados válidos em erros transitórios no mesmo contexto e limpeza imediata ao trocar empresa/unidade/identidade (`ContextEpoch`).
  - Temas claro, escuro e automático; alvos de toque `>= 44px`; zero overflow horizontal validado em `390x844`, `768x1024` e `844x390`.
  - Aba **Vendas** consumindo apenas dados reais autorizados de `GET /orders/dashboard` (sem PDV/caixa/relatórios fictícios e sem expor financeiro a papéis sem permissão).
  - Compatibilidade preservada com rotas antigas (`/orders/:id`, `/alerts`, `/account`, `/printing`) e deep-links de notificações nativas.

## 3. Bloco C — Catálogo Completo e Imagens
- **Catálogo base (`src/catalog/`):**
  - Visão unificada (`GET /catalog/unified`) com busca, filtros, paginação, ordenação e contadores por status.
  - Categorias (`GET /catalog/categories/overview`, `POST/PUT /catalog/categories`).
  - Produtos simples (`creation-context`, `POST/PUT /catalog/products`, `sales-mode`, `duplicate`, `readiness`, `publish`, pausa/reativação/arquivamento).
  - Variações e preços (`variants`, `POST /catalog/products/:id/price`), disponibilidade e preço por unidade (`CATALOG_STORE_COMMERCIAL_MANAGE` vs `CATALOG_COMMERCIAL_MANAGE`).
  - Grupos de complementos (`modifier-groups/overview`, opções, limites min/max/grátis, vínculo/desvínculo com aviso explícito de impacto quando compartilhado).
  - Etiquetas (`/catalog/labels`), Vitrines (`/catalog/showcases`) e Conversão (`/conversion`).
  - Compartilhamento de link público do cardápio via `/stores`.
- **Combos e Pizzas (`src/catalog-advanced/`):**
  - Combos (`GET/POST/PUT /catalog/combos`, `base-price`, `definition`, `schedule`, `store`, `preview`, `publish`, `status`, `duplicate`, imagem, tratamento de HTTP 409).
  - Pizzas e Biblioteca de Sabores (`/catalog/pizzas`, `/catalog/pizzas/flavors`, frações, regras de precificação, receita vinculada).
  - Matriz tamanho × sabor adaptativa: por tamanho ou por sabor em celular (`< 768px`), grade completa em tablet (`>= 768px`).
  - Preservação de estado de formulários durante revalidações silenciosas (`initializedForId` / `hydratedKeyRef`).
- **Infraestrutura HTTP & Imagens (`src/client.ts`, `src/request-headers.ts`, `src/ui/image-upload.tsx`):**
  - Suporte a `FormData` sem fixar `Content-Type: application/json`, permitindo `Idempotency-Key`, `X-Idempotency-Key` e `If-Match` sem sobrescrever `Authorization`, `x-tenant-id`, `x-store-id` ou `x-pedehub-client`.
  - Galeria e câmera com pré-visualização, otimização client-side (`fitWithin` até 1600px), validação prévia (PNG/JPEG/WebP até 5 MB) e envio multipart (`image`) mantendo validação autoritativa no servidor e sem permissões Android extras.

## 4. Bloco D — Gestor Unificado de Pedidos
- **Causa identificada no código:** o Mobile consultava `GET /orders?active=true&limit=30` (`created_at desc`) e agrupava por status no cliente; acima de 30 ativos, pedidos mais antigos (especialmente marketplaces aguardando aceite/preparo) saíam da janela da lista principal, embora abrissem pelo detalhe (`GET /orders/:id`). O banco restringe `operational_status` a 7 estados conhecidos.
- **Limitação:** o ambiente local não reproduziu a ocorrência real de produção/DEV (requer confirmação na homologação física).
- **Correção aplicada:**
  - API: parâmetro opcional retrocompatível `source` em `GET /orders` (`storefront|pos|ifood|99food|marketplace`), filtrado no servidor antes da paginação via `order-source-filter.ts`.
  - Mobile: visão Ativos coleta todas as páginas de 100 (até 500, com aviso de truncamento e deduplicação por `id` em `order-list.ts`), além de filtro por Origem.

## 5. Bloco E — Configurações Essenciais da Loja
- **Módulos em `src/settings/`:** Empresa (`/tenants/current`), Unidades (`/stores`, `/stores/:storeId`), Horários (`/operating-hours`, `/schedule`, `/status` com turnos overnight e `expectedVersion`), Entrega/Retirada/Pagamentos (`/orders/settings`, `/orders/delivery-zones`, Pix **manual** apenas), Identidade Visual (`/stores/:storeId/branding` + upload de logo/capa), Link e QR Code SVG local (`qr.ts` ISO 18004 puro sem dependência externa + `navigator.share`/copiar), e Áreas de Entrega (`/delivery-areas`, modos `LEGACY`/`SHADOW`, editor SVG touch-first sem WebGL/tokens externos, `expectedVersion`, `Idempotency-Key`, teste de ponto).
- **Bloqueio de contrato documentado (`minOrderAmount` / `defaultPrepTimeMinutes`):** `storeSettingsSchema` declara ambos, mas `updateStoreInputSchema` (`.strict()`) não os expõe e nenhuma camada (`orders.service.ts`, `apps/storefront`, `apps/merchant-web`) os consome no checkout. Não foi criada UI fictícia.

## 6. Migrations e Dependências
- **Migrations criadas:** nenhuma.
- **Dependências adicionadas:** nenhuma (câmera/galeria usam input nativo do WebView/sistema; QR Code e editor de áreas em SVG puro).

## 7. APK Android DEV
- **Caminho:** `apps/merchant-mobile/android/app/build/outputs/apk/dev/debug/app-dev-debug.apk`
- **Tamanho:** `6.522.093` bytes
- **SHA-256:** `D5EB11CBD64D98C09E44AAF23BADD02B7D960CA516600C6FB3216FF18854D55B`
- **Package / Flavor:** `com.pedehub.gestor.dev` (`versionCode: 1`, `versionName: "0.1.0-dev"`)
- **Build & Lint:** `gradlew.bat assembleDevDebug lintDevDebug` — `BUILD SUCCESSFUL`, `0 errors`.
- **Assinatura:** debug keystore padrão Android DEV (não comercial).
- **Permissões no Manifesto:** `INTERNET`, `POST_NOTIFICATIONS`, `VIBRATE` (nenhuma permissão invasiva adicionada).

## 8. Resultados dos Testes
- `apps/merchant-mobile` unitários: **59/59** passando (`node --experimental-strip-types --test src/*.test.ts src/*/*.test.ts`).
- `apps/api` regressão `mvp21b-orders-source-filter.test.ts`: **4/4** passando.
- E2E Playwright (`apps/merchant-mobile/e2e/mobile-e2e.mjs`): **8 jornadas/viewports** (`390x844`, `768x1024`, `844x390`, temas claro/escuro) passando com zero overflow horizontal (`E2E_EXIT=0`).
- Bateria geral do monorepo (`pnpm install --frozen-lockfile`, `pnpm -r run build`, `pnpm test`, `node scripts/check-env-docs.cjs`, `git diff --check`): executada após a última edição (ver seção final).

## 9. Checklist Único de Homologação Física (APK DEV)
- [ ] **Pedidos multicanal:** com >30 pedidos ativos no DEV, confirmar todos no Kanban e validar filtro por Origem (iFood / 99Food / Cardápio digital / PDV). Notificação continua abrindo `/orders/:id`.
- [ ] **Navegação e temas:** validar barra inferior (`Início | Pedidos | Cardápio | Vendas | Mais`), seletor de unidade no topo, botão voltar Android, teclado virtual e temas claro/escuro em retrato e paisagem.
- [ ] **Catálogo e imagens:** criar/editar categoria e produto simples, vincular grupo de complementos compartilhado, enviar foto pela câmera e galeria (<= 5 MB), publicar e pausar/reativar na unidade.
- [ ] **Combos e pizzas:** editar combo, editar pizza e alternar disponibilidade/preço na matriz tamanho × sabor.
- [ ] **Configurações da loja:** alterar horário de funcionamento (incluindo overnight), testar abertura/fechamento manual, editar zona nominal/pagamento, testar QR Code e compartilhamento do cardápio, e editar polígono/raio de área de entrega em modo `SHADOW` (sem ativar `GEOGRAPHIC`).
- [ ] **Foundation smoke:** login PKCE, troca rápida de unidade (A→B→A) sem vazamento de dados, offline bloqueando mutações.

## 10. Resumo para Trello (não sincronizado)
MVP-21B implementado localmente: Redesign Mobile First (5 abas + cabeçalho com seletor de unidade e alertas + temas), Catálogo completo (simples, variações, complementos, combos, pizzas, etiquetas, vitrines, conversão e upload de imagens), correção do gestor de pedidos multicanal (janela completa + filtro `source` no servidor), Configurações essenciais da loja (horários, entregas/pagamentos manuais, branding, QR Code SVG, áreas SVG touch-first) e APK DEV gerado. Pendente: homologação física, push/PR e decisão sobre `minOrderAmount`/`defaultPrepTimeMinutes`.
