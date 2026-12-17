# Política de Fluxo de Engenharia e CI Proporcional — PedeHub

Este documento descreve a política permanente de validação local e de GitHub Actions adotada no repositório para eliminar retrabalho redundante sem reduzir a segurança nem a cobertura de regressões críticas.

## 1. Classificação Automática na CI (`scripts/ci-classify-changes.cjs`)

A classificação usa `git diff --name-only --no-renames` (listando caminhos removidos e adicionados em renomeações) entre a base e o commit avaliado:

| Cenário | Critério | O que executa na CI (`ci.yml`) |
| --- | --- | --- |
| **Somente documentação** | Todos os arquivos na allowlist explícita (`AGENTS.md`, `README.md`, `STATUS_DO_PROJETO.md`, `docs/*.md`, `docs/evidence/*.{md,png,jpg,jpeg,webp}`) | `git diff --check`, `check-env-docs.cjs`, `check-env-docs.test.cjs` e `ci-classify-changes.test.cjs`. Não executa `pnpm install`, build do monorepo, PostgreSQL, Playwright nem instalador Windows. |
| **Frontend Mobile** | `apps/merchant-mobile/**` | Build do monorepo (`pnpm -r run build`), testes direcionados de `@saas/merchant-mobile`, `mvp21a-mobile-e2e.cjs` (Playwright) e workflow `Merchant Android build`. |
| **Merchant Web** | `apps/merchant-web/**` | Build do monorepo (`pnpm -r run build`), testes do `merchant-web` e suítes Playwright do painel. |
| **Storefront** | `apps/storefront/**` | Build do monorepo (`pnpm -r run build`), testes do `storefront` e suítes Playwright da vitrine/GoTrue. |
| **API / Banco / Migrations** | `apps/api/**`, `supabase/**`, scripts `*-pg-test*` / `migration-gate*` | Build do monorepo (`pnpm -r run build`), testes da API, bateria em **PostgreSQL 17.11 descartável** e suítes integradas PG + Playwright (`mvp16d-gotrue-e2e`, `mvp16d1-checkout-matrix-e2e`, `mvp17-e2e`) com Chromium instalado. |
| **Contratos compartilhados** | `packages/contracts/**`, `packages/permissions/**`, `packages/utils/**` | Fan-out para API, frontends, Print Agent, PostgreSQL 17.11 e Playwright. |
| **Print Agent Windows** | `apps/print-agent/**` ou `packages/contracts|utils/**` | Build, testes, validação PowerShell e geração do instalador `.exe` no job `print-agent-windows`. |
| **Alterações mistas** | Múltiplas áreas | União dos escopos aplicáveis. |
| **CI / Deps globais / Incerto** | `.github/workflows/**`, `scripts/ci-classify-changes*`, `package.json`, `pnpm-lock.yaml`, `turbo.json`, arquivos desconhecidos, diff vazio ou `workflow_dispatch` | **CI completa** (modo conservador). |

## 2. Integridade dos Checks Obrigatórios

- Os nomes dos jobs principais em `.github/workflows/ci.yml` permanecem estáveis: **`build-and-test`** e **`print-agent-windows`**.
- Nenhum job obrigatório é pulado em nível de workflow no `ci.yml`, evitando PRs presas em estado pendente caso proteções de branch exijam esses checks.
- Nenhuma falha é mascarada com `continue-on-error`.
- Execução manual completa está sempre disponível via `workflow_dispatch` em `ci.yml` e `mobile-android.yml`.
