# MVP-13C — Conciliação Financeira Pix (Incrementos 1 e 2 — Local)

**Branch:** `feat/mvp13c-pix-financial-reconciliation` (sincronizada com `main@5cd383a1d3c17da5cac512fca159ec5d664819dc` após PR #28)
**Estado:** Publicado no **Draft PR #27** (sem merge); **migration #36 aplicada exclusivamente no Supabase Cloud DEV (`zuysaglsyixtxszmrlex`, `36/36`)** após backup lógico recuperável; API do Dokploy ainda não atualizada.
**Ativação:** Todos os recursos Pix online, split, 99Food e workers remotos permanecem **desativados por padrão**; painel web protegido por `NEXT_PUBLIC_PIX_RECONCILIATION_PANEL_ENABLED=false` e homologação sandbox do Mercado Pago pendente.

---

## 1. Escopo Implementado (MVP-13C.1 + MVP-13C.2)

1. **Migration Local #36 (`supabase/migrations/20261120220000_mvp13c_pix_financial_reconciliation.sql`):**
   - Estende `payment_charges` com `settled_at`, `settled_platform_commission_cents`, `reconciliation_status` (`pending_settlement`, `reconciled`, `divergent`, `refunded`, `partially_refunded`), `reconciliation_divergence_cents` e `last_settlement_evidence_hash`.
   - Cria `payment_settlement_reconciliations`, `payment_settlement_reports` e `payment_settlement_report_lines` com RLS estrita (`REVOKE ALL` de `PUBLIC, anon, authenticated`), FKs compostas multi-loja e chaves de idempotência (`UNIQUE (tenant_id, provider_code, settlement_reference)` e `UNIQUE (tenant_id, store_id, provider_code, external_report_id)` / `(tenant_id, store_id, provider_code, line_key)`).
   - Cria RPCs atômicas `SECURITY DEFINER` (`SET search_path = ''`) com `pg_advisory_xact_lock`:
     - `public.reconcile_online_pix_settlement(...)`: bloqueio de cobranças não confirmadas, rejeição de divergência de bruto/identidade, rejeição de evidência conflitante, proteção contra liquidação fora de ordem (`stale_out_of_order_settlement`) e lançamento idempotente em `platform_commission_entries`.
     - `public.begin_pix_settlement_report_ingestion(...)`, `public.ingest_pix_settlement_report_line(...)`, `public.finalize_pix_settlement_report(...)`: ingestão auditável com replay idempotente, rejeição de checksum conflitante (`conflicting_report_checksum`), detecção de linha conflitante (`conflicting_duplicate`), quarentena para linhas sem correlação na loja/tenant (`unmatched_charge_in_store`), skip para linhas de saldo/total (`skipped_non_charge`) e retomada após falha (`resumedAfterFailure`).
2. **Contratos, Serviço e Controller (`packages/contracts/src/payment-provider.ts`, `apps/api/src/modules/payments/pix-reconciliation.service.ts`, `pix-payments.controller.ts`):**
   - `extractMercadoPagoSettlementEvidence`: exige `money_release_status === 'released'` com `money_release_date` para preencher `settledAt` e `settledMerchantNetCents`; mantém valores desconhecidos como `null`.
   - `parseMercadoPagoReleaseReportCsv` e `ingestSettlementReport`: parser e orquestrador desacoplado de ingestão para Release Report do Mercado Pago.
   - Contratos opcionais `AsyncSettlementReportProvider`, `SettlementReportRequest`, `SettlementReportTask` e `SettlementReportLine`.
   - Endpoints RBAC: `GET /api/payments/online/pix/charges/:chargeId/reconciliation` (`FINANCE_VIEW`), `GET /api/payments/online/pix/reconciliation/overview` (`FINANCE_VIEW`), `POST /api/payments/online/pix/charges/:chargeId/reconcile` (`FINANCE_MANAGE`) e `POST /api/payments/online/pix/reconciliation/reports/ingest` (`FINANCE_MANAGE`).
3. **Painel do Gestor (`apps/merchant-web/src/app/finance/reconciliation/pix-reconciliation-panel.tsx` e `page.tsx`):**
   - Painel responsivo **Conciliação Pix Online** montado na tela `/finance/reconciliation` com resumo em cards, filtro de status, separação explícita dos 6 valores financeiros, listagem de cobranças/divergências e histórico de relatórios + modal/formulário de ingestão manual de CSV sintético (`FINANCE_MANAGE`).

---

## 2. Hardening de Procedência, Parsing e Verificações Finais (20/11/2026)

- **Procedência protegida no backend e nas RPCs:**
  - `POST /api/payments/online/pix/charges/:chargeId/reconcile` rejeita prova financeira declarada pelo cliente (`403 ForbiddenException`).
  - `POST /api/payments/online/pix/reconciliation/reports/ingest` bloqueia `provider_api_async_task` e `sandbox_synthetic_fixture` via HTTP (`403`), força `sourceOrigin = 'manual_upload_fixture'` e a RPC `ingest_pix_settlement_report_line` coloca linhas manuais em quarentena (`unverified_manual_import`) sem alterar `payment_charges`, `payment_settlement_reconciliations` ou `platform_commission_entries`.
  - `begin_pix_settlement_report_ingestion` exige `payment_provider_accounts` autorizada para `provider_api_async_task`.
  - `ingest_pix_settlement_report_line` coloca em quarentena `unsupported_record_type` e `missing_gross_amount`.
- **Parsing CSV (`parseMercadoPagoReleaseReportCsv`):** rejeita layout de Dinheiro em Conta (`TRANSACTION_TYPE` / `TRANSACTION_AMOUNT` / `TRANSACTION_DATE`), moeda != `BRL`, datas inválidas, crédito/débito simultâneos e aritmética conflitante.
- **Evidências de execução local (`b4a0f5d` / `d5cc274`):**
  - `node scripts/check-env-docs.cjs`: **exit 0** (`ENV_DOCS_CHECK_PASS files=4 dynamic_accesses=0`).
  - Build serial (`pnpm.cmd -r --workspace-concurrency=1 run build`): **exit 0** (`11/12` projetos).
  - Testes da raiz (`pnpm.cmd test`): **exit 0** (`apps/api` **241/241**, `migration-gate` **7/7**, `check-env-docs` **3/3**).
  - Auditoria PostgreSQL 17.11 descartável (`node scripts/mvp13c-reconciliation-audit.cjs`): **exit 0** (`ledger_dedup=verified refund_sep=verified`).
  - E2E Playwright (`playwright.mvp13c-reconciliation.config.cjs` com `NEXT_PUBLIC_PIX_RECONCILIATION_PANEL_ENABLED=true`): **exit 0** (**2/2** em `/finance/reconciliation`).
  - `git diff --check`: **exit 0**.

---

## 3. Dependências que Exigem Homologação Sandbox do Mercado Pago

1. **Formato real de `fee_details`, `money_release_status` e `transaction_details.net_received_amount` no Pix:** validar com pagamento Pix real em sandbox quando `mercadopago_fee`, `money_release_status='released'` e `net_received_amount` ficam disponíveis.
2. **Comportamento de `application_fee` em Pix (`nativeSplit`):** permanece `'unknown'` até teste real com Seller + Payer de sandbox, inclusive para estornos proporcionais.
3. **Release Report oficial (`POST /v1/account/release_report`, `/task/{task-id}`, download `.csv`):** confirmar colunas exatas, `RECORD_TYPE` e chave de `SOURCE_ID` / `EXTERNAL_REFERENCE` antes de ativar polling assíncrono em produção.
