# ROADMAP OFICIAL DE DESENVOLVIMENTO — PEDEHUB

> **Referência de estado real:** `main@785ac3a549c1f435a105e27c75d34d4564413138` (22/11/2026; PRs #27, #28 e #29 integrados; API e painel no mesmo commit)
> **Banco Supabase DEV (`zuysaglsyixtxszmrlex`):** **36/36 migrations sincronizadas** (iFood #34 fora em PR #20 Draft; MVP-13C #36 aplicada exclusivamente no DEV).
> **Histórico de planejamento:** preservado integralmente em [`docs/ROADMAP_HISTORICO.md`](ROADMAP_HISTORICO.md). Evidências detalhadas por entrega em [`STATUS_DO_PROJETO.md`](../STATUS_DO_PROJETO.md).

---

## Legenda de Estados

- **Implementado localmente:** código e testes unitários/isolados prontos em branch de trabalho.
- **Publicado em PR:** revisável no GitHub em Pull Request (sem merge na `main`).
- **Integrado na `main`:** Pull Request revisado, CI aprovada e mergeado na `main`.
- **Implantado no DEV:** migrations aplicadas no Supabase DEV e/ou artefatos publicados em ambiente DEV/Preview.
- **Homologado:** validado ponta a ponta com credenciais/provedores externos reais (sandbox ou produção controlada).
- **Ativado operacionalmente:** feature flags operacionais habilitadas para uso comercial.

> **Regra permanente do projeto:** toda funcionalidade nova ou modificada deve manter `docs/ROADMAP.md`, `STATUS_DO_PROJETO.md`, os `.env.example` e `docs/AMBIENTE_E_VARIAVEIS.md` sincronizados com o código, sem confundir implementação, publicação, merge, implantação, homologação e ativação.

---

## 1. Fundação e Arquitetura do Monorepo

| Componente | Implementado | Integrado na `main` | Implantado no DEV | Observações |
| --- | --- | --- | --- | --- |
| Monorepo (`pnpm` + `turbo` + TypeScript) | Sim | Sim | Sim | Workspaces `apps/*` e `packages/*` |
| `@saas/contracts`, `@saas/permissions`, `@saas/tenant`, `@saas/ui`, `@saas/utils` | Sim | Sim | Sim | Pacotes compartilhados ativos |
| `@saas/database` (36 migrations na `main`) | Sim | Sim | Sim (`36/36` no Cloud DEV) | RLS estrita e RPCs `SECURITY DEFINER`; self-hosted fora deste escopo |
| `apps/api` (NestJS modular + guards RBAC/Tenant/Store/Entitlements) | Sim | Sim | Sim (`api2.kigula.dpdns.org`) | Dokploy `sS_5kLoAvKC0RbMMzaFPg`, `done`, commit `785ac3a5` |
| `apps/merchant-web` (Painel Next.js) | Sim | Sim | Sim (`pedehub.vercel.app`) | Vercel `dpl_2RwptF3GZTZZBq1Ue7rDw2dhJdVc`, `READY`, commit `785ac3a5`; painel Pix visível em Production |
| `apps/storefront` (Cardápio público + checkout + rastreio) | Sim | Sim | Sim (`cardapio-pedehub.vercel.app`) | Deployment `dpl_DDqbXiNmHUyBME6ZnJ4Uu8a6fJqM`, `READY`, sem alteração na ativação do painel Pix |

---

## 2. Entregas Comerciais e Operacionais

| Entrega / MVP | Implementado | Integrado na `main` | Implantado no DEV | Homologado | Ativado | Escopo e Pendências |
| --- | --- | --- | --- | --- | --- | --- |
| **Fundação Auth / Onboarding / Multi-tenant** | Sim | Sim | Sim | Sim (DEV) | Sim | Migrations `#00001–#00004`, `#20261105*` |
| **Catálogo, Vitrine, Carrinho e Checkout (03A–03C.3)** | Sim | Sim | Sim | Sim (DEV) | Sim | Cardápio, variações, complementos, imagens, checkout idempotente |
| **Áreas Geográficas e Checkout Geo (03C.4 / 03C.5A / 03C.5B)** | Sim | Sim | Sim | Parcial (DEV) | Flag `LEGACY` padrão | Modo `GEOGRAPHIC`/`SHADOW` e Geoapify opcionais por loja |
| **Equipe e Convites (P3A)** | Sim | Sim | Sim | Parcial (Mailpit local) | Depende de SMTP real | Envio exige `SMTP_HOST`, `SMTP_FROM` e TLS/STARTTLS |
| **Entregadores e Rastreio Público (P3B / P3C)** | Sim | Sim | Sim | Sim (DEV) | Sim | Atribuição e acompanhamento por token |
| **Dashboard Comercial (03C.6) e Clientes (MVP-04)** | Sim | Sim | Sim | Sim (DEV) | Sim | Métricas comerciais e histórico de clientes |
| **Pagamentos Offline e Caixa (MVP-05, PR #12)** | Sim | Sim | Sim | Sim (DEV) | Sim | Abertura/fechamento, sangria, suprimento |
| **PDV e KDS (MVP-06, PR #13)** | Sim | Sim | Sim | Sim (DEV) | Sim | Balcão e monitor de cozinha |
| **Estoque e Ficha Técnica (MVP-07, PR #14)** | Sim | Sim | Sim | Sim (DEV) | Sim | Baixa automática e CMV |
| **Financeiro e DRE (MVP-08, PR #15)** | Sim | Sim | Sim | Sim (DEV) | Sim | Fluxo de caixa, contas a pagar/receber, DRE |
| **Marketing, CRM e Fidelidade (MVP-09, PR #17)** | Sim | Sim | Sim | Sim (DEV) | Sim | Cupons, cashback/pontos, segmentos |
| **Hub 99Food e Alertas (MVP-10 a 10.4, PR #19)** | Sim | Sim | Sim (`#29–#33`) | **Não** (sandbox/campo pendente) | **Não** (`false`) | Polling e Financial API desligados por padrão até homologação |
| **iFood (MVP-11.0 / 11.1, PR #20 Draft)** | Parcial (Draft) | **Não** | **Não** (`#34` fora) | **Não** | **Não** | Pausado; aguarda comprovação tenant/store -> merchant |
| **Horários, Estabilização e Status Operacional (MVP-12 / 12.1, PRs #23 e #24)** | Sim | Sim (`0b94be2`) | Sim (`#34` dev) | Sim (DEV) | Sim | Gate de isolamento, pausas overnight e visibilidade no storefront |
| **MVP-13A — Arquitetura Pix, Split e SaaS Admin (PR #25)** | Sim | Sim (`3862d39`) | N/A (contratos) | N/A | **Não** | ADRs e contratos puros; sem ativação comercial |
| **MVP-13B — Adapter Mercado Pago Pix, OAuth e Webhooks (PR #26)** | Sim | Sim (`71c31d5`) | Sim (`#35`) | **Não** (sandbox MP pendente) | **Não** (`false`) | `nativeSplit: 'unknown'`; flags operacionais todas `false` |
| **MVP-13C — Conciliação financeira Pix (PR #27)** | Sim | Sim (`f4076a5`) | Sim (`#36`, API Dokploy e painel Vercel) | **Interface técnica validada**; provedor **não homologado** | **Painel apenas** (`NEXT_PUBLIC_PIX_RECONCILIATION_PANEL_ENABLED=true` em Production) | Sem cobranças reais; importação manual em quarentena; Pix, split e workers desligados |
| **MVP-14 — Impressão Térmica ESC/POS e Agente Local** | Sim (`00d57bb`) | Sim (PR #31) | **Não** (`#37` pendente no DEV) | Parcial (simulador + TCP loopback + E2E) | **Não** | Falta promoção da migration `#37`, deploy e homologação com impressora física em campo |
| **MVP-10.5 — Financial API Automática da 99Food** | Sim (`7c8e734`) | Sim (PR #32) | **Não** (`#38` local) | Parcial (PostgreSQL 17.11 + API mock + E2E) | **Não** (`false`) | Flags `NINE9FOOD_FINANCIAL_API_ENABLED=false` e `NINE9FOOD_FINANCIAL_AUTO_SYNC_ENABLED=false`; aguarda homologação 99Food |
| **MVP-15 — Super Admin SaaS (Control Plane, Planos Híbridos, Billing, RBAC e Suporte)** | Sim (`feat/mvp15-saas-control-plane`) | Em PR (#33) | **Não** (`20261122180000` local; **#39** com MVP-10.5) | Parcial (PostgreSQL 17.11 + testes RBAC/MFA/billing >2.500/isolamento + Playwright E2E) | **Não** | Cobrança externa automática e split Pix desativados por padrão; falta merge coordenado (total 39 migrations com MVP-10.5 `#38`), promoção controlada, cadastro do `platform_owner` inicial e homologação em DEV |

---

## 3. Próximos Marcos e Gates Pendentes

| Marco | Objetivo | Estado Atual | Pré-requisitos |
| --- | --- | --- | --- |
| **Gate Mercado Pago (pré-MVP-13D)** | Homologar OAuth, Pix, webhooks, reembolsos, `application_fee`/split e Release Report com credenciais de teste | **Planejado; nenhuma ativação financeira autorizada** | Ambiente isolado, contas de teste e evidência verificável; `docs/MVP13C_GATE_HOMOLOGACAO_MERCADO_PAGO.md` |
| **MVP-13D** | Planos versionados, assinaturas e cobrança de comissões/recebíveis | **Planejado** | Conclusão do MVP-13C, homologação sandbox MP e decisões comerciais |
| **MVP-14** | Impressão térmica ESC/POS (58mm/80mm, fila persistente, agente Windows e UI) | **Implementado localmente (`feat/mvp14-thermal-printing`, migration `#37` local)**; validado via simulador/TCP loopback/PostgreSQL 17.11/Playwright | Revisão do PR, aplicação controlada da migration `#37` e teste com impressora física na loja |
| **MVP-15** | Super Admin SaaS (Control Plane completo e faturamento recorrente) | **Implementado localmente (`feat/mvp15-saas-control-plane`, PR #33, migration `20261122180000` -> #39 combinada com MVP-10.5)**; cobrança externa e split Pix desativados (`false`) | Revisão do PR #33, atualização coordenada com `main`/MVP-10.5, promoção controlada das migrations (#38 e #39), bootstrap do `platform_owner` com MFA e homologação em DEV |
| **MVP-16** | Homologação comercial e preparação de lançamento | **Planejado** | QA ponta a ponta, piloto, observabilidade, segurança/LGPD e restore testado |
