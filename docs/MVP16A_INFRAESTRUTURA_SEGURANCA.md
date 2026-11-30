# MVP-16A — Inventário de Infraestrutura, Matriz de Riscos e Hardening

> **Data:** 30/11/2026 | **Branch:** `feat/mvp16a-infrastructure-security-reliability` | **Base:** `main@f87ef194a63ea65ce3dff6d42fa753fe795073c1` (PR #53)

---

## 1. Inventário de Aplicações e Infraestrutura

### 1.1 Aplicações do Monorepo
| Componente | Tecnologia / Runtime | Hospedagem / Publicação | Estado Atual |
| --- | --- | --- | --- |
| `apps/api` | NestJS 10 + Express + Node 22 (`Dockerfile`) | Dokploy (`https://api2.kigula.dpdns.org`) | **Existente e validado** (hardening MVP-16A implementado na branch) |
| `apps/merchant-web` | Next.js 15 App Router + React 19 | Vercel (`https://pedehub.vercel.app`) | **Existente e validado** (headers + CSP Report-Only na branch) |
| `apps/storefront` | Next.js 15 App Router + React 19 | Vercel (`https://cardapio-pedehub.vercel.app`) | **Existente e validado** (headers + CSP Report-Only na branch) |
| `apps/platform-admin` | Next.js 15 App Router + React 19 | Vercel (projeto dedicado; domínio oficial a confirmar antes de operação) | **Existente, mas não validado** (headers + CSP Report-Only na branch; domínio oficial não confirmado nesta sessão) |
| `apps/print-agent` | Node.js daemon local (ESC/POS) | Estação local Windows do restaurante | **Parcialmente configurado** (homologado em simulador TCP; homologação física MVP-14 pausada por falta de bobina térmica) |
| Workers assíncronos | Loops internos em `apps/api` (`IntegrationsService`, `PixWebhookRecoveryRunner`, `ReleaseReportService`) | Processo `apps/api` (Dokploy) | **Existente e validado** (flags automáticas desligadas em DEV; mecanismos de lease/fencing/idempotência auditados) |

### 1.2 Infraestrutura e Dependências Externas
| Componente | Provedor / Local | Estado | Observações |
| --- | --- | --- | --- |
| Banco de Dados + Auth + Storage | Supabase Cloud DEV (`zuysaglsyixtxszmrlex`, PG 17.11, 51 migrations) | **Existente e validado** | Atende também operações reais controladas da Kigula; tratado como sensível |
| Supabase self-hosted | Dokploy (informado anteriormente) | **Existente, mas não validado** | Não presumir equivalência com Cloud DEV nem disponibilidade para produção |
| Proxy Reverso / TLS / DNS | Dokploy/Traefik (`api2.kigula.dpdns.org`) e Vercel Edge | **Existente e validado** | `TRUST_PROXY_HOPS=1` padrão em produção para `apps/api` |
| Mercado Pago (Pix + OAuth + Release Report) | API externa Mercado Pago | **Existente e validado** | H1–H6 homologados tecnicamente na PR #53; gates comerciais independentes |
| 99Food (Pedidos + Financial API v3) | API externa 99Food | **Existente e validado** | Sync manual homologado; workers automáticos desligados (`false`) |
| Geoapify / Nominatim | API externa de geocodificação | **Parcialmente configurado** | Modo `LEGACY` padrão; `GEOGRAPHIC` exige liberação/chave por ambiente |
| SMTP / E-mails transacionais | Supabase Auth SMTP + `TeamMailerService` | **Parcialmente configurado** | Pendente de configuração de domínio remetente dedicado (SPF/DKIM/DMARC) para produção |
| Backups externos automatizados | Scripts locais (`backup-dev-snapshot.cjs`, `backup-manifest.cjs`) | **Parcialmente configurado** | Scripts e drill isolado prontos; agendamento externo seguro pendente de autorização |
| Banco / Ambiente de Produção | Não provisionado | **Ausente** | Depende de aprovação comercial e orçamento |

### 1.3 Configurações e Flags Críticas (somente nomes e escopo)
- **Obrigatórias em produção (`apps/api`):** `NODE_ENV`, `APP_ENV`, `CORS_ORIGINS`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` (ou `SUPABASE_ANON_KEY`), `SUPABASE_SECRET_KEY` (ou `SUPABASE_SERVICE_ROLE_KEY`).
- **Segregação e Segurança (MVP-16A):** `OBSERVABILITY_TOKEN` (habilita `/api/metrics` e `/api/health/diagnostics`), `TRUST_PROXY_HOPS`, `BODY_LIMIT_JSON`, `RATE_LIMIT_*`, `EXPECTED_SUPABASE_PROJECT_REF`, `ENV_GUARD_STRICT`, `CSP_MODE`.
- **Flags financeiras/comerciais preservadas desligadas:** `FINANCE_LEDGER_POSTING_ENABLED=false`, `INTEGRATIONS_WORKER_ENABLED=false`, `NINE9FOOD_FINANCIAL_AUTO_SYNC_ENABLED=false`, `NINE9FOOD_FINANCIAL_WORKER_ENABLED=false`, `ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH=false`.

---

## 2. Matriz de Riscos Identificados

| ID | Risco | Criticidade | Probabilidade | Impacto | Estado / Ação Corretiva |
| --- | --- | --- | --- | --- | --- |
| R1 | Exposição de stack traces, strings de conexão ou dados pessoais em erros 500 e logs | **Crítica** | Alta | Alto | **Corrigido no código:** `SafeExceptionFilter`, `parserErrorHandler` e `StructuredLogger` com `redaction.ts` centralizado |
| R2 | Ausência de cabeçalhos HTTP de segurança e CSP nos frontends e API | **Alta** | Alta | Alto | **Corrigido no código:** `security-headers.ts` (API) e `security-headers.mjs` (3 frontends Next.js com baseline enforced + CSP Report-Only + `/api/public/security/csp-report`) |
| R3 | Spoofing de `X-Forwarded-For` permitindo bypass de rate limit | **Alta** | Média | Alto | **Corrigido no código:** `TRUST_PROXY_HOPS=1` explícito (nunca `true`) e `createRateLimitMiddleware` por classe de rota |
| R4 | Execução acidental apontando `APP_ENV=production` para o banco DEV (`zuysaglsyixtxszmrlex`) | **Crítica** | Média | Crítico | **Mitigado no código:** `environment-guard.ts` valida `EXPECTED_SUPABASE_PROJECT_REF` e `ENV_GUARD_STRICT` sem quebrar rollout atual |
| R5 | Rota nova criada sem `TenantGuard` ou `PlatformAuthGuard` | **Crítica** | Média | Crítico | **Corrigido no código:** `mvp16a-route-authorization.test.ts` falha a CI se qualquer rota sair do inventário revisado |
| R6 | N+1 de chamadas ao Supabase Storage (`createSignedUrl` em loop) no cardápio público | **Média** | Alta | Médio | **Corrigido no código:** `PublicCatalogService.menu` agora usa `createSignedUrls` em lote único por página |
| R7 | Ambiente único (`zuysaglsyixtxszmrlex`) atendendo DEV e operações reais da Kigula | **Alta** | Alta | Alto | **Mitigado operacionalmente:** política de segregação documentada em `AMBIENTES_E_DEPLOY.md`; provisionamento de Staging/Prod aguarda autorização |
| R8 | Dependências com vulnerabilidades conhecidas (`pnpm audit --prod`) | **Baixa/Média** | Média | Médio | **Parcialmente corrigido:** reduzido de 29 (`1` crítica, `12` altas, `14` moderadas, `2` baixas) para **12** (**`1` crítica** `maplibre-gl@5.24.0` sem uso de `DOM.sanitize`/`Popup`/`setHTML` — upgrade para `6.20.0` quebrou o Web Worker no Next.js 15; **`1` alta** `zod@3.25.76` mitigada antes do Zod por `payload-complexity.ts` + `BODY_LIMIT_JSON=256kb`; `10` moderadas; **`0` baixas**) |
| R9 | Ausência de backup externo automatizado agendado para DB + Storage | **Alta** | Baixa | Crítico | **Parcialmente mitigado:** `backup-manifest.cjs` e `restore-drill-isolated.cjs` prontos e validados; agendamento remoto aguarda autorização |
| R10 | Falta de domínio remetente SMTP dedicado (SPF/DKIM/DMARC) | **Média** | Média | Médio | **Pendente externo:** arquitetura e requisitos documentados; DNS/SMTP aguarda autorização do proprietário |

---

## 3. Hardening Implementado (Backend, Frontends, Confiabilidade e CI/CD)

### 3.1 Backend (`apps/api`)
- **Bootstrap centralizado (`src/core/configure-app.ts`):**
  - `trust proxy` limitado a `TRUST_PROXY_HOPS` (padrão `1` em produção, `false` fora). **Requisito de topologia:** a porta interna `3001` do container `apps/api` no Dokploy **não deve** ser exposta diretamente à internet; todo tráfego público deve passar exclusivamente pelo proxy reverso (Traefik/Cloudflare), caso contrário um cliente direto poderia enviar `X-Forwarded-For` forjado.
  - `requestContextMiddleware` (`X-Request-Id` UUID + `X-Correlation-Id` sanitizado via `AsyncLocalStorage`).
  - `httpObservabilityMiddleware` (logs HTTP normalizados sem PII + métricas RED).
  - `createSecurityHeadersMiddleware` (`nosniff`, `DENY`, `no-referrer`, `CSP default-src 'none'`, `HSTS` em produção, `Cache-Control: no-store` padrão).
  - `createRateLimitMiddleware`: 11 políticas diferenciadas com normalização de caixa e barras repetidas (`toLowerCase().replace(/\/+/g, '/')`) (`webhook` 600/min, `onboarding` 20/min, `public-order-write` 30/min, `payment-write` 60/min, `csp-report` 60/min, `public-read` 300/min, `export-report` 30/min, `upload` 30/min, `platform-admin` 240/min, `print-agent` 600/min, `authenticated` 1200/min para não prejudicar NAT de restaurantes em pico).
    - *Limite de memória:* `MemoryRateLimitStore` tem teto de `50.000` chaves com varredura automática. Para múltiplas réplicas, aplicar limite equivalente no Traefik/Cloudflare ou implementar `RateLimitStore` compartilhado.
    - *Escopo Auth:* o login e a recuperação de senha via Supabase Auth (`/auth/v1/token`, `/auth/v1/recover`) comunicam-se diretamente com o GoTrue no Supabase Cloud, **não** passando pelo rate limiter da API NestJS; dependem dos limites nativos do Supabase Auth.
  - `useBodyParser('json', { limit: '256kb', ... })` preservando `req.rawBody` para validação de assinaturas de webhooks (Mercado Pago / 99Food).
  - `SafeExceptionFilter` + `parserErrorHandler` sanitizam todas as respostas `5xx` (inclusive `HttpException` 5xx) preservando `statusCode` e `requestId`, sem vazar stack traces ou erros internos.
  - `StructuredLogger` ativo em **todos** os modos (`json` e `text`), garantindo redação centralizada mesmo quando `LOG_FORMAT=text`.

### 3.2 Frontends (`merchant-web`, `platform-admin`, `storefront`)
- Módulo compartilhado `security-headers.mjs` (idêntico nos 3 apps, verificado por `scripts/security-headers-sync.test.cjs`):
  - `poweredByHeader: false`.
  - Baseline enforced: `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, `Strict-Transport-Security`, `frame-ancestors 'none'; base-uri 'self'; object-src 'none'`.
  - CSP completa em `Content-Security-Policy-Report-Only` apontando para `POST /api/public/security/csp-report` (coletor que descarta paths/queries para nunca registrar tokens de rastreio de pedido), promovível para `enforce` via `CSP_MODE=enforce`.
  - `Cache-Control: private, no-store, max-age=0` e `X-Robots-Tag: noindex, nofollow` em `merchant-web`, `platform-admin` e `/order/:path*` do `storefront`.

### 3.3 Confiabilidade Operacional dos Workers
- **Print Agent / Fila de impressão (`PrintingModule`):** lease temporal + heartbeat + reclaim de jobs expirados.
- **Release Reports (`ReleaseReportService`):** claim atômico com `lease_token` e fencing V2 (`finish_release_report_job_v2`), validado no `scripts/h6-db-audit.cjs` sob 6 workers concorrentes.
- **Webhooks Mercado Pago e 99Food:** validação criptográfica sobre `rawBody`, deduplicação/idempotência e `PixWebhookRecoveryRunner` com backoff.
- **Shutdown gracioso:** `app.enableShutdownHooks()` + `HealthService.beforeApplicationShutdown()` derruba `/api/health/ready` para `503` antes de encerrar conexões.

### 3.4 CI/CD e Cadeia de Dependências
- `.github/workflows/ci.yml` atualizado para executar também `node scripts/db-security-audit.cjs` (em PostgreSQL 17.11 descartável) e `node scripts/run-offline-tests.cjs` (incluindo `backup-manifest.test.cjs` e `security-headers-sync.test.cjs`).
- Auditoria `pnpm audit --prod` executada após correções compatíveis:
  - **Inicial:** 29 vulnerabilidades (`1` crítica, `12` altas, `14` moderadas, `2` baixas).
  - **Corrigidas nesta revisão (via `pnpm-workspace.yaml` `overrides`):**
    - `multer` `2.0.2` -> `>=2.5.0` (`apps/api`): eliminou **6 altas** (`GHSA-xf7r-hgr6-v32p`, `GHSA-v52c-386h-88mc`, `GHSA-5528-5vmv-3xc2`, `GHSA-72gw-mp4g-v24j`, `GHSA-wc9g-mqfw-jrwm`, `GHSA-535w-7cp7-47q4`, `GHSA-q7qp-rjg7-q26m`) e 1 baixa.
    - `body-parser` `1.20.4` -> `>=1.20.9` (`apps/api`): eliminou **1 alta** (`GHSA-27r3-jxmh-p828`) e 1 baixa.
    - `lodash` `4.17.21` -> `>=4.18.1` (`apps/api`): eliminou **1 alta** (`GHSA-r5fr-rjxr-66jc`).
    - `postcss` `8.4.31` -> `>=8.5.18` (`merchant-web`, `platform-admin`, `storefront`): eliminou **2 altas** (`GHSA-6g55-p6wh-862q`, `GHSA-r28c-9q8g-f849`).
  - **Riscos residuais abertos (não suprimidos; correção definitiva é gate obrigatório antes do piloto comercial):** **12** vulnerabilidades (`1` crítica, `1` alta, `10` moderadas, `0` baixas):
    - **Risco residual — `maplibre-gl@5.24.0` (`GHSA-jrc7-96c5-q579`, crítica):** a atualização para `6.20.0` foi testada e **rejeitada** porque o bundler do Next.js 15 falhou ao carregar o module worker do MapLibre 6.x (`Error: Worker failed to load`). **Alcance da mitigação atual:** em `area-map.tsx`, `maplibre-gl` não utiliza `DOM.sanitize()`, `Popup` ou `setHTML()`, reduzindo a exposição no fluxo atual de áreas de entrega, sem eliminar o advisory na dependência. **Gate pré-piloto:** migrar para `maplibre-gl >= 6.4.1` com ajuste de worker/bundler em PR dedicada antes do piloto comercial.
    - **Risco residual — `zod@3.25.76` (`GHSA-mrhx-c7xc-m3w5`, alta):** a correção oficial (`>= 4.6.6`) é major breaking em `packages/contracts`. **Alcance da mitigação atual:** em `apps/api`, `BODY_LIMIT_JSON=256kb` + guarda iterativa `payload-complexity.ts` (`maxArrayLength=2000`, `maxObjectKeys=500`, `maxDepth=20`, `maxTotalNodes=15000`, `maxStringLength=100000`) barram coleções/estruturas patológicas antes do Zod; validações exclusivamente client-side não passam por essa guarda HTTP. **Gate pré-piloto:** migrar `zod` para `>= 4.6.6` com revisão completa de contratos antes do piloto comercial.
