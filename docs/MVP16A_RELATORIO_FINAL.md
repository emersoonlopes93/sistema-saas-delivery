# MVP-16A — Relatório Final Consolidado

> **Data:** 30/11/2026 | **Branch:** `feat/mvp16a-infrastructure-security-reliability` | **Base:** `main@f87ef194a63ea65ce3dff6d42fa753fe795073c1` (PR #53)

---

## 1. Estado Inicial Encontrado
- Repositório sincronizado com `origin/main` (`f87ef194`, PR #53 — MVP-13B/C encerrado tecnicamente).
- 51 migrations no histórico (`supabase/migrations`), Supabase Cloud DEV (`zuysaglsyixtxszmrlex`, PG 17.11) também atendendo operações reais controladas da Kigula.
- API NestJS tinha apenas `createCorsOptions` e `PublicRateGuard` local; sem headers de segurança, sem rate limit global por classe de rota, sem `trust proxy` limitado, sem filtro global de sanitização de erros 500, sem logs JSON estruturados com redação centralizada, sem `/api/health/ready` nem `/api/metrics`, e com N+1 de `createSignedUrl` no cardápio público.
- Frontends Next.js (`merchant-web`, `storefront`, `platform-admin`) sem headers de segurança nem CSP.

## 2. Inventário da Infraestrutura
Detalhado em [MVP16A_INFRAESTRUTURA_SEGURANCA.md](MVP16A_INFRAESTRUTURA_SEGURANCA.md):
- **Apps:** `apps/api` (Dokploy), `apps/merchant-web` (Vercel), `apps/storefront` (Vercel), `apps/platform-admin` (Vercel — domínio oficial a confirmar), `apps/print-agent` (Windows local, MVP-14 pausado por falta de bobina térmica).
- **Dados/Auth/Storage:** Supabase Cloud DEV (`zuysaglsyixtxszmrlex`); instância self-hosted no Dokploy classificada como *não validada*.

## 3. Riscos Identificados por Criticidade
- **Críticos (3):** R1 (exposição de stack/PII em erros e logs), R4 (risco de `APP_ENV=production` apontar para banco DEV), R5 (regressão de rota sem guard). Todos mitigados/corrigidos no código.
- **Altos (4):** R2 (headers/CSP ausentes nos frontends/API — corrigido), R3 (spoofing de `X-Forwarded-For` — corrigido), R7 (DEV compartilhado com operação real Kigula — mitigado por política), R9 (backup externo automatizado — scripts prontos, agendamento pendente de autorização).
- **Médios/Baixos (3):** R6 (N+1 `createSignedUrl` no cardápio público — corrigido), R8 (`pnpm audit --prod`: reduzido de 29 para **12** vulnerabilidades — **1** crítica `maplibre-gl@5.24.0` mantida porque `6.20.0` quebrou o Web Worker no Next.js 15, sem uso de `DOM.sanitize`/`Popup`/`setHTML`; **1** alta `zod@3.25.76` mitigada antes da validação por `payload-complexity.ts` + `BODY_LIMIT_JSON=256kb`; 10 moderadas; 0 baixas), R10 (SMTP sem domínio remetente dedicado SPF/DKIM/DMARC — documentado).

## 4. Problemas Corrigidos
1. Hardening HTTP centralizado (`configureApp`): headers de segurança, `trust proxy` por saltos (exige bloqueio da porta direta do container atrás do Traefik), limites de payload (`256kb`), `SafeExceptionFilter` + `parserErrorHandler` sanitizando **todas** as respostas `5xx` (inclusive `HttpException` 5xx) sem vazamento de stack/credenciais, preservação de `rawBody`.
2. Rate limiting por classe de rota (`webhook`, `onboarding`, `public-order-write`, `payment-write`, `csp-report`, `public-read`, `export-report`, `upload`, `platform-admin`, `print-agent`, `authenticated` com folga para NAT de lojas) e normalização de caixa/barras repetidas. *(Nota: login/recuperação no Supabase Auth comunicam-se diretamente com o GoTrue, fora do rate limiter NestJS).*
3. Observabilidade (`StructuredLogger` ativo em JSON e texto com redação centralizada de PII/segredos sem stack frames completos, `requestContextMiddleware`, `httpObservabilityMiddleware`, `/api/metrics` e `/api/health/diagnostics` protegidos por `OBSERVABILITY_TOKEN`).
4. Healthchecks distintos: `/api/health` e `/api/health/live` (liveness), `/api/health/ready` (readiness com config + banco + drenagem no shutdown, sem depender de provedores opcionais).
5. Segregação de ambiente (`environment-guard.ts` executado antes de `NestFactory.create` em `main.ts`): validação estrita de `EXPECTED_SUPABASE_PROJECT_REF` (bloqueando inclusive URL não reconhecida) e `ENV_GUARD_STRICT`, com exceção explícita e restrita para homologação real no Cloud DEV (`zuysaglsyixtxszmrlex` + `APP_ENV=dev|development` + `ONLINE_PIX_ENVIRONMENT=production`), mantendo Staging/local/test bloqueados.
6. Segurança nos 3 frontends Next.js (`security-headers.mjs` + `CspReportController` descartando caminhos/queries/fragments via `url.origin` e descartando objetos não escalares).
7. Regressão automatizada de autorização em 345 rotas (`mvp16a-route-authorization.test.ts`).
8. Auditoria SQL automatizada em PG 17.11 (`scripts/db-security-audit.cjs` + `scripts/db-security-baseline.json`).
9. Otimização do cardápio público (`PublicCatalogService.menu`: `createSignedUrls` em lote único).
10. Atualização de dependências compatíveis (`overrides` em `pnpm-workspace.yaml` para `multer >=2.5.0`, `body-parser >=1.20.9`, `lodash >=4.18.1`, `postcss >=8.5.18`); `maplibre-gl@5.24.0` e `zod@3.25.76` preservados por compatibilidade com mitigação comprovada.
11. Ferramental de integridade/retenção de backup (`scripts/backup-manifest.cjs`), drill isolado (`scripts/restore-drill-isolated.cjs`), suíte de benchmark de middleware (`scripts/load-test-local.cjs`) e carga real em banco descartável (`scripts/load-test-disposable-api.cjs`).

## 5. Arquitetura Final
Modular monorepo preservado (`apps/api`, `merchant-web`, `storefront`, `platform-admin`, `print-agent`, `packages/*`). Camada transversal `apps/api/src/core/{configure-app.ts,health,observability,security}` e `apps/*/security-headers.mjs` sem microserviços ou dependências pagas obrigatórias.

## 6. Arquivos Modificados e Criados
- **API:** `apps/api/src/main.ts`, `apps/api/src/app.module.ts`, `apps/api/src/core/cors-options.ts`, `apps/api/src/core/configure-app.ts`, `apps/api/src/core/health/health.module.ts`, `apps/api/src/core/observability/{redaction,request-context,metrics,structured-logger,http-observability}.ts`, `apps/api/src/core/security/{security-headers,rate-limit,environment-guard,safe-exception.filter,csp-report.controller}.ts`, `apps/api/src/modules/catalog/public-catalog.service.ts`, `apps/api/src/route-guard-inventory.ts`, `apps/api/src/mvp16a-{security-observability,route-authorization,public-menu-batch}.test.ts`, `apps/api/.env.example`.
- **Frontends:** `apps/{merchant-web,platform-admin,storefront}/{next.config.mjs,security-headers.mjs}`.
- **Scripts & CI:** `scripts/lib/{disposable-db.cjs,db-security-audit.sql.cjs}`, `scripts/{db-security-audit.cjs,db-security-baseline.json,backup-manifest.cjs,backup-manifest.test.cjs,restore-drill-isolated.cjs,security-headers-sync.test.cjs,load-test-local.cjs,run-offline-tests.cjs}`, `.github/workflows/ci.yml`.
- **Documentação:** `STATUS_DO_PROJETO.md`, `docs/{ROADMAP,MATRIZ_FUNCIONALIDADES,AMBIENTE_E_VARIAVEIS}.md`, `docs/{MVP16A_INFRAESTRUTURA_SEGURANCA,AMBIENTES_E_DEPLOY,OBSERVABILIDADE_E_SLOS,BACKUP_E_RECUPERACAO,SEGURANCA_E_PRIVACIDADE,RUNBOOK_INCIDENTES,MVP16A_RELATORIO_FINAL}.md`.

## 7. Configurações Novas
Todas documentadas na Seção 9 de [AMBIENTE_E_VARIAVEIS.md](AMBIENTE_E_VARIAVEIS.md) (`SERVICE_NAME`, `APP_VERSION`, `LOG_FORMAT`, `LOG_LEVEL`, `OBSERVABILITY_TOKEN`, `TRUST_PROXY_HOPS`, `BODY_LIMIT_JSON`, `RATE_LIMIT_*`, `EXPECTED_SUPABASE_PROJECT_REF`, `ENV_GUARD_STRICT`, `CSP_MODE`). Todas opcionais com defaults seguros compatíveis com DEV.

## 8. Necessidade de Migration
**Nenhuma migration nova foi necessária.** Todas as 51 migrations históricas permanecem intactas.

## 9. Testes Executados e Resultados
- `pnpm.cmd install --frozen-lockfile`: **PASS**
- `pnpm.cmd -r run build` (13 projetos do monorepo): **PASS**
- `pnpm.cmd test`: **PASS** (`apps/api`: **399/399**; `packages/contracts`: **91/91**; `packages/permissions`: **12/12**; `packages/utils`: **5/5**; `apps/print-agent`: **4/4**; `migration-gate.test.cjs`: **7/7**; `check-env-docs.test.cjs`: **3/3**; `backup-manifest.test.cjs` + `security-headers-sync.test.cjs` + `run-offline-tests.test.cjs`: **8/8**) — executor `scripts/run-offline-tests.cjs` corrigido para Windows/Linux/JS multiplataforma.
- `node scripts/check-env-docs.cjs`: **PASS** (`ENV_DOCS_CHECK_PASS files=5 dynamic_accesses=0`)
- `node scripts/db-security-audit.cjs` (PostgreSQL `17.11` descartável, 51 migrations): **PASS** (`newFindings: []`)
- `node scripts/mvp13b-h2-h6-real-api-test.cjs` (API real + PG 17.11 + PostgREST + MP simulado): **PASS** (`MVP13B_H2_H6_REAL_API_TEST_PASS`)
- `node scripts/mvp16a-browser-headers.cjs` (Chromium em `merchant-web`, `platform-admin`, `storefront` em `390/768/1280px` + regressão MapLibre `5.24.0` em `/settings/delivery-areas` com desenho de polígono, seleção de ponto e geolocalização simulada): **PASS**
- `.github/workflows/ci.yml`: corrigido `node scripts/run-offline-tests.cjs` -> `pnpm test` para fornecer `npm_execpath` preservando o bloqueio de rede remota.
- `git diff --check`: **PASS**

## 10. Métricas de Desempenho
### 10.1 Benchmark sintético de middleware e pipeline HTTP (`scripts/load-test-local.cjs`, 200 req, conc. 20)
- `health_live`: `477,8 req/s` | `p50=25,43ms` | `p95=115,72ms` | `p99=141,92ms` | `0` erros
- `public_menu_multi_tenant`: `653,2 req/s` | `p50=16,93ms` | `p95=151,38ms` | `p99=152,11ms` | `0` erros
- `public_order_create`: `518,8 req/s` | `p50=26,97ms` | `p95=102,26ms` | `p99=110,87ms` | `0` erros
- `webhook_ingest`: `757,8 req/s` | `p50=22,23ms` | `p95=40,99ms` | `p99=44,31ms` | `0` erros

### 10.2 Carga contra API NestJS real + PostgreSQL 17.11/PostgREST descartáveis (`scripts/load-test-disposable-api.cjs`)
- `real_public_menu_multi_tenant` (60 req, conc. 10): `28,6 req/s` | `p50=306,62ms` | `p95=473,60ms` | `p99=547,37ms` | `0` 4xx / `0` 5xx
- `real_public_order_create` (40 req, conc. 8): `19,2 req/s` | `p50=399,96ms` | `p95=524,27ms` | `p99=622,84ms` | `0` 4xx / `0` 5xx
- `real_authenticated_orders_multi_tenant` (60 req, conc. 10): `62,2 req/s` | `p50=149,68ms` | `p95=198,26ms` | `p99=218,65ms` | `0` 4xx / `0` 5xx
*(Medições em ambiente local/descartável; não representam capacidade comprovada de produção.)*

## 11. Evidências de Backup e Restauração
Drill isolado (`scripts/restore-drill-isolated.cjs`) em Docker `supabase/postgres:17.11.0.011` (`--network none`): `51` migrations, dump `1.797.186` bytes em `1,44 s`, manifesto SHA-256 verificado, restore em `2,20 s`, total `20,42 s`, `0` divergências em tabelas/RLS/policies/funções/triggers/constraints/grants/dados sintéticos (`PASS`).

## 12. Recomendação de Infraestrutura Comercial
**Supabase Cloud (Pro + PITR)** para banco/Auth/Storage + **Dokploy** (ou container gerenciado) para `apps/api` + **Vercel** para os 3 frontends. Não usar Supabase self-hosted em produção.

## 13. Serviços Externos Necessários e Opcionais
- **Necessários para lançamento comercial:** Supabase Cloud Pro (Produção + PITR), provedor SMTP transacional dedicado (ex.: Resend) com SPF/DKIM/DMARC, armazenamento S3-compatível privado para backups externos + Storage sync, domínio oficial + DNS/TLS.
- **Opcionais:** monitor externo leve de uptime (Uptime Kuma / Better Stack) consumindo `/api/health/ready` e `/api/metrics`.

## 14. Pendências que Exigem Participação do Proprietário
1. Revisar e autorizar merge da PR do MVP-16A na `main` (lembrando auto-deploy da Vercel na `main`).
2. Confirmar projeto e domínio oficiais de `apps/platform-admin`.
3. Configurar `OBSERVABILITY_TOKEN` e `EXPECTED_SUPABASE_PROJECT_REF` no Dokploy DEV quando desejar habilitar `/api/metrics` e travar referência do projeto.
4. Provisionar ambiente Staging/Produção (Supabase Cloud Pro + PITR), domínio SMTP (SPF/DKIM/DMARC) e destino externo de backups.
5. Executar gates comerciais pendentes do MVP-13B/C (`reserve`, `settled_platform_commission_cents`, `FINANCE_LEDGER_POSTING_ENABLED`, workers) quando aplicável.
6. Planejar PR dedicada de atualização de dependências (`maplibre-gl`, `@nestjs/platform-express` / `multer` / `body-parser`) e retomar homologação física do MVP-14 quando houver bobina térmica.

## 15. Checklist Objetivo de Publicação (MVP-16A)
- [ ] CI verde na PR (`build`, `test`, `check-env-docs`, `db-security-audit`, `h6-db-audit`, Playwright)
- [ ] Revisão de diff e ausência de segredos confirmada
- [ ] Merge na `main` autorizado
- [ ] Validar deploy passivo na Vercel (`merchant-web`, `storefront`, `platform-admin`) e Dokploy (`GET /api/health/ready` == 200)
- [ ] Monitorar logs de `/api/public/security/csp-report` por alguns dias antes de ativar `CSP_MODE=enforce`

## 16. Checklist de Liberação Comercial
- [ ] Projeto Supabase Cloud Produção provisionado com PITR + `EXPECTED_SUPABASE_PROJECT_REF` + `ENV_GUARD_STRICT=true`
- [ ] SMTP transacional com SPF, DKIM e DMARC validados
- [ ] Backups diários automatizados (DB + Storage) com destino externo e alerta de falha
- [ ] Revisão jurídica LGPD (DPA, Política de Privacidade, Termos, DPO)
- [ ] Gates financeiros/comerciais do MVP-13B/C e MVP-10.6 aprovados
- [ ] Resolver em PR dedicada antes do piloto comercial os riscos residuais de `maplibre-gl` (`>=6.4.1` com ajuste de worker no Next.js 15) e `zod` (`>=4.6.6` com migração de contratos)
- [ ] MVP-16B (PWA/Push) e MVP-16D (Redesign Storefront) concluídos antes do piloto comercial amplo

## 17–20. SHA, PR, CI e Próximo MVP
- **SHA publicado / PR / CI:** registrados após `git push` e abertura da PR em rascunho.
- **Próximo MVP:** **MVP-16B (PWA e Web Push)** / **MVP-16D (Redesign do Storefront)**; retomada do **MVP-14** quando houver bobina de papel térmico.
