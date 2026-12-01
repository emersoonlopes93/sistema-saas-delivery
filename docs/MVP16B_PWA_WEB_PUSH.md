# MVP-16B — PWA Progressiva e Web Push do PedeHub

> **Atualização Pós-Deploy:** `01/12/2026` | **Main:** `b5bf5c3862d667153689ec902bd12d202b7d310b` (PR #55, CI `46580118123`) | **Migration #52:** `52/52` no DEV (`zuysaglsyixtxszmrlex`)

---

## 1. Arquitetura Implementada

- **Merchant Web (`apps/merchant-web`):** PWA instalável (`src/app/manifest.ts`, ícones `192x192`, `512x512`, `maskable`, `apple-touch-icon.png`), Service Worker estrito (`public/sw.js`), página offline estática (`public/offline.html`), gerenciador de ciclo de vida (`PwaRuntimeManager`), e painel de Web Push integrado à `NotificationCenter` (`WebPushPanel`).
- **Storefront (`apps/storefront`):** PWA instalável com manifest raiz (`src/app/manifest.ts`) e manifest dinâmico por loja (`src/app/menu/[tenantSlug]/[storeSlug]/manifest.webmanifest/route.ts`), Service Worker estrito (`public/sw.js`) e `PwaStorefrontBanner` (sem Web Push).
- **Platform Admin (`apps/platform-admin`):** mantido **fora** do escopo PWA nesta fase.
- **Backend (`apps/api`):** criptografia Web Push pura em `node:crypto` (RFC 8291 `aes128gcm` + RFC 8292 VAPID ES256, zero dependências externas de push), proteção SSRF com allowlist de provedores, pinning de IP anti-DNS-rebinding, validação de IP real no socket, TLS estrito e bloqueio de redirecionamentos (`sendSafeWebPushRequest`), política compartilhada de notificações (`notification-policy.ts`), `WebPushService` + endpoints `/api/notifications/push/*` protegidos por `AuthGuard`, `TenantGuard`, `StoreGuard`, `PermissionsGuard`, `EntitlementsGuard`, bloqueio de sessões assistidas e `platform_users`.
- **Banco (Migration #52 `20261130120000_mvp16b_web_push_subscriptions.sql`):** tabelas `web_push_subscriptions` e `web_push_deliveries` exclusivas de `service_role` (zero privilégios para `anon`/`authenticated`), FKs compostas `(tenant_id, store_id)`, trigger de contexto `validate_web_push_delivery_context`, RPC atômica de troca de conta em dispositivo compartilhado (`register_web_push_subscription_atomic` com `generation`) e `claim_web_push_deliveries` com `FOR UPDATE SKIP LOCKED`, fencing por `lease_token`/`lease_until` e limite de tentativas.
  - **SHA-256 da Migration #52:** `6e96499dcf4553666c3366eca3c945781a66ccd3858dd16c3a9d9841bf766817`

---

## 2. Estratégia Estrita de Cache e Atualizações

- **Allowlist explícita (`public/sw.js`):** apenas `GET` same-origin para `/_next/static/*`, `/icons/*` e `/offline.html` sem `Authorization`, sem `RSC: 1`, sem `?_rsc=`, sem `no-store`/`private`.
- **Proibições:** `/api/*`, `/auth/*`, `/order/*`, `/checkout*`, HTMLs dinâmicos, dados financeiros, QR Code Pix e URLs assinadas de Storage **nunca** são gravados no Cache Storage.
- **Atualizações controladas:** `sw.js` é servido com `Cache-Control: no-cache, no-store, must-revalidate`. A atualização aguarda ação explícita do usuário (`SKIP_WAITING`) e **não** recarrega automaticamente em `/pos`, `/cash` ou `/orders`.
- **Rollback emergencial do SW:** publicar um `sw.js` mínimo que chama `self.registration.unregister()` e limpa todos os caches em `activate`, ou desativar `WEB_PUSH_ENABLED=false` no backend.

---

## 3. Política de Consentimento, Privacidade e Ciclo de Vida

- **Consentimento explícito:** `Notification.requestPermission()` só é disparado após clique explícito no botão *"Ativar Web Push neste dispositivo"*.
- **Payloads genéricos (sem PII):** notificações exibidas em tela bloqueada contêm apenas textos genéricos (`"Você tem um novo pedido."`, etc.) e rota interna sanitizada (`/orders`), nunca nome/endereço/telefone de cliente, valores ou tokens.
- **Logout e Revogação:** ao clicar em *Sair da conta* (`merchant-admin-shell.tsx`), `clearPwaOnLogout` envia revogação best-effort (`POST /api/notifications/push/subscriptions/revoke-current`), executa `sub.unsubscribe()`, envia `CLEAR_USER_CACHES` ao SW e limpa as chaves locais de tenant/loja. Antes de qualquer envio no backend, `isRecipientStillAuthorized` revalida `tenant_memberships`, `store_memberships`, permissão `ORDERS_VIEW` e preferências.

---

## 4. Limitações Reais e Pendências

- **Múltiplas instalações do Storefront na mesma origem:** navegadores Chromium/Safari compartilham a origem `cardapio-pedehub.vercel.app`; embora cada loja tenha `id`, `start_url` e `scope` distintos (`/menu/<tenant>/<store>`), alguns navegadores desktop/Android podem exibir aviso ou agrupar permissões por origem.
- **iOS / Safari:** Web Push exige iOS/iPadOS 16.4+ **instalado na Tela de Início** (`standalone`) e está sujeito às políticas de economia de bateria do sistema operacional (entrega não garantida com o aparelho em suspensão profunda).
- **Web Push no Storefront:** mantido **desativado** porque o Storefront não possui conta autenticada de consumidor (usa apenas `/order/:token` anônimo). Ativação futura exige modelo de identidade/autorização do consumidor.
- **Política de expansão de provedores Web Push:** por padrão, apenas endpoints HTTPS (porta 443) de `fcm.googleapis.com`, `android.googleapis.com`, `updates.push.services.mozilla.com`, `web.push.apple.com`, `*.push.apple.com` e `*.notify.windows.com` são aceitos. Novos provedores oficiais exigem aprovação em revisão de segurança e configuração explícita via `WEB_PUSH_ALLOWED_HOSTS` (nunca IPs literais ou domínios internos/locais).
- **Semântica de entrega e revogação:** Web Push externo opera em semântica **at-least-once** (com fencing por `lease_token`, `subscription_generation` e recuperação idempotente em janela de 5 minutos para evitar duplicações e perdas). Mensagens já aceitas (`HTTP 201`) pelo provedor de push antes de uma revogação/logout não podem ser recolhidas remotamente; por isso, payloads são estritamente genéricos e sem PII.
- **Configuração VAPID:** gerar par de chaves localmente com `node scripts/generate-vapid-keys.cjs` e configurar `WEB_PUSH_VAPID_PUBLIC_KEY` / `WEB_PUSH_VAPID_PRIVATE_KEY` + `WEB_PUSH_ENABLED=true` apenas após aprovação dos gates remotos.

---

## 5. Correções P0 Implementadas na Branch `fix/mvp16b-web-push-activation-hardening` (Migration #53)

- **Migration #53 (`supabase/migrations/20261201000000_mvp16b_web_push_session_and_recovery.sql`, SHA-256 `51c1b2c772a22c4e71fc1fc7340e353967583ff7138a88411b745c76f533df63`):**
  1. **Recuperação durável (`web_push_enqueue_state` + `list_unrecovered_push_notifications`):** `enqueueForNotification` distingue explicitamente `completed`, `partial` e `failed` e persiste em `web_push_enqueue_state`; `recoverMissedNotifications` usa paginação determinística por keyset `(created_at, id)` e nunca marca falhas parciais como recuperadas.
  2. **Sessões e revogação efetiva (`auth_session_id` + `is_web_push_session_active`):** `AuthGuard` extrai `session_id` exclusivamente do JWT validado no servidor; `registerSubscription` vincula a assinatura à sessão ativa (sem armazenar tokens); `checkRecipientAuthorization` revalida `auth.sessions` e `auth.users` via `is_web_push_session_active` (fail-closed).
  3. **Entitlements compartilhados (`EntitlementsService`):** `EntitlementsGuard` e `WebPushService` compartilham `apps/api/src/core/guards/entitlements.service.ts` (plano, `plan_versions`, `subscription_addons` ativos, dependências entre módulos, trial/grace e erros transitórios).
  4. **Gate de flags reforçado:** `processPendingBatch` exige explicitamente `WEB_PUSH_ENABLED === 'true'` e `WEB_PUSH_WORKER_ENABLED === 'true'` mesmo em chamadas diretas.

## 6. Procedimento de Verificação em Runtime e Geração VAPID

- **Confirmação de flags em runtime (sem expor segredos):** com `OBSERVABILITY_TOKEN` configurado no ambiente autorizado, consultar `GET /api/health/diagnostics` (cabeçalho `Authorization: Bearer <OBSERVABILITY_TOKEN>`) e confirmar `appEnv: "dev"`, `flags.webPush: false`, `flags.webPushWorker: false`, `flags.financeLedgerPosting: false` (ou validar no painel Dokploy mantendo segredos mascarados).
- **Geração VAPID exclusiva por ambiente:** executar `node scripts/generate-vapid-keys.cjs` localmente para gerar pares distintos entre DEV e PROD; configurar `WEB_PUSH_VAPID_PRIVATE_KEY` exclusivamente como segredo no Dokploy no momento da ativação autorizada.
- **Pendência white-label registrada para o MVP-16D:** no smoke pós-deploy, `/menu/kigula-delivery/kigula-delivery/manifest.webmanifest` retornou o fallback `name: "Cardápio Digital — PedeHub"`; a personalização completa de marca/ícones por loja integra o escopo aprovado do **MVP-16D**.
- **Pendências pré-ativação restantes:** aplicar Migration #53 no DEV após gate, homologação autenticada (`/dashboard`, `/orders`, `/pos`, `/cash`, `NotificationCenter`, `WebPushPanel`), configuração de chaves VAPID dedicadas e homologação física em Android Chrome e iOS Safari (`standalone`).
