# ROADMAP OFICIAL DE DESENVOLVIMENTO — PEDEHUB

> **Referência de estado real:** `main@5cd383a1d3c17da5cac512fca159ec5d664819dc` (21/11/2026, PR #28 integrado)
> **Banco Supabase DEV (`zuysaglsyixtxszmrlex`):** **36/36 migrations sincronizadas** (iFood #34 fora em PR #20 Draft; MVP-13C #36 aplicada exclusivamente no DEV; PR #27 permanece aberto em Draft).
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
| `@saas/database` (35 migrations na `main`) | Sim | Sim | Sim (`35/35`) | RLS estrita e RPCs `SECURITY DEFINER` |
| `apps/api` (NestJS modular + guards RBAC/Tenant/Store/Entitlements) | Sim | Sim | Sim (`api2.kigula.dpdns.org`) | Verificado para `0b94be2`; MVP-13B na `main@71c31d5` |
| `apps/merchant-web` (Painel Next.js) | Sim | Sim | Sim (`pedehub.vercel.app`) | Verificado para `0b94be2` |
| `apps/storefront` (Cardápio público + checkout + rastreio) | Sim | Sim | Sim (`cardapio-pedehub.vercel.app`) | Verificado para `0b94be2` |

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

---

## 3. Próximos Marcos Planejados (Não Integrados na `main`)

| Marco | Objetivo | Estado Atual | Pré-requisitos |
| --- | --- | --- | --- |
| **MVP-13C** | Conciliação financeira Pix (taxas de gateway, líquido liquidado, estornos e relatórios de liberações) | **Publicado em Draft PR (#27)** (`feat/mvp13c-pix-financial-reconciliation`, sem merge); **migration #36 aplicada exclusivamente no DEV (`36/36`)**; API Dokploy não atualizada e painel Pix desabilitado | Revisão/merge do PR #27, deploy coordenado da API, ativação de `NEXT_PUBLIC_PIX_RECONCILIATION_PANEL_ENABLED` e homologação sandbox MP |
| **MVP-13D** | Planos versionados, assinaturas e cobrança de comissões/recebíveis | **Planejado** | Conclusão do MVP-13C, homologação sandbox MP e decisões comerciais |
| **MVP-14** | Impressão térmica ESC/POS | **Planejado** | Arquitetura de spooler/agente local, hardware alvo e testes reais |
| **MVP-15** | Super Admin SaaS (Control Plane completo e faturamento recorrente) | **Planejado** (contratos iniciais no MVP-13A) | App/guard próprios, planos, recorrência, inadimplência e auditoria |
| **MVP-16** | Homologação comercial e preparação de lançamento | **Planejado** | QA ponta a ponta, piloto, observabilidade, segurança/LGPD e restore testado |
