# ROADMAP DE DESENVOLVIMENTO DO PRODUTO

## Sequência comercial oficial — 17/11/2026

| MVP | Objetivo | Estado/gate |
| --- | --- | --- |
| **MVP-12** | Estabilização da loja: mapa, horários, status operacional e checkout comercial | Reconciliado localmente com `origin/main@8ee17b68` (PR #19 integrado), gate fail-closed `REPEATABLE READ` e suíte `MAIN_33` + E2Es aprovados (18/11/2026); sem commit/push, migration não aplicada no DEV e sem promoção Production. |
| **MVP-13** | Pix dinâmico e gateway de pagamentos | Planejado; depende de provedor, contrato, webhooks assinados, idempotência, reembolso e homologação. |
| **MVP-14** | Impressão térmica ESC/POS | Planejado; depende de arquitetura de spooler/agente, hardware alvo, filas/retry e testes reais. |
| **MVP-15** | Super Admin SaaS e cobrança de assinaturas | Planejado; depende de administração global, planos, recorrência, inadimplência, auditoria e suporte seguro. |
| **MVP-16** | Homologação comercial e preparação de lançamento | Planejado; depende de QA ponta a ponta, piloto, observabilidade, segurança/LGPD e restore testado. |

Trilhas preservadas e pausadas:

- **99Food (MVP-10 a 10.4):** aceite funcional registrado, mas PR #19 ainda Draft. Retomar merge somente após comprovar webhook oficial/legado, worker multi-instância, documentação, CI e impacto de publicação. Evolução Financial API depende de contratos e credenciais oficiais.
- **iFood (MVP-11.0/11.1):** PR #20 Draft e dependente do #19; migration #34 segue fora do DEV. Retomar quando houver comprovação oficial e auditável da associação tenant/store → merchant, credenciais de teste e contratos Events/Order confirmados.
- Nenhuma funcionalidade adiada foi removida: pagamentos online, impressão, administração SaaS, branding, integrações, aplicativo de entregador e IA permanecem no planejamento histórico abaixo.

## Estado Atual Consolidado (17/11/2026)

| Estado | Entrega |
| --- | --- |
| Concluída e integrada na `main` | Fundação multi-tenant/Auth/SSR/PKCE/onboarding, catálogo (03C.2), configurações de empresa/loja/pedidos (03C.3), vitrine/carrinho, checkout/pedidos, Central Kanban e alertas, P0/P1/P2, áreas geográficas (03C.4), gestão de equipe/convites (P3A), entregadores/atribuição (P3B), acompanhamento público do cliente (P3C), Dashboard Comercial (03C.6), fundação do checkout geográfico (03C.5A), provedor Geoapify (03C.5B), Gestão de Clientes + Gate Permanente de Migrations (MVP-04), Gestão de Pagamentos, Fechamento de Caixa e Idempotência (MVP-05, PR #12), Operações de Loja: PDV e KDS (MVP-06, PR #13), Controle de Estoque e Ficha Técnica (MVP-07, PR #14), Gestão Financeira Avançada e DRE Operacional (MVP-08, PR #15) e **Marketing, CRM e Fidelidade (MVP-09, PR #17)**. |
| Banco Supabase DEV (`zuysaglsyixtxszmrlex`) | **32 migrations aplicadas**, incluindo `20261116075914_mvp10_4_distributed_statement_sessions_and_incremental_dedup.sql`; gate somente-leitura em 17/11/2026: 33 migrations locais / 32 aplicadas, somente a nova #33 pendente, zero não rastreadas. A #32 permanece aplicada. A Fase 2C.4 foi implementada localmente; publicação depende da #33 e de autorização. |
| Em andamento na branch (PR #19) | **MVP-10 / MVP-10.1 / MVP-10.2 / MVP-10.2B / MVP-10.3 / MVP-10.4 — Integração 99Food, Motor de Alertas Operacionais e Conciliação Financeira Oficial com Sessões Distribuídas**: além de todo o fluxo operacional e alertas do MVP-10.3 (30ª migration promovida ao DEV), a branch entrega o **MVP-10.4** (Fases 2A–2C.3.3): extração financeira oficial na API de pedidos (31ª migration promovida ao DEV), parser XLSX oficial da 99Food (45 colunas, 3 abas, matemática inteira em centavos, proteção anti-ZIP bomb/activeX/formula injection), interface de pedidos em 3 blocos financeiros, e **runtime integrado às sessões distribuídas e deduplicação incremental da 32ª migration** (fencing token por tentativa, recuperação de lease expirado, revisões `A -> B -> A`, precedência por `trust_level` e bloqueio de `confirmed_payout` sem comprovante bancário). O parser `99food_csv` permanece bloqueado (`422 OFFICIAL_99FOOD_STATEMENT_SAMPLE_REQUIRED`) até amostra CSV oficial. |
| Próximo Incremento Planejado | **Revisão e autorização da migration #33 + publicação controlada da Fase 2C.4**: leitura canônica, recuperação financeira durável e detalhe paginado implementados localmente. Não reaplicar a #32. Sincronização via Financial API permanece bloqueada por contrato/autorização oficial; apenas arquitetura e planejador desativado. Ver `docs/MVP10_4_2C4_REPORT.md`. |
| Futuro (pós-MVP) | Expansão do Hub de Integrações (`integrations`): conector completo iFood sobre o mesmo motor multi-marketplace, gateways Pix dinâmico, impressoras térmicas ESC/POS, e app mobile de entregador. |

---

## Roadmap histórico (07/11/2026)

Os títulos históricos abaixo não representam o estado de execução. Evidência detalhada permanece em `STATUS_DO_PROJETO.md`.

| Estado | Entrega |
| --- | --- |
| Concluída e validada em desenvolvimento | Fundação multi-tenant/Auth/onboarding (com callback PKCE específico pendente não bloqueante), catálogo, vitrine/carrinho, checkout/pedidos e Central Operacional 03B. |
| Implementada, evolução UX planejada | Dashboard, cadastro fragmentado de catálogo, configurações comerciais e zonas nominais de entrega. |
| Planejada — 03C | 03C.1 navegação/design system; 03C.2 editor de produto; 03C.3 configurações; 03C.4 áreas geográficas; 03C.5 endereçamento/checkout; 03C.6 dashboard/experiência pública. Ver `docs/03c/`. |
| Não iniciada | PDV/KDS, logística, financeiro/estoque, CRM, integrações, IA e administração SaaS avançada. |

Dependências principais: contratos tenant/store e permissões existentes; PostGIS e provedor de mapas/geocodificação somente após ADR, orçamento e autorização; sem alterações em migrations durante o planejamento 03C.0.

> Integração: a Fase 03B está validada em desenvolvimento na PR #1, mas ainda não está integrada a `main`. A PR #2 é apenas documental e não altera esse estado.

### Entregas verificáveis da 03C

| Entrega | Dependências/módulos previstos | Aceite e testes | Risco |
| --- | --- | --- | --- |
| 03C.1 | shell, `@saas/ui`, permissões | navegação/responsividade/a11y sem regressão | alteração de fluxo operacional |
| 03C.2 | catálogo, contratos Zod, Storage privado | rascunho→publicação atômica, RBAC e E2E | persistência parcial |
| 03C.3 | tenants/stores/settings | escopo explícito e isolamento por unidade | campos exigirem schema novo |
| 03C.4 | ADR de mapa, PostGIS futuro | zonas/exclusões/prioridade determinísticas | licença/custo/geometria |
| 03C.5A | PostGIS 03C.4, contratos/checkout, geocoder desacoplado | fundação do checkout geográfico validada localmente (cotação + revalidação transacional + SHADOW + LEGACY preservado); geocoder comercial e ativação `GEOGRAPHIC` permanecem em `03C.5B` | precisão/LGPD/quota |
| 03C.5B | `GeoapifyGeocodingProvider`, autocomplete + checkout | implementada e validada localmente com HTTP simulado (autocomplete, precisão de imóvel, timeout/429/5xx, cache e quota por loja); homologação externa com chave real `GEOAPIFY_API_KEY`, aplicação da migration `20261112120000` e ativação comercial `GEOGRAPHIC` permanecem como gates separados | quota/custo/latência |
| 03C.6 | pedidos/pagamentos agregados | métricas com semântica real e E2E | confundir criado/recebido |

> Atualização 02B: a vitrine pública e o carrinho foram validados em desenvolvimento; resultados e limites estão em `STATUS_DO_PROJETO.md`. Checkout, pedidos e pagamentos não foram iniciados.

> Estado atual (06/11/2026): o proprietário validou manualmente cadastro, confirmação, login e onboarding; a validação específica do callback PKCE permanece não bloqueante. As Fases 02A e 02B foram validadas em desenvolvimento; consultar `STATUS_DO_PROJETO.md`. Os rótulos de fase abaixo são históricos.

> Nota de execução (2026-11-04): a implementação de autenticação, SSR e onboarding multi-tenant foi iniciada como Fase 01 de infraestrutura. A validação conectada permanece bloqueada até a configuração de um projeto Supabase de desenvolvimento; os módulos comerciais abaixo não foram antecipados.

> Atualização (2026-11-05): banco e isolamento foram validados em desenvolvimento; o encerramento da Fase 01 aguarda confirmação do callback de e-mail na mesma sessão e o primeiro commit. A Fase 02 permanece somente planejada em `docs/PLANEJAMENTO_FASE_02.md`.

---

## FASE 00 — FUNDAÇÃO INICIAL (FASE ATUAL AUTORIZADA)
- [x] Diagnóstico do ambiente e definição da stack comercial.
- [x] Elaboração do conjunto completo de documentos arquiteturais e estratégicos.
- [ ] Estruturação do Monorepo com Turborepo + pnpm + TypeScript unificado.
- [ ] Pacote `@saas/database`: Migrations SQL da fundação, tabelas multi-tenant e RLS.
- [ ] Pacote `@saas/contracts`: DTOs, schemas Zod e tipagens compartilhadas.
- [ ] Pacote `@saas/permissions`: Matriz RBAC e regras de resolução de permissões.
- [ ] Pacote `@saas/tenant`: Contexto multi-tenant e resolução de Store.
- [ ] Pacote `@saas/ui`: Design System com Light/Dark Mode, tokens CSS e modais padronizados.
- [ ] Aplicação `apps/api`: Backend NestJS modular com guards de autenticação e tenant.
- [ ] Aplicação `apps/merchant-web`: Painel Next.js com fluxo de autenticação e onboarding ponta a ponta.
- [ ] Validação prática: compilação de build, testes de isolamento e documentação em `STATUS_DO_PROJETO.md`.

---

## FASE 01 — MVP COMERCIAL (VENDA DIRETA)
- Gestão de Cardápio: Categorias, Produtos, Variações (Tamanhos) e Grupos de Complementos/Opcionais.
- Vitrine Pública (`storefront`): Cardápio digital web responsivo e personalizável.
- Carrinho de Compras, Cálculo de Frete e Checkout (Delivery / Balcão).
- Painel de Pedidos em formato Kanban com notificações visuais e sonoras.
- Histórico de pedidos e clientes.
- Dashboard comercial básico (faturamento diário, pedidos, ticket médio).

---

## FASE 02 — OPERAÇÕES DE LOJA
- PDV (Ponto de Venda de Balcão) para lançamento rápido de pedidos presenciais.
- KDS (Kitchen Display System): tela da cozinha em tempo real com separação por ilhas de preparo.
- Gestão de Caixa: abertura, fechamento, suprimentos e sangrias com conferência cega.

---

## FASE 03 — ENTREGAS E LOGÍSTICA
- Cadastro e gestão de entregadores próprios e parceiros terceirizados.
- Painel de despacho e atribuição de pedidos para entregadores.
- Taxas por bairro e por raio de distância em quilômetros.
- Relatório de repasse e conferência de taxas de entrega.

---

## FASE 04 — ESTOQUE E GESTÃO FINANCEIRA
- Cadastro de insumos e matérias-primas.
- Ficha técnica de produtos para baixa automática de estoque na confirmação do pedido.
- Cálculo de CMV (Custo de Mercadoria Vendida).
- Fluxo de caixa, contas a pagar e a receber.

---

## FASE 05 — MARKETING, CRM & FIDELIDADE
- Cupons de desconto com regras de uso e limites.
- Programa de Fidelidade e Cashback configurável por loja.
- Segmentação de clientes e histórico de compras.

---

## FASE 06 — INTEGRAÇÕES EXTERNAS (ORDEM OFICIAL DE PRIORIDADE)
1. **99Food (Prioridade 1 — MVP-10 / 10.1 / 10.2 / 10.2B / 10.3 em andamento na branch `feat/mvp10-99food-selfservice-ux`):** Integração oficial via Hub Multi-Provider (`integrations` dependente de `orders`), autorização e vínculo de lojas, recepção por webhook/polling nativo com recuperação automática de token, reconciliação externa não sequencial de status (`reconcile_external_marketplace_order_status`), mapeamento de produtos/variações/complementos, distinção de entrega plataforma (`Logística 99Food`) vs entrega própria, fila de sincronização de saída e homologação financeira pendente com pedidos reais.
2. **Motor de Alertas Operacionais Multi-Marketplace (Implementado na branch — MVP-10.3):** Camada dedicada de notificações operacionais em tempo real para `orders` + `integrations` contemplando catálogo de eventos (`order.created`, `order.ready`, `order.canceled`, `courier.arrived_at_store`, `integration.degraded`, `integration.recovered`), disparo de `courier.arrived_at_store` a partir de `deliveryStatus === '130'` na 99Food em entregas da plataforma, preferências por `(user_id, tenant_id, store_id)`, deduplicação multi-aba, repetição limitada para pedidos `pending`, *snooze* (`15 min` / `1 h`), fila de voz `pt-BR` sem PII e arquitetura agnóstica pronta para iFood (30ª migration validada localmente no Docker, pendente de aplicação no DEV).
3. **iFood (Prioridade 2 — Futuro):** Conector adicional sobre a mesma arquitetura do Hub e do motor MVP-10.3 após homologação em campo da 99Food e promoção das migrations.
4. **Gateways de pagamento / Pix dinâmico (Prioridade 3 — Futuro):** Conciliação automática via webhook de pagamento.
5. **Impressoras térmicas ESC/POS (Prioridade 4 — Futuro):** Spooler e impressão automática de comandas e cupons fiscais/não fiscais.

---

## FASE 07 — INTELIGÊNCIA ARTIFICIAL
- Agente conversacional no WhatsApp para atendimento e anotação de pedidos.
- Assistente gerencial com insights de faturamento e produtos com margem reduzida.

---

## FASE 08 — SUPER ADMIN SAAS AVANÇADO
- Motor de faturamento e cobrança recorrente por faixa de faturamento ou planos fixos.
- Gestão de inadimplência e licenciamento dinâmico de módulos.

> Atualização 02A.2: navegação administrativa e catálogo separados por responsabilidade; os resultados estão em `STATUS_DO_PROJETO.md`.

> Fase 02B: vitrine e carrinho validados em desenvolvimento; consultar `STATUS_DO_PROJETO.md` para os resultados reais e limitações. Checkout e pedidos não foram iniciados.
# Atualização 03A

A Fase 03A foi concluída em desenvolvimento: checkout público, pedido transacional idempotente, rastreio por token e consulta administrativa com configurações de entrega. A próxima fase permanece fora desta entrega.
