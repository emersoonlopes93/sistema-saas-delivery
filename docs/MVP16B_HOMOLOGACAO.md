# MVP-16B — Evidências de Validação e Guia de Homologação Física

> **Data:** 30/11/2026 | **Branch:** `feat/mvp16b-pwa-web-push`

---

## 1. Validações Automatizadas Executadas (Ambiente Local / Descartável)

| Verificação | Escopo / Método | Resultado |
| --- | --- | --- |
| **Web Push unit/integration** (`mvp16b-web-push.test.ts`) | VAPID ES256, `aes128gcm`, anti-SSRF, bloqueio de sessão assistida, `201`, `410` auto-revoke, `429 Retry-After`, remoção de membership | **PASS** |
| **Banco & RLS** (`scripts/mvp16b-db-test.cjs`) | PostgreSQL 17.11 descartável, 52 migrations, zero privilégios `anon`, isolamento RLS entre usuários/tenants, 6 workers concorrentes no `claim_web_push_deliveries` | **PASS** |
| **Auditoria SQL** (`scripts/db-security-audit.cjs`) | 52 migrations em PostgreSQL 17.11 descartável | **PASS** (`newFindings: []`) |
| **Browser / SW / Cache / Logout** (`scripts/mvp16b-pwa-browser.cjs`) | Playwright Chromium em `390`, `768` e `1280` px: manifests, headers `sw.js`, registro SW em `merchant-web` e `storefront`, allowlist estrita de cache (`0` `/api/*`), `CLEAR_USER_CACHES` entre duas contas | **PASS** |
| **Regressão H1–H6 + UI** | `mvp13b-h2-h6-real-api-test.cjs` + `h6-ui-test.cjs` | Executado na validação final |

---

## 2. Procedimento de Ativação Remota (Gates Independentes)

1. **Gate 1 (Merge):** CI verde na PR do MVP-16B + revisão + merge na `main`.
2. **Gate 2 (Migration #52):** backup lógico do DEV `zuysaglsyixtxszmrlex` testado por restauração + `node scripts/migration-gate.cjs` + autorização explícita para aplicar `20261130120000_mvp16b_web_push_subscriptions.sql`.
3. **Gate 3 (Deploy):** deploy passivo da Vercel (`merchant-web`, `storefront`) e Dokploy (`apps/api`).
4. **Gate 4 (Ativação Web Push):** gerar chaves com `node scripts/generate-vapid-keys.cjs`, configurar `WEB_PUSH_ENABLED=true`, `WEB_PUSH_WORKER_ENABLED=true`, `WEB_PUSH_VAPID_PUBLIC_KEY`, `WEB_PUSH_VAPID_PRIVATE_KEY`, `WEB_PUSH_VAPID_SUBJECT` no Dokploy e reiniciar a API.

---

## 3. Pendências de Homologação Física (Android / iOS / Desktop)

> Testes automatizados em Chromium **não** substituem homologação física em dispositivos reais.

- [ ] **Android (Chrome):** instalar `pedehub.vercel.app` via prompt "Instalar aplicativo", verificar ícone na tela inicial, modo `standalone` e recebimento de push com tela bloqueada.
- [ ] **iOS / iPadOS 16.4+ (Safari):** instalar via *Compartilhar -> Adicionar à Tela de Início*, ativar Web Push dentro do app instalado e validar recebimento em segundo plano.
- [ ] **Storefront (`/menu/<tenant>/<store>`):** validar instalação com nome da loja no Android/iOS e comportamento do `/offline.html` ao desligar Wi-Fi/4G.
- [ ] **Áudio + Push:** confirmar que alertas sonoros continuam funcionando com aba ativa e que não há duplicidade incômoda ao alternar entre aba ativa e segundo plano.
