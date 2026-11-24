# ROADMAP OFICIAL — PEDEHUB | SaaS Multi-Tenant para Delivery

> **Consolidação verificada em 24/11/2026.** Base `main@e2ef69d89e64dffcd9e609d8fc15dc46de12ea4e`. **MVP-15B.3** publicado em HTTPS e funcionalmente homologado pelo proprietário do projeto no tenant piloto `82880433-f54c-4133-b089-cd356d275088` (**Xeque Mate**) — aprovação funcional restrita ao piloto, distinta da liberação comercial geral.
> **Supabase Cloud DEV `zuysaglsyixtxszmrlex`: 42/42 migrations aplicadas (até #42 `20261124120000`)** no ambiente verificado antes desta entrega; a migration **#43 (`20261124160000_mvp10_5_99food_financial_hardening.sql`, SHA-256 LF `2C38D9A228D2F947596614985D9A8EAB72126B30613B72435D57AA431649CB9B`)** permanece **somente no repositório local/PR** aguardando gate independente de autorização no DEV.
> **MVP-10.5 — Financial API v3 99Food:** consolidação e hardening da PR #47 concluídos na branch `feat/mvp10-5-99food-financial-complete` (ordenamento global de locks + `SKIP LOCKED` em `orders`, revalidação `clock_timestamp()` e gate pré-HTTP, auto-invalidação por drift de identidade, allowlist anti-SSRF, worker isolado / modo síncrono em sync manual, governança AAL2 vinculada a app/loja/ambiente, confirmação declarada manual idempotente, comparativo semântico API × XLSX e suítes PG 17.11 + E2E real com API/GoTrue/PostgREST), mantendo todas as flags e integrações externas desligadas por padrão até o Gate G0–G6.
> Histórico anterior: [ROADMAP_HISTORICO.md](ROADMAP_HISTORICO.md). Detalhes e ressalvas por entrega: [STATUS_DO_PROJETO.md](../STATUS_DO_PROJETO.md).

## Legenda: seis estados que não podem ser confundidos

1. **Código implementado:** funcionalidade existe no repositório.
2. **Integrado:** presente na `main`, CI aprovada.
3. **Banco implantado:** migrations aplicadas no **Supabase Cloud DEV** indicado acima; não implica backend ou app publicado.
4. **Aplicação publicada:** artefatos executando em Vercel/Dokploy; não comprova funcionamento externo nem configuração de cada feature flag.
5. **Homologado:** teste funcional comprovado para o cenário e ambiente indicado; homologação simulada/local não equivale à homologação real do provedor.
6. **Ativado comercialmente:** credenciais, concessões, configurações por loja e flags habilitadas para uso real. Requer autorização e plano de rollback específicos.

Toda mudança deve atualizar este roadmap, o status do projeto e documentação de ambiente. **Ativar serviço financeiro ou mover dados de banco são gates distintos de merge e deploy.**

## 1. Plataforma e funcionalidades comerciais/operacionais

| Entrega | Código / `main` | DEV / publicação | Homologação e pendências reais |
| --- | --- | --- | --- |
| **Fundação — monorepo, Next.js, NestJS, TypeScript, contratos/UI compartilhados** | Integrado | API e dois frontends publicados | CI pós-merge verde; manter regressões e observabilidade |
| **Auth Supabase, PKCE, onboarding e isolamento multi-tenant/multi-loja** | Integrado | Cloud DEV aplicado | Segurança/RLS e fluxo básico validados em DEV; acompanhar configurações do ambiente efetivamente servido |
| **Catálogo digital, categorias, produtos, variações, complementos, imagens, combos e vitrine** | Integrado | Cloud DEV e storefront | Cardápio público e catálogo operacionais; continuar revisão visual e testes em lojas piloto |
| **Carrinho, checkout, modalidades, entrega, cupons, pedidos e rastreio público (03A–03C.3)** | Integrado | Cloud DEV / apps publicados | Fluxos idempotentes, status e acompanhamento previamente testados |
| **Áreas de entrega geográficas/Geoapify (03C.4–03C.5B)** | Integrado | Cloud DEV | Modo LEGACY padrão; SHADOW/GEOGRAPHIC exigem liberação e testes por loja |
| **Equipe, papéis, convites e permissões (P3A)** | Integrado | Cloud DEV | E-mail real por SMTP e entregabilidade ainda dependem de validação externa |
| **Entregadores, atribuição e rastreio (P3B/P3C)** | Integrado | Cloud DEV | Funcionalidade já testada em DEV; piloto em campo recomendado |
| **Dashboard de loja e clientes (03C.6, MVP-04)** | Integrado | Cloud DEV | Operação básica disponível; conferir dados de pilotos |
| **Pagamentos manuais, gestão de caixa, sangria e fechamento (MVP-05)** | Integrado | Cloud DEV | Fluxos transacionais e testes de regressão; **não confundir com Pix online** |
| **PDV, comandas e KDS (MVP-06)** | Integrado | Cloud DEV | Fluxos de operação testados; homologação de periféricos é separada |
| **Estoque, fichas técnicas, receitas, CMV e fornecedores (MVP-07)** | Integrado | Cloud DEV | Funcionalidades construídas; acompanhar acurácia de inventário em campo |
| **Financeiro da loja, fluxo de caixa, contas e DRE (MVP-08)** | Integrado | Cloud DEV | Gestão interna implementada; conciliação bancária externa não deve ser presumida |
| **Marketing, cupons, cashback, fidelidade e CRM (MVP-09)** | Integrado | Cloud DEV | Fluxos internos testados; validar campanhas em piloto |
| **Horários/status operacional da loja (MVP-12/12.1)** | Integrado | Cloud DEV | Testes integrados; horários overnight e storefront tratados |

## 2. Marketplaces, impressão e pagamentos online

| Entrega | Implementação / banco | Situação atual e gate restante |
| --- | --- | --- |
| **MVP-10–10.4 — Hub 99Food, pedidos e conciliação oficial de extratos** | Integrado; migrations do módulo no Cloud DEV | Webhooks/polling e reconciliação implementados; homologação da API oficial e testes comerciais em campo permanecem separados. Não inferir que workers estejam ativos pela existência do código |
| **MVP-10.5 — 99Food Financial API v3** | `#38` aplicada no DEV; endurecimento integral (`#43`, worker financeiro isolado, governança admin AAL2 com revogação imediata, confirmação bancária manual idempotente, revisões completas de 22 campos, agregação server-side e comparativo API × XLSX) implementado na branch `feat/mvp10-5-99food-financial-complete` | **Código e homologação local completos; NÃO homologada com API financeira externa nem promovida no DEV (`#43` pendente).** Contrato conferido contra o repositório legado (`minor units` em centavos inteiros, `signIn`, `getShopBillDetail`, `getShopBillWeek`, `acceptor_code`). No DEV: 2 conexões operacionais `connected`, com `financial_api_enabled=false` e `financial_api_authorized=false`. Próximo gate: Gate G0–G6 controlado em loja teste |
| **MVP-11 — iFood (PR #20 Draft)** | Rascunho, **não integrado**; migration iFood #34 mantida fora da sequência principal | Requer certificação de escopo, vínculo merchant↔tenant/store, revisão de segurança e merge/deploy separados |
| **MVP-14 — Impressão ESC/POS 58/80mm + agente Windows** | PR #31 integrada; migration **#37 aplicada** Cloud DEV; simulador, spooler, TCP e API implementados | Homologação com **impressora física real** (USB/LAN), confiabilidade de spooler, cut/beep e piloto por loja pendentes; não declarar implantado em máquinas de clientes |
| **MVP-13A — Estratégia de Pix, split e cobrança SaaS** | Integrado; contratos/ADRs, política versionada de comissão | Contratos não autorizam cobrança nem transferências reais |
| **MVP-13B — Pix online Mercado Pago, OAuth, webhooks, charge/refund** | PR #26 integrada; migration **#35 aplicada**; adapter/backend transacional implementado | **Não habilitado nem homologado com provedor real.** Backend atual exige conta `sandbox` verificada e flags por conta/tenant/Pix; `nativeSplit` segue `unknown` até prova externa |
| **MVP-13C — Conciliação financeira Pix** | PR #27 integrada; migration **#36 aplicada**; painel Vercel Production habilitado somente visualmente por `NEXT_PUBLIC_PIX_RECONCILIATION_PANEL_ENABLED=true` | UI tecnicamente homologada; eventos, Release Report/settlement externo, Pix online, split e estorno real **não** homologados/ativados; uploads manuais ficam em quarentena |
| **Gate H0–H6 Mercado Pago** | Plano [MVP13C_GATE_HOMOLOGACAO_MERCADO_PAGO.md](MVP13C_GATE_HOMOLOGACAO_MERCADO_PAGO.md) | Homologar sandbox OAuth, Pix, webhook, reembolso, split Pix `application_fee` e liquidação; contrato/capacidade comprovada antes de qualquer `verified` |
| **MVP-13D — Automação de cobrança SaaS/recebíveis** | Planejamento, não confundir com o faturamento interno do MVP-15 | Integração externa de cobrança, inadimplência, repasse de comissão, fiscal e operação financeira ainda pendentes |

## 3. Administração SaaS e assistência

| Entrega | Estado | Escopo e próximos requisitos |
| --- | --- | --- |
| **MVP-15 — Super Admin / Control Plane** | **Integrado**, migration **#39 aplicada** Cloud DEV; app Super Admin publicado | Planos e versões, assinaturas, billing interno e memória de cálculo, papéis da equipe, MFA AAL2, suporte/tickets, acesso temporário auditado, auditoria e regras Pix. **Cobrança externa automática e split operacional não ativados** |
| **MVP-15B.1 — Workspace de inspeção aprofundada** | Integrado; diagnóstico somente leitura | Produtos, categorias, complementos, cupons e pedidos com dados pessoais protegidos; não equivale à edição do lojista |
| **MVP-15B.2 — Sessão assistida no merchant-web REAL** | **Integrado, publicado e homologado em HTTPS**; PR #42; migration **#40 aplicada** Cloud DEV | Botão antigo reutilizado; handoff POST único, cookie HttpOnly/Secure, banner e sair/revogar; leitura real de dashboard, catálogo e pedidos; MFA AAL2, isolamento, sem membership e sem escrita |
| **MVP-15B.3 — Edição assistida COM consentimento do lojista** | **Integrado na `main`, Banco DEV 42/42 (#41/#42), publicado e funcionalmente homologado em HTTPS (piloto Xeque Mate)** | PR #46 integrada (`main@b54ac246`, CI `45424941656` verde); migrations #41 (`CEB9B355...`) e #42 (`3DF5BE84...`) aplicadas no DEV (`42/42`). **Publicação e homologação real em HTTPS confirmadas pelo proprietário do projeto no tenant `82880433-f54c-4133-b089-cd356d275088` (Xeque Mate).** A aprovação funcional do piloto **não** equivale à liberação comercial geral para todos os tenants (mantida sob governança restrita de flags) |
| **MVP-15B.4 — Expansão read-only de módulos** | Planejado / dependerá de 15B.3 | Estoque, marketing, financeiro etc. **Não** herdam automaticamente acesso: modelos de leitura, LGPD, retenção e permissões específicos |
| **MVP-16 (A / B / C) — Infraestrutura, PWA/Push e Piloto** | Planejado | Detalhado na seção 5 abaixo (infraestrutura/segurança, PWA progressiva/Web Push e piloto comercial) |

## 4. Backlog de liberação imediata — prioridades operacionais

| Prioridade | Próxima ação / gate | Requisitos para aprovar |
| --- | --- | --- |
| **P0** | **Redeploy manual da API no Dokploy + Homologação controlada em HTTPS do MVP-15B.3** | Publicar `apps/api` (`main@b54ac246`) no Dokploy, validar `GET /api/platform/assistance/catalog-consent/requests` (`401`/`403` em vez de `404`), habilitar temporariamente `ASSISTED_CATALOG_EDIT_ENABLED=true` + `ASSISTED_CATALOG_EDIT_ALLOWED_TENANT_IDS=<TENANT_TESTE_UUID>` e concluir o roteiro de homologação real em HTTPS |
| **P1** | **Homologação da 99Food Financial API (Gate G0–G6)** | Evidência de permissão financeira real pelo provedor, fluxo privilegiado/auditado de `financial_api_authorized`, flags desligadas até teste real e primeiro sync manual em loja teste |
| **P1** | **Homologação Pix e split Mercado Pago (Gate H0–H6)** | Conta vendedor OAuth sandbox, capacidade de split Pix `application_fee` comprovada, webhook/refund/settlement e ledger auditado, sem dinheiro real por padrão |
| **P2** | **Impressão térmica real (MVP-14)** | Homologação em campo com impressora física USB/LAN, confiabilidade de spooler, cut/beep, reconexão e piloto por loja |
| **P2** | **Cobrança automática de assinaturas SaaS (MVP-13D)** | Integração externa de cobrança recorrente, inadimplência, repasse de comissão, emissão fiscal e política de retry/rollback |
| **P2** | **Retomada do MVP-11 iFood (PR #20 Draft)** | Conforme aprovação externa do provedor, certificação de escopo, vínculo merchant↔tenant/store, revisão de segurança e migration #34 isolada |

## 5. Roadmap Master — Expansão Proposta de Produto e Plataformas

> **Nota de planejamento:** as numerações abaixo (`MVP-16A` a `MVP-26`) são uma **proposta de roadmap** sujeita à revisão das dependências operacionais e comerciais acima. Nenhuma destas etapas foi iniciada em código. Referências: [MATRIZ_FUNCIONALIDADES.md](MATRIZ_FUNCIONALIDADES.md), [ARQUITETURA_MOBILE_PWA.md](ARQUITETURA_MOBILE_PWA.md) e [AGENTS.md](../AGENTS.md).

| Fase / MVP (proposta) | Escopo principal | Dependências e observações |
| --- | --- | --- |
| **MVP-16A — Infraestrutura, Segurança e Confiabilidade** | Hardening de produção, observabilidade (logs/métricas/alertas), SLOs, backups automatizados/restore drill, LGPD e testes de carga | Pré-requisito para escala comercial |
| **MVP-16B — PWA e Web Push** | Manifest, Service Worker com cache estrito (sem cache de `/api/*`, tokens ou PII) para `merchant-web` e `storefront`, e Web Push consentido | Formalizado em [ARQUITETURA_MOBILE_PWA.md](ARQUITETURA_MOBILE_PWA.md) |
| **MVP-16D — Redesign Profissional do Storefront** | Executar **antes do piloto comercial definitivo**: identidade visual configurável, cabeçalho, categorias, busca, cards, promoções, modal de produto, carrinho e checkout; corrigir imagens cortadas no modal (`.detail-image` com `object-fit: cover` em `apps/storefront/src/app/style.css`) preservando o produto inteiro sem distorção; compatível com PWA e testado em `390px`, `768px` e `1280px` | Preservar regras de negócio, contratos, precificação e checkout existentes |
| **MVP-16C — Piloto Comercial** | Operação assistida com lojas piloto reais, validação de ponta a ponta em campo (pedidos, impressão, financeiro, suporte) | Depende de MVP-16A, MVP-16D e gates financeiros/impressão aplicáveis |
| **Hub de Integrações (consolidação transversal)** | Corrigir estados estáticos `"Planejado"` e botões desabilitados em `apps/merchant-web/src/app/integrations/page.tsx` durante a consolidação de cada módulo: **Pix** (gerenciamento Mercado Pago, OAuth, capacidades e estados reais), **Impressoras** (reutilizar `/settings/printing`, sem módulo duplicado), estados dinâmicos por tenant/loja, RBAC e entitlements | Preservar a integração operacional da 99Food; não declarar conectado sem evidência real |
| **MVP-17 — Catálogo e Conversão Avançada** | Melhorias de vitrine, combos/sugestões, upsell/cross-sell, destaques e otimização de funil de conversão no `storefront` | Sobre a fundação atual de `CatalogModule` e `storefront` |
| **MVP-18 — Receitas e Precificação Inteligente por Canal** | Evolução de fichas técnicas/CMV para margem e precificação diferenciada por canal (vitrine, balcão, 99Food, iFood) | Depende de `InventoryModule` (MVP-07) e integrações |
| **MVP-19 — Mesas, Comandas e Garçom** | Gestão completa de salão, mesas, abertura/transferência de comandas e fluxo operacional de garçom | Extensão do `PosModule` / `OrdersModule` (MVP-06) |
| **MVP-20 — Logística Avançada** | Roteirização inteligente, despacho multi-entregador, ETA dinâmico e telemetria operacional | Evolução de `DeliveriesModule` (P3B/P3C) e `DeliveryAreasModule` |
| **MVP-21 — Aplicativo Gestor (`merchant-mobile`)** | App Android/iOS em React + Vite + Capacitor compartilhando `@saas/contracts`/`@saas/permissions`, alertas de pedidos, status da loja e notificações nativas (FCM/APNs) | Conforme [ARQUITETURA_MOBILE_PWA.md](ARQUITETURA_MOBILE_PWA.md) |
| **MVP-22 — Aplicativo Entregador (`driver-mobile`)** | App Android/iOS em React + Vite + Capacitor para aceite/entrega de corridas, notificações nativas e rastreamento GPS em segundo plano somente com solução especializada e consentimento explícito | Conforme [ARQUITETURA_MOBILE_PWA.md](ARQUITETURA_MOBILE_PWA.md) e LGPD |
| **MVP-23 — CRM e Automações** | Segmentação avançada, réguas automáticas de recompra/aniversário e campanhas orientadas a eventos | Evolução de `MarketingModule` (MVP-09) |
| **MVP-24 — WhatsApp e Inteligência Artificial** | Atendimento automatizado, tomada de pedidos, retomada de carrinho e notificações via WhatsApp com consentimento e limites de custo/privacidade | Exige arquitetura dedicada de IA, provedor oficial e compliance |
| **MVP-25 — Fiscal** | Emissão de NF-e/NFC-e e conformidade tributária por UF/município (não confundir com recibos ESC/POS não fiscais do MVP-14) | Exige integração fiscal credenciada e certificado A1/A3 |
| **MVP-26 — Franquias e Inteligência de Negócios** | Painel consolidado de redes/franquias, royalties, benchmarks multiunidade e BI executivo | Sobre a fundação multi-tenant/multiloja |

## 6. Política de segurança operacional

- **Supabase Cloud DEV `zuysaglsyixtxszmrlex`** é o único banco cuja sequência de **40 migrations** foi verificada nesta consolidação; aplicação em self-hosted/produção requer inventário próprio.
- **Mercado Pago:** zero contas `payment_provider_accounts` e zero cobranças `payment_charges` no Cloud DEV consultado em 24/11; `application_fee` é gated e o código Pix atual ainda é **sandbox-only**. Não habilitar Pix/split em produção por alteração manual de flags.
- **99Food Financial:** preferências `financial_api_enabled` e autorização `financial_api_authorized` são controles distintos; botão da loja **não** concede escopo financeiro externo. Nunca marcar repasse bancário como confirmado com base apenas na API.
- **Worker 99Food:** `INTEGRATIONS_WORKER_ENABLED` deve estar **explicitamente** `false` no ambiente de homologação passiva; o código atual inicia o worker se essa variável estiver ausente. Quando manual sync autorizado, delimitar processo/lojas/credenciais e depois executar testes de auto-sync.
- Gates obrigatórios distintos para merge, migration DEV, alteração de segredos/flags, deploy, external API e liberação comercial. Não publicar valores de segredo nem contas de cliente.

**Leitura complementar:** [Gate financeiro de 24/11](FINANCIAL_ENABLEMENT_GATE_20261124.md).
