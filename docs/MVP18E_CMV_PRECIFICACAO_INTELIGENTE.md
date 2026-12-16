# PedeHub — MVP-18E: CMV e Precificação Inteligente por Canal

> **Status:** **CONCLUÍDO E HOMOLOGADO NO SELF-HOSTED DEV (15/15 · `70/70`).** Integrado na `main` (`e31e6fcda21ccd32ae1095e9cc1c9aca93d5d613`, árvore `8426751009ab9d7affdbb02f6a4c9d9ab61300f9`), migration `#70` aplicada no Self-Hosted DEV (`70/70`), Backend API Dokploy (`KhOIaZffj4ejFhas7G6Bb`) e Merchant Web Vercel (`dpl_2jUj2cP5DzkN15mHQbZAfPNWgy7C`, `https://pedehub.vercel.app`) publicados, homologação humana **15/15** aprovada em 16/12/2026 e Trello atualizado. Não constitui autorização comercial, financeira ou de publicação em PROD.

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

## 2. Banco de Dados — Migration `#70`

- **Arquivo:** `supabase/migrations/20261214100000_mvp18e_cmv_and_smart_pricing.sql`
- **SHA-256:** `e437d4849012708912f3affde864fff46f6f3146b4f8e61b26c675c2b222e74f`
- **Ajustes finais (PR #87):** completude dos 8 campos de perfil no motor (`calculateSmartPricing`), worker e UI (`otherVariableBps`, `merchantDiscountBps`, `merchantDeliverySubsidyCents`, `otherFixedPerOrderCents`), validação de atualidade de receitas, preparos e `pricing_product_settings` em `apply_catalog_price`, e fallback de linha completa em `evaluate_store_pricing_margin_alerts` alinhado a `pickProductSettings`.
- **Compatibilidade:** Aditiva em relação ao DEV `67/67` e à baseline `69/69` (após integração da PR `#75` / MVP-21B na `main`).
- **Segurança:** RLS fail-closed e `REVOKE ALL` para `PUBLIC`/`anon`/`authenticated` em todas as tabelas novas (`pricing_channel_profiles`, `pricing_product_settings`, `pricing_simulations`, `pricing_price_applications`) e RPC `sync_pricing_margin_alert`; funções de trigger sem `EXECUTE` para `service_role`.

---

## 3. Contratos, API e Interface

- **Contratos:** `packages/contracts/src/pricing.ts`, `packages/contracts/src/pricing.test.ts`, `packages/contracts/src/notifications.ts`, `packages/contracts/src/native-push.ts`, `packages/contracts/src/financial-center.ts`.
- **Backend:** `apps/api/src/modules/inventory/pricing-cost-engine.service.ts`, `pricing.service.ts`, `pricing.controller.ts`, `apps/api/src/modules/finance/order-projection-and-profitability.service.ts`, `apps/api/src/modules/notifications/notification-policy.ts`, `notifications.service.ts`, `web-push.service.ts`, `apps/api/src/pricing.service.test.ts`.
- **Frontend Merchant Web:** `apps/merchant-web/src/app/inventory/pricing/page.tsx`, `pricing-types.ts`, `pricing-profiles-tab.tsx`, `pricing-simulator-tab.tsx`, atalho em `inventory/page.tsx` e `merchant-admin-shell.tsx`, denominador coberto em `finance/profitability/page.tsx`, suporte ao módulo `pricing` e toggle opt-in em `notification-center.tsx` / `order-alerts.ts`.
- **Mobile compat:** `apps/merchant-mobile/src/alert-policy.ts` (`pricingSoundEnabled: false`).

---

## 4. Estratégia de Promoção Coordenada (Gates Independentes)

1. **Merge na `main`:** CONCLUÍDO — PR `#87` convertida e integrada por squash em `e31e6fcda21ccd32ae1095e9cc1c9aca93d5d613` (CI pós-merge `49716307484` SUCCESS).
2. **Migration `#70` no Self-Hosted DEV:** CONCLUÍDO — checkpoint `infra-dev01_20261216T043459Z.tar.gz.gpg` (`5.088.398` bytes, SHA-256 `14aee14d542e6661313539b1114d730859a9334f0bab73963a77a9877fd6da4e`) espelhado no R2 sem `prune()`, ensaio isolado `69→70` aprovado, migration `20261214100000_mvp18e_cmv_and_smart_pricing.sql` aplicada atomicamente (`70/70`, zero pendentes, zero não rastreadas).
3. **Deploy coordenado:** CONCLUÍDO — API Dokploy `KhOIaZffj4ejFhas7G6Bb` `DONE` (`AutoDeploy=false`, `https://api2.kigula.dpdns.org/api/health` 200) e Merchant Web Vercel `dpl_2jUj2cP5DzkN15mHQbZAfPNWgy7C` (`READY`, promovido pelo ChatGPT para `https://pedehub.vercel.app`, `autoAssignCustomDomains=false` reaplicado). Storefront (`dpl_9xXrE6GLCKsY1A9Mm3DYUsWKmob2`), Platform Admin (`dpl_CbMJbxRYT3an4cW1PLjDZ2HkjLur`) e APK MVP-21B (`D99A446762E0834C5884F31832ED34641737368D561522EBC23E28C7F16BFE65`) preservados. Smokes públicos HTTP `200` confirmados em Merchant Web, Login, `/inventory/pricing`, Kigula Delivery e Xeque Mate, sem erros nos logs.
4. **Ativação comercial/operacional e homologação:** alertas de margem permanecem desligados por padrão (`margin_alerts_enabled = false`); homologação funcional humana **15/15 aprovada em 16/12/2026** e Trello sincronizado (`https://trello.com/c/Kerp13bu` e `https://trello.com/c/QHqJGoG1`).

---

## 5. Checklist de Homologação Humana Aprovado (15/15 em 16/12/2026)

1. Acesso à Central de Precificação pelo menu lateral.
2. Perfil de taxas para venda direta.
3. Perfil de taxas para iFood.
4. Perfil de taxas para 99Food.
5. Simulação de produto com ficha técnica.
6. Custos de ingredientes e preparos.
7. Embalagem e perdas sem dupla contagem.
8. Preço de equilíbrio.
9. Preço sugerido.
10. Margem de contribuição e markup.
11. Arredondamento comercial.
12. Tratamento de custos e taxas desconhecidas.
13. Aplicação de preço em produto de teste.
14. CMV e relatório de rentabilidade.
15. Alertas de margem desativados por padrão.

---

## 6. Limitações Conhecidas e Pendências Preservadas

- O PedeHub não consulta nem altera automaticamente tarifas ou preços em portais externos (iFood/99Food); perfis de taxas são cadastrados manualmente por loja conforme contrato vigente.
- Para produtos altamente configuráveis (combos, pizzas fracionadas, grupos de adicionais opcionais), a rentabilidade do catálogo sinaliza variação de custo e oferece simulação pontual no Simulador sem expansão combinatória ilimitada.
- Snapshots históricos de pedidos anteriores não são recalculados retroativamente; a cobertura coerente separa explicitamente receita coberta vs descoberta.
- **Pendências preservadas:** contingência avançada dos webhooks pré-PROD, reconciliação dos provedores pré-PROD, distribuição Android correspondente aos ajustes posteriores (ajuste de notificação Mobile do MVP-18E validado em CI, ainda não distribuído fisicamente), homologação e encerramento próprios do MVP-21B, gates de ativação comercial/financeira e infraestrutura PROD independente. Próxima prioridade após encerramento do MVP-21B: **MVP-14B — Impressão Bluetooth ESC/POS**.

