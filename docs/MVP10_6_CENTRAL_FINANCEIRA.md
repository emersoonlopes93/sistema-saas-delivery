# PEDEHUB — MVP-10.6: Central Financeira, Contas e Rentabilidade Multicanal

> **Estado:** Publicado em modo sombra na `main@55895d861951d57f8884e83ec6423ab0be74a6bc` (PR #49, CI `45732418928`, Migration **#45** aplicada no Cloud DEV `45/45`, Dokploy `c8Hr5s0r_3ASwou0l1uk4`, Vercel READY). Hardening aditivo (Migration **#46** `20261126013526_mvp10_6_shadow_rollout_hardening.sql`) preparado na branch `fix/mvp10-6-shadow-rollout-hardening`.
> **Gates independentes:** `FINANCE_LEDGER_POSTING_ENABLED=false` (modo sombra) e flags automáticas `NINE9FOOD_FINANCIAL_*=false` preservadas.

---

## 1. Arquitetura de Contas, Carteiras e Saldos Separados

A tabela `public.finance_bank_accounts` foi evoluída de forma aditiva preservando todas as referências existentes (incluindo `marketplace_financial_settlement_confirmations`), suportando 8 tipos canônicos:

- Disponibilidade imediata (`available`): `cash_register` (Caixa físico), `bank_account` (Conta bancária), `digital_wallet` (Carteira digital).
- Recebíveis futuros (`projected`): `marketplace_receivable`, `gateway_receivable`, `acquirer_receivable`.
- Valores em trânsito (`in_transit`): `in_transit`, `courier_cash`.
- Reservas/retidos (`blocked`).

**Princípio fundamental:** Contas são controles gerenciais internos e não carteiras de custódia real de moeda. Saldos nunca são armazenados em coluna mutável concorrente; são derivados deterministicamente de `opening_balance_cents` auditado + soma líquida em `finance_ledger_entries` via `compute_finance_account_balances(p_tenant_id, p_store_id)`. Recebíveis de marketplace nunca aparecem como saldo disponível em banco.

---

## 2. Ledger Financeiro Balanceado e Imutável

- Tabelas: `public.finance_ledger_transactions` e `public.finance_ledger_entries`.
- Valores monetários exclusivamente em centavos inteiros (`bigint`, BRL).
- **Partida dobrada garantida em PostgreSQL:** trigger `CONSTRAINT TRIGGER trg_finance_ledger_tx_balanced DEFERRABLE INITIALLY DEFERRED` garante que toda transação possua ao menos 2 pernas e soma líquida exata igual a zero (`SUM(signed_delta_cents) = 0`), com soma dos débitos igual a `amount_cents`.
- **Imutabilidade:** lançamentos confirmados em `finance_ledger_entries` bloqueiam `UPDATE`, `DELETE` e `TRUNCATE`. Correções ocorrem apenas por `reverse_finance_ledger_transaction`, que cria um contra-lançamento vinculado mantendo trilha auditável e bloqueando estorno duplicado.
- **Reconhecimento de Receita × Liquidação:**
  1. Venda apurada em canal/marketplace reconhece receita (`sale_revenue`/`receivable_recognition`) na conta de recebível (`projected`).
  2. Quando o repasse cai no banco (`settlement_liquidation`), liquida-se o recebível (`credit` no `projected`) e credita-se o banco (`debit` no `available`), com `is_revenue_impact = false` — **sem gerar segunda receita**.
  3. Transferências entre contas (`internal_transfer`) nunca afetam receita ou despesa no DRE.

---

## 3. Destinos Automáticos de Recebimentos e Entregas Próprias

- `finance_receipt_routing_rules` permite configurar destino por loja, canal (`storefront`, `pos`, `99food`, `ifood`, `manual`), método de pagamento, provedor/gateway, conexão, responsável pela cobrança (`store`, `courier`, `gateway`, `marketplace`) e modalidade (`immediate`, `deferred`, `advance`, `on_delivery`, `settlement`).
- `order_payment_allocations` suporta pagamentos divididos e pagamentos antecipados (`is_advance_payment`, `payment_timing = 'pay_in_advance'`), gravando snapshot imutável da regra vigente na transação (`routing_rule_snapshot`) para que mudanças futuras nunca reescrevam o passado.
- Quando nenhuma regra ativa se aplica, registra-se pendência explícita em `finance_routing_issues` sem inventar contas ou saldos.
- Entregas próprias com cobrança no destino registram saldo em `courier_cash_holdings`, liquidado via `settle_courier_cash_batch` (`prestação de contas`) em conta destino, além do registro de pagamentos aos entregadores (`driver_delivery_payouts`). Cancelamentos pós-preparo preservam `total_cost_cents` de `order_inventory_consumptions` (`status = 'consumed'`), evitando ocultar insumos perdidos.

---

## 4. Projeção Canônica por Pedido, CMV Histórico e Rentabilidade Multicanal

- `order_financial_projections` e `order_financial_projection_revisions` separam os 15 componentes econômicos e financeiros com estado explícito de conhecimento (`known`, `estimated`, `partial`, `unavailable`, `not_applicable` — **nunca convertendo valor desconhecido em `0`**):
  - Preço anunciado (`announcedPrice`), venda bruta efetiva (`effectiveGrossSale`), valor pago pelo consumidor (`customerPaid`), descontos da loja (`merchantDiscounts`), subsídios de marketplace (`marketplaceSubsidies`), comissão (`commission`), taxas de pagamento (`paymentFees`), custos logísticos (`logisticsCosts`), outros ajustes (`otherAdjustments`), recebível estimado (`estimatedReceivable`), recebível apurado (`calculatedReceivable`), repasse processado (`processedPayout`), recebimento bancário confirmado (`confirmedBankReceipt`), CMV histórico (`historicalCmv`) e margem de contribuição (`contributionMargin`).
- **Cenário de referência (Açaí 440 ml):** preço próprio `R$ 18,00`, preço anunciado em marketplace `R$ 42,00`, CMV histórico imutável `R$ 7,00` (`order_inventory_consumptions`):
  - Recebíveis líquidos de `R$ 14,00`, `R$ 15,00` e `R$ 17,00` resultam em margem pós-CMV de **`R$ 7,00`**, **`R$ 8,00`** e **`R$ 10,00`** respectivamente, nunca usando o preço anunciado (`R$ 42,00`) nem o preço atual de catálogo para pedidos históricos.
- **Alocação por produto/categoria:** pedidos com item único recebem atribuição direta (`direct_single_item`); pedidos com múltiplos itens utilizam rateio explícito (`proportional_net_sale`), sinalizado como estimativa na UI.
- **DRE Gerencial integrado (`FinanceService.getDre`):** incorpora taxas de marketplace, tarifas reais de gateway Pix (`payment_charges.gateway_fee_cents`), custos logísticos, subsídios e CMV irrecuperável de cancelamentos sem dupla dedução de taxas já descontadas nem dupla contagem de compras de estoque (`dre_group = 'inventory_purchase'`), distinguindo Lucro Bruto, Margem de Contribuição e Resultado Operacional com percentuais explícitos de cobertura de CMV e cobertura financeira.

---

## 5. Autorização Financeira Self-Service 99Food e Auto-Sync

- Lojas com conexão operacional ativa (`status = 'connected'`, `enabled = true`), `external_store_id` vinculado, RBAC (`FINANCE_MANAGE`) e entitlements (`finance` + `integrations`) podem habilitar a conciliação financeira diretamente via `POST /api/finance/marketplaces/99food/connections/:connectionId/self-authorize` (`self_authorize_99food_financial_connection`).
- Estados suportados em `integration_connections.financial_auth_state`: `not_enabled`, `verifying`, `authorized`, `rejected`, `revoked`, `blocked`.
- **Governança de Plataforma preservada:** Super Admin mantém homologação do aplicativo da plataforma, auditoria completa (`marketplace_financial_authorizations`) e bloqueio/desbloqueio imediato de emergência (`POST /api/platform/integrations/99food/financial/connections/:connectionId/emergency-block`, RPC `admin_set_99food_financial_block`).
- Auto-sync configurável por conexão (`financial_auto_sync_interval_minutes`, `financial_auto_sync_lookback_days`), preservando janelas máx. 31 dias / 3 meses e `withdraw_date` efetivo do provedor (sem assumir dia fixo da semana), mantido **desligado** via flags até liberação operacional.

---

## 6. Homologação Real Kigula Delivery (16/11/2026–22/11/2026) & Correções da Seção 12

Durante a homologação manual real do piloto **Kigula Delivery** (`16/11/2026` a `22/11/2026`), confirmaram-se:
- **82** lançamentos financeiros no Bill Data;
- **81** pedidos externos distintos;
- **77** lançamentos vinculados a pedidos internos;
- **1** repasse processado no valor de **R$ 1.843,88**, com correspondência comprovada entre API, planilha XLSX e composição do repasse;
- Segunda sincronização 100% idempotente (zero duplicidades);
- Crédito bancário de **R$ 1.843,88** confirmado manualmente pelo proprietário em **25/11/2026** (**não** registrado automaticamente como movimentação bancária no banco remoto).

### Diagnóstico e Correções Aplicadas às 5 Divergências da Homologação
1. **Coluna "Bruto" na interface exibindo líquido/orderAmount:** `food99-financial-panel.tsx` renderizava `b.orderAmountCents` sob o rótulo "Bruto". Corrigido para exibir **Bruto (GMV)** (`b.gmvCents ?? b.mealOriginalAmountCents ?? b.orderAmountCents`), separando explicitamente **Líquido Pedido (`orderAmountCents`)**, **Base Comissão (`commissionBaseAmountCents`)** e **Líquido API (`settlementAmountCents`)**.
2. **Base de comissão XLSX (R$ 2.696,88) × API (R$ 2.583,88 — diferença R$ 113,00):** Preservada a separação semântica sem ajustes fictícios; agora `commissionBaseAmountCents` é exposto na API (`BillEntryDto`), persistido a partir da coluna X (`Base da comissão`) nas importações XLSX (`metadata_sanitized.commissionBaseCents`) e comparado lado a lado em `get_99food_api_vs_xlsx_comparison`.
3. **5 lançamentos não vinculados (R$ 110,97):** Mantida a proibição estrita de auto-matching por valor/horário/display; adicionada coluna diagnóstica `linkDiagnosis` (`linked`, `non_order_type5` para eventos fora de pedido, `missing_internal_order` para pedidos ausentes da importação operacional) e exposição na central `/finance/reconciliation/issues`.
4. **Repasse oculto sob filtro do período (`2026-11-16..2026-11-22`):** A consulta filtrava apenas por `withdraw_date` (cujo pagamento ocorre após o fechamento, em `2026-11-25`). Tanto `getReconciliation` quanto a RPC `get_99food_financial_reconciliation_summary` passaram a suportar `settlementDateScope` com padrão `'either'` (casando janela `settle_start_date..settle_end_date` **ou** `withdraw_date`).
5. **Comparativo API × XLSX:** `MarketplaceStatementsService` passou a persistir `gross_sale`, `commission`, `merchant_item_discount` e `platform_item_discount` além de `demonstrated_payout`/`refund`, `payment_processing_fee` e `logistics_cost`, e `get_99food_api_vs_xlsx_comparison` compara `COALESCE(gmv_cents, meal_original_amount_cents, order_amount_cents)` com `xlsx_gross_cents`, evitando falsas divergências por componente omitido na ingestão XLSX.

---

## 7. Plano de Migração Segura, Modo Sombra, Ativação e Rollback

1. **Banco:** aplicar Migration #45 (`supabase/migrations/20261125120000_mvp10_6_financial_center.sql`, SHA-256 LF `49a236d66dda58626f01e63426b3474da8d85c8c6b63b2e93d69e993d80de57f`) somente após backup lógico testado e pré-check com `scripts/migration-gate.cjs --target=dev`.
2. **Modo Sombra (`FINANCE_LEDGER_POSTING_ENABLED=false`):** publicar backend e frontend redesenhado mantendo `FINANCE_LEDGER_POSTING_ENABLED=false` e `NINE9FOOD_FINANCIAL_AUTO_SYNC_ENABLED=false`. Com a flag desligada (ou sem política explícita por loja em `finance_ledger_rollout_policies`), **toda postagem** no ledger (inclusive transferências, movimentações manuais, ajustes de conciliação, alocações e repasses) é bloqueada. Executar `GET /api/finance/ledger/backfill-preview` e `POST /api/finance/ledger/shadow-reconcile` para comparar saldos e projeções antes de qualquer gravação automática.
3. **Ativação:** após validação dos saldos iniciais auditados por loja e autorização explícita do responsável, habilitar `FINANCE_LEDGER_POSTING_ENABLED=true` e configurar `POST /api/finance/ledger/rollout-policy` por loja.
4. **Rollback:** retornar `FINANCE_LEDGER_POSTING_ENABLED=false` imediatamente no ambiente da API (operação não destrutiva; todas as telas legadas e relatórios em competência continuam operando normalmente).

---

## 8. Endurecimento Final da Revisão PR #49

- **Idempotência semântica & RPCs atômicas:** `finance_ledger_transactions.semantic_key` com unicidade parcial, `locked_for_entries` bloqueando inserções pós-selo mesmo via `service_role`, `reconcile_finance_account_statement` atômica na data efetiva do extrato (com bloqueio de saldo negativo, imutabilidade de `opening_balance_cents` e bloqueio de reclassificação `receivable` -> `liquid`), `upsert_order_payment_allocations_atomic` exigindo confirmação/evidência em antecipados e confirmação do entregador antes de posse, e `create_driver_delivery_payout_atomic`.
- **Rentabilidade escalável (10.500+ pedidos) & DRE canônico:** paginação/lotes reais em `syncOrderProjectionsForRange` (`500`/`200`/`250`), agregações e paginação SQL em `get_profitability_analytics` e `get_dre_analytics` (sem `.limit(2000)` ou `.slice()`). Em `GET /finance/profitability`, a atualização síncrona de projeções é **limitada a 250 pedidos incrementais por consulta** (sinalizado explicitamente em `methodologyNote`), garantindo cobertura explícita (`cmvCoveragePercent`, `financialCoveragePercent`, `isPartial`) e proibindo tratar relatórios parciais como definitivos.
- **Auto-autorização 99Food & Outbox Atômica:** `NINE9FOOD_FINANCIAL_API_ENABLED=false` bloqueia também `selfAuthorizeConnection` antes de qualquer mutação ou chamada HTTP externa. A RPC `confirm_99food_settlement_bank_receipt` grava atomicamente na mesma transação a confirmação bancária e a entrada em `finance_ledger_outbox` quando a política da loja está habilitada, sem ignorar erros de persistência da outbox.

---

## 9. Auditoria em Modo Sombra (Kigula Delivery), Plano de Abertura Financeira e Rollout Piloto

### Diagnóstico Read-Only no DEV (Kigula Delivery — `0fb3ab67-2203-46b8-96d6-4b066506bfcc`)
- **Pedidos e Projeções:** `145` pedidos (`127` pagos não cancelados, `6` cancelados, `12` pendentes/parciais; `142` `99food`, `2` `storefront`, `1` `pos`) e `145` projeções (`88` `official_financial_api`, `31` `official_statement_import`, `26` `order_snapshot`). Todas com `cmv_state = 'unavailable'` (sem consumos de ficha técnica lançados no período).
- **Confronto 99Food (16/11–22/11):** `82` lançamentos, `81` pedidos distintos, `77` vinculados e `5` sem vínculo; `meal_original_amount_cents = 335303` (**R$ 3.353,03**), `order_amount_cents = 184388` (**R$ 1.843,88**), `settlement_amount_cents = 184388` (**R$ 1.843,88**), `commission_base_amount_cents = 258388` (**R$ 2.583,88**), `1` repasse (`2122532188326367882`) confirmado em **R$ 1.843,88**.
- **Divergência corrigida na Migration #46:** na API v3 real da 99Food, `gmv_cents` veio `0` enquanto `meal_original_amount_cents` trouxe `335303`; ajustado fallback `NULLIF(gmv_cents, 0)` em `order-projection-and-profitability.service.ts` e `get_99food_financial_reconciliation_summary`.
- **Bloqueios atuais na loja piloto para ativação do ledger:**
  1. As `3` contas cadastradas (`Mercado-Pago`, `Ifood Pago`, `Caixa`) foram criadas com `canonical_type = 'marketplace_receivable'` e `opening_balance_cents = 0`;
  2. `0` regras em `finance_receipt_routing_rules` e `0` políticas em `finance_ledger_rollout_policies`;
  3. Migration **#46** (`preview_finance_backfill` SQL sem truncamento + fallback `NULLIF(gmv_cents, 0)`) pendente de promoção no DEV.

### Plano de Abertura Financeira (Data de Corte por Loja)
1. **Definir data de corte (`D0`, ex.: `01/12/2026 00:00` no fuso da loja):** nenhuma movimentação histórica anterior a `D0` deve ser postada como saldo corrente após o saldo inicial auditado, evitando dupla contabilização.
2. **Separar e auditar os 6 blocos de abertura na data `D0`:**
   - **Saldo inicial bancário efetivamente disponível** (`bank_account` / `digital_wallet` -> `available`): extrato bancário real em `D0 - 1` 23:59;
   - **Dinheiro físico** (`cash_register` -> `available`): conferência física de gaveta/cofre em `D0`;
   - **Recebíveis de marketplace** (`marketplace_receivable` -> `projected`, ex.: 99Food): apenas ciclos fechados/em aberto ainda **não** creditados no banco até `D0`;
   - **Recebíveis de gateways/adquirentes** (`gateway_receivable` / `acquirer_receivable` -> `projected`): liquidações pendentes após `D0`;
   - **Valores em trânsito / entregadores** (`in_transit` / `courier_cash` -> `in_transit`): entregas em aberto aguardando prestação de contas em `D0`;
   - **Obrigações pendentes** (`finance_payables` e `driver_delivery_payouts` em aberto até `D0`): registradas apenas no contas a pagar, sem abater duas vezes do saldo inicial.
3. **Relatório de preview obrigatório para confirmação manual do proprietário:** executar `GET /api/finance/ledger/backfill-preview` (`preview_finance_backfill`) após aplicar #46 e confirmar: contas ativas com tipos canônicos corretos, regras de roteamento configuradas (`99food`, `storefront`, `pos`), e saldos iniciais auditados por conta.

### Ativação Piloto Restrita e Auto-Sync 99Food (Etapas Independentes)
1. **Ativação restrita do ledger (somente Kigula Delivery):** após promoção #46, correção das contas/regras e confirmação do proprietário, habilitar `FINANCE_LEDGER_POSTING_ENABLED=true` na API **mantendo todas as demais lojas sem linha habilitada** (fail-closed) e ativar apenas `0fb3ab67-2203-46b8-96d6-4b066506bfcc` via `POST /api/finance/ledger/rollout-policy`.
2. **Homologação separada da sincronização automática 99Food:** executar apenas após estabilização do modo ativo na Kigula, habilitando `NINE9FOOD_FINANCIAL_API_ENABLED`, `NINE9FOOD_FINANCIAL_WORKER_ENABLED` e `NINE9FOOD_FINANCIAL_AUTO_SYNC_ENABLED` mediante autorização explícita em gate separado.
- **Auto-autorização 99Food com verificação externa controlada:** fluxo em 3 etapas (`begin_99food_financial_self_verification` -> sonda controlada `fetchBillDetailPage(pageSize=1)` -> `complete_99food_financial_self_verification` revalidando identidade/bloqueio pós-HTTP).


---

## 10. Endurecimento Final do Modo Sombra (PR #50 / Migration #46)

- **Migration aditiva #46:** `supabase/migrations/20261126013526_mvp10_6_shadow_rollout_hardening.sql` (SHA-256 LF: `6aa068d6a15b89236bc3a3164294889e22891399da4450d4adb78b42b194e4b0`, pendente de promoção no Cloud DEV).
- **Data de corte efetiva (`D0`) e saldos iniciais auditáveis:**
  - `finance_ledger_rollout_policies` com `cutoff_at`, `cutoff_timezone`, `opening_confirmed_at`, `opening_confirmed_by_user_id`, `opening_evidence_ref` e `opening_notes`.
  - Tabela `finance_opening_balances` por `(tenant_id, store_id, account_id, balance_bucket)` com RLS e `REVOKE ALL` / `GRANT ALL TO service_role`.
  - RPC `confirm_finance_opening_and_rollout` exigindo contas líquidas, regras de roteamento, `0` pendências abertas, `opening_evidence_ref` na ativação e compatibilidade de bucket; trigger `enforce_finance_rollout_cutoff_immutability` bloqueando alteração de `cutoff_at` após lançamentos confirmados.
  - `post_finance_ledger_transaction` bloqueia fatos de origem anteriores a `D0` (`origin_before_cutoff_included_in_opening_balance`), mas permite `settlement_liquidation` e `refund_reversal` com `effective_date >= D0` sobre recebíveis/vendas pré-D0 (consumindo `finance_opening_balances` no bucket `projected`/`in_transit`).
- **Preview fiel de backfill (`preview_finance_backfill`):** verificação por parcela em `order_payment_allocations` (`partiallyPostedOrders`), estornos (`reversedOrders`), simulação por conta destino (`simulatedDeltaCents`, `projectedAfterBackfillCents`), diagnóstico de regras ambíguas/incompatíveis e separação explícita pré-D0 vs. pós-D0 e `known`/`estimated`/`unavailable`.
- **Semântica real 99Food & Cobertura de CMV:**
  - Em `get_99food_financial_reconciliation_summary`, separação entre `grossSalesCents` (`order_type = 1`, ex.: `342601`) e `grossItemsPostReversalsCents` (`order_type IN (1,2,3,4,8,9)`, ex.: `335303` = R$ 3.353,03), preservando `apiSettlementNetCents` (`184388` = R$ 1.843,88) e removendo fallback cego de `order_amount_cents` em `apiGmv`.
  - Para apuração automática de CMV histórico em pedidos de marketplace (como 99Food), os itens importados precisam de `order_items.product_id` vinculado a `catalog_products` + `product_recipes` (na auditoria da Kigula, `153/156` itens estão sem `product_id`, mantendo `cmv_state = 'unavailable'` sem inventar custo).
- **Fluxo de Abertura na UI:** `/finance/accounts` (aba *Migração Segura & Preview*) disponibiliza o registro da abertura `D0` e saldos iniciais por conta/bucket via `POST /api/finance/ledger/opening` (mantendo modo sombra por padrão) e tabela simulada por conta; `/finance/profitability` destaca explicitamente as contagens de pedidos sem CMV e sem cobertura financeira suficiente.
- **Validações locais concluídas:** build completo do monorepo, `pnpm test`, `financial-center.spec.js` (`11/11`), `check-env-docs.cjs`, `mvp10-5-financial-audit.cjs` e `mvp10-6-financial-audit.cjs` (`8/8 PASS` em PostgreSQL 17.11 descartável, incluindo 10.500+ pedidos e cenários D0).
