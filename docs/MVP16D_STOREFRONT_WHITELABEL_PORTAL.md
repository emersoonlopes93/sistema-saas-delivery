# MVP-16D — Storefront Profissional, White-label e Portal do Cliente

> **Estado oficial:** **Implementado e endurecido após 1ª, 2ª e 3ª revisões independentes na branch `feat/mvp16d-storefront-white-label-customer-portal` / [PR #57](https://github.com/emersoonlopes93/sistema-saas-delivery/pull/57) em Draft** (base `main@ea43b7faa0282c4a99bb774a8ba78dd33b2bd6cd`), validado em PostgreSQL 17.11 descartável, GoTrue (`v2.197.0`) + Mailpit reais e Playwright headless. **Não** integrado na `main`, **não** migrado no Supabase Cloud DEV (`zuysaglsyixtxszmrlex` permanece em `53/53`), **não** publicado em Dokploy/Vercel e com todas as flags sensíveis (`WEB_PUSH_ENABLED=false`, `WEB_PUSH_WORKER_ENABLED=false`, `FINANCE_LEDGER_POSTING_ENABLED=false`) preservadas desligadas.

---

## 1. Visão Arquitetural e Princípios de Isolamento

1. **Backend e banco únicos:** todo o MVP-16D reutiliza `apps/api` (NestJS) e o mesmo banco PostgreSQL/Supabase (`CatalogModule`, `StoresModule`, `CustomersModule`, `MarketingModule`, `OrdersModule`, `PaymentsModule`), sem criar segundo backend, segundo projeto Supabase ou ledger financeiro paralelo.
2. **Separação estrita, durável e fail-closed de identidades (P0.1 + Correção Residual #4):**
   - **Operacional (lojista/equipe):** `AuthGuard` + `TenantGuard` + `StoreGuard` + `PermissionsGuard` (`is_operational_user_eligible(uuid)` em SQL rejeita qualquer usuário listado em `consumer_accounts` **ou** em `public.identity_classifications` — inclusive contas `pending_deletion`/`deleted`, mesmo se `deleteUser` no GoTrue falhar temporariamente — tanto em rotas operacionais quanto em `complete_onboarding` e `accept_team_invitation`, serializados por advisory locks por `auth_user_id` sem depender de `raw_user_meta_data`). `register_consumer_account_atomic` registra a classificação durável atomicamente, e `safeCompensatingDeleteNewUser` só executa exclusão compensatória em criação própria `<60s` sem histórico prévio.
   - **Plataforma:** `PlatformAuthGuard` (`platform_users`), bloqueado de acessar o portal consumidor.
   - **Consumidor:** `ConsumerAuthGuard` + `is_consumer_session_active(uuid, uuid)` exigindo `session_id` JWT não nulo pertencente ao usuário, sessão GoTrue válida, refresh token ativo/não revogado, ausência de revogação em `consumer_revoked_sessions` (local/global), `session_revoked_after` e ausência absoluta de `platform_users`, `tenant_memberships` e `store_memberships`. Nenhum endpoint confia em `raw_user_meta_data` ou `account_type` editáveis pelo cliente; erros de RPC bloqueiam fail-closed sem fallback permissivo.
3. **Compra como visitante preservada + idempotência retrocompatível (P0.2 + Correção Residual #1):** o fluxo público `POST /api/public/menu/:tenantSlug/:storeSlug/orders` com rastreamento por token (`/order/[token]`) continua operacional sem exigir login. `OrdersService.createPublicOrder` preserva exatamente `fingerprint(input)` da `main@ea43b7f` para visitantes e vincula `{ authMode: 'consumer', consumerAccountId, input }` no `requestHash` para consumidores autenticados. A RPC `find_public_order_replay` adquire advisory lock por chave de idempotência e devolve replays autorizados **antes** das validações mutáveis (preço, disponibilidade, cupom e cobertura) — inclusive em corridas no `catch` —, mantendo rejeição de `consumer_account_id`/payload divergente (`idempotency_key_reused`) sem expor `publicToken` e sem jamais relaxar checagens para criação de novos pedidos.
4. **Sem vinculação automática por coincidência + vínculo explícito por token e telefone (P0.6 + Correção Residual #5):** contas `consumer_accounts` **não** herdam pedidos históricos ou cadastros de `customers` por telefone/e-mail coincidentes. `claim_guest_order_atomic` exige `consumer_accounts.email_verified = true`, telefone normalizado coincidente e emite erro uniforme (`order_claim_rejected`). A UI comunica explicitamente *"Vincular pedido por token e telefone"* e esclarece que a ação comprova apenas a posse dos dados do pedido (sem verificação de telefone via OTP; eventual validação OTP fica registrada como decisão futura de roadmap).
5. **Política multi-tenant, filiais e retenção LGPD (P0.6):** nunca há compartilhamento entre tenants nem entre filiais (`customers`, pedidos, favoritos, avaliações, pós-venda, cupons, cashback e fidelidade são estritamente escopados por `(tenant_id, store_id)`). Chaves estrangeiras para `consumer_accounts` em `customers`, `orders`, `consumer_order_reviews` e `consumer_after_sales_requests` usam `ON DELETE RESTRICT` e `consumer_accounts.auth_user_id` aceita `NULL`, permitindo que `deactivate_or_delete_consumer_account` marque `identity_classifications` como `pending_deletion`, anonimize PII (`Conta removida`, telefone/e-mail limpos, endereços e favoritos removidos) preservando integridade fiscal/pedidos históricos e só conclua `confirm_consumer_auth_deleted` (`deleted`) quando o GoTrue confirmar `deleteUser` (com reintento explícito em `retryPendingConsumerAuthDeletion`).

---

## 2. Banco de Dados — Migration #54 (Somente Local / PG 17.11)

- **Arquivo:** `supabase/migrations/20261201120000_mvp16d_whitelabel_and_consumer_portal.sql`
- **Tamanho / Line Endings / SHA-256:** **133.161 bytes (LF)** · **`3ee3d46e05e2fe8b59d36f7f1841349d9cce653f45dc652505f1611ce3d7f4b1`**
- **Buckets e Policies de Storage (`storage.objects`):**
  - Bucket público **`store-branding`** (`public = true`) dedicado exclusivamente a `logo`, `cover`, `app_icon` e `share_image`, isolado por prefixo `<tenant_id>/<store_id>/<slot>/...`, com policy explícita **`store_branding_public_read_only`** (`SELECT` para `public`) e **zero** políticas de escrita/remoção para `anon` ou `authenticated`.
  - Preservação integral dos buckets privados **`catalog-images`** (`public = false`) e **`support-attachments`** (`public = false`).
- **Novas tabelas (RLS habilitado, zero privilégios para `anon`, `authenticated` e `PUBLIC`):**
  - `public.store_branding` — identidade visual white-label por `(tenant_id, store_id)`, com paths dedicados para os 4 slots principais e para as 4 variantes PNG PWA pré-geradas (`pwa_icon_192_path`, `pwa_icon_512_path`, `pwa_icon_maskable_path`, `pwa_icon_apple_path`) e `version`.
  - `public.store_branding_cleanup` — fila assíncrona de remoção de assets órfãos consumida via `claim_store_branding_cleanup_batch` (`FOR UPDATE SKIP LOCKED`, validando todas as 8 colunas de path antes de excluir).
  - `public.identity_classifications` — classificação durável de identidade (`auth_user_id`, `identity_kind` `consumer`/`operational`/`platform`, `status` `active`/`pending_deletion`/`deleted`) que persiste mesmo após exclusão ou falha transitória em `auth.users`.
  - `public.consumer_accounts` — identidade global do consumidor vinculada a `auth.users(id)` (`auth_user_id` anulável para anonimização), consentimentos LGPD/marketing, `session_revoked_after`, `recovery_session_id` e `recovery_authorized_until`.
  - `public.consumer_revoked_sessions` — registro durável por `session_id` de encerramentos locais e globais.
  - `public.consumer_refresh_grace` — coordenação distribuída multi-instância de rotação de refresh tokens com payload criptografado em repouso (`AES-256-GCM`).
  - `public.consumer_addresses` — endereços salvos por `consumer_account_id` (índice único parcial garantindo apenas um endereço padrão).
  - `public.consumer_favorites`, `public.consumer_order_reviews`, `public.consumer_after_sales_requests` — escopadas por `(tenant_id, store_id)` e protegidas com `ON DELETE RESTRICT`.
- **Evoluções aditivas e concorrência (P0.1–P0.6, P1 e Correções Residuais):**
  - `consumer_account_id` em `public.customers` e `public.orders` (índices únicos parciais preservando visitantes históricos).
  - **`is_operational_user_eligible(p_user_id)`**, **`register_consumer_account_atomic(...)`**, **`confirm_consumer_auth_deleted(p_auth_user_id)`** + wrappers endurecidos com advisory locks de **`complete_onboarding(jsonb)`** e **`accept_team_invitation(...)`**.
  - **`is_consumer_session_active(p_auth_user_id, p_auth_session_id)`**, **`revoke_consumer_sessions_atomic(...)`**, **`record_consumer_recovery_authorization(...)`**, **`claim_consumer_refresh_slot(...)`** e **`complete_consumer_refresh_slot(...)`**.
  - **`find_public_order_replay`**, **`create_public_order`**, **`create_pos_order`**, **`accrue_order_loyalty`** e **`reverse_order_loyalty`** — locks ordenados (`order_idem:` -> `cb_wallet:` / `pts_wallet:`), validação completa de regras de cupom sob `FOR UPDATE` (`coupon_policy_changed`), revalidação pós-lock de saldos FIFO, guarda explícita contra esgotamento concorrente de lotes (`v_to_consume <> 0`) e correção de bug legado em `reverse_order_loyalty` (`idempotency_key NOT LIKE 'rev_%'`).
  - **`update_store_branding_atomic`**, **`set_store_branding_asset_atomic`** (usando `pg_catalog.array_remove` contra `NULL` em `ANY(...)`) e **`claim_store_branding_cleanup_batch`**.

---

## 3. Contratos, White-label, Upload `sharp`, PWA e QR Code

- **`packages/contracts/src/whitelabel-portal.ts`:** schemas Zod para branding (`storeBrandingUpdateSchema`, cores hex seguras, defaults sem CSS/JS arbitrário), autenticação (`consumerVerifyCallbackSchema`, `consumerUpdatePasswordSchema`, `consumerLogoutSchema`, `consumerDeactivateAccountSchema`), endereços (`consumerAddressInputSchema` aceitando `01310-100` e `01310100` normalizados em 8 dígitos) e portal.
- **Processamento e segurança de upload (`apps/api/src/core/security/image-upload.validator.ts` + `BrandingService`):**
  - Validação por magic bytes + decodificação e re-codificação raster via **`sharp`** (PNG/JPEG/WebP reais, strip de metadados EXIF/ICC/executáveis, rejeição absoluta de SVG/HTML/scripts) e geração síncrona no upload das 4 variantes PNG PWA (`192x192`, `512x512`, `512x512` maskable com área segura 72%, `180x180` apple).
  - Rota dinâmica de entrega `apps/storefront/src/app/menu/[tenantSlug]/[storeSlug]/pwa-icon/[kind]/route.ts` valida estritamente origem/caminho UUID de `store-branding`, bloqueia HTTP/loopback/IPs privados em produção (`redirect: 'error'`, limite 2 MB) e retorna PNG real em todos os tamanhos (fallback também rasterizado com `sharp`, coerente com `type: 'image/png'` em `manifest.webmanifest`).
- **Painel do Lojista (`apps/merchant-web`):** editor `/settings/branding` com pré-visualização, contraste WCAG AA indicativo, QR Code SVG/PNG (`packages/utils/src/qrcode.ts`), atalhos em `/settings` e `/settings/store`, vínculo `/integrations` -> `/settings/printing` e painel pós-venda/avaliações em `/orders`.

---

## 4. APIs, Sessão BFF `HttpOnly` + CSRF e Portal do Consumidor

- **Autenticação do Consumidor (`ConsumerAuthController`, `/api/public/customer-auth`):**
  - Clientes efêmeros stateless por requisição (`SupabaseService.createStatelessAnonClient()`) evitando poluição do singleton admin; `ConsumerAuthRateGuard` protege os endpoints (respeitando `NODE_ENV=test && RATE_LIMIT_ENABLED=false` apenas em suítes locais/CI).
  - Endpoints: `POST /register` (grava `register_consumer_account_atomic` + `safeCompensatingDeleteNewUser` restrita a usuário próprio `<60s` sem registros prévios + resposta neutra anti-enumeração), `POST /login` (checa `is_consumer_session_active`), `POST /refresh` (coordenação multi-instância em PostgreSQL `claim_consumer_refresh_slot`/`complete_consumer_refresh_slot` + `consumer_refresh_grace` AES-256-GCM e `is_consumer_session_active` pós-rotação), `POST /verify-callback` (rotaciona `RT`, valida mesmo par `user.id`/`session_id` e só autoriza recuperação via `amr` `recovery`, `tokenHash` de recuperação ou `otp` com e-mail previamente verificado e `recovery_sent_at` recente gravando `record_consumer_recovery_authorization`), `POST /forgot-password`, `POST /update-password` (rejeita flags do cliente, exige sessão de recuperação autorizada ou `currentPassword` válido e revoga imediatamente todas as sessões anteriores `global` antes de qualquer logout do navegador), `POST /logout` (`local`/`global` com revogação durável em `consumer_revoked_sessions` e inspeção explícita de `{ error }` do GoTrue lançando `BadGatewayException` em falha remota). Usa estritamente `STOREFRONT_URL` para redirects sem fallback inseguro de `CORS_ORIGINS` ou `localhost` em produção.
- **BFF Same-Origin no Storefront (`apps/storefront/src/lib/consumer-bff.ts` + `/api/consumer/*`):**
  - Nenhuma persistência de `access_token`, `refresh_token` ou PII em `localStorage` / `sessionStorage`.
  - Cookies `HttpOnly` isolados do painel operacional (`pedehub_consumer_at`, `pedehub_consumer_rt`, `pedehub_consumer_cid`, `Secure` dinâmico em HTTPS) + limpeza explícita de `pedehub_consumer_rt` quando ausente + proteção double-submit CSRF (`pedehub_consumer_csrf` + cabeçalho `x-consumer-csrf` + checagem `Origin`/`Referer`) em toda mutação (`/api/consumer/auth/*` e `/api/consumer/portal/*`).
  - Persistência dos cookies rotacionados no caminho inicial de `!accessToken && refreshToken` do proxy `/api/consumer/portal/[...path]`; suporte a logout com `refreshToken` quando `accessToken` está ausente/expirado retornando HTTP `502` `{ ok: false, localCleared: true, remoteRevoked: false }` quando GoTrue não confirma revogação; proteção `409` por `x-consumer-id` contra `pedehub_consumer_cid` + `AbortController` + `sessionEpoch` + `BroadcastChannel` entre abas (`apps/storefront/src/lib/consumer-session.ts`).
- **Portal do Consumidor (`ConsumerPortalController`, `/api/customer-portal`):**
  - `GET/PATCH /me`, `POST /me/deactivate` (inspeciona retorno GoTrue e distingue `pendingAuthDeletion`/`authDeleted`, suportando `retryPendingConsumerAuthDeletion`), `GET/POST/PATCH/DELETE /addresses...`, `GET .../overview`, `GET/POST/DELETE .../favorites...`, `GET .../benefits`, `POST .../coupons/validate`, `GET/POST .../orders/claim`, `POST .../orders/:orderId/rebuy`, `POST .../orders`, `POST .../orders/:orderId/review`, `GET/POST .../after-sales`.

---

## 5. Storefront, `.detail-image`, SSR e Service Worker

- Redesign responsivo mobile-first validado em `390px`, `768px` e `1280px`; `.detail-image` preservado com `object-fit: contain` sem distorção/recorte; SSR HTML completo com Open Graph/canonical; SW do MVP-16B mantido estritamente sem cache de `/api/*`, `/api/consumer/*`, tokens ou PII; `WEB_PUSH_ENABLED=false` preservado.
- **Limitação externa conhecida:** crawlers como WhatsApp/Meta aplicam cache próprio por URL nas tags Open Graph após indexação inicial.

---

## 6. Matriz de Validações Executadas e CI (`.github/workflows/ci.yml`)

- **CI da PR (`.github/workflows/ci.yml`):** além de build, testes unitários, `check-env-docs.cjs`, `mvp16b-pwa-browser.cjs` e `mvp13b-h2-h6-real-api-test.cjs`, executa agora integralmente `db-security-audit.cjs`, `mvp16d-db-test.cjs`, `mvp16d-storefront-e2e.cjs` e `mvp16d-gotrue-e2e.cjs`.
- `pnpm.cmd install --frozen-lockfile`, `pnpm.cmd -r run build` (todos os 13 pacotes/apps), `pnpm.cmd test` (`418` testes em `@saas/api`, além das suítes de `contracts`, `migration-gate`, `check-env-docs`, `backup/security-headers`), `node scripts/check-env-docs.cjs` e `git diff --check`.
- `node scripts/db-security-audit.cjs` — PostgreSQL 17.11 descartável, 54 migrations, zero novos achados.
- `node scripts/mvp16d-db-test.cjs` — upgrade `#53 -> #54`, compatibilidade passiva com API anterior (`ea43b7f`), instalação limpa `54/54`, storage `SELECT`-only, `find_public_order_replay`, `identity_classifications` durável pós-anonimização, corrida `register_consumer_account_atomic` vs `accept_team_invitation`, revogação local/global (`consumer_revoked_sessions`), coordenação de slot `claim_consumer_refresh_slot`/`complete_consumer_refresh_slot`, e concorrência P0.1–P0.6 & P1.
- `node scripts/mvp16d-gotrue-e2e.cjs` — integração real ponta a ponta com PostgreSQL 17.11 + `supabase/gotrue:v2.197.0` (`AUTOCONFIRM=false`) + `axllent/mailpit` + PostgREST + `apps/api/dist/main.js` + `apps/storefront` BFF + Playwright Chromium: onboarding/invite bloqueados (`403` e RPC SQL), onboarding lojista `201` com claim adversário ignorado, bloqueio de lojista e `platform_users` no portal (`403`), pedido visitante + vínculo por token/telefone, idempotência HTTP retrocompatível (`ea43b7f` + `PRIMEIRA10` sob mudança de preço/estoque e concorrência + `409` divergente/cruzado), BFF refresh inicial com rotação `RT2`, corrida 4-way em `/api/consumer/session`, `409` em `x-consumer-id` divergente, logout sem AT usando RT + `502` explícito sob falha injetada do GoTrue limpando cookies, recuperação via Mailpit + bloqueio de spoofing `password` AMR + revogação imediata `401` da sessão prévia antes de qualquer logout, troca de senha autenticada exigindo `Senha atual`, anonimização com falha injetada de `deleteUser` mantendo bloqueio operacional (`pending_deletion` -> `deleted`), `390/768/1280px` e zero cache SW de `/api/*`.
- `node scripts/mvp16d-storefront-e2e.cjs`, `node scripts/mvp16b-pwa-browser.cjs` e `node scripts/mvp13b-h2-h6-real-api-test.cjs` — regressões completas aprovadas.

---

## 7. Runbook Coordenado de Rollout e Rollback (4 Gates Independentes)

1. **Gate 1 — Revisão, CI e Janela de Merge na `main`:**
   - Manter PR #57 em Draft até conclusão do CI completo (`.github/workflows/ci.yml`) e aprovação independente.
   - **Ordem obrigatória porque o merge na `main` dispara deploy automático na Vercel:** aplicar a Migration `#54` no Supabase Cloud DEV (`zuysaglsyixtxszmrlex`) e promover/preparar o backend (`Dokploy`) **antes** do merge na `main` (ou manter o storefront em modo compatível enquanto a API sobe).
2. **Gate 2 — Migration `#54` no Supabase Cloud DEV (`zuysaglsyixtxszmrlex`) — Pré-Merge:**
   - Gerar novo backup lógico completo no DEV e comprovar restauração isolada antes da execução.
   - Executar `node scripts/migration-gate.cjs --target=dev` e aguardar autorização explícita.
   - **Compatibilidade da API anterior (`ea43b7f`) com o schema `#54`:** todas as colunas, tabelas e RPCs da Migration `#54` são aditivas e `OrdersService` mantém `fingerprint(input)` para visitantes, permitindo aplicar `#54` antes do redeploy da API sem quebrar checkout ou painel operacional existentes.
3. **Gate 3 — Deploy Coordenado e Pré-requisitos de Ambiente:**
   - **Supabase GoTrue (Dashboard DEV):** configurar URLs de confirmação/recuperação na **Redirect Allowlist** (`https://<storefront-domain>/menu/**`) e configurar o template de **Reset Password** com `?token_hash={{ .TokenHash }}&type=recovery` (garantindo verificação server-side estrita via `verifyOtp(..., type: 'recovery')`).
   - **Dokploy (`apps/api`):** configurar `STOREFRONT_URL=https://cardapio-pedehub.vercel.app` (ou domínio vigente) e `CORS_ORIGINS`; preservar `APP_ENV=dev`, `WEB_PUSH_ENABLED=false`, `WEB_PUSH_WORKER_ENABLED=false` e `FINANCE_LEDGER_POSTING_ENABLED=false`. Promover API **antes** ou simultaneamente aos frontends.
   - **Vercel (`apps/storefront`, `apps/merchant-web`, `apps/platform-admin`):** configurar `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` e `STOREFRONT_INTERNAL_API_URL`.
   - **Compatibilidade temporária do frontend novo com API anterior:** caso o build da Vercel suba segundos antes do container Dokploy, o cardápio público e checkout visitante (`/menu/[tenantSlug]/[storeSlug]` e `/order/[token]`) continuam operando normalmente; apenas as rotas novas do Portal (`/api/consumer/*`, `/settings/branding`) retornam erro gracioso até a API nova ficar saudável.
4. **Gate 4 — Smoke Controlado, Homologação e Plano de Rollback Sem Perda de Dados:**
   - **Smoke após deploy:** `/api/health`, `/api/health/ready`, `/menu/<tenant>/<store>` (SSR/OG), `/manifest.webmanifest`, `/pwa-icon/192` (PNG), `/api/consumer/session` (`200 { authenticated: false }`), fluxo completo signup/confirm/login/claim/checkout/recovery (`token_hash`)/logout em HTTPS real, instalação PWA Android/iOS e editor `/settings/branding` no `merchant-web`.
   - **Rollback sem perda de dados novos:** em caso de falha pós-deploy, reverter apenas os deployments da Vercel e do Dokploy para `ea43b7faa0282c4a99bb774a8ba78dd33b2bd6cd` — **não** reverter/dropar a Migration `#54` em produção/DEV após existir tráfego novo, pois a API anterior (`ea43b7f`) opera normalmente sobre o schema aditivo da `#54` preservando pedidos, branding e contas criadas; restauração do snapshot pré-#54 só é aplicável se não houver dados novos a preservar.
