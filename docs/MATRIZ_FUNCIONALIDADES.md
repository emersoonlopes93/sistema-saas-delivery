# Matriz de Funcionalidades e Estado Real — PedeHub

> **Data de consolidação:** 24/11/2026 | **Base `main`:** `18ac7a4b3b6b9b27b31b7e60863321cd5c4e345a` | **Cloud DEV (`zuysaglsyixtxszmrlex`):** `40/40` migrations aplicadas (`20261123120000`).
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
| **99Food Financial API v3 (MVP-10.5)** | Banco implantado (#38) / UI publicada | **5–6** (DEV) | `Food99FinancialController`; `financial_api_enabled=false` e `financial_api_authorized=false` nas 2 lojas DEV; **0 syncs**; falta fluxo de autorização externa (Gate G0–G6) |
| **iFood (MVP-11 — PR #20 Draft)** | Em desenvolvimento | **2** | PR #20 Draft fora da `main`; migration #34 não aplicada; aguardando certificação/aprovação externa |
| **Impressão Térmica ESC/POS e Agente Windows (MVP-14)** | Banco implantado (#37) / código integrado | **5–6** | `PrintingModule`, `apps/print-agent`, `/settings/printing`; homologada localmente (simulador/TCP), **pendente em impressora física USB/LAN** |
| **Pix Online e Split Mercado Pago (MVP-13A / 13B / 13C)** | Banco implantado (#35/#36) / painel visual publicado | **5–6** (DEV) | `MercadoPagoPixProvider`, `PixPaymentsService`, `/finance/reconciliation`; `0` contas MP e `0` cobranças no DEV; `sandbox-only` e `nativeSplit=unknown`; falta Gate H0–H6 |
| **Cobrança Automática SaaS Externa (MVP-13D)** | Planejada | **1** | Faturamento interno existe no MVP-15, mas cobrança recorrente automática externa/fiscal segue planejada |
| **Super Admin SaaS, Planos, Billing e Suporte (MVP-15 / 15B.1)** | Publicada / operacional em DEV (#39) | **6–7** | `apps/platform-admin`, `PlatformAdminModule`, `SupportModule`, `/support`, `/settings/billing`; flags financeiras externas desligadas |
| **Sessão Assistida Read-Only no Painel Real (MVP-15B.2)** | Homologada em HTTPS (PR #42, #40) | **7** | `PlatformAssistanceReadController`, gateway Next.js, cookie HttpOnly/Secure, banner vermelho; homologada pelo usuário em HTTPS |
| **Consentimento e Execução de Edição Assistida de Catálogo (MVP-15B.3 A+B+C)** | Implementada, revisada e homologada localmente (`feat/mvp15b3-assisted-catalog-complete`, PR #46, #41/#42) | **3** (homologada local) | Consolidação de 15B.3-A, 15B.3-B (#41 `20261124090428`, SHA-256 `CEB9B35513D9FCBA9D62656D65F4DB06CDA68BF4DEFE42F6F1AF9DC9C6F3D34D`) e 15B.3-C (#42 `20261124120000`, SHA-256 `3DF5BE84940D1C2D88CA4C4665152604F36A34702541326710980003A9FB2884`): transação ACID única (`execute_assisted_catalog_edit_atomic`), ordem consistente de locks, revalidação de `clock_timestamp()` pós-lock para sessão/consentimento/entitlement, OCC obrigatório (`expectedUpdatedAt` inclusive em imagem), idempotência, claim/fencing + tombstone `claimed_at` + trigger `catalog_image_path_claim_guard`, recuperação/preservação de Storage em perda de resposta pós-commit e resultados ambíguos, restrição por tenant (`ASSISTED_CATALOG_EDIT_ALLOWED_TENANT_IDS`) e `ASSISTED_CATALOG_EDIT_ENABLED=false`; validada com build 13/13, testes, PG 17.11 conectado e Playwright E2E; **aguardando merge na `main` e migrations #41/#42 no DEV** |
| **Expansão Read-Only de Outros Módulos (MVP-15B.4)** | Planejada | **1** | Estoque, marketing, financeiro etc. requerem read models e revisão LGPD própria |
| **Infraestrutura, Segurança, PWA/Push, Redesign Storefront, Piloto (MVP-16A / 16B / 16D / 16C)** | Planejada | **1** | Hardening de produção, observabilidade, LGPD, PWA/Web Push, **MVP-16D** (redesign storefront e correção de `.detail-image` antes do piloto), **Hub de Integrações** dinâmico (Pix MP e Impressoras via `/settings/printing`) e piloto comercial |
| **Expansão de Produto e Ecossistema (MVP-17 a MVP-26)** | Planejada | **1** | Catálogo/conversão, receitas/precificação por canal, mesas/garçom, logística, apps mobile, CRM, WhatsApp/IA, fiscal e franquias |
