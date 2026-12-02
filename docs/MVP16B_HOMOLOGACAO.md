# MVP-16B — Evidências de Validação e Guia de Homologação Física

> **Encerramento da Publicação Passiva:** `01/12/2026` | **Main:** `ea43b7faa0282c4a99bb774a8ba78dd33b2bd6cd` (PR #56, CI `46712040900`, Dokploy `sugRJaesiUWPbgDu9ikKJ`) | **DEV:** `53/53` migrations | **Flags:** `WEB_PUSH_ENABLED=false`, `WEB_PUSH_WORKER_ENABLED=false`

---

## 1. Validações Automatizadas e Pós-Deploy Executadas

| Verificação | Escopo / Método | Resultado |
| --- | --- | --- |
| **Web Push unit/integration** (`mvp16b-web-push.test.ts`) | VAPID ES256, `aes128gcm`, anti-SSRF + pinning IP Node 22, paridade HTTP↔worker de `EntitlementsService`, revalidação pré-transporte (logout, roubo de lease, geração, pref, erro transitório), recuperação justa sem starvation (`250` falhas + `15` saudáveis) | **PASS** |
| **Banco & RLS** (`scripts/mvp16b-db-test.cjs`) | PostgreSQL 17.11 descartável, instalação limpa 53/53 + upgrade #52 → #53, zero privilégios `anon`/`authenticated`, `is_web_push_session_active` (`auth.sessions` + `auth.refresh_tokens`), anti-sequestro na RPC de registro, monotonicidade de estado, fairness entre tenants e 6 workers concorrentes | **PASS** |
| **GoTrue Session Integration** (`scripts/mvp16b-gotrue-session-test.cjs`) | `supabase/gotrue:v2.197.0` + PostgreSQL 17.11 descartável: login, refresh, logout local (isolado por dispositivo), logout global, ban e exclusão de usuário | **PASS** (descartável; não substitui homologação física) |
| **Auditoria SQL** (`scripts/db-security-audit.cjs`) | 53 migrations em PostgreSQL 17.11 descartável | **PASS** (`newFindings: []`) |
| **Browser / SW / Cache / Logout** (`scripts/mvp16b-pwa-browser.cjs`) | Playwright Chromium em `390`, `768` e `1280` px: manifests, headers `sw.js`, registro SW em `merchant-web` e `storefront`, allowlist estrita de cache (`0` `/api/*`), `CLEAR_USER_CACHES` | **PASS** |
| **Smoke HTTP + Playwright Passivo Pós-Deploy (01/12/2026)** | `api2.kigula.dpdns.org` (`/api/health`, `/live`, `/ready` `200`; `/api/notifications/push/*` sem token `401`), `pedehub.vercel.app` e `cardapio-pedehub.vercel.app` (manifests, SW `v2`, ícones, `/offline.html`, `390/768/1280` sem overflow, offline fallback `200`, cache estrito) | **PASS** (rotas autenticadas e instalação física pendentes) |
| **Regressão H1–H6 + UI** | `mvp13b-h2-h6-real-api-test.cjs` + `h6-ui-test.cjs` | **PASS** |

---

## 2. Procedimento de Ativação Remota (Gates Independentes)

1. **Gate 1 (Merge):** **PR #55** e **PR #56** integradas na `main@ea43b7faa0282c4a99bb774a8ba78dd33b2bd6cd` (CI `46712040900` SUCCESS).
2. **Gate 2 (Migrations):** Migrations **#52** e **#53** (`20261201000000_mvp16b_web_push_session_and_recovery.sql`, SHA-256 `33bba2db695dd106664325329ace08c74b6103812850ae08f289389956fc9d37`) aplicadas no DEV (`53/53`), com tabelas Web Push vazias (`0` linhas) e auditoria financeira aprovada.
3. **Gate 3 (Deploy Passivo):** Dokploy (`sugRJaesiUWPbgDu9ikKJ` em `https://api2.kigula.dpdns.org`) e os três projetos Vercel (`pedehub.vercel.app`, `cardapio-pedehub.vercel.app`, `pedehub-admin.vercel.app`) publicados em `ea43b7faa0282c4a99bb774a8ba78dd33b2bd6cd`, com smoke HTTP (`/api/health`, `/live`, `/ready` `200`, manifests e `sw.js` `200`) aprovado.
4. **Gate 4 (Ativação Web Push — Pendente de Autorização Independente):** antes de ativar `WEB_PUSH_ENABLED=true` / `WEB_PUSH_WORKER_ENABLED=true`, manter registradas as ressalvas pré-ativação: conferência temporal adicional da margem de lease após a última leitura assíncrona, comportamento de retries sob saturação contínua, políticas reais do GoTrue (inatividade, timebox e *single-session*), geração de chaves VAPID dedicadas por ambiente (`node scripts/generate-vapid-keys.cjs`), confirmação via `/api/health/diagnostics` e homologação autenticada + física.

---

## 3. Pendências de Homologação Física (Android / iOS / Desktop)

> Testes automatizados em Chromium **não** substituem homologação física em dispositivos reais.

- [ ] **Android (Chrome):** instalar `pedehub.vercel.app` via prompt "Instalar aplicativo", verificar ícone na tela inicial, modo `standalone` e recebimento de push com tela bloqueada.
- [ ] **iOS / iPadOS 16.4+ (Safari):** instalar via *Compartilhar -> Adicionar à Tela de Início*, ativar Web Push dentro do app instalado e validar recebimento em segundo plano.
- [ ] **Storefront (`/menu/<tenant>/<store>`):** validar instalação com nome da loja no Android/iOS e comportamento do `/offline.html` ao desligar Wi-Fi/4G.
- [ ] **Áudio + Push:** confirmar que alertas sonoros continuam funcionando com aba ativa e que não há duplicidade incômoda ao alternar entre aba ativa e segundo plano.
