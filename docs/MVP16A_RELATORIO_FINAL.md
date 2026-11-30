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
- **Médios (3):** R6 (N+1 `createSignedUrl` — corrigido), R8 (`pnpm audit --prod`: 29 vulnerabilidades transitivas — documentado), R10 (SMTP sem domínio dedicado SPF/DKIM/DMARC — documentado).

## 4. Problemas Corrigidos
1. Hardening HTTP centralizado (`configureApp`): headers de segurança, `trust proxy` por saltos, limites de payload (`256kb`), `SafeExceptionFilter` + `parserErrorHandler` sem vazamento de stack/credenciais, preservação de `rawBody`.
2. Rate limiting por classe de rota (`webhook`, `onboarding`, `public-order-write`, `payment-write`, `csp-report`, `public-read`, `export-report`, `upload`, `platform-admin`, `print-agent`, `authenticated` com folga para NAT de lojas).
3. Observabilidade (`StructuredLogger`, `redaction.ts`, `requestContextMiddleware`, `httpObservabilityMiddleware`, `/api/metrics` e `/api/health/diagnostics` protegidos por `OBSERVABILITY_TOKEN`).
4. Healthchecks distintos: `/api/health` e `/api/health/live` (liveness), `/api/health/ready` (readiness com config + banco + drenagem no shutdown, sem depender de provedores opcionais).
5. Segregação de ambiente (`environment-guard.ts`: `EXPECTED_SUPABASE_PROJECT_REF` + `ENV_GUARD_STRICT`).
6. Segurança nos 3 frontends Next.js (`security-headers.mjs` + `CspReportController` sem vazamento de tokens de URL).
7. Regressão automatizada de autorização em 345 rotas (`mvp16a-route-authorization.test.ts`).
8. Auditoria SQL automatizada em PG 17.11 (`scripts/db-security-audit.cjs` + `scripts/db-security-baseline.json`).
9. Otimização do cardápio público (`PublicCatalogService.menu`: `createSignedUrls` em lote único).
10. Ferramental de integridade/retenção de backup (`scripts/backup-manifest.cjs`), drill isolado (`scripts/restore-drill-isolated.cjs`) e suíte de carga local (`scripts/load-test-local.cjs`).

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
*(Atualizado com a execução final pós-edição na sessão — ver resumo na resposta final.)*

## 10. Métricas de Desempenho (Ambiente Local Isolado — `scripts/load-test-local.cjs`, 200 req, concorrência 20)
- `health_live`: `477,8 req/s` | `p50=25,43ms` | `p95=115,72ms` | `p99=141,92ms` | `0` erros
- `public_menu_multi_tenant`: `653,2 req/s` | `p50=16,93ms` | `p95=151,38ms` | `p99=152,11ms` | `0` erros
- `public_order_create`: `518,8 req/s` | `p50=26,97ms` | `p95=102,26ms` | `p99=110,87ms` | `0` erros
- `webhook_ingest`: `757,8 req/s` | `p50=22,23ms` | `p95=40,99ms` | `p99=44,31ms` | `0` erros
- Delta memória processo: `+58,39 MB` RSS / `+13,91 MB` heapUsed. *(Medição local/sintética sobre pipeline HTTP; não representa capacidade comprovada de produção.)*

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
- [ ] MVP-16B (PWA/Push) e MVP-16D (Redesign Storefront) concluídos antes do piloto comercial amplo

## 17–20. SHA, PR, CI e Próximo MVP
- **SHA publicado / PR / CI:** registrados após `git push` e abertura da PR em rascunho.
- **Próximo MVP:** **MVP-16B (PWA e Web Push)** / **MVP-16D (Redesign do Storefront)**; retomada do **MVP-14** quando houver bobina de papel térmico.
