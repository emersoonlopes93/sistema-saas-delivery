# MVP-16D — Storefront Profissional, White-label e Portal do Cliente

> **Estado oficial:** **Implementado na branch `feat/mvp16d-storefront-white-label-customer-portal`** (base `main@ea43b7faa0282c4a99bb774a8ba78dd33b2bd6cd`) e validado localmente em PostgreSQL 17.11 descartável e Playwright headless. **Não** integrado na `main`, **não** migrado no Supabase Cloud DEV (`zuysaglsyixtxszmrlex` permanece em `53/53`), **não** publicado em Dokploy/Vercel e com todas as flags sensíveis (`WEB_PUSH_ENABLED=false`, `WEB_PUSH_WORKER_ENABLED=false`, `FINANCE_LEDGER_POSTING_ENABLED=false`) preservadas desligadas.

---

## 1. Visão Arquitetural e Princípios de Isolamento

1. **Backend e banco únicos:** todo o MVP-16D reutiliza `apps/api` (NestJS) e o mesmo banco PostgreSQL/Supabase (`CatalogModule`, `StoresModule`, `CustomersModule`, `MarketingModule`, `OrdersModule`, `PaymentsModule`), sem criar segundo backend, segundo projeto Supabase ou ledger financeiro paralelo.
2. **Separação estrita de identidades:**
   - **Operacional (lojista/equipe):** `AuthGuard` + `TenantGuard` + `StoreGuard` + `PermissionsGuard`, apoiados em `tenant_memberships` / `store_memberships`.
   - **Plataforma:** `PlatformAuthGuard` (`platform_users`).
   - **Consumidor:** `ConsumerAuthGuard` + `consumer_accounts`, **proibido** de possuir `tenant_memberships`, `store_memberships` ou acesso a rotas `/api/stores`, `/api/orders`, `/api/customers`, `/api/marketing` ou `/api/platform`.
3. **Compra como visitante preservada:** o fluxo público `POST /api/public/orders/:tenantSlug/:storeSlug` com rastreamento por token (`/order/[token]`) continua operacional sem exigir login.
4. **Sem vinculação automática por coincidência:** contas `consumer_accounts` **não** herdam pedidos históricos ou cadastros de `customers` apenas por telefone ou e-mail coincidentes. O vínculo de pedido feito como visitante requer chamada autenticada a `POST /api/customer-portal/menu/:tenantSlug/:storeSlug/orders/claim` com `trackingToken` válido (validado em `claim_guest_order_atomic`).
5. **Política multi-tenant e filiais:** nunca há compartilhamento entre tenants. Por padrão conservador implementado neste MVP, perfis operacionais em `customers`, pedidos, favoritos, avaliações, pós-venda, cupons elegíveis, saldo/extrato de cashback e pontos de fidelidade ficam isolados estritamente por `(tenant_id, store_id)`.

---

## 2. Banco de Dados — Migration #54 (Somente Local / PG 17.11)

- **Arquivo:** `supabase/migrations/20261201120000_mvp16d_whitelabel_and_consumer_portal.sql`
- **SHA-256:** `c728bd05bb08a548fb116ad49cb71d7ee289d9f598fd50a27604b9d1cf269419`
- **Buckets de Storage:**
  - Criação do bucket público **`store-branding`** (`public = true`) dedicado exclusivamente aos assets publicados de marca da loja (`logo`, `cover`, `app_icon`, `share_image`), isolado por prefixo `<tenant_id>/<store_id>/<slot>/...`.
  - Preservação dos buckets privados **`catalog-images`** (`public = false`) e **`support-attachments`** (`public = false`).
- **Novas tabelas (RLS habilitado, zero privilégios para `anon`, `authenticated` e `PUBLIC`):**
  - `public.store_branding` — identidade visual white-label por `(tenant_id, store_id)` (nome comercial, tagline, descrição, cores `primary_color`/`accent_color`/`background_color`/`surface_color`/`text_color`, paths e MIME dos 4 slots de imagem e `version`).
  - `public.store_branding_cleanup` — fila assíncrona de remoção de assets órfãos após substituição ou exclusão.
  - `public.consumer_accounts` — identidade global do consumidor vinculada a `auth.users(id)`, com preferências de idioma/marketing e `session_revoked_after` para revogação server-side.
  - `public.consumer_addresses` — endereços salvos por `consumer_account_id` (chave única parcial garantindo apenas um endereço padrão ativo por consumidor).
  - `public.consumer_favorites` — produtos favoritados escopados por `(consumer_account_id, tenant_id, store_id, product_id)`.
  - `public.consumer_order_reviews` — avaliação do pedido concluído escopada por pedido + consumidor + loja.
  - `public.consumer_after_sales_requests` — solicitações de cancelamento, estorno ou suporte criadas pelo consumidor, visualizadas e tratadas pela loja sem executar movimentação financeira direta fora dos fluxos oficiais.
- **Evoluções aditivas compatíveis:**
  - `consumer_account_id` em `public.customers` e `public.orders`, preservando clientes visitantes existentes via índices únicos parciais (`customers_guest_tenant_phone_uniq` para `consumer_account_id IS NULL` e `customers_consumer_tenant_uniq` para `consumer_account_id IS NOT NULL`).
- **Funções SQL (`SECURITY DEFINER SET search_path = ''`, execução restrita a `service_role`):**
  - `public.is_consumer_session_active(p_user_id, p_token_iat, p_session_id)` — valida estado do usuário via `pg_catalog.to_jsonb(u)` (banimento, exclusão, `session_revoked_after`) e verifica dinamicamente `auth.sessions`/`auth.refresh_tokens` via `to_regclass`.
  - `public.upsert_consumer_address_atomic(...)` — atualização atômica com lock por `consumer_account_id` evitando corrida em `is_default`.
  - `public.claim_guest_order_atomic(...)` — associação segura de pedido visitante após validação de `tracking_token`, protegida contra apropriação por terceiros.
  - `public.create_public_order(...)` — preserva integralmente precificação do servidor, delivery geográfico, cupom, idempotência e checkout de visitante, adicionando quando autenticado o vínculo com `consumer_account_id` e débito/estorno FIFO atômico de cashback/pontos por `(tenant_id, store_id)` sem acionar `FINANCE_LEDGER_POSTING_ENABLED`.

---

## 3. Contratos, White-label, Upload e QR Code

- **`packages/contracts/src/whitelabel-portal.ts`:** schemas Zod compartilhados para white-label (`storeBrandingUpdateSchema`, `brandingAssetSlotSchema`, contraste/cores hex seguras, defaults sem CSS/JS arbitrário), autenticação do consumidor, endereços, reivindicação de pedido, checkout autenticado, avaliações e pós-venda.
- **`packages/utils/src/qrcode.ts`:** geração local de QR Code (`generateQrCodeSvg`, `generateQrCodeDataUrl`) com pacote `qrcode`, utilizada tanto no editor white-label do `merchant-web` quanto no modal de compartilhamento do `storefront`.
- **Segurança de upload (`apps/api/src/core/security/image-upload.validator.ts`):**
  - Validação real por *magic bytes* (PNG, JPEG, WebP), extensão compatível, rejeição explícita de SVG/HTML/executáveis/scripts, limite de tamanho por slot e inspeção binária de dimensões (`width` x `height` + exigência de proporção quadrada para `app_icon`).
- **Rotas no `StoresController` (`GET/PATCH /api/stores/:storeId/branding`, `POST/DELETE /api/stores/:storeId/branding/assets/:slot`):** protegidas por `AuthGuard`, `TenantGuard`, `StoreGuard` e `PermissionsGuard` (`STORE_VIEW` / `STORE_SETTINGS_MANAGE`).
- **Painel do Lojista (`apps/merchant-web`):**
  - Novo editor em `/settings/branding` com pré-visualização mobile/desktop, validação de contraste WCAG AA indicativo, upload/remoção dos 4 slots e download de QR Code (SVG/PNG).
  - Cartão ativo de **Identidade visual / White-label** em `/settings`, atalho em `/settings/store`, atualização do card de **Impressoras Térmicas** em `/integrations` para apontar ao módulo existente `/settings/printing`, e gaveta/painel de **Pós-venda e Avaliações** em `/orders`.

---

## 4. APIs Públicas, Autenticação do Consumidor e Portal

- **Catálogo Público (`apps/api/src/modules/catalog/public-catalog.controller.ts`):**
  - Mantidos `GET /api/public/menu/:tenantSlug/:storeSlug`, `GET .../products/:productId`, `POST .../products/:productId/price`, adicionando `GET .../branding` e dados públicos de marca/horário/fulfillment na carga inicial sem alterar os campos de `menu.products[]`.
- **Autenticação do Consumidor (`ConsumerAuthController`, prefixo `/api/public/customer-auth`):**
  - `POST /register`, `POST /login`, `POST /refresh`, `POST /forgot-password`, `POST /logout` protegidos por `ConsumerAuthRateGuard` (`POST /logout` também usa `ConsumerAuthGuard`).
  - Integrado ao Supabase Auth existente com mensagens genéricas anti-enumeração, validação anti-open-redirect para recuperação de senha e sem concessão de memberships operacionais.
- **Portal do Consumidor (`ConsumerPortalController`, prefixo `/api/customer-portal`, protegido por `ConsumerAuthGuard` + `PublicRateGuard` e `Cache-Control: no-store`):**
  - Perfil e privacidade: `GET/PATCH /me`
  - Endereços: `GET/POST /addresses`, `PATCH/DELETE /addresses/:addressId`
  - Visão da loja, favoritos e benefícios: `GET /menu/:tenantSlug/:storeSlug/overview`, `GET/POST/DELETE /menu/:tenantSlug/:storeSlug/favorites...`, `GET /menu/:tenantSlug/:storeSlug/benefits` (cupons, saldo/extrato/expiração de cashback, pontos e recompensas isolados na loja)
  - Pedidos, recompra e checkout autenticado: `GET /menu/:tenantSlug/:storeSlug/orders`, `POST .../orders/claim`, `GET .../orders/:orderId`, `POST .../orders/:orderId/rebuy` (recalcula disponibilidade, variações, complementos, preços e modalidades atuais sem reutilizar valor histórico), `POST /menu/:tenantSlug/:storeSlug/orders`
  - Pós-venda e avaliação: `POST .../orders/:orderId/review`, `GET/POST .../after-sales`
- **Atendimento da Loja (`OrdersController`):**
  - `GET /api/orders/after-sales`, `PATCH /api/orders/after-sales/:requestId`, `GET /api/orders/reviews` (posicionados antes de `@Get(':id')` e protegidos por `ORDERS_VIEW`/`ORDERS_CANCEL`).

---

## 5. Storefront, `.detail-image`, PWA Dinâmica e SEO/Open Graph

- **Redesign do Storefront (`apps/storefront/src/app/menu/[tenantSlug]/[storeSlug]/storefront.tsx`, `checkout-panel.tsx`, `style.css`):**
  - Layout responsivo mobile-first preservando experiência desktop (`390px`, `768px` e `1280px` validados sem overflow horizontal).
  - Cabeçalho com logo, capa, nome comercial, descrição, status aberto/fechado, retirada/entrega, busca de produtos, navegação por categorias, modal de detalhes, resumo do carrinho, checkout integrado (visitante ou autenticado) e navegação inferior mobile (`pwa-storefront-banner.tsx` ajustado para `bottom: 72`).
  - Correção específica de `.detail-image`: `width: auto; max-width: 100%; height: auto; max-height: 360px; object-fit: contain;` preservando proporção natural sem distorção ou recorte indevido (validado inclusive em imagem retrato `360x720`).
- **PWA Dinâmica por Loja:**
  - `apps/storefront/src/app/menu/[tenantSlug]/[storeSlug]/manifest.webmanifest/route.ts` gera `id`, `name`, `short_name`, `start_url`, `scope`, `theme_color`, `background_color` e ícones `192x192`, `512x512` e `maskable` estáveis por `(tenantSlug, storeSlug)`, corrigindo o fallback `"Cardápio Digital — PedeHub"` quando há identidade cadastrada ou nome real da loja.
  - `apps/storefront/src/app/menu/[tenantSlug]/[storeSlug]/pwa-icon/[kind]/route.ts` entrega ícones dinâmicos (`192`, `512`, `maskable`, `apple`) com fallback SVG/PNG coerente quando não houver upload customizado.
  - Service Worker do MVP-16B (`sw.js`) preservado integralmente sem armazenar tokens, PII, endereços, pedidos autenticados, respostas `/api/*`, Pix ou URLs assinadas privadas. `WEB_PUSH_ENABLED=false` mantido.
- **SSR / SEO / Compartilhamento:**
  - `apps/storefront/src/app/menu/[tenantSlug]/[storeSlug]/page.tsx` + `apps/storefront/src/lib/storefront-ssr.ts` renderizam `generateMetadata` e `generateViewport` no HTML SSR inicial com `<title>`, `<meta name="description">`, Open Graph (`og:title`, `og:description`, `og:image`, `og:url`), `<link rel="canonical">`, favicon/Apple Touch Icon e dados iniciais da vitrine sem depender de JS para crawlers.
  - `apps/storefront/src/components/share-qr-modal.tsx` oferece compartilhamento nativo (`navigator.share`), cópia do link e QR Code da loja.
  - **Headers CSP/noindex (`security-headers.mjs` sincronizado nos 3 apps):** `/portal/:path*` marcado com `noindex`/`no-store`; `script-src`/`connect-src` contempla Mercado Pago; `img-src` aceita `https://*.supabase.co`.

### Limitação conhecida de cache de prévia externa (WhatsApp / Redes Sociais)
- Plataformas como WhatsApp (`WhatsApp/2.x`) e Meta Crawler armazenam em cache as tags Open Graph (`og:title`, `og:description`, `og:image`) por domínio/URL. Alterações feitas pelo lojista no editor white-label atualizam o SSR HTML e o parâmetro de versão da URL da imagem imediatamente na aplicação, porém **não garantem invalidação instantânea** do cache de crawlers externos já indexados.

---

## 6. Validações Executadas nesta Branch

- `node scripts/mvp16d-db-test.cjs` — valida upgrade `#53 -> #54`, instalação limpa `54/54` em PG 17.11 Docker, bucket `store-branding` público vs buckets privados, RLS/grants restritivos, revogação de sessão `is_consumer_session_active`, isolamento visitante vs consumidor, claim anti-hijack, corrida concorrente de cashback, reversão em cancelamento e lock de endereço padrão.
- `node scripts/db-security-audit.cjs` — auditoria de segurança SQL em PG 17.11 (`54 migrations`, zero novos achados).
- `node scripts/mvp16d-storefront-e2e.cjs` — E2E Playwright com stub API validando viewports `390px`/`768px`/`1280px`, `.detail-image` retrato `360x720` sem distorção, SSR HTML sem JS, `manifest.webmanifest`, `pwa-icon`, checkout visitante, modal de compartilhamento + QR, login no portal/benefícios/recompra e isolamento estrito do Cache Storage do SW.
- `node scripts/mvp16b-pwa-browser.cjs` — regressão PWA do MVP-16B (`manifests`, `sw_active`, `strict_cache`, `logout_wipe`, viewports).
- `pnpm.cmd install --frozen-lockfile`, `pnpm.cmd -r run build`, `pnpm.cmd test` (incluindo `mvp16a-route-authorization.test.ts`, `mvp16a-public-menu-batch.test.ts`, `mvp16d-whitelabel-portal.test.ts` e `scripts/security-headers-sync.test.cjs`), `node scripts/check-env-docs.cjs` e `git diff --check`.

---

## 7. Gates Independentes e Próximos Passos

1. **Gate 1 — Revisão e Merge na `main`:** publicação da branch `feat/mvp16d-storefront-white-label-customer-portal` como Draft PR, CI completo verde, revisão técnica e autorização explícita do responsável humano para merge.
2. **Gate 2 — Migration `#54` no Supabase Cloud DEV (`zuysaglsyixtxszmrlex`):** backup lógico novo testado por restauração isolada + `node scripts/migration-gate.cjs` + autorização explícita antes de aplicar no DEV (`53 -> 54`).
3. **Gate 3 — Deploy Coordenado:** redeploy da `apps/api` (Dokploy) seguido de `apps/storefront`, `apps/merchant-web` e `apps/platform-admin` (Vercel), validando variáveis de ambiente e rotas SSR/manifest em HTTPS.
4. **Gate 4 — Homologação Controlada (Flags Preservadas):** validar em domínio HTTPS real o compartilhamento no WhatsApp, instalação PWA Android Chrome / iOS Safari (`standalone`), editor white-label, checkout visitante vs portal do cliente e atendimento de pós-venda; manter `WEB_PUSH_ENABLED=false`, `WEB_PUSH_WORKER_ENABLED=false` e `FINANCE_LEDGER_POSTING_ENABLED=false` até aprovações específicas de seus respectivos gates.
