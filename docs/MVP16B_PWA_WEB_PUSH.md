# MVP-16B — PWA Progressiva e Web Push do PedeHub

> **Encerramento da Publicação Passiva:** `01/12/2026` | **Main:** `ea43b7faa0282c4a99bb774a8ba78dd33b2bd6cd` (PR #56, CI `46712040900` SUCCESS) | **Migrations:** `53/53` no DEV (`zuysaglsyixtxszmrlex`) | **Flags:** `WEB_PUSH_ENABLED=false`, `WEB_PUSH_WORKER_ENABLED=false`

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

## 5. Correções P0 Implementadas na PR #56 (`fix/mvp16b-web-push-activation-hardening` · Migration #53)

- **Migration #53 (`supabase/migrations/20261201000000_mvp16b_web_push_session_and_recovery.sql`, SHA-256 `33bba2db695dd106664325329ace08c74b6103812850ae08f289389956fc9d37`):**
  1. **Recuperação justa e durável (`web_push_enqueue_state` + `record_web_push_enqueue_state_atomic` + `list_unrecovered_push_notifications`):** `enqueueForNotification` distingue `completed`, `partial`, `failed` e `expired` além de separar `insertedCount`, `preexistingCount` e `coveredCount`; remove atalhos permissivos de paginação; `record_web_push_enqueue_state_atomic` impõe transição monotônica (tentativas tardias nunca sobrescrevem `completed`/`expired`) com backoff exponencial (`next_attempt_at`); `list_unrecovered_push_notifications` ordena por fila justa (`is_retry`, `ROW_NUMBER()` por `(tenant_id, store_id)`, tentativas) para impedir starvation entre lojas mesmo com 250+ falhas persistentes.
  2. **Sessões, revogação efetiva e autorização transacional por loja (`auth_session_id` + `is_web_push_session_active` + `register_web_push_subscription_atomic`):** `AuthGuard` extrai `session_id` exclusivamente do JWT validado no servidor; `is_web_push_session_active` verifica `auth.users` (`deleted_at`/`banned_until`), `auth.sessions` (`not_after`) e `auth.refresh_tokens` (`revoked`, quando presente), falhando fechado; `register_web_push_subscription_atomic` adquire lock consultivo por `endpoint_sha256` e valida `is_web_push_session_active`, `platform_users`, tenant/loja ativos, role com `ORDERS_VIEW` e `store_memberships` ativa para usuários não `owner`/`admin` **antes** de revogar qualquer dispositivo anterior.
  3. **Gate final de lease e geração pós-DNS/pós-autorização (`verifyReadyForTransport`):** DNS + SSRF (`assertSafePushEndpoint`) são resolvidos antes da checagem final e reutilizados por `sendSafeWebPushRequest` (sem nova consulta DNS após o gate). `verifyReadyForTransport` executa primeiro as consultas de subscription, notificação, sessão, entitlements e preferências e, no último ponto antes do transporte HTTPS, revalida `web_push_deliveries` (`status='processing'`, `lease_token`, `lease_until > now + 7000ms` > timeout de `5000ms`) e `web_push_subscriptions` (`status='active'`, `generation`, ownership), sem manter lock de banco durante a requisição externa.
  4. **Paridade estrita de entitlements (`EntitlementsService`):** `NotificationsController` exige `['catalog', 'orders']`; `EntitlementsGuard`, `modules/entitlements/entitlements.service.ts` e `WebPushService` tratam erros de `subscription_addons` de forma estrita (sem fallback permissivo), gerando `503` em HTTP / retry no worker.
  5. **Gate de flags reforçado:** `processPendingBatch` exige explicitamente `WEB_PUSH_ENABLED === 'true'` e `WEB_PUSH_WORKER_ENABLED === 'true'` mesmo em chamadas diretas.

## 6. Compatibilidade da Migration #53, Política de Sessão e Riscos Residuais

- **Ordem de publicação e rollback da Migration #53:** aplicar a Migration #53 no DEV após backup/gate **enquanto `WEB_PUSH_ENABLED=false` e `WEB_PUSH_WORKER_ENABLED=false`** (as RPCs antigas de 9 parâmetros e `list_unrecovered_push_notifications` antiga são substituídas com segurança sem tráfego ativo) e só então publicar a nova versão da API. Subscriptions preexistentes da #52 com `auth_session_id = NULL` falham fechado e exigem novo registro autenticado ao reativar o dispositivo. Rollback emergencial: manter flags em `false`, reverter API se necessário e restaurar assinatura anterior ou snapshot pré-migration.
- **Limites e semântica de sessão suportados (GoTrue):** nenhum `access_token` ou `refresh_token` é armazenado em `web_push_subscriptions`. O vínculo usa apenas `auth_session_id`, mantendo continuidade durante refresh legítimo do token e invalidando após logout local/global, expiração `not_after`, revogação de `refresh_tokens`, banimento ou exclusão do usuário. Políticas de inatividade, timebox e single-session dependem da configuração real do GoTrue em cada ambiente.
- **Riscos residuais verificados pré-ativação:**
  - *Janela residual de transporte (`at-least-once`):* entre a última leitura de `verifyReadyForTransport` e a conclusão do `POST` HTTPS (`<= 5s`), um lease pode expirar ou o provedor pode aceitar `HTTP 201` antes de uma revogação; payloads são estritamente genéricos e sem PII.
  - *Retries sob fluxo contínuo de notificações novas:* `list_unrecovered_push_notifications` ordena por `el.is_retry ASC` antes de `el.store_rank ASC`, limitando o lote a `p_limit = 50`; se chegarem `>= 50` notificações novas por ciclo continuamente dentro dos 5 minutos de `RECOVERY_WINDOW_MS`, retries pendentes aguardam a redução do fluxo novo (não há garantia absoluta contra atraso de retries sob saturação contínua).
  - *Falhas prolongadas de persistência de enqueue:* se `record_web_push_enqueue_state_atomic` falhar continuamente, `enqueue_state_persist_failed` é incrementado e `web_push_enqueue_state` permanece sem registro, fazendo a notificação ser reprocessada de forma idempotente (`ON CONFLICT DO NOTHING` em `web_push_deliveries`) apenas enquanto permanecer dentro de `RECOVERY_WINDOW_MS`.
  - *Limites da janela de recuperação:* `RECOVERY_WINDOW_MS = 5 min`, `MAX_ENQUEUE_RECOVERY_ATTEMPTS = 8` e `NOTIFICATION_PUSH_TTL_MS = 15 min`; notificações fora dessas janelas ou além do teto de tentativas não são mais recuperadas.
- **Confirmação de flags em runtime (sem expor segredos):** com `OBSERVABILITY_TOKEN` configurado no ambiente autorizado, consultar `GET /api/health/diagnostics` (`Authorization: Bearer <OBSERVABILITY_TOKEN>`) e confirmar `appEnv: "dev"`, `flags.webPush: false`, `flags.webPushWorker: false`, `flags.financeLedgerPosting: false` (ou validar no painel Dokploy mantendo segredos mascarados).
- **Geração VAPID exclusiva por ambiente:** executar `node scripts/generate-vapid-keys.cjs` localmente para gerar pares distintos entre DEV e PROD; configurar `WEB_PUSH_VAPID_PRIVATE_KEY` exclusivamente como segredo no Dokploy no momento da ativação autorizada.
- **Pendência white-label registrada para o MVP-16D:** no smoke pós-deploy, `/menu/kigula-delivery/kigula-delivery/manifest.webmanifest` retornou o fallback `name: "Cardápio Digital — PedeHub"`; a personalização completa de marca/ícones por loja integra o escopo aprovado do **MVP-16D**.
- **Pendências pré-ativação restantes:** aplicar Migration #53 no DEV após gate e revisão da PR #56, homologação autenticada (`/dashboard`, `/orders`, `/pos`, `/cash`, `NotificationCenter`, `WebPushPanel`), confirmação de flags via `/api/health/diagnostics`, configuração de chaves VAPID dedicadas e homologação física em Android Chrome e iOS Safari (`standalone`).
