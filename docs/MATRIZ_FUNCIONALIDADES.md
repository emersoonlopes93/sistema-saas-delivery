# Matriz de Funcionalidades e Estado Real — PedeHub

> **30/11/2026 — Release Report real:** tarefa e arquivo correlacionados; CSV de reserva contém a cobrança #94, com MP_FEE_AMOUNT 24 centavos versus tarifa 4 comprovada pela Payments API. Correção encaminha reserva à quarentena; conciliação automática e semântica financeira ainda dependem de homologação. [Diagnóstico](H6_RELEASE_REPORT_RESERVA_REAL_20261130.md).

> **H6 invalid_begin_date:** correção de datas e recuperação de rejeição implementadas e validadas localmente; migration #51 somente local, DEV permanece com 50 migrations. Aceitação real e deploy pendentes. [Detalhes](H6_INVALID_BEGIN_DATE_20261129.md).

> **29/11/2026 — #50 implantada no banco DEV:** backup atualizado restaurado/testado, aplicação exclusiva e gate 50/50 aprovados. Sem deploy ou alteração financeira. [Evidências](H6_MIGRATION50_DEV_20261129.md). Esta atualização prevalece sobre registros históricos anteriores.

> **H6 — integração real, 29/11/2026:** OAuth confirmou conta production e GET config/search/list HTTP 200; nenhuma tarefa ou relatório encontrado. Contrato corrigido: IDs separados, configuração assistida, technical_en/header_language, CSV com split e fuso da loja, preservando SWR. Migration #50 preparada e validada apenas em PostgreSQL 17.11 descartável; DEV segue com 49 migrations. Geração real, aplicação #50, deploy e homologação externa dependem de gates específicos. [Diagnóstico e procedimento](H6_RELEASE_REPORT_INTEGRACAO_REAL.md).

> **Data de consolidação:** 30/11/2026 | **Base `main`:** `ff5ceba231f287d93ff0b4e368f89156cf105eda` | **PR #53:** `fix/mercadopago-production-payment-readiness` | **Cloud DEV (`zuysaglsyixtxszmrlex`):** `51/51` migrations sincronizadas (até #51 `20261129094313`).
>
> **Regra de leitura:** os estágios são cumulativos/independentes por coluna. **Código implementado ou publicado não significa homologação externa nem ativação comercial.**

## Legenda dos 8 Estados Oficiais

1. **Planejada:** escopo definido no roadmap/RFC, sem implementação no repositório.
2. **Em desenvolvimento:** implementação parcial ou em PR aberta ainda não integrada.
3. **Implementada:** código completo no repositório (PR ou branch), ainda sem merge na `main`.
4. **Integrada à `main`:** código mesclado na `main` com CI aprovada.
5. **Banco implantado:** migration correspondente aplicada no Supabase Cloud DEV (`zuysaglsyixtxszmrlex`).
6. **Aplicação publicada:** deploy realizado no Dokploy (API) e/ou Vercel (`merchant-web`, `platform-admin`, `storefront`).
7. **Homologada:** validada ponta a ponta em ambiente alvo/externo conforme critérios do gate.
8. **Ativada comercialmente:** flags, credenciais e permissões liberadas para operação real com clientes.

---

## 1. Matriz Consolidada por Módulo e MVP

| Módulo / MVP | Estado mais avançado | Estágio (1–8) | Evidência real e pendências |
| --- | --- | --- | --- |
| **Fundação Monorepo, Auth PKCE, Onboarding, Multi-tenant/Multi-loja** | Ativada em DEV / publicada | **6–7** (DEV) | `apps/api`, `merchant-web`, `storefront`, `platform-admin`; RLS e guards ativos; SMTP real pendente de validação de entregabilidade |
| **Catálogo Digital (categorias, produtos, variantes, complementos, imagens)** | Publicada / operacional em DEV | **7** (DEV) | `CatalogModule`, rotas `/catalog/*` e vitrine pública; evoluções de conversão planejadas no MVP-17 |
| **Vitrine Pública, Carrinho, Checkout e Rastreio (03A–03C.3)** | Publicada / operacional em DEV | **7** (DEV) | `apps/storefront` (`/menu/[tenantSlug]/[storeSlug]`, `/order/[token]`), criação idempotente de pedidos |
| **Áreas de Entrega Geográficas / Geoapify (03C.4–03C.5B)** | Publicada em modo LEGACY | **6** (DEV) | `DeliveryAreasModule`; modo `SHADOW`/`GEOGRAPHIC` exige habilitação e calibração por loja |
| **Dashboard de Loja e Gestão de Clientes (03C.6, MVP-04)** | Publicada / operacional em DEV | **6–7** (DEV) | `/dashboard`, `/customers`, `CustomersModule` |
| **Equipe, Papéis, Convites e Permissões (P3A)** | Publicada / operacional em DEV | **6** (DEV) | `/settings/team`, `TeamModule`, `@saas/permissions`; depende de SMTP real para entrega de convites em produção |
| **Entregadores, Atribuição e Rastreio Operacional (P3B/P3C)** | Publicada / operacional em DEV | **6–7** (DEV) | `/deliveries`, `DeliveriesModule`; piloto em campo recomendado |
| **Pagamentos Manuais e Caixa (MVP-05)** | Publicada / operacional em DEV | **6–7** (DEV) | `/payments`, `/cash`, `PaymentsModule`, `CashModule` (não confundir com Pix online) |
| **PDV de Balcão e KDS Cozinha (MVP-06)** | Publicada / operacional em DEV | **6–7** (DEV) | `/pos`, `/kds`, `PosModule`, `KdsModule` |
| **Estoque, Fichas Técnicas e Fornecedores (MVP-07)** | Publicada em DEV | **6** (DEV) | `/inventory`, `InventoryModule`; acurácia em campo pendente de piloto |
| **Financeiro da Loja, Fluxo de Caixa e DRE (MVP-08)** | Publicada em DEV | **6** (DEV) | `/finance/*`, `FinanceModule` (gestão interna; sem conciliação bancária automática) |
| **Marketing, Cupons, Fidelidade e CRM (MVP-09)** | Publicada em DEV | **6** (DEV) | `/marketing/*`, `MarketingModule`; validação de campanhas em piloto |
| **Horários e Status Operacional da Loja (MVP-12 / 12.1)** | Publicada / homologada em DEV | **7** (DEV) | `/settings/hours`, `OperatingHoursModule`, regras overnight e precedência no storefront |
| **Hub 99Food Pedidos (MVP-10–10.4)** | Publicada em DEV (2 conexões) | **6** (DEV) | `/integrations/99food`, `IntegrationsModule`; 2 conexões ativas em DEV; workers/homologação externa controlada pendentes |
| **99Food Financial API v3 (MVP-10.5)** | Integrado na `main` · Sincronização manual homologada na Kigula | **6** (manual homologada / auto-sync desligado) | `Food99FinancialController`, `PlatformFood99FinancialController` (MFA AAL2), repasse confirmado Kigula (`184388` centavos); flags automáticas e workers mantidos em `false` |
| **Central Financeira, Contas e Rentabilidade Multicanal (MVP-10.6)** | **Publicada em modo sombra e homologada passivamente** (`main@8b78fdca`, PR #50, DEV `46/46`, Dokploy/Vercel READY) | **5** (passivo / modo sombra) | Contas canônicas (`finance_bank_accounts`), ledger balanceado imutável (`FINANCE_LEDGER_POSTING_ENABLED=false`), D0 e saldos iniciais auditados (#46), roteamento automático, entregas próprias/antecipados, projeção canônica por pedido, rentabilidade multicanal (`/finance/profitability`), DRE integrado SQL, redesign do hub `/finance/reconciliation`, auto-autorização 99Food com fencing e `preview_finance_backfill` SQL (#46); ativação piloto e auto-sync mantidos desligados |
| **iFood (MVP-11 — PR #20 Draft)** | Em desenvolvimento | **2** | PR #20 Draft fora da `main`; migration #34 não aplicada; aguardando certificação/aprovação externa |
| **Impressão Térmica ESC/POS e Agente Windows (MVP-14)** | Pausado temporariamente (aguarda bobina térmica) | **5–6** | `PrintingModule`, `apps/print-agent`, `/settings/printing`; homologada localmente (simulador/TCP); **pausado para homologação física por falta de bobina de papel térmico** |
| **Pix Online e Split Mercado Pago (MVP-13A / 13B / 13C)** | **Tecnicamente encerrado (H6 Final · PR #53 · `51/51` no DEV)** | **7** (piloto/produção homologados; gates comerciais documentados) | `MercadoPagoPixProvider`, `PixPaymentsService`, `ReleaseReportService`, `PixReconciliationService`, `Demonstrativos importados`; OAuth, Pix, webhook, estorno total, split real, Payments API, tarifa efetiva, liquidação e Release Report `69420430` homologados; `reserve`, `settled_platform_commission_cents` e ledger `D0` documentados em [MVP13BC_ENCERRAMENTO_TECNICO.md](MVP13BC_ENCERRAMENTO_TECNICO.md) |
| **Cobrança Automática SaaS Externa (MVP-13D)** | Planejada | **1** | Faturamento interno existe no MVP-15, mas cobrança recorrente automática externa/fiscal segue planejada |
| **Super Admin SaaS, Planos, Billing e Suporte (MVP-15 / 15B.1)** | Publicada / operacional em DEV (#39) | **6–7** | `apps/platform-admin`, `PlatformAdminModule`, `SupportModule`, `/support`, `/settings/billing`; flags financeiras externas desligadas |
| **Sessão Assistida Read-Only no Painel Real (MVP-15B.2)** | Homologada em HTTPS (PR #42, #40) | **7** | `PlatformAssistanceReadController`, gateway Next.js, cookie HttpOnly/Secure, banner vermelho; homologada pelo usuário em HTTPS |
| **Consentimento e Execução de Edição Assistida de Catálogo (MVP-15B.3 A+B+C)** | Homologada em HTTPS no piloto Xeque Mate (não liberada comercialmente no geral) | **7** (piloto HTTPS) | PR #46 integrada (`main@b54ac246`), migrations #41 (`CEB9B355...`) e #42 (`3DF5BE84...`) aplicadas no DEV (`42/42`), API e frontends publicados e **homologados funcionalmente em HTTPS no tenant `82880433-f54c-4133-b089-cd356d275088` (Xeque Mate)**; liberação comercial geral segue separada por flags restritas |
| **Expansão Read-Only de Outros Módulos (MVP-15B.4)** | Planejada | **1** | Estoque, marketing, financeiro etc. requerem read models e revisão LGPD própria |
| **Infraestrutura, Segurança e Confiabilidade (MVP-16A)** | Integrada na `main` (`a2cf99b1`, PR #54) e publicada | **6** | Hardening HTTP/CORS/rate limit, CSP Report-Only nos 3 frontends, observabilidade/redação/`/api/metrics`, readiness, auditoria SQL PG 17.11, backup manifest/drill isolado, carga local/real-DB e runbooks; riscos residuais `maplibre-gl`/`zod` e gates comerciais mantidos para pré-piloto |
| **PWA Progressiva e Web Push (MVP-16B)** | Publicação passiva encerrada na `main` (`ea43b7fa`, PR #56), `53/53` no DEV (flags Web Push desligadas) | **6** | Manifests (`merchant-web` e dinâmico por loja no `storefront`), SW estrito sem cache de API/PII, offline seguro, atualização controlada, limpeza no logout e Web Push VAPID + migrations `#52`/`#53` (`WEB_PUSH_ENABLED=false`, `WEB_PUSH_WORKER_ENABLED=false`); pendentes ressalvas pré-ativação (margem final de lease, saturação, GoTrue), chaves VAPID e homologação autenticada/física Android/iOS |
| **Storefront Profissional, White-label e Portal do Cliente + Piloto (MVP-16D / 16C)** | **MVP-16D implementado e endurecido na branch `feat/mvp16d-storefront-white-label-customer-portal` (Draft PR #57)** (Migration #54 local `142.372 B` apenas; `main`/DEV ainda em `53/53`; MVP-16C piloto comercial pendente) | **3** | **MVP-16D** entregue e endurecido na PR #57: redesign mobile-first, `.detail-image` preservado sem recorte/distorção, editor white-label + `sharp` raster/PWA PNG + CAS/cleanup atômico + QR Code (`merchant-web`), bucket público `store-branding` (`SELECT`-only), ícones/manifest PWA dinâmicos por loja, SSR/OG/canonical, BFF same-origin (`HttpOnly` + CSRF + binding obrigatório `consumer_bff_jars` por `jarId`/`generation`/`active_consumer_id`/`active_session_id` + refresh distribuído com `generation`/lease/timeout no PostgreSQL + `AbortController`/`BroadcastChannel`, logout com RT + `502` explícito, zero `localStorage` tokens), separação durável (`identity_classifications`) sem `deleteUser` no `register` + recuperação de cadastro parcial restrita a intenção durável (`consumer_signup_intents`), guest checkout preservado com idempotência retrocompatível + vínculo por consumidor e replay pré-checagem mutável, claim por token+telefone com aviso explícito de ausência de OTP, recuperação `verifyOtp` (`type=recovery`) com uso único e pré-revogação durável antes de `updateUserById`, cupons/cashback/fidelidade FIFO sob locks coordenados, pós-venda/avaliação/anonimização LGPD (`ON DELETE RESTRICT`), suítes PG 17.11 (`mvp16d-db-test.cjs`), E2E GoTrue+Mailpit+Playwright (`mvp16d-gotrue-e2e.cjs`) e storefront PWA (`mvp16d-storefront-e2e.cjs`) integradas ao CI; pendentes os 4 gates independentes para `main`/DEV/deploy/homologação e **MVP-16C / MVP-17 / MVP-23 / MVP-24** separados |
| **Expansão de Produto e Ecossistema (MVP-17 a MVP-26)** | Planejada | **1** | Catálogo/conversão, receitas/precificação por canal, mesas/garçom, logística, apps mobile, CRM, WhatsApp/IA, fiscal e franquias |
# Nota de auditoria H6 (28/11/2026)

Implementados na branch: evidência financeira da Payments API, fila durável de Release Report, conciliação de tarifa/liberação, deltas idempotentes da outbox, proteção de estorno legado e painel de demonstrativos. Migration #49 preparada e testada localmente; banco DEV intacto com 48 migrations. `application_fee` não representa comissão efetivamente liquidada. Homologação real e promoção remota permanecem gates independentes. Ver [operação H6](H6_CONCILIACAO_OPERACAO.md).

Promoção de banco posterior, autorizada em 28/11/2026: **#49 aplicada no DEV, gate 49/49**, backup restaurado, RLS/grants/RPCs conferidos e dados financeiros preservados. Aplicação ainda sujeita ao gate de deploy; ledger e homologação real permanecem pendentes. [Registro](H6_MIGRATION49_DEV_20261128.md).

Correção visual em 29/11/2026: conciliação com dados preservados em segundo plano, polling condicionado a tarefas/visibilidade, tratamento discreto de falhas e isolamento imediato de contexto. **Recebível antes das tarifas** substitui o rótulo estimado, com os mesmos cálculos. Oito testes de navegador aprovados. [Detalhes](H6_ATUALIZACAO_SILENCIOSA.md).
