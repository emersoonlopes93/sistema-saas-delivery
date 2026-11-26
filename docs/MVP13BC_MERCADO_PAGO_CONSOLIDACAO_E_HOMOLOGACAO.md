# PEDEHUB — MVP-13B/C — Consolidação Mercado Pago, Pix, Split e Conciliação Financeira

**Branch:** `feat/mvp13bc-mercadopago-financial-integration`  
**Base (`origin/main`):** `55895d861951d57f8884e83ec6423ab0be74a6bc` (PR #49)  
**Estado:** Consolidado localmente em worktree isolado (`C:\Projetos\PedeHub-MercadoPago`). Nenhum merge, migration remota, deploy ou chamada financeira real ao Mercado Pago foi executado.  
**Flags operacionais:** Todas **desligadas por padrão** (`FINANCE_LEDGER_POSTING_ENABLED=false`, `ONLINE_PIX_CHECKOUT_ENABLED=false`, `MERCADO_PAGO_RELEASE_REPORT_SYNC_ENABLED=false`, `nativeSplit='unknown'`, `allowLedgerReceivable=false`).

---

## 1. Inventário do Que Já Existia na `main`

- **Contratos (`packages/contracts/src/payment-provider.ts`, `pix-split.ts`):** `PixPaymentProvider`, `AsyncSettlementReportProvider`, `MERCADO_PAGO_DEFAULT_CAPABILITIES` (`nativeSplit: 'unknown'`), `INITIAL_GLOBAL_PIX_COMMISSION_RULE` (20 centavos fixos), `computePixSplit`, `resolveSplitStrategy`, `evaluateCommissionEligibility`.
- **Banco de Dados (Migrations #35 e #36 — imutáveis e preservadas):** `payment_provider_accounts`, `payment_charges`, `payment_provider_events`, `payment_refund_operations`, `payment_refund_receipts`, `platform_commission_rules`, `platform_commission_rule_versions`, `platform_commission_entries`, `payment_settlement_reconciliations`, `payment_settlement_reports`, `payment_settlement_report_lines` e suas respectivas RPCs atômicas com `pg_advisory_xact_lock` e RLS estrita.
- **Backend (`apps/api/src/modules/payments/`):** `MercadoPagoPixProvider`, `PixPaymentsService`, `PixReconciliationService`, `PaymentProviderRegistry`, `payment-secrets.crypto.ts`, `PixPaymentsController`, `PaymentWebhooksController`, `pix-webhook-recovery.runner.ts`.
- **Integração MVP-10.6 já presente:** `OrderProjectionAndProfitabilityService` e `FinanceService.getDre` já consumiam `payment_charges.gateway_fee_cents` sem dupla dedução.
- **Frontend:** `/finance/reconciliation/gateways/mercadopago` (`PixReconciliationPanel` básico) e `apps/platform-admin/src/app/finance/page.tsx` (regras de comissão).

---

## 2. Consolidações e Correções Implementadas

1. **Conexão Self-Service Mercado Pago (`/integrations` + `/integrations/mercadopago/callback`):**
   - Substituído o card placeholder "Planejado" no Hub de Integrações pelo card ativo **Mercado Pago · Pix Online** com modal de gestão (`MercadoPagoConnectModal`) e página de retorno OAuth (`/integrations/mercadopago/callback`).
   - Lojista (`INTEGRATIONS_VIEW`/`INTEGRATIONS_MANAGE`) conecta via OAuth oficial (PKCE + `state` single-use), visualiza status e capacidades (`pixCharge`, `nativeSplit`, `partialRefund`, `webhookSignature`, `reportsGatewayFee`, `settlementReport`), reautoriza, desconecta (`revoke`), ativa/pausa Pix online quando elegível (`POST /payments/online/providers/:providerCode/configure`) e abre diretamente a conciliação financeira.
   - Suporte a `sandbox` e `production` em `MercadoPagoPixProvider` (`test_token=true` restrito a `sandbox`; verificação `/users/me` em ambos os ambientes).
2. **Governança Super Admin (`apps/platform-admin` + Migration aditiva):**
   - Adicionados `GET /platform/finance/mercadopago/accounts` e `POST /platform/finance/mercadopago/accounts/:accountId/emergency-block` (RPC `admin_set_payment_provider_emergency_block`), permitindo ao Super Admin monitorar conexões e aplicar bloqueios emergenciais auditados sem aprovação manual de cada lojista.
3. **Pix Online no Storefront (`apps/storefront` + `OrdersController`):**
   - `GET /api/public/menu/:tenantSlug/:storeSlug/checkout` expõe `onlinePixEnabled` somente quando `ONLINE_PIX_CHECKOUT_ENABLED=true` e a loja possui conta Mercado Pago autorizada, habilitada e não bloqueada.
   - Adicionados `GET /api/public/orders/:token/pix-charge` e `POST /api/public/orders/:token/pix-charge` para criação idempotente e recuperação do QR Code / Pix Copia e Cola após atualização/fechamento da página (em `checkout-panel.tsx` e `/order/[token]`).
4. **Split e Comissão Configurável (`packages/contracts/src/pix-split.ts`):**
   - Estendido para suportar regras `'fixed'`, `'percentage'` (`feeBps > 0`) e `'hybrid'`, preservando a regra inicial de R$ 0,20 (`pix_default_fixed`) e `nativeSplit='unknown'`.
5. **Integração Canônica com MVP-10.6 (`MercadoPagoFinanceBridgeService`):**
   - Integração via `finance_ledger_outbox` e `FinanceRoutingService` respeitando `FINANCE_LEDGER_POSTING_ENABLED=false` e `finance_ledger_rollout_policies`.
   - Pagamento Pix confirmado reconhece recebível em `gateway_receivable` (`projected`); liberação no Mercado Pago movimenta de `gateway_receivable` (`projected`) para `digital_wallet` (`available`) com `isRevenueImpact=false`.
6. **Conciliação Mercado Pago Evoluída (`/finance/reconciliation/gateways/mercadopago`):**
   - Organizada em 8 abas (`Visão geral`, `Cobranças`, `Recebíveis e liberações`, `Taxas e comissões`, `Reembolsos`, `Demonstrativos`, `Divergências`, `Histórico de sincronizações`), com paginação server-side, filtros por status/busca/período, Drawer de detalhes (`GET /payments/online/pix/charges/:chargeId/reconciliation`), consulta ao provedor (`POST .../sync`) e Modal de estorno (`POST .../refund`).
   - Implementados métodos `AsyncSettlementReportProvider` (`POST /v1/account/release_report`, `/task/{task_id}`, download CSV) no adapter, desabilitados por padrão (`MERCADO_PAGO_RELEASE_REPORT_SYNC_ENABLED=false`).

---

## 3. Migration Aditiva

- **Arquivo:** `supabase/migrations/20261126120000_mvp13bc_mercadopago_integration.sql` (não aplicada em ambiente remoto; será a **#47** após integração da PR #50; nenhuma migration histórica #35, #36, #45 ou PR #50 foi alterada).
- **SHA-256:** `153AED6A5EB98CD61061D4CAF0BAE429BBA6E7CFC5765A24AB811FC0B299D1E0`.
- **Conteúdo:** colunas `emergency_blocked*` em `payment_provider_accounts`, colunas `receivable_account_id`, `wallet_account_id` e `financial_sync_status` em `payment_charges`, tabela durável `payment_financial_sync_tasks`, RPCs atômicas `apply_online_pix_event_with_outbox`, `reconcile_online_pix_settlement_with_outbox`, `complete_online_pix_refund_with_outbox`, `admin_set_payment_provider_emergency_block` e `get_store_pix_reconciliation_summary_filtered`.

---

## 4. Pré-requisitos Oficiais do Mercado Pago (Portal Developers)

Para executar a homologação externa **H1–H6**, o proprietário deverá configurar no **Mercado Pago Developers**:
1. Criar/selecionar a aplicação Marketplace (Split 1:1) e habilitar o fluxo **OAuth 2.0** com **Redirect URI** exata apontando para `https://<painel-merchant>/integrations/mercadopago/callback` (e `http://localhost:3000/integrations/mercadopago/callback` em ambiente isolado de homologação).
2. Configurar a **URL de Webhooks** para `https://<api-pedehub>/api/public/payments/webhooks/mercado-pago`, assinando os tópicos de `payment` e copiando a **Chave Secreta (Webhook Secret)** para `MERCADO_PAGO_WEBHOOK_SECRET` no cofre do backend.
3. Criar **Contas de Teste** distintas (**Seller/Vendedor** e **Payer/Comprador**) para o Gate H1–H6, sem reutilizar credenciais comerciais de produção.
4. Validar empiricamente no Gate H5 se a conta de teste suporta `application_fee` em pagamentos Pix (`POST /v1/payments`) antes de qualquer alteração de `nativeSplit` (que permanece `'unknown'`).

---

## 5. Variáveis de Ambiente Necessárias (sem segredos)

- Backend (`apps/api`): `PAYMENTS_ENCRYPTION_KEY`, `MERCADO_PAGO_CLIENT_ID`, `MERCADO_PAGO_CLIENT_SECRET`, `MERCADO_PAGO_REDIRECT_URI`, `MERCADO_PAGO_WEBHOOK_SECRET`, `MERCADO_PAGO_API_BASE_URL`, `MERCADO_PAGO_AUTH_BASE_URL`, `ONLINE_PIX_CHECKOUT_ENABLED=false`, `MERCADO_PAGO_RELEASE_REPORT_SYNC_ENABLED=false`, `FINANCE_LEDGER_POSTING_ENABLED=false`.
- Frontend (`apps/merchant-web`): `NEXT_PUBLIC_PIX_RECONCILIATION_PANEL_ENABLED`.

---

## 6. Riscos Residuais e Parecer

- **Riscos residuais:**
  1. `nativeSplit` permanece `'unknown'` até validação empírica com Seller/Payer de teste no Gate H5.
  2. Layout oficial do Release Report CSV (`/v1/account/release_report`) e comportamento de `fee_details` / `money_release_status` em Pix real dependem dos Gates H5/H6.
  3. Migrations #45 e #46 (MVP-10.6) já aplicadas no Supabase Cloud DEV (`46/46`); a migration aditiva **#47 (`20261126120000_mvp13bc_mercadopago_integration.sql`, SHA-256 `153AED6A5EB98CD61061D4CAF0BAE429BBA6E7CFC5765A24AB811FC0B299D1E0`)** aguarda gate de aplicação após merge da PR #51.
- **Parecer Gate H0 + Entrega Local:** **APTO** para revisão técnica na PR #51. **BLOQUEADO** para ativação comercial, merge na `main`, migration remota, deploy ou chamadas reais ao Mercado Pago até autorização explícita dos gates independentes.

---

## 7. Fechamento da Revisão Final — PR #51

1. **Partidas dobradas corrigidas (`MercadoPagoFinanceBridgeService`):**
   - Confirmação Pix reconhece recebível líquido em `gateway_receivable` (`projected`) com contrapartidas nominais canônicas (`REVENUE_SALES` ou `RECEIVABLE_RECOGNITION` quando já reconhecida pelo domínio de pedidos, mais `EXPENSE_OPERATIONAL` para comissão).
   - Tarifa do gateway (`expense_payment` em `EXPENSE_OPERATIONAL`) reduz `gateway_receivable` (`projected`).
   - Liberação transfere o líquido exato da conta histórica `receivable_account_id` (`projected`) para `digital_wallet` (`available`), zerando o recebível sem gerar receita duplicada.
2. **Persistência transacional e recuperação (`payment_financial_sync_tasks`):**
   - RPCs atômicas `apply_online_pix_event_with_outbox`, `reconcile_online_pix_settlement_with_outbox` e `complete_online_pix_refund_with_outbox` gravam a tarefa financeira na mesma transação SQL, preservando evidências inclusive em modo sombra (`FINANCE_LEDGER_POSTING_ENABLED=false`) e permitindo reprocessamento via `processPendingSyncTasks`.
3. **Destinos históricos, conciliação e 10.000+ cobranças:**
   - `receivable_account_id` e `wallet_account_id` persistidos em `payment_charges` preservam a origem histórica mesmo se regras de roteamento mudarem.
   - `get_store_pix_reconciliation_summary_filtered` aplica `p_search` sanitizado, separa receita confirmada de cobranças não pagas (`unpaidGrossCents`), reporta cobertura de tarifas (`gatewayFeeKnownCount`) e foi validado com **10.200 cobranças** no PostgreSQL 17.11.
4. **Evidências desta rodada:**
   - `pnpm.cmd test`: **exit 0** (`apps/api` **336/336**, `packages/utils` **5/5**, `migration-gate` **7/7**, `check-env-docs` **3/3**).
   - `node scripts/mvp13bc-consolidated-db-audit.cjs`: **exit 0** (`MVP13BC_DB_AUDIT_PASS_46`, validando saldos efetivos `5000 -> 50 -> 20 -> 4930 -> 0` e 10.200 cobranças).
   - `node scripts/mvp13bc-real-api-e2e.cjs`: **exit 0** (`MVP13BC_FULLSTACK_E2E_PASS`, API NestJS real + PG 17.11 + PostgREST + Simulador Mercado Pago + Playwright em 1280/768/390px).
