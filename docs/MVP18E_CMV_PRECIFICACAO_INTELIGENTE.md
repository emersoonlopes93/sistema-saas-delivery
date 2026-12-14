# PedeHub — MVP-18E: CMV e Precificação Inteligente por Canal

> **Status:** Código implementado localmente em worktree exclusivo (`feat/mvp18e-cmv-and-smart-pricing`), validado em PostgreSQL 17.11 descartável e E2E Playwright. **Não integrado na `main`, não aplicado no Self-Hosted DEV (`67/67`), não publicado em Dokploy/Vercel.**

---

## 1. Objetivo e Escopo

O MVP-18E entrega a **Central de Precificação Inteligente & CMV por Canal** reutilizando `InventoryModule` (MVPs 07/18A/18B/18C/18D), `FinanceModule` (MVP-10.6), `CatalogModule` (MVP-17) e `NotificationsModule` (MVPs 10.3/18D), sem criar motores paralelos de estoque, pedidos ou financeiro:

- **Motor de custo atual por loja (`PricingCostEngineService`):** carrega em lote (sem N+1) insumos, saldos valorizados por loja, receitas expandidas (`inventory_expanded_recipe_items`) e últimas compras confirmadas (`inventory_purchase_items`), distinguindo explicitamente:
  - `store_average_cost`: custo médio atual do estoque da loja;
  - `latest_purchase_replacement`: custo de reposição pela última compra confirmada na loja (com fallback ao custo médio);
  - `manual_simulation`: custo manual para simulações hipotéticas (nunca altera estoque).
  - Custo desconhecido ou parcial **nunca** é convertido em zero; custo zero explicitamente conhecido (`known_cost_qty_milli >= current_qty_milli` e `known_value_cents = 0`) é preservado como completo.
  - Preparos físicos utilizam o custo médio do preparo (sem somar matérias-primas novamente); complementos gratuitos continuam somando seu custo real.
- **Perfis de taxas por canal (`pricing_channel_profiles`):** configuração por `tenant_id + store_id + channel + delivery_mode + payment_mode` (`storefront`, `pos`, `ifood`, `99food`, `local_other`), distinguindo `0` (isento conhecido) de `NULL` (não informado), bases de incidência distintas (`gross_price`, `net_after_merchant_discount`, `gross_plus_delivery`), custos fixos por pedido, margem de contribuição meta e controle de revisões automático via trigger.
- **Fórmulas exatas em inteiros (`@saas/contracts` — `calculateSmartPricing` e `allocateSharedOrderCosts`):** cálculo em `BigInt` (centavos inteiros e basis points) com distinção explícita entre **Margem de Contribuição (%)** e **Markup (%)**, preço de equilíbrio, preço sugerido com arredondamento comercial opcional (`none`, `ending_90`, `ending_99`) e recálculo exato da margem resultante, além de rateio determinístico para simulações de cesta/pedido.
- **Custos variáveis adicionais com proteção anti-dupla contagem (`pricing_product_settings`):** flags `packaging_already_in_recipe` e `loss_already_in_yield` impedem somar embalagem ou perda duas vezes.
- **Aplicação voluntária e segura de preços locais (`apply_catalog_price`):**
  - Execução em transação única no PostgreSQL (`apply_catalog_price`), bloqueando `catalog_variants`, `catalog_products` e `catalog_store_variants` (`FOR UPDATE`) e impedindo restauração obsoleta de disponibilidade (`available`);
  - Bloqueia canais de marketplace (`ifood`, `99food`) — nunca altera preços em portais externos;
  - Exige `expectedCurrentPriceCents` (e `expectedVariantUpdatedAt` quando aplicável) contra corrida (409 Conflict);
  - Valida `simulationId` no mesmo `tenant_id`, `store_id`, produto, variante e canal (inclusive por FK composta no banco);
  - Separa `store_override` (sobrescrita apenas da loja ativa) de `tenant_global` (exige `Permissions.CATALOG_COMMERCIAL_MANAGE` + `confirmTenantWideScope: true`);
  - Registra auditoria imutável em `pricing_price_applications` na mesma transação (falha de auditoria reverte a alteração comercial).
- **Evolução de CMV histórico (`get_profitability_analytics`):** adição não destrutiva de denominadores coerentes (`coveredEffectiveGrossSaleCents`, `uncoveredEffectiveGrossSaleCents`, `coveredNetReceivableTotalCents`, `partialCmvKnownSubtotalCents`, `grossMarginBeforeChannelFeesCents`) sem alterar snapshots históricos nem regravar pedidos antigos.
- **Alertas de margem opt-in na Central de Notificações (`sync_pricing_margin_alert`):**
  - Desligados por padrão (`margin_alerts_enabled = false`, `margin_alert_tolerance_bps = 200`);
  - Som silencioso por padrão (`pricingSoundEnabled = false`), push apenas opt-in;
  - Deduplicação por `(store, product, variant, channel)`, escalonamento `pricing.margin_below_target` → `pricing.negative_contribution` e auto-resolução quando a margem se recupera;
  - Visibilidade restrita a usuários com `Permissions.INVENTORY_VIEW` e módulo `inventory` ativo.

---

## 2. Banco de Dados — Migration `#68`

- **Arquivo:** `supabase/migrations/20261214100000_mvp18e_cmv_and_smart_pricing.sql`
- **SHA-256:** `764feba2e5f82c3aa0ea61ffef225b4c725043258920872cc1b9c356fe538ddc`
- **Ajustes residuais finais (PR #87):** fórmula unificada do worker (`evaluate_store_pricing_margin_alerts`) com cursor persistente (`pricing_margin_cursor_variant_id`), reutilização de `calculateCatalogPrice` para complementos (`A->B` = `B->A`), pós-condições monetárias estritas em `calculateSmartPricing`, predicado único de cobertura de contribuição em `get_profitability_analytics` (resumo, canal, modalidade e produto), revalidação de perfil/custo em `apply_catalog_price` e paginação determinística em `inventory_expanded_recipe_items`.
- **Compatibilidade:** Aditiva em relação ao DEV `67/67` e coexistente nas duas ordens com as migrations reservadas da PR `#75` (MVP-21B).
- **Segurança:** RLS fail-closed e `REVOKE ALL` para `PUBLIC`/`anon`/`authenticated` em todas as tabelas novas (`pricing_channel_profiles`, `pricing_product_settings`, `pricing_simulations`, `pricing_price_applications`) e RPC `sync_pricing_margin_alert`; funções de trigger sem `EXECUTE` para `service_role`.

---

## 3. Contratos, API e Interface

- **Contratos:** `packages/contracts/src/pricing.ts`, `packages/contracts/src/pricing.test.ts`, `packages/contracts/src/notifications.ts`, `packages/contracts/src/native-push.ts`, `packages/contracts/src/financial-center.ts`.
- **Backend:** `apps/api/src/modules/inventory/pricing-cost-engine.service.ts`, `pricing.service.ts`, `pricing.controller.ts`, `apps/api/src/modules/finance/order-projection-and-profitability.service.ts`, `apps/api/src/modules/notifications/notification-policy.ts`, `notifications.service.ts`, `web-push.service.ts`, `apps/api/src/pricing.service.test.ts`.
- **Frontend Merchant Web:** `apps/merchant-web/src/app/inventory/pricing/page.tsx`, `pricing-types.ts`, `pricing-profiles-tab.tsx`, `pricing-simulator-tab.tsx`, atalho em `inventory/page.tsx` e `merchant-admin-shell.tsx`, denominador coberto em `finance/profitability/page.tsx`, suporte ao módulo `pricing` e toggle opt-in em `notification-center.tsx` / `order-alerts.ts`.
- **Mobile compat:** `apps/merchant-mobile/src/alert-policy.ts` (`pricingSoundEnabled: false`).

---

## 4. Estratégia de Promoção Coordenada (Gates Independentes)

1. **Merge na `main`:** somente após revisão independente da Draft PR e CI verde.
2. **Migration `#68` no Self-Hosted DEV:** backup lógico testado por restauração + `scripts/migration-gate.cjs` + aplicação exclusiva da migration `20261214100000_mvp18e_cmv_and_smart_pricing.sql` (67 → 68) + reload PostgREST.
3. **Deploy coordenado:** Dokploy API + Vercel Merchant Web (`pedehub.vercel.app`) após confirmação do gate `68/68`.
4. **Ativação comercial/operacional:** alertas de margem permanecem desligados por loja (`margin_alerts_enabled = false`) até habilitação voluntária por cada lojista na Central de Notificações.

---

## 5. Limitações Conhecidas

- O PedeHub não consulta nem altera automaticamente tarifas ou preços em portais externos (iFood/99Food); perfis de taxas são cadastrados manualmente por loja conforme contrato vigente.
- Para produtos altamente configuráveis (combos, pizzas fracionadas, grupos de adicionais opcionais), a rentabilidade do catálogo sinaliza variação de custo e oferece simulação pontual no Simulador sem expansão combinatória ilimitada.
- Snapshots históricos de pedidos anteriores não são recalculados retroativamente; a cobertura coerente separa explicitamente receita coberta vs descoberta.

