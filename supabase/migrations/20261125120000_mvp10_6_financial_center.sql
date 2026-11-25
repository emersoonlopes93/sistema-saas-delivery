-- ============================================================================
-- Migration 20261125120000: MVP-10.6 — Central Financeira, Contas, Ledger,
-- Roteamento, Projeção Canônica por Pedido, Rentabilidade Multicanal e
-- Auto-Autorização 99Food Financeiro
--
-- Regras e garantias:
--   1. Evolução aditiva de `public.finance_bank_accounts` preservando FKs
--      existentes (`marketplace_financial_settlement_confirmations`) sem fontes
--      concorrentes de saldo (saldos são derivados de saldo inicial + ledger).
--   2. Ledger financeiro balanceado (partida dobrada) via CONSTRAINT TRIGGER
--      DEFERRABLE INITIALLY DEFERRED + imutabilidade estrita via triggers.
--   3. Todos os valores monetários em centavos inteiros (`bigint`), sem inventar
--      saldos iniciais nem substituir valores desconhecidos por 0.
--   4. Correção da filtragem de repasses 99Food por janela de apuração/saque e
--      do comparativo API x XLSX (GMV/Base de Comissão/Taxas/Diagnóstico).
--   5. RLS estrita + REVOKE ALL FROM PUBLIC, anon, authenticated +
--      SECURITY DEFINER com SET search_path = '' e ordem determinística de locks.
-- ============================================================================

BEGIN;

-- ============================================================================
-- 1. Evolução aditiva de public.finance_bank_accounts (Contas, Caixas e Carteiras)
-- ============================================================================
ALTER TABLE public.finance_bank_accounts
  ADD COLUMN IF NOT EXISTS canonical_type text NOT NULL DEFAULT 'bank_account'
    CHECK (canonical_type IN (
      'cash_register',
      'bank_account',
      'digital_wallet',
      'marketplace_receivable',
      'gateway_receivable',
      'acquirer_receivable',
      'in_transit',
      'courier_cash'
    )),
  ADD COLUMN IF NOT EXISTS account_subtype text NOT NULL DEFAULT 'checking'
    CHECK (account_subtype IN (
      'checking',
      'savings',
      'payment',
      'cash_drawer',
      'marketplace',
      'gateway',
      'acquirer',
      'transit',
      'courier',
      'other'
    )),
  ADD COLUMN IF NOT EXISTS provider_code text NULL
    CHECK (provider_code IS NULL OR char_length(btrim(provider_code)) <= 40),
  ADD COLUMN IF NOT EXISTS opening_balance_cents bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS opening_balance_audited_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS opening_balance_audited_by_user_id uuid NULL
    REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS opening_balance_notes text NULL
    CHECK (opening_balance_notes IS NULL OR char_length(opening_balance_notes) <= 300),
  ADD COLUMN IF NOT EXISTS notes text NULL
    CHECK (notes IS NULL OR char_length(notes) <= 500),
  ADD COLUMN IF NOT EXISTS archived_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS archived_reason text NULL
    CHECK (archived_reason IS NULL OR char_length(archived_reason) <= 300),
  ADD COLUMN IF NOT EXISTS last_reconciled_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS last_reconciled_balance_cents bigint NULL;

UPDATE public.finance_bank_accounts
SET account_subtype = CASE
  WHEN account_type IN ('checking', 'savings', 'payment', 'other') THEN account_type
  ELSE 'other'
END,
canonical_type = CASE
  WHEN account_type = 'payment' THEN 'digital_wallet'
  ELSE 'bank_account'
END
WHERE canonical_type = 'bank_account' AND account_subtype = 'checking' AND account_type <> 'checking';

COMMENT ON TABLE public.finance_bank_accounts IS
  'Cadastro canônico de contas gerenciais (caixas, bancos, carteiras, recebíveis de marketplaces/gateways/adquirentes, valores em trânsito e entregadores). Controles gerenciais internos sem custódia real; saldos correntes são derivados exclusivamente do saldo inicial auditado + finance_ledger_entries.';

CREATE INDEX IF NOT EXISTS finance_bank_accounts_store_type_idx
  ON public.finance_bank_accounts (tenant_id, store_id, canonical_type, active);

-- ============================================================================
-- 2. Ledger Financeiro Centralizado, Balanceado e Imutável
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.finance_ledger_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  entry_kind text NOT NULL CHECK (entry_kind IN (
    'opening_balance',
    'sale_revenue',
    'receivable_recognition',
    'settlement_liquidation',
    'internal_transfer',
    'expense_payment',
    'capital_inflow',
    'owner_withdrawal',
    'refund_reversal',
    'manual_adjustment',
    'courier_settlement',
    'customer_advance',
    'driver_payout'
  )),
  status text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'reversed')),
  origin_domain text NOT NULL CHECK (char_length(btrim(origin_domain)) BETWEEN 2 AND 60),
  origin_entity_id text NOT NULL CHECK (char_length(btrim(origin_entity_id)) BETWEEN 1 AND 160),
  from_account_id uuid NULL,
  to_account_id uuid NULL,
  amount_cents bigint NOT NULL CHECK (amount_cents > 0 AND amount_cents <= 100000000000),
  currency text NOT NULL DEFAULT 'BRL' CHECK (currency = 'BRL'),
  competence_date date NOT NULL,
  effective_date date NOT NULL,
  reason text NOT NULL CHECK (char_length(btrim(reason)) >= 3 AND char_length(reason) <= 500),
  reference text NULL CHECK (reference IS NULL OR char_length(reference) <= 160),
  idempotency_key uuid NOT NULL,
  request_hash text NOT NULL CHECK (char_length(request_hash) = 64),
  reversal_of_transaction_id uuid NULL,
  reversed_by_transaction_id uuid NULL,
  actor_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  posted_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, store_id, from_account_id)
    REFERENCES public.finance_bank_accounts(tenant_id, store_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, store_id, to_account_id)
    REFERENCES public.finance_bank_accounts(tenant_id, store_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, store_id, reversal_of_transaction_id)
    REFERENCES public.finance_ledger_transactions(tenant_id, store_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, store_id, id),
  UNIQUE (tenant_id, store_id, idempotency_key)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_finance_ledger_single_reversal
  ON public.finance_ledger_transactions (tenant_id, store_id, reversal_of_transaction_id)
  WHERE reversal_of_transaction_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS finance_ledger_tx_store_eff_idx
  ON public.finance_ledger_transactions (tenant_id, store_id, effective_date DESC, posted_at DESC);

CREATE INDEX IF NOT EXISTS finance_ledger_tx_origin_idx
  ON public.finance_ledger_transactions (tenant_id, store_id, origin_domain, origin_entity_id);

CREATE TABLE IF NOT EXISTS public.finance_ledger_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  transaction_id uuid NOT NULL,
  account_id uuid NULL,
  nominal_code text NULL CHECK (
    nominal_code IS NULL OR nominal_code IN (
      'REVENUE_SALES',
      'RECEIVABLE_RECOGNITION',
      'SETTLEMENT_CLEARING',
      'EXPENSE_OPERATIONAL',
      'EQUITY_CAPITAL',
      'EQUITY_DRAW',
      'OPENING_EQUITY',
      'ADJUSTMENT_CONTRA',
      'COURIER_CLEARING',
      'CUSTOMER_ADVANCE_LIABILITY',
      'REFUND_DEDUCTION'
    )
  ),
  entry_side text NOT NULL CHECK (entry_side IN ('debit', 'credit')),
  amount_cents bigint NOT NULL CHECK (amount_cents > 0 AND amount_cents <= 100000000000),
  signed_delta_cents bigint NOT NULL CHECK (signed_delta_cents <> 0),
  balance_bucket text NOT NULL DEFAULT 'available'
    CHECK (balance_bucket IN ('available', 'projected', 'in_transit', 'blocked')),
  is_revenue_impact boolean NOT NULL DEFAULT false,
  is_expense_impact boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id, transaction_id)
    REFERENCES public.finance_ledger_transactions(tenant_id, store_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, store_id, account_id)
    REFERENCES public.finance_bank_accounts(tenant_id, store_id, id) ON DELETE RESTRICT,
  CHECK (
    (account_id IS NOT NULL AND nominal_code IS NULL)
    OR (account_id IS NULL AND nominal_code IS NOT NULL)
  ),
  CHECK (
    (entry_side = 'debit' AND signed_delta_cents = amount_cents)
    OR (entry_side = 'credit' AND signed_delta_cents = -amount_cents)
  )
);

CREATE INDEX IF NOT EXISTS finance_ledger_entries_account_idx
  ON public.finance_ledger_entries (tenant_id, store_id, account_id, balance_bucket, created_at DESC)
  WHERE account_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS finance_ledger_entries_tx_idx
  ON public.finance_ledger_entries (transaction_id);

-- Imutabilidade do ledger (lançamentos nunca são editados/apagados; transações só sofrem marcação de reversal via RPC)
CREATE OR REPLACE FUNCTION public.enforce_finance_ledger_tx_immutability()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF current_setting('pedehub.allow_ledger_status_reversal', true) = '1'
       AND OLD.status = 'posted'
       AND NEW.status = 'reversed'
       AND NEW.reversed_by_transaction_id IS NOT NULL
       AND OLD.tenant_id = NEW.tenant_id
       AND OLD.store_id = NEW.store_id
       AND OLD.amount_cents = NEW.amount_cents
       AND OLD.idempotency_key = NEW.idempotency_key
       AND OLD.entry_kind = NEW.entry_kind THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'finance_ledger_transaction_immutable' USING ERRCODE = '42501';
  END IF;
  RAISE EXCEPTION 'finance_ledger_transaction_immutable' USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS trigger_finance_ledger_tx_immutable_row ON public.finance_ledger_transactions;
CREATE TRIGGER trigger_finance_ledger_tx_immutable_row
  BEFORE UPDATE OR DELETE ON public.finance_ledger_transactions
  FOR EACH ROW EXECUTE FUNCTION public.enforce_finance_ledger_tx_immutability();

DROP TRIGGER IF EXISTS trigger_finance_ledger_tx_immutable_truncate ON public.finance_ledger_transactions;
CREATE TRIGGER trigger_finance_ledger_tx_immutable_truncate
  BEFORE TRUNCATE ON public.finance_ledger_transactions
  FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_mkt_fin_immutable_mutation();

DROP TRIGGER IF EXISTS trigger_finance_ledger_entries_immutable_row ON public.finance_ledger_entries;
CREATE TRIGGER trigger_finance_ledger_entries_immutable_row
  BEFORE UPDATE OR DELETE ON public.finance_ledger_entries
  FOR EACH ROW EXECUTE FUNCTION public.prevent_mkt_fin_immutable_mutation();

DROP TRIGGER IF EXISTS trigger_finance_ledger_entries_immutable_truncate ON public.finance_ledger_entries;
CREATE TRIGGER trigger_finance_ledger_entries_immutable_truncate
  BEFORE TRUNCATE ON public.finance_ledger_entries
  FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_mkt_fin_immutable_mutation();

-- Invariante de partida dobrada: toda transação deve possuir >= 2 pernas e soma líquida == 0
CREATE OR REPLACE FUNCTION public.verify_finance_ledger_tx_balanced()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tx_id uuid;
  v_count integer;
  v_net_sum bigint;
  v_tx_amount bigint;
  v_debit_sum bigint;
BEGIN
  v_tx_id := NEW.id;

  SELECT amount_cents INTO v_tx_amount
  FROM public.finance_ledger_transactions
  WHERE id = v_tx_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'finance_ledger_transaction_not_found' USING ERRCODE = 'P0002';
  END IF;

  SELECT
    count(*)::integer,
    COALESCE(sum(signed_delta_cents), 0)::bigint,
    COALESCE(sum(amount_cents) FILTER (WHERE entry_side = 'debit'), 0)::bigint
  INTO v_count, v_net_sum, v_debit_sum
  FROM public.finance_ledger_entries
  WHERE transaction_id = v_tx_id;

  IF v_count < 2 OR v_net_sum <> 0 OR v_debit_sum <> v_tx_amount THEN
    RAISE EXCEPTION 'finance_ledger_unbalanced_transaction (tx=%, count=%, sum=%, debit=%, expected=%)',
      v_tx_id, v_count, v_net_sum, v_debit_sum, v_tx_amount USING ERRCODE = '22023';
  END IF;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_finance_ledger_tx_balanced ON public.finance_ledger_transactions;
CREATE CONSTRAINT TRIGGER trg_finance_ledger_tx_balanced
  AFTER INSERT ON public.finance_ledger_transactions
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.verify_finance_ledger_tx_balanced();

CREATE TABLE IF NOT EXISTS public.finance_account_reconciliations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  account_id uuid NOT NULL,
  statement_date date NOT NULL,
  statement_balance_cents bigint NOT NULL,
  computed_balance_cents bigint NOT NULL,
  difference_cents bigint NOT NULL,
  adjustment_transaction_id uuid NULL,
  notes text NULL CHECK (notes IS NULL OR char_length(notes) <= 500),
  reconciled_by_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  idempotency_key uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id, account_id)
    REFERENCES public.finance_bank_accounts(tenant_id, store_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, store_id, adjustment_transaction_id)
    REFERENCES public.finance_ledger_transactions(tenant_id, store_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, store_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS finance_acct_recon_idx
  ON public.finance_account_reconciliations (tenant_id, store_id, account_id, statement_date DESC);

-- ============================================================================
-- 3. Regras Automáticas de Roteamento de Recebimentos e Pendências
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.finance_receipt_routing_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 2 AND 120),
  sales_channel text NULL CHECK (sales_channel IS NULL OR sales_channel IN ('storefront', 'pos', '99food', 'ifood', 'manual', 'other')),
  payment_method text NOT NULL CHECK (char_length(btrim(payment_method)) BETWEEN 2 AND 40),
  provider_code text NULL CHECK (provider_code IS NULL OR char_length(btrim(provider_code)) <= 40),
  connection_id uuid NULL,
  collection_responsibility text NULL CHECK (collection_responsibility IS NULL OR collection_responsibility IN ('store', 'courier', 'gateway', 'marketplace')),
  receipt_modality text NULL CHECK (receipt_modality IS NULL OR receipt_modality IN ('immediate', 'deferred', 'advance', 'on_delivery', 'settlement')),
  destination_account_id uuid NOT NULL,
  destination_bucket text NOT NULL DEFAULT 'available' CHECK (destination_bucket IN ('available', 'projected', 'in_transit', 'blocked')),
  priority integer NOT NULL DEFAULT 100 CHECK (priority BETWEEN 1 AND 1000),
  active boolean NOT NULL DEFAULT true,
  created_by_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, store_id, destination_account_id)
    REFERENCES public.finance_bank_accounts(tenant_id, store_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, store_id, connection_id)
    REFERENCES public.integration_connections(tenant_id, store_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, store_id, id)
);

CREATE INDEX IF NOT EXISTS finance_routing_rules_lookup_idx
  ON public.finance_receipt_routing_rules (tenant_id, store_id, active, priority ASC);

CREATE OR REPLACE TRIGGER trigger_finance_receipt_routing_rules_updated_at
  BEFORE UPDATE ON public.finance_receipt_routing_rules
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

CREATE TABLE IF NOT EXISTS public.finance_routing_issues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  origin_domain text NOT NULL CHECK (char_length(btrim(origin_domain)) BETWEEN 2 AND 60),
  origin_entity_id text NOT NULL CHECK (char_length(btrim(origin_entity_id)) BETWEEN 1 AND 160),
  sales_channel text NULL,
  payment_method text NULL,
  provider_code text NULL,
  collection_responsibility text NULL,
  amount_cents bigint NOT NULL CHECK (amount_cents >= 0),
  reason_code text NOT NULL,
  reason_message text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'ignored')),
  resolved_account_id uuid NULL,
  resolved_by_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  resolved_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, store_id, resolved_account_id)
    REFERENCES public.finance_bank_accounts(tenant_id, store_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, store_id, origin_domain, origin_entity_id)
);

CREATE INDEX IF NOT EXISTS finance_routing_issues_status_idx
  ON public.finance_routing_issues (tenant_id, store_id, status, created_at DESC);

-- ============================================================================
-- 4. Pagamentos Divididos, Antecipados e Entregas Próprias / Prestação de Contas
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.order_payment_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  order_id uuid NOT NULL,
  allocation_index integer NOT NULL DEFAULT 1 CHECK (allocation_index >= 1),
  payment_method text NOT NULL CHECK (payment_method IN ('cash', 'pix', 'card', 'bank_transfer', 'other')),
  provider_code text NULL,
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  collection_responsibility text NOT NULL DEFAULT 'store'
    CHECK (collection_responsibility IN ('store', 'courier', 'gateway', 'marketplace')),
  receipt_modality text NOT NULL DEFAULT 'immediate'
    CHECK (receipt_modality IN ('immediate', 'deferred', 'advance', 'on_delivery', 'settlement')),
  payment_timing text NOT NULL DEFAULT 'immediate_counter'
    CHECK (payment_timing IN ('pay_in_advance', 'pay_on_delivery', 'immediate_counter', 'marketplace_managed')),
  is_advance_payment boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'collected_by_courier', 'paid', 'settled', 'canceled', 'refunded')),
  routed_account_id uuid NULL,
  routing_rule_id uuid NULL,
  routing_rule_snapshot jsonb NULL,
  external_reference text NULL CHECK (external_reference IS NULL OR char_length(external_reference) <= 160),
  collected_at timestamptz NULL,
  settled_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id, order_id) REFERENCES public.orders(tenant_id, store_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, store_id, routed_account_id)
    REFERENCES public.finance_bank_accounts(tenant_id, store_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, store_id, routing_rule_id)
    REFERENCES public.finance_receipt_routing_rules(tenant_id, store_id, id) ON DELETE SET NULL,
  UNIQUE (tenant_id, store_id, id),
  UNIQUE (tenant_id, store_id, order_id, allocation_index)
);

CREATE INDEX IF NOT EXISTS order_payment_allocations_order_idx
  ON public.order_payment_allocations (tenant_id, store_id, order_id, allocation_index);

CREATE OR REPLACE TRIGGER trigger_order_payment_allocations_updated_at
  BEFORE UPDATE ON public.order_payment_allocations
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

CREATE TABLE IF NOT EXISTS public.courier_settlement_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  driver_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  driver_name text NOT NULL CHECK (char_length(btrim(driver_name)) BETWEEN 2 AND 120),
  expected_total_cents bigint NOT NULL CHECK (expected_total_cents >= 0),
  received_total_cents bigint NOT NULL CHECK (received_total_cents >= 0),
  difference_cents bigint NOT NULL,
  destination_account_id uuid NOT NULL,
  settled_date date NOT NULL,
  notes text NULL CHECK (notes IS NULL OR char_length(notes) <= 500),
  ledger_transaction_id uuid NULL,
  settled_by_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  idempotency_key uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, store_id, destination_account_id)
    REFERENCES public.finance_bank_accounts(tenant_id, store_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, store_id, ledger_transaction_id)
    REFERENCES public.finance_ledger_transactions(tenant_id, store_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, store_id, id),
  UNIQUE (tenant_id, store_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS public.courier_cash_holdings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  order_id uuid NOT NULL,
  payment_allocation_id uuid NULL,
  driver_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  driver_name text NOT NULL CHECK (char_length(btrim(driver_name)) BETWEEN 2 AND 120),
  payment_method text NOT NULL CHECK (payment_method IN ('cash', 'card', 'pix', 'other')),
  expected_cents integer NOT NULL CHECK (expected_cents >= 0),
  collected_cents integer NOT NULL DEFAULT 0 CHECK (collected_cents >= 0),
  status text NOT NULL DEFAULT 'with_courier'
    CHECK (status IN ('with_courier', 'partially_settled', 'settled', 'divergent', 'canceled')),
  payment_timing text NOT NULL DEFAULT 'pay_on_delivery'
    CHECK (payment_timing IN ('pay_in_advance', 'pay_on_delivery', 'immediate_counter')),
  collected_at timestamptz NULL,
  settled_batch_id uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id, order_id) REFERENCES public.orders(tenant_id, store_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, store_id, payment_allocation_id)
    REFERENCES public.order_payment_allocations(tenant_id, store_id, id) ON DELETE SET NULL,
  FOREIGN KEY (tenant_id, store_id, settled_batch_id)
    REFERENCES public.courier_settlement_batches(tenant_id, store_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, store_id, order_id)
);

CREATE INDEX IF NOT EXISTS courier_cash_holdings_status_idx
  ON public.courier_cash_holdings (tenant_id, store_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.driver_delivery_payouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  driver_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  driver_name text NOT NULL CHECK (char_length(btrim(driver_name)) BETWEEN 2 AND 120),
  delivery_run_count integer NOT NULL DEFAULT 1 CHECK (delivery_run_count >= 1),
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  source_account_id uuid NOT NULL,
  payment_method text NOT NULL CHECK (payment_method IN ('cash', 'pix', 'bank_transfer', 'other')),
  competence_date date NOT NULL,
  effective_date date NOT NULL,
  notes text NULL CHECK (notes IS NULL OR char_length(notes) <= 500),
  ledger_transaction_id uuid NULL,
  paid_by_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  idempotency_key uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, store_id, source_account_id)
    REFERENCES public.finance_bank_accounts(tenant_id, store_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, store_id, ledger_transaction_id)
    REFERENCES public.finance_ledger_transactions(tenant_id, store_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, store_id, idempotency_key)
);

-- Cancelamentos pós-preparo preservando custos irrecuperáveis de CMV
ALTER TABLE public.order_inventory_consumptions
  ADD COLUMN IF NOT EXISTS unrecoverable_on_cancel boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS cancel_stage text NULL;

-- ============================================================================
-- 5. Projeção Financeira Canônica por Pedido e Histórico de Revisões
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.order_financial_projections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  order_id uuid NOT NULL,
  sales_channel text NOT NULL,
  delivery_mode text NOT NULL,
  competence_date date NOT NULL,
  operational_status text NOT NULL,
  payment_timing text NOT NULL DEFAULT 'immediate_counter'
    CHECK (payment_timing IN ('pay_in_advance', 'pay_on_delivery', 'immediate_counter', 'marketplace_managed')),
  primary_financial_source text NOT NULL DEFAULT 'order_snapshot',
  has_api_fact boolean NOT NULL DEFAULT false,
  has_xlsx_fact boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  cmv_state text NOT NULL DEFAULT 'unavailable'
    CHECK (cmv_state IN ('known', 'estimated', 'partial', 'unavailable', 'not_applicable')),
  financial_state text NOT NULL DEFAULT 'estimated'
    CHECK (financial_state IN ('known', 'estimated', 'partial', 'unavailable', 'not_applicable')),
  announced_price_cents bigint NULL,
  announced_price_state text NOT NULL DEFAULT 'unavailable',
  effective_gross_sale_cents bigint NOT NULL DEFAULT 0,
  effective_gross_sale_state text NOT NULL DEFAULT 'known',
  customer_paid_cents bigint NULL,
  customer_paid_state text NOT NULL DEFAULT 'unavailable',
  merchant_discounts_cents bigint NULL,
  merchant_discounts_state text NOT NULL DEFAULT 'unavailable',
  marketplace_subsidies_cents bigint NULL,
  marketplace_subsidies_state text NOT NULL DEFAULT 'not_applicable',
  commission_cents bigint NULL,
  commission_state text NOT NULL DEFAULT 'not_applicable',
  payment_fees_cents bigint NULL,
  payment_fees_state text NOT NULL DEFAULT 'unavailable',
  logistics_costs_cents bigint NULL,
  logistics_costs_state text NOT NULL DEFAULT 'unavailable',
  other_adjustments_cents bigint NULL,
  other_adjustments_state text NOT NULL DEFAULT 'not_applicable',
  estimated_receivable_cents bigint NULL,
  estimated_receivable_state text NOT NULL DEFAULT 'unavailable',
  calculated_receivable_cents bigint NULL,
  calculated_receivable_state text NOT NULL DEFAULT 'unavailable',
  processed_payout_cents bigint NULL,
  processed_payout_state text NOT NULL DEFAULT 'unavailable',
  confirmed_bank_receipt_cents bigint NULL,
  confirmed_bank_receipt_state text NOT NULL DEFAULT 'unavailable',
  historical_cmv_cents bigint NULL,
  historical_cmv_state text NOT NULL DEFAULT 'unavailable',
  contribution_margin_cents bigint NULL,
  contribution_margin_state text NOT NULL DEFAULT 'unavailable',
  unrecoverable_cancelled_cmv_cents bigint NULL,
  provenance_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  facts_sha256 text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id, order_id)
    REFERENCES public.orders(tenant_id, store_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, store_id, order_id)
);

CREATE INDEX IF NOT EXISTS order_financial_projections_channel_date_idx
  ON public.order_financial_projections (tenant_id, store_id, competence_date DESC, sales_channel);

CREATE INDEX IF NOT EXISTS order_financial_projections_states_idx
  ON public.order_financial_projections (tenant_id, store_id, cmv_state, financial_state);

CREATE OR REPLACE TRIGGER trigger_order_financial_projections_updated_at
  BEFORE UPDATE ON public.order_financial_projections
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

CREATE TABLE IF NOT EXISTS public.order_financial_projection_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  projection_id uuid NOT NULL REFERENCES public.order_financial_projections(id) ON DELETE CASCADE,
  order_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision >= 1),
  trigger_source text NOT NULL,
  previous_facts jsonb NULL,
  next_facts jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS order_fin_proj_rev_idx
  ON public.order_financial_projection_revisions (projection_id, revision DESC);

CREATE TABLE IF NOT EXISTS public.finance_backfill_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  mode text NOT NULL CHECK (mode IN ('dry_run', 'shadow_reconcile', 'apply')),
  status text NOT NULL CHECK (status IN ('completed', 'failed')),
  summary_json jsonb NOT NULL,
  warnings_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  actor_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT
);

-- ============================================================================
-- 6. Auto-Autorização Financeira 99Food, Emergência e Config Auto-Sync
-- ============================================================================
ALTER TABLE public.integration_connections
  ADD COLUMN IF NOT EXISTS financial_auth_state text NOT NULL DEFAULT 'not_enabled'
    CHECK (financial_auth_state IN ('not_enabled', 'verifying', 'authorized', 'rejected', 'revoked', 'blocked')),
  ADD COLUMN IF NOT EXISTS merchant_self_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS financial_emergency_blocked boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS financial_verified_evidence jsonb NULL,
  ADD COLUMN IF NOT EXISTS financial_auto_sync_interval_minutes integer NOT NULL DEFAULT 120
    CHECK (financial_auto_sync_interval_minutes BETWEEN 15 AND 1440),
  ADD COLUMN IF NOT EXISTS financial_auto_sync_lookback_days integer NOT NULL DEFAULT 7
    CHECK (financial_auto_sync_lookback_days BETWEEN 1 AND 31),
  ADD COLUMN IF NOT EXISTS financial_last_scheduled_sync_at timestamptz NULL;

DO $$
BEGIN
  PERFORM set_config('pedehub.skip_fin_deauth_trigger', '1', true);
  UPDATE public.integration_connections
  SET financial_auth_state = CASE
    WHEN financial_emergency_blocked = true THEN 'blocked'
    WHEN financial_api_authorized = true THEN 'authorized'
    WHEN financial_api_revoked_at IS NOT NULL THEN 'revoked'
    ELSE 'not_enabled'
  END
  WHERE provider = '99food';
END $$;

DO $$
DECLARE
  v_con text;
BEGIN
  FOR v_con IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class r ON r.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = r.relnamespace
    WHERE n.nspname = 'public'
      AND r.relname = 'marketplace_financial_authorizations'
      AND c.contype = 'c'
      AND (
        pg_get_constraintdef(c.oid) LIKE '%contract_updated%'
        OR pg_get_constraintdef(c.oid) LIKE '%auto_invalidated_identity_change%'
      )
  LOOP
    EXECUTE format('ALTER TABLE public.marketplace_financial_authorizations DROP CONSTRAINT %I', v_con);
  END LOOP;
END $$;

ALTER TABLE public.marketplace_financial_authorizations
  ADD CONSTRAINT mkt_fin_authorizations_action_check
  CHECK (action IN (
    'authorized',
    'revoked',
    'contract_updated',
    'auto_invalidated_identity_change',
    'self_authorized',
    'blocked',
    'unblocked',
    'rejected'
  ));

ALTER TABLE public.marketplace_financial_authorizations
  ADD CONSTRAINT mkt_fin_authorizations_actor_check
  CHECK (
    action = 'auto_invalidated_identity_change'
    OR (action IN ('self_authorized', 'rejected') AND actor_auth_user_id IS NOT NULL)
    OR (actor_platform_user_id IS NOT NULL AND actor_auth_user_id IS NOT NULL)
  );

-- ============================================================================
-- 7. RLS e Grants Estritos em Todas as Novas Tabelas
-- ============================================================================
ALTER TABLE public.finance_ledger_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.finance_ledger_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.finance_account_reconciliations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.finance_receipt_routing_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.finance_routing_issues ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_payment_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.courier_settlement_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.courier_cash_holdings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.driver_delivery_payouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_financial_projections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_financial_projection_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.finance_backfill_runs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.finance_ledger_transactions,
  public.finance_ledger_entries,
  public.finance_account_reconciliations,
  public.finance_receipt_routing_rules,
  public.finance_routing_issues,
  public.order_payment_allocations,
  public.courier_settlement_batches,
  public.courier_cash_holdings,
  public.driver_delivery_payouts,
  public.order_financial_projections,
  public.order_financial_projection_revisions,
  public.finance_backfill_runs
FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT, INSERT ON TABLE
  public.finance_ledger_transactions,
  public.finance_ledger_entries,
  public.finance_account_reconciliations,
  public.courier_settlement_batches,
  public.driver_delivery_payouts,
  public.order_financial_projection_revisions,
  public.finance_backfill_runs
TO service_role;

GRANT SELECT, INSERT, UPDATE ON TABLE
  public.finance_receipt_routing_rules,
  public.finance_routing_issues,
  public.order_payment_allocations,
  public.courier_cash_holdings,
  public.order_financial_projections
TO service_role;

DROP POLICY IF EXISTS finance_ledger_tx_tenant_select ON public.finance_ledger_transactions;
CREATE POLICY finance_ledger_tx_tenant_select ON public.finance_ledger_transactions
  FOR SELECT TO authenticated USING (private.is_tenant_member(tenant_id));

DROP POLICY IF EXISTS finance_routing_rules_tenant_select ON public.finance_receipt_routing_rules;
CREATE POLICY finance_routing_rules_tenant_select ON public.finance_receipt_routing_rules
  FOR SELECT TO authenticated USING (private.is_tenant_member(tenant_id));

DROP POLICY IF EXISTS order_fin_projections_tenant_select ON public.order_financial_projections;
CREATE POLICY order_fin_projections_tenant_select ON public.order_financial_projections
  FOR SELECT TO authenticated USING (private.is_tenant_member(tenant_id));

-- ============================================================================
-- 8. RPCs Transacionais do Ledger, Contas e Prestação de Contas (SECURITY DEFINER)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.post_finance_ledger_transaction(
  p_tenant_id uuid,
  p_store_id uuid,
  p_entry_kind text,
  p_origin_domain text,
  p_origin_entity_id text,
  p_from_account_id uuid,
  p_to_account_id uuid,
  p_amount_cents bigint,
  p_competence_date date,
  p_effective_date date,
  p_reason text,
  p_reference text,
  p_idempotency_key uuid,
  p_request_hash text,
  p_actor_user_id uuid,
  p_entries jsonb,
  p_reversal_of_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_existing public.finance_ledger_transactions%ROWTYPE;
  v_tx_id uuid;
  v_now timestamptz;
  v_account_ids uuid[];
  v_locked_count integer;
  v_item jsonb;
  v_acc_id uuid;
  v_nom_code text;
  v_side text;
  v_amt bigint;
  v_bucket text;
  v_rev_impact boolean;
  v_exp_impact boolean;
BEGIN
  IF p_amount_cents IS NULL OR p_amount_cents <= 0 THEN
    RAISE EXCEPTION 'ledger_invalid_amount' USING ERRCODE = '22023';
  END IF;
  IF p_entries IS NULL OR jsonb_typeof(p_entries) <> 'array' OR jsonb_array_length(p_entries) < 2 THEN
    RAISE EXCEPTION 'ledger_entries_required' USING ERRCODE = '22023';
  END IF;

  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'ledger_idempotency_key_required' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_tenant_id::text || ':' || p_store_id::text || ':' || p_idempotency_key::text, 0)
  );

  SELECT * INTO v_existing
  FROM public.finance_ledger_transactions
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND idempotency_key = p_idempotency_key
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing.request_hash IS DISTINCT FROM p_request_hash THEN
      RAISE EXCEPTION 'idempotency_key_reused' USING ERRCODE = '23505';
    END IF;
    RETURN jsonb_build_object(
      'replayed', true,
      'transactionId', v_existing.id,
      'status', v_existing.status,
      'amountCents', v_existing.amount_cents,
      'postedAt', v_existing.posted_at
    );
  END IF;

  -- Lock determinístico em contas envolvidas (ordem crescente de UUID evita deadlock)
  SELECT array_agg(DISTINCT aid ORDER BY aid)
  INTO v_account_ids
  FROM (
    SELECT p_from_account_id AS aid WHERE p_from_account_id IS NOT NULL
    UNION ALL
    SELECT p_to_account_id AS aid WHERE p_to_account_id IS NOT NULL
    UNION ALL
    SELECT NULLIF(e->>'accountId', '')::uuid AS aid
    FROM jsonb_array_elements(p_entries) e
    WHERE NULLIF(e->>'accountId', '') IS NOT NULL
  ) q;

  IF v_account_ids IS NOT NULL AND array_length(v_account_ids, 1) > 0 THEN
    SELECT count(*)::integer INTO v_locked_count
    FROM (
      SELECT id
      FROM public.finance_bank_accounts
      WHERE tenant_id = p_tenant_id
        AND store_id = p_store_id
        AND id = ANY(v_account_ids)
      ORDER BY id ASC
      FOR UPDATE
    ) locked_accounts;

    IF v_locked_count <> array_length(v_account_ids, 1) THEN
      RAISE EXCEPTION 'finance_account_not_found_for_store' USING ERRCODE = 'P0002';
    END IF;
  END IF;

  v_now := clock_timestamp();

  INSERT INTO public.finance_ledger_transactions (
    tenant_id, store_id, entry_kind, status, origin_domain, origin_entity_id,
    from_account_id, to_account_id, amount_cents, currency,
    competence_date, effective_date, reason, reference,
    idempotency_key, request_hash, reversal_of_transaction_id, actor_user_id, posted_at, created_at
  ) VALUES (
    p_tenant_id, p_store_id, p_entry_kind, 'posted', p_origin_domain, p_origin_entity_id,
    p_from_account_id, p_to_account_id, p_amount_cents, 'BRL',
    p_competence_date, p_effective_date, p_reason, p_reference,
    p_idempotency_key, p_request_hash, p_reversal_of_id, p_actor_user_id, v_now, v_now
  )
  RETURNING id INTO v_tx_id;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_entries)
  LOOP
    v_acc_id := NULLIF(v_item->>'accountId', '')::uuid;
    v_nom_code := NULLIF(v_item->>'nominalCode', '');
    v_side := lower(btrim(v_item->>'entrySide'));
    v_amt := (v_item->>'amountCents')::bigint;
    v_bucket := COALESCE(NULLIF(v_item->>'balanceBucket', ''), 'available');
    v_rev_impact := COALESCE((v_item->>'isRevenueImpact')::boolean, false);
    v_exp_impact := COALESCE((v_item->>'isExpenseImpact')::boolean, false);

    INSERT INTO public.finance_ledger_entries (
      tenant_id, store_id, transaction_id, account_id, nominal_code,
      entry_side, amount_cents, signed_delta_cents, balance_bucket,
      is_revenue_impact, is_expense_impact, created_at
    ) VALUES (
      p_tenant_id, p_store_id, v_tx_id, v_acc_id, v_nom_code,
      v_side, v_amt,
      CASE WHEN v_side = 'debit' THEN v_amt ELSE -v_amt END,
      v_bucket, v_rev_impact, v_exp_impact, v_now
    );
  END LOOP;

  RETURN jsonb_build_object(
    'replayed', false,
    'transactionId', v_tx_id,
    'status', 'posted',
    'amountCents', p_amount_cents,
    'postedAt', v_now
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.reverse_finance_ledger_transaction(
  p_tenant_id uuid,
  p_store_id uuid,
  p_transaction_id uuid,
  p_reason text,
  p_effective_date date,
  p_idempotency_key uuid,
  p_request_hash text,
  p_actor_user_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_orig public.finance_ledger_transactions%ROWTYPE;
  v_existing public.finance_ledger_transactions%ROWTYPE;
  v_rev_entries jsonb;
  v_post_res jsonb;
  v_rev_tx_id uuid;
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'ledger_idempotency_key_required' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_tenant_id::text || ':' || p_store_id::text || ':' || p_idempotency_key::text, 0)
  );

  SELECT * INTO v_existing
  FROM public.finance_ledger_transactions
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND idempotency_key = p_idempotency_key
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing.request_hash IS DISTINCT FROM p_request_hash THEN
      RAISE EXCEPTION 'idempotency_key_reused' USING ERRCODE = '23505';
    END IF;
    RETURN jsonb_build_object(
      'replayed', true,
      'reversalTransactionId', v_existing.id,
      'originalTransactionId', p_transaction_id
    );
  END IF;

  SELECT * INTO v_orig
  FROM public.finance_ledger_transactions
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND id = p_transaction_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ledger_transaction_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF v_orig.status = 'reversed' OR v_orig.reversed_by_transaction_id IS NOT NULL THEN
    RAISE EXCEPTION 'ledger_transaction_already_reversed' USING ERRCODE = 'P0001';
  END IF;

  SELECT jsonb_agg(jsonb_build_object(
    'accountId', e.account_id,
    'nominalCode', e.nominal_code,
    'entrySide', CASE WHEN e.entry_side = 'debit' THEN 'credit' ELSE 'debit' END,
    'amountCents', e.amount_cents,
    'balanceBucket', e.balance_bucket,
    'isRevenueImpact', e.is_revenue_impact,
    'isExpenseImpact', e.is_expense_impact
  ))
  INTO v_rev_entries
  FROM public.finance_ledger_entries e
  WHERE e.transaction_id = v_orig.id;

  v_post_res := public.post_finance_ledger_transaction(
    p_tenant_id,
    p_store_id,
    'refund_reversal',
    v_orig.origin_domain,
    v_orig.origin_entity_id,
    v_orig.to_account_id,
    v_orig.from_account_id,
    v_orig.amount_cents,
    v_orig.competence_date,
    COALESCE(p_effective_date, v_orig.effective_date),
    'Estorno: ' || btrim(p_reason),
    v_orig.reference,
    p_idempotency_key,
    p_request_hash,
    p_actor_user_id,
    v_rev_entries,
    v_orig.id
  );

  v_rev_tx_id := (v_post_res->>'transactionId')::uuid;

  PERFORM set_config('pedehub.allow_ledger_status_reversal', '1', true);
  UPDATE public.finance_ledger_transactions
  SET status = 'reversed',
      reversed_by_transaction_id = v_rev_tx_id
  WHERE id = v_orig.id;

  RETURN jsonb_build_object(
    'replayed', false,
    'reversalTransactionId', v_rev_tx_id,
    'originalTransactionId', v_orig.id
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.compute_finance_account_balances(
  p_tenant_id uuid,
  p_store_id uuid
) RETURNS TABLE (
  account_id uuid,
  available_cents bigint,
  projected_cents bigint,
  in_transit_cents bigint,
  blocked_cents bigint,
  total_managed_cents bigint,
  last_movement_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH ledger_agg AS (
    SELECT
      e.account_id,
      COALESCE(sum(e.signed_delta_cents) FILTER (WHERE e.balance_bucket = 'available'), 0)::bigint AS ledger_available,
      COALESCE(sum(e.signed_delta_cents) FILTER (WHERE e.balance_bucket = 'projected'), 0)::bigint AS ledger_projected,
      COALESCE(sum(e.signed_delta_cents) FILTER (WHERE e.balance_bucket = 'in_transit'), 0)::bigint AS ledger_in_transit,
      COALESCE(sum(e.signed_delta_cents) FILTER (WHERE e.balance_bucket = 'blocked'), 0)::bigint AS ledger_blocked,
      max(e.created_at) AS last_mov
    FROM public.finance_ledger_entries e
    WHERE e.tenant_id = p_tenant_id
      AND e.store_id = p_store_id
      AND e.account_id IS NOT NULL
    GROUP BY e.account_id
  )
  SELECT
    a.id AS account_id,
    (CASE
      WHEN a.canonical_type IN ('cash_register', 'bank_account', 'digital_wallet')
        THEN a.opening_balance_cents + COALESCE(l.ledger_available, 0)
      ELSE COALESCE(l.ledger_available, 0)
    END)::bigint AS available_cents,
    (CASE
      WHEN a.canonical_type IN ('marketplace_receivable', 'gateway_receivable', 'acquirer_receivable')
        THEN a.opening_balance_cents + COALESCE(l.ledger_projected, 0)
      ELSE COALESCE(l.ledger_projected, 0)
    END)::bigint AS projected_cents,
    (CASE
      WHEN a.canonical_type IN ('in_transit', 'courier_cash')
        THEN a.opening_balance_cents + COALESCE(l.ledger_in_transit, 0)
      ELSE COALESCE(l.ledger_in_transit, 0)
    END)::bigint AS in_transit_cents,
    COALESCE(l.ledger_blocked, 0)::bigint AS blocked_cents,
    (a.opening_balance_cents
      + COALESCE(l.ledger_available, 0)
      + COALESCE(l.ledger_projected, 0)
      + COALESCE(l.ledger_in_transit, 0)
      + COALESCE(l.ledger_blocked, 0))::bigint AS total_managed_cents,
    l.last_mov AS last_movement_at
  FROM public.finance_bank_accounts a
  LEFT JOIN ledger_agg l ON l.account_id = a.id
  WHERE a.tenant_id = p_tenant_id
    AND a.store_id = p_store_id;
$$;

CREATE OR REPLACE FUNCTION public.settle_courier_cash_batch(
  p_tenant_id uuid,
  p_store_id uuid,
  p_driver_user_id uuid,
  p_driver_name text,
  p_holding_ids uuid[],
  p_received_total_cents bigint,
  p_destination_account_id uuid,
  p_settled_date date,
  p_notes text,
  p_actor_user_id uuid,
  p_idempotency_key uuid,
  p_request_hash text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_existing public.courier_settlement_batches%ROWTYPE;
  v_expected_total bigint := 0;
  v_count integer := 0;
  v_diff bigint;
  v_batch_id uuid;
  v_tx_id uuid := NULL;
  v_now timestamptz := clock_timestamp();
BEGIN
  SELECT * INTO v_existing
  FROM public.courier_settlement_batches
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND idempotency_key = p_idempotency_key
  FOR UPDATE;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'replayed', true,
      'batchId', v_existing.id,
      'expectedTotalCents', v_existing.expected_total_cents,
      'receivedTotalCents', v_existing.received_total_cents,
      'differenceCents', v_existing.difference_cents
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.finance_bank_accounts
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND id = p_destination_account_id AND active = true
  ) THEN
    RAISE EXCEPTION 'destination_account_not_found' USING ERRCODE = 'P0002';
  END IF;

  WITH locked AS (
    SELECT id, expected_cents, collected_cents
    FROM public.courier_cash_holdings
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND id = ANY(p_holding_ids)
      AND status IN ('with_courier', 'partially_settled')
    ORDER BY id ASC
    FOR UPDATE
  )
  SELECT count(*)::integer, COALESCE(sum(expected_cents - collected_cents), 0)::bigint
  INTO v_count, v_expected_total
  FROM locked;

  IF v_count <> array_length(p_holding_ids, 1) THEN
    RAISE EXCEPTION 'courier_holdings_not_eligible' USING ERRCODE = 'P0001';
  END IF;

  v_diff := p_received_total_cents - v_expected_total;

  IF p_received_total_cents > 0 THEN
    SELECT (public.post_finance_ledger_transaction(
      p_tenant_id,
      p_store_id,
      'courier_settlement',
      'courier_settlement_batch',
      p_idempotency_key::text,
      NULL,
      p_destination_account_id,
      p_received_total_cents,
      p_settled_date,
      p_settled_date,
      'Prestação de contas entregador: ' || btrim(p_driver_name),
      NULL,
      gen_random_uuid(),
      p_request_hash,
      p_actor_user_id,
      jsonb_build_array(
        jsonb_build_object(
          'accountId', p_destination_account_id,
          'entrySide', 'debit',
          'amountCents', p_received_total_cents,
          'balanceBucket', 'available'
        ),
        jsonb_build_object(
          'nominalCode', 'COURIER_CLEARING',
          'entrySide', 'credit',
          'amountCents', p_received_total_cents,
          'balanceBucket', 'available'
        )
      )
    )->>'transactionId')::uuid INTO v_tx_id;
  END IF;

  INSERT INTO public.courier_settlement_batches (
    tenant_id, store_id, driver_user_id, driver_name,
    expected_total_cents, received_total_cents, difference_cents,
    destination_account_id, settled_date, notes, ledger_transaction_id,
    settled_by_user_id, idempotency_key, created_at
  ) VALUES (
    p_tenant_id, p_store_id, p_driver_user_id, btrim(p_driver_name),
    v_expected_total, p_received_total_cents, v_diff,
    p_destination_account_id, p_settled_date, p_notes, v_tx_id,
    p_actor_user_id, p_idempotency_key, v_now
  )
  RETURNING id INTO v_batch_id;

  UPDATE public.courier_cash_holdings
  SET collected_cents = expected_cents,
      status = CASE WHEN v_diff = 0 THEN 'settled' ELSE 'divergent' END,
      collected_at = v_now,
      settled_batch_id = v_batch_id,
      updated_at = v_now
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND id = ANY(p_holding_ids);

  RETURN jsonb_build_object(
    'replayed', false,
    'batchId', v_batch_id,
    'ledgerTransactionId', v_tx_id,
    'expectedTotalCents', v_expected_total,
    'receivedTotalCents', p_received_total_cents,
    'differenceCents', v_diff
  );
END;
$$;

-- ============================================================================
-- 9. RPCs de Auto-Autorização e Bloqueio de Emergência 99Food Financeiro
-- ============================================================================

CREATE OR REPLACE FUNCTION public.self_authorize_99food_financial_connection(
  p_tenant_id uuid,
  p_store_id uuid,
  p_connection_id uuid,
  p_actor_user_id uuid,
  p_contract_version text DEFAULT 'v3-self-service',
  p_provider_shop_id text DEFAULT NULL,
  p_verified_evidence jsonb DEFAULT '{}'::jsonb,
  p_correlation_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_member record;
  v_conn public.integration_connections%ROWTYPE;
  v_now timestamptz;
  v_app_id text;
  v_app_shop_id text;
  v_evidence_ref text;
  v_before jsonb;
  v_after jsonb;
BEGIN
  SELECT tm.id, r.code AS role_code INTO v_member
  FROM public.tenant_memberships tm
  JOIN public.roles r ON r.id = tm.role_id
  WHERE tm.tenant_id = p_tenant_id
    AND tm.user_id = p_actor_user_id
    AND tm.status = 'active'
  FOR SHARE OF tm;

  IF NOT FOUND OR v_member.role_code NOT IN ('owner', 'admin', 'manager') THEN
    RAISE EXCEPTION 'merchant_financial_self_auth_forbidden' USING ERRCODE = '42501';
  END IF;

  -- Ordem global de locks: 1) integration_connections -> 2) marketplace_financial_sync_runs
  SELECT * INTO v_conn
  FROM public.integration_connections
  WHERE id = p_connection_id
    AND tenant_id = p_tenant_id
    AND store_id = p_store_id
  FOR UPDATE;

  v_now := clock_timestamp();

  IF NOT FOUND THEN
    RAISE EXCEPTION 'integration_connection_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF v_conn.provider <> '99food' THEN
    RAISE EXCEPTION 'invalid_integration_provider' USING ERRCODE = '22023';
  END IF;
  IF v_conn.financial_emergency_blocked THEN
    RAISE EXCEPTION 'financial_connection_emergency_blocked' USING ERRCODE = '42501';
  END IF;
  IF v_conn.status <> 'connected' OR v_conn.enabled IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'authorization_not_ready' USING ERRCODE = 'P0001';
  END IF;
  IF NULLIF(btrim(v_conn.external_store_id), '') IS NULL THEN
    RAISE EXCEPTION 'app_shop_id_required' USING ERRCODE = 'P0001';
  END IF;

  v_app_id := COALESCE(
    NULLIF(btrim(v_conn.client_id), ''),
    NULLIF(btrim(p_verified_evidence->>'appId'), ''),
    'platform_99food_app'
  );

  v_app_shop_id := public.resolve_99food_effective_app_shop_id(v_conn);
  IF v_app_shop_id IS NULL THEN
    RAISE EXCEPTION 'financial_app_shop_id_mismatch' USING ERRCODE = 'P0001';
  END IF;

  PERFORM public.assert_99food_financial_entitlements(v_conn.tenant_id, v_conn.store_id, v_now);

  v_evidence_ref := COALESCE(
    NULLIF(btrim(p_verified_evidence->>'evidenceRef'), ''),
    'self-service:' || to_char(v_now, 'YYYYMMDDHH24MISS')
  );

  v_before := jsonb_build_object(
    'financialApiAuthorized', v_conn.financial_api_authorized,
    'financialAuthState', v_conn.financial_auth_state,
    'financialApiEnabled', v_conn.financial_api_enabled,
    'merchantSelfEnabled', v_conn.merchant_self_enabled,
    'authorizedAppShopId', v_conn.financial_authorized_app_shop_id
  );

  PERFORM set_config('pedehub.skip_fin_deauth_trigger', '1', true);

  UPDATE public.integration_connections
  SET financial_api_authorized = true,
      financial_api_enabled = true,
      financial_auth_state = 'authorized',
      merchant_self_enabled = true,
      financial_contract_version = COALESCE(NULLIF(btrim(p_contract_version), ''), 'v3-self-service'),
      financial_provider_shop_id = COALESCE(NULLIF(btrim(p_provider_shop_id), ''), financial_provider_shop_id),
      financial_authorized_environment = v_conn.environment,
      financial_authorized_external_store_id = v_conn.external_store_id,
      financial_authorized_app_id = v_app_id,
      financial_authorized_app_shop_id = v_app_shop_id,
      financial_api_authorized_at = v_now,
      financial_api_authorization_evidence_ref = v_evidence_ref,
      financial_verified_evidence = COALESCE(p_verified_evidence, '{}'::jsonb),
      financial_api_revoked_at = NULL,
      financial_api_revocation_reason = NULL,
      updated_at = v_now
  WHERE id = v_conn.id;

  v_after := jsonb_build_object(
    'financialApiAuthorized', true,
    'financialAuthState', 'authorized',
    'financialApiEnabled', true,
    'merchantSelfEnabled', true,
    'authorizedEnvironment', v_conn.environment,
    'authorizedExternalStoreId', v_conn.external_store_id,
    'authorizedAppId', v_app_id,
    'authorizedAppShopId', v_app_shop_id,
    'authorizedAt', v_now
  );

  INSERT INTO public.marketplace_financial_authorizations (
    tenant_id, store_id, connection_id, provider, action, contract_version,
    authorized_environment, authorized_external_store_id, authorized_app_id, authorized_app_shop_id,
    external_evidence_ref, reason, actor_platform_user_id, actor_auth_user_id,
    correlation_id, previous_state, new_state, created_at
  ) VALUES (
    v_conn.tenant_id, v_conn.store_id, v_conn.id, '99food', 'self_authorized',
    COALESCE(NULLIF(btrim(p_contract_version), ''), 'v3-self-service'),
    v_conn.environment, v_conn.external_store_id, v_app_id, v_app_shop_id,
    v_evidence_ref,
    'Auto-ativação financeira validada após verificação de vínculo operacional da loja na 99Food.',
    NULL, p_actor_user_id, NULLIF(btrim(p_correlation_id), ''),
    v_before, v_after, v_now
  );

  RETURN jsonb_build_object(
    'connectionId', v_conn.id,
    'financialApiAuthorized', true,
    'financialApiEnabled', true,
    'financialAuthState', 'authorized',
    'merchantSelfEnabled', true,
    'authorizedExternalStoreId', v_conn.external_store_id,
    'authorizedAppShopId', v_app_shop_id,
    'authorizedAt', v_now
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_set_99food_financial_block(
  p_connection_id uuid,
  p_block boolean,
  p_reason text,
  p_actor_platform_user_id uuid,
  p_actor_auth_user_id uuid,
  p_correlation_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_platform_user public.platform_users%ROWTYPE;
  v_conn public.integration_connections%ROWTYPE;
  v_now timestamptz;
  v_reason text := NULLIF(btrim(p_reason), '');
  v_before jsonb;
  v_after jsonb;
BEGIN
  IF v_reason IS NULL OR char_length(v_reason) < 5 OR char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'financial_revocation_reason_required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_platform_user
  FROM public.platform_users
  WHERE id = p_actor_platform_user_id
    AND user_id = p_actor_auth_user_id
    AND status = 'active'
  FOR SHARE;

  IF NOT FOUND OR v_platform_user.role NOT IN ('platform_owner', 'saas_admin', 'finance') THEN
    RAISE EXCEPTION 'platform_financial_revocation_forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_conn
  FROM public.integration_connections
  WHERE id = p_connection_id
  FOR UPDATE;

  v_now := clock_timestamp();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'integration_connection_not_found' USING ERRCODE = 'P0002';
  END IF;

  v_before := jsonb_build_object(
    'financialEmergencyBlocked', v_conn.financial_emergency_blocked,
    'financialAuthState', v_conn.financial_auth_state,
    'financialApiAuthorized', v_conn.financial_api_authorized
  );

  PERFORM set_config('pedehub.skip_fin_deauth_trigger', '1', true);

  IF p_block THEN
    UPDATE public.integration_connections
    SET financial_emergency_blocked = true,
        financial_auth_state = 'blocked',
        financial_api_authorized = false,
        financial_api_revoked_at = v_now,
        financial_api_revoked_by_platform_user_id = v_platform_user.id,
        financial_api_revocation_reason = v_reason,
        updated_at = v_now
    WHERE id = v_conn.id;

    UPDATE public.marketplace_financial_sync_runs
    SET status = 'canceled',
        last_error_code = 'EMERGENCY_BLOCKED',
        last_error_message = v_reason,
        lease_token = NULL,
        lease_expires_at = NULL,
        next_retry_at = NULL,
        completed_at = v_now,
        updated_at = v_now
    WHERE connection_id = v_conn.id
      AND status IN ('pending', 'processing', 'failed');
  ELSE
    UPDATE public.integration_connections
    SET financial_emergency_blocked = false,
        financial_auth_state = CASE WHEN financial_api_authorized THEN 'authorized' ELSE 'not_enabled' END,
        updated_at = v_now
    WHERE id = v_conn.id;
  END IF;

  v_after := jsonb_build_object(
    'financialEmergencyBlocked', p_block,
    'financialAuthState', CASE WHEN p_block THEN 'blocked' ELSE 'not_enabled' END
  );

  INSERT INTO public.marketplace_financial_authorizations (
    tenant_id, store_id, connection_id, provider, action, contract_version,
    authorized_environment, authorized_external_store_id, authorized_app_id,
    external_evidence_ref, reason, actor_platform_user_id, actor_auth_user_id,
    correlation_id, previous_state, new_state, created_at
  ) VALUES (
    v_conn.tenant_id, v_conn.store_id, v_conn.id, '99food',
    CASE WHEN p_block THEN 'blocked' ELSE 'unblocked' END,
    COALESCE(v_conn.financial_contract_version, 'emergency-control'),
    v_conn.environment, v_conn.external_store_id, v_conn.financial_authorized_app_id,
    'platform-emergency-control', v_reason, v_platform_user.id, p_actor_auth_user_id,
    NULLIF(btrim(p_correlation_id), ''), v_before, v_after, v_now
  );

  RETURN jsonb_build_object(
    'connectionId', v_conn.id,
    'blocked', p_block,
    'updatedAt', v_now
  );
END;
$$;

-- ============================================================================
-- 10. Correções dos Relatórios Server-Side 99Food (Seção 12)
--     - Repasses filtrados pela janela de apuração OU withdraw_date (padrão 'either')
--     - Comparativo API x XLSX com GMV/Bruto + Base de Comissão + Taxas equivalentes
-- ============================================================================
DROP FUNCTION IF EXISTS public.get_99food_financial_reconciliation_summary(uuid, uuid, uuid, timestamptz, timestamptz, integer, text, date, date, boolean);

CREATE OR REPLACE FUNCTION public.get_99food_financial_reconciliation_summary(
  p_tenant_id uuid,
  p_store_id uuid,
  p_connection_id uuid DEFAULT NULL,
  p_start_ts timestamptz DEFAULT NULL,
  p_end_ts timestamptz DEFAULT NULL,
  p_order_type integer DEFAULT NULL,
  p_link_status text DEFAULT 'all',
  p_start_date date DEFAULT NULL,
  p_end_date date DEFAULT NULL,
  p_discrepancy_only boolean DEFAULT false,
  p_settlement_date_scope text DEFAULT 'either'
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_bills record;
  v_settlements record;
  v_scope text := COALESCE(NULLIF(btrim(p_settlement_date_scope), ''), 'either');
BEGIN
  SELECT
    count(*)::integer AS total_bills_count,
    count(*) FILTER (WHERE b.order_id IS NOT NULL)::integer AS linked_order_count,
    count(*) FILTER (WHERE b.order_id IS NULL AND b.order_type <> 5)::integer AS unlinked_order_count,
    count(*) FILTER (WHERE b.order_type = 5)::integer AS non_order_expense_count,
    COALESCE(sum(COALESCE(b.gmv_cents, b.meal_original_amount_cents, b.order_amount_cents)) FILTER (WHERE b.order_type = 1), 0)::bigint AS gross_sales_cents,
    COALESCE(sum(b.order_amount_cents), 0)::bigint AS gross_order_amount_cents,
    COALESCE(sum(b.commission_base_amount_cents), 0)::bigint AS api_commission_base_cents,
    COALESCE(sum(b.commission_amount_cents), 0)::bigint AS api_commission_cents,
    COALESCE(sum(
      b.shop_activity_outcome_cents
      + b.shop_activity_subsidy_cents
      + COALESCE(b.free_delivery_outcome_cents, 0)
      + COALESCE(b.free_delivery_subsidy_cents, 0)
      + COALESCE(b.commission_subsidy_amount_cents, 0)
    ), 0)::bigint AS discounts_and_subsidies_cents,
    COALESCE(sum(b.settlement_amount_cents) FILTER (WHERE b.order_type IN (2, 3, 4, 8, 9)), 0)::bigint AS refunds_and_adjustments_cents,
    COALESCE(sum(b.settlement_amount_cents), 0)::bigint AS api_settlement_net_cents,
    COALESCE(sum(b.settlement_amount_cents) FILTER (WHERE NOT EXISTS (
      SELECT 1
      FROM public.marketplace_financial_settlement_day_payments dp
      JOIN public.marketplace_financial_settlements s ON s.id = dp.settlement_id
      JOIN public.marketplace_financial_settlement_confirmations sc ON sc.settlement_id = s.id
      WHERE dp.tenant_id = b.tenant_id
        AND dp.store_id = b.store_id
        AND dp.day_payment_id = b.day_payment_id
    )), 0)::bigint AS api_unconfirmed_receivables_cents
  INTO v_bills
  FROM public.marketplace_financial_bill_entries b
  WHERE b.tenant_id = p_tenant_id
    AND b.store_id = p_store_id
    AND (p_connection_id IS NULL OR b.connection_id = p_connection_id)
    AND (p_start_ts IS NULL OR b.business_at >= p_start_ts)
    AND (p_end_ts IS NULL OR b.business_at <= p_end_ts)
    AND (p_order_type IS NULL OR b.order_type = p_order_type)
    AND (
      p_link_status = 'all'
      OR (p_link_status = 'linked' AND b.order_id IS NOT NULL)
      OR (p_link_status = 'unlinked' AND b.order_id IS NULL)
    );

  SELECT
    count(*)::integer AS settlements_total_count,
    COALESCE(sum(s.withdraw_amount_cents), 0)::bigint AS settlements_total_withdraw_cents,
    count(*) FILTER (
      WHERE s.has_composition_discrepancy = true
         OR s.provider_status = 'reconciliation_discrepancy'
         OR sc.status = 'post_confirm_divergence'
    )::integer AS settlements_discrepancy_count,
    count(sc.id)::integer AS confirmed_settlement_count,
    COALESCE(sum(sc.confirmed_amount_cents), 0)::bigint AS confirmed_bank_amount_cents,
    COALESCE(sum(s.withdraw_amount_cents) FILTER (WHERE sc.id IS NULL), 0)::bigint AS pending_confirmation_withdraw_cents
  INTO v_settlements
  FROM public.marketplace_financial_settlements s
  LEFT JOIN public.marketplace_financial_settlement_confirmations sc ON sc.settlement_id = s.id
  WHERE s.tenant_id = p_tenant_id
    AND s.store_id = p_store_id
    AND (p_connection_id IS NULL OR s.connection_id = p_connection_id)
    AND (
      (p_start_date IS NULL AND p_end_date IS NULL)
      OR (
        v_scope = 'withdraw_date'
        AND (p_start_date IS NULL OR s.withdraw_date >= p_start_date)
        AND (p_end_date IS NULL OR s.withdraw_date <= p_end_date)
      )
      OR (
        v_scope = 'settlement_window'
        AND (p_start_date IS NULL OR s.settle_end_date >= p_start_date)
        AND (p_end_date IS NULL OR s.settle_start_date <= p_end_date)
      )
      OR (
        v_scope NOT IN ('withdraw_date', 'settlement_window')
        AND (
          ((p_start_date IS NULL OR s.withdraw_date >= p_start_date) AND (p_end_date IS NULL OR s.withdraw_date <= p_end_date))
          OR ((p_start_date IS NULL OR s.settle_end_date >= p_start_date) AND (p_end_date IS NULL OR s.settle_start_date <= p_end_date))
        )
      )
    )
    AND (
      NOT COALESCE(p_discrepancy_only, false)
      OR s.has_composition_discrepancy = true
      OR s.provider_status = 'reconciliation_discrepancy'
      OR sc.status = 'post_confirm_divergence'
    );

  RETURN jsonb_build_object(
    'totalBillsCount', v_bills.total_bills_count,
    'linkedOrderCount', v_bills.linked_order_count,
    'unlinkedOrderCount', v_bills.unlinked_order_count,
    'nonOrderExpenseCount', v_bills.non_order_expense_count,
    'grossSalesCents', v_bills.gross_sales_cents,
    'grossOrderAmountCents', v_bills.gross_order_amount_cents,
    'apiCommissionBaseCents', v_bills.api_commission_base_cents,
    'apiCommissionCents', v_bills.api_commission_cents,
    'discountsAndSubsidiesCents', v_bills.discounts_and_subsidies_cents,
    'refundsAndAdjustmentsCents', v_bills.refunds_and_adjustments_cents,
    'apiReceivablesCents', v_bills.api_unconfirmed_receivables_cents,
    'apiSettlementNetCents', v_bills.api_settlement_net_cents,
    'settlementsTotalCount', v_settlements.settlements_total_count,
    'settlementsTotalWithdrawCents', v_settlements.settlements_total_withdraw_cents,
    'settlementsDiscrepancyCount', v_settlements.settlements_discrepancy_count,
    'confirmedSettlementCount', v_settlements.confirmed_settlement_count,
    'confirmedBankAmountCents', v_settlements.confirmed_bank_amount_cents,
    'pendingConfirmationWithdrawCents', v_settlements.pending_confirmation_withdraw_cents
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.get_99food_api_vs_xlsx_comparison(
  p_tenant_id uuid,
  p_store_id uuid,
  p_connection_id uuid DEFAULT NULL,
  p_start_ts timestamptz DEFAULT NULL,
  p_end_ts timestamptz DEFAULT NULL,
  p_start_date date DEFAULT NULL,
  p_end_date date DEFAULT NULL,
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_limit integer := GREATEST(1, LEAST(COALESCE(p_limit, 50), 200));
  v_offset integer := GREATEST(0, COALESCE(p_offset, 0));
  v_summary jsonb;
  v_items jsonb;
  v_incomplete_xlsx boolean := false;
  v_xlsx_statements_count integer := 0;
  v_overlapping_statements boolean := false;
  v_cov_start date;
  v_cov_end date;
BEGIN
  SELECT
    count(*)::integer,
    min(st.period_start),
    max(st.period_end)
  INTO v_xlsx_statements_count, v_cov_start, v_cov_end
  FROM public.marketplace_settlement_statements st
  WHERE st.tenant_id = p_tenant_id
    AND st.store_id = p_store_id
    AND st.provider = '99food'
    AND st.source = 'official_statement_import'
    AND st.trust_level IN ('user_uploaded_validated_layout', 'official_api', 'bank_receipt_verified')
    AND st.status IN ('imported', 'partially_reconciled', 'reconciled')
    AND (p_start_date IS NULL OR st.period_end IS NULL OR st.period_end >= p_start_date)
    AND (p_end_date IS NULL OR st.period_start IS NULL OR st.period_start <= p_end_date);

  IF v_xlsx_statements_count = 0 THEN
    v_incomplete_xlsx := true;
  ELSIF p_start_date IS NOT NULL AND p_end_date IS NOT NULL THEN
    IF v_cov_start IS NULL OR v_cov_end IS NULL OR v_cov_start > p_start_date OR v_cov_end < p_end_date THEN
      v_incomplete_xlsx := true;
    END IF;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.marketplace_settlement_statements s1
    JOIN public.marketplace_settlement_statements s2
      ON s1.tenant_id = s2.tenant_id
     AND s1.store_id = s2.store_id
     AND s1.provider = s2.provider
     AND s1.id < s2.id
    WHERE s1.tenant_id = p_tenant_id
      AND s1.store_id = p_store_id
      AND s1.provider = '99food'
      AND s1.source = 'official_statement_import'
      AND s2.source = 'official_statement_import'
      AND s1.status IN ('imported', 'partially_reconciled', 'reconciled')
      AND s2.status IN ('imported', 'partially_reconciled', 'reconciled')
      AND s1.period_start IS NOT NULL AND s1.period_end IS NOT NULL
      AND s2.period_start IS NOT NULL AND s2.period_end IS NOT NULL
      AND s1.period_start <= s2.period_end
      AND s2.period_start <= s1.period_end
  ) INTO v_overlapping_statements;

  WITH api_raw AS (
    SELECT
      CASE
        WHEN b.external_order_id IS NULL OR btrim(b.external_order_id) = ''
          THEN '__API_MISSING_ID__:' || b.id::text
        ELSE btrim(b.external_order_id)
      END AS match_key,
      (b.external_order_id IS NULL OR btrim(b.external_order_id) = '') AS missing_identity,
      b.*
    FROM public.marketplace_financial_bill_entries b
    WHERE b.tenant_id = p_tenant_id
      AND b.store_id = p_store_id
      AND (p_connection_id IS NULL OR b.connection_id = p_connection_id)
      AND (p_start_ts IS NULL OR b.business_at >= p_start_ts)
      AND (p_end_ts IS NULL OR b.business_at <= p_end_ts)
  ),
  api_orders AS (
    SELECT
      r.match_key,
      bool_or(r.missing_identity) AS api_missing_identity,
      bool_or(r.order_type = 5) AS api_has_non_order_type5,
      max(r.order_id::text)::uuid AS order_id,
      count(*)::integer AS api_event_count,
      max(r.revision)::integer AS max_api_revision,
      bool_or(r.revision > 1) AS has_api_revision,
      min(r.business_at) AS business_at,
      sum(COALESCE(r.gmv_cents, r.meal_original_amount_cents, r.order_amount_cents)) FILTER (WHERE r.order_type = 1)::bigint AS api_gross_cents,
      sum(r.commission_base_amount_cents) FILTER (WHERE r.order_type = 1)::bigint AS api_commission_base_cents,
      sum(abs(r.commission_amount_cents) + COALESCE(abs(r.pay_commission_amount_cents), 0)) FILTER (WHERE r.order_type = 1)::bigint AS api_fees_cents,
      sum(r.commission_amount_cents) FILTER (WHERE r.order_type = 1)::bigint AS api_commission_signed_cents,
      sum(r.settlement_amount_cents) FILTER (WHERE r.order_type = 1)::bigint AS api_sale_net_cents,
      sum(r.settlement_amount_cents) FILTER (WHERE r.order_type IN (2, 3, 4))::bigint AS api_refund_cents,
      sum(r.settlement_amount_cents) FILTER (WHERE r.order_type IN (8, 9))::bigint AS api_adjustment_cents,
      sum(r.settlement_amount_cents) FILTER (WHERE r.order_type IN (1, 2, 3, 4, 8, 9))::bigint AS api_net_cents
    FROM api_raw r
    GROUP BY r.match_key
  ),
  xlsx_eligible AS (
    SELECT
      CASE
        WHEN e.external_order_id IS NULL OR btrim(e.external_order_id) = ''
          THEN '__XLSX_MISSING_ID__:' || e.id::text
        ELSE btrim(e.external_order_id)
      END AS match_key,
      (e.external_order_id IS NULL OR btrim(e.external_order_id) = '') AS missing_identity,
      e.statement_id,
      e.order_id,
      e.component_type,
      e.amount_cents,
      e.document_revision,
      e.competence_at,
      raw_meta.metadata_sanitized
    FROM public.marketplace_effective_settlement_entries e
    LEFT JOIN public.marketplace_settlement_entries raw_meta
      ON raw_meta.id = e.id
    JOIN public.marketplace_settlement_statements st
      ON st.id = e.statement_id
     AND st.tenant_id = e.tenant_id
     AND st.store_id = e.store_id
    WHERE e.tenant_id = p_tenant_id
      AND e.store_id = p_store_id
      AND e.provider = '99food'
      AND e.source = 'official_statement_import'
      AND e.entry_trust_level IN ('user_uploaded_validated_layout', 'official_api', 'bank_receipt_verified')
      AND st.provider = '99food'
      AND st.source = 'official_statement_import'
      AND st.trust_level IN ('user_uploaded_validated_layout', 'official_api', 'bank_receipt_verified')
      AND st.status IN ('imported', 'partially_reconciled', 'reconciled')
      AND (p_start_date IS NULL OR st.period_end IS NULL OR st.period_end >= p_start_date)
      AND (p_end_date IS NULL OR st.period_start IS NULL OR st.period_start <= p_end_date)
      AND (
        (e.competence_at IS NOT NULL
          AND (p_start_ts IS NULL OR e.competence_at >= p_start_ts)
          AND (p_end_ts IS NULL OR e.competence_at <= p_end_ts))
        OR (e.competence_at IS NULL AND p_start_date IS NOT NULL AND p_end_date IS NOT NULL
            AND st.period_start IS NOT NULL AND st.period_end IS NOT NULL
            AND st.period_end >= p_start_date AND st.period_start <= p_end_date)
        OR (e.competence_at IS NULL AND p_start_ts IS NULL AND p_end_ts IS NULL)
      )
  ),
  xlsx_ambiguous_raw AS (
    SELECT btrim(raw_e.external_order_id) AS match_key
    FROM public.marketplace_settlement_entries raw_e
    JOIN public.marketplace_settlement_statements st
      ON st.id = raw_e.statement_id
     AND st.tenant_id = raw_e.tenant_id
     AND st.store_id = raw_e.store_id
    WHERE raw_e.tenant_id = p_tenant_id
      AND raw_e.store_id = p_store_id
      AND raw_e.provider = '99food'
      AND raw_e.is_effective = true
      AND raw_e.review_status <> 'verified'
      AND st.status IN ('imported', 'partially_reconciled', 'reconciled')
      AND raw_e.external_order_id IS NOT NULL
      AND btrim(raw_e.external_order_id) <> ''
    GROUP BY btrim(raw_e.external_order_id)
  ),
  xlsx_component_conflicts AS (
    SELECT xe.match_key
    FROM xlsx_eligible xe
    GROUP BY xe.match_key, xe.component_type
    HAVING count(DISTINCT xe.statement_id) > 1
  ),
  xlsx_orders AS (
    SELECT
      xe.match_key,
      bool_or(xe.missing_identity) AS xlsx_missing_identity,
      (xe.match_key IN (SELECT match_key FROM xlsx_ambiguous_raw)
        OR xe.match_key IN (SELECT match_key FROM xlsx_component_conflicts)) AS xlsx_ambiguous,
      count(DISTINCT xe.statement_id)::integer AS xlsx_statement_count,
      max(xe.order_id::text)::uuid AS order_id,
      count(*)::integer AS xlsx_entry_count,
      max(xe.document_revision)::integer AS max_doc_revision,
      min(xe.competence_at) AS competence_at,
      sum(xe.amount_cents) FILTER (WHERE xe.component_type = 'gross_sale')::bigint AS xlsx_gross_cents,
      max((xe.metadata_sanitized->>'commissionBaseCents')::bigint)
        FILTER (WHERE xe.metadata_sanitized ? 'commissionBaseCents')::bigint AS xlsx_commission_base_cents,
      sum(abs(xe.amount_cents)) FILTER (WHERE xe.component_type IN ('commission', 'service_fee', 'logistics_cost', 'payment_processing_fee'))::bigint AS xlsx_fees_cents,
      sum(xe.amount_cents) FILTER (WHERE xe.component_type = 'confirmed_payout')::bigint AS xlsx_confirmed_payout_cents,
      sum(xe.amount_cents) FILTER (WHERE xe.component_type = 'demonstrated_payout')::bigint AS xlsx_demonstrated_payout_cents,
      sum(xe.amount_cents) FILTER (WHERE xe.component_type = 'refund')::bigint AS xlsx_refund_cents,
      sum(xe.amount_cents) FILTER (WHERE xe.component_type = 'adjustment')::bigint AS xlsx_adjustment_cents
    FROM xlsx_eligible xe
    GROUP BY xe.match_key
  ),
  normalized_pairs AS (
    SELECT
      COALESCE(a.match_key, x.match_key) AS external_order_id,
      COALESCE(a.order_id, x.order_id) AS order_id,
      a.match_key IS NOT NULL AS in_api,
      x.match_key IS NOT NULL AS in_xlsx,
      COALESCE(a.api_event_count, 0) AS api_event_count,
      COALESCE(x.xlsx_entry_count, 0) AS xlsx_entry_count,
      COALESCE(a.has_api_revision, false) AS has_api_revision,
      COALESCE(a.max_api_revision, 0) AS max_api_revision,
      COALESCE(x.max_doc_revision, 0) AS max_doc_revision,
      a.api_gross_cents,
      a.api_commission_base_cents,
      a.api_fees_cents,
      a.api_commission_signed_cents,
      a.api_refund_cents,
      a.api_adjustment_cents,
      a.api_net_cents,
      x.xlsx_gross_cents,
      x.xlsx_commission_base_cents,
      x.xlsx_fees_cents,
      x.xlsx_refund_cents,
      x.xlsx_adjustment_cents,
      COALESCE(x.xlsx_confirmed_payout_cents, x.xlsx_demonstrated_payout_cents) AS xlsx_payout_cents,
      CASE
        WHEN x.match_key IS NULL THEN NULL::bigint
        ELSE COALESCE(x.xlsx_confirmed_payout_cents, x.xlsx_demonstrated_payout_cents, 0)
             + COALESCE(x.xlsx_refund_cents, 0)
             + COALESCE(x.xlsx_adjustment_cents, 0)
      END AS xlsx_net_cents,
      COALESCE(a.business_at, x.competence_at) AS event_at,
      COALESCE(a.api_missing_identity, false) AS api_missing_identity,
      COALESCE(x.xlsx_missing_identity, false) AS xlsx_missing_identity,
      COALESCE(a.api_has_non_order_type5, false) AS api_has_non_order_type5,
      COALESCE(x.xlsx_ambiguous, false) AS xlsx_ambiguous,
      COALESCE(x.xlsx_statement_count, 0) AS xlsx_statement_count
    FROM api_orders a
    FULL OUTER JOIN xlsx_orders x ON x.match_key = a.match_key
  ),
  classified AS (
    SELECT
      p.*,
      array_remove(ARRAY[
        CASE WHEN p.in_api AND p.in_xlsx AND p.api_gross_cents IS NOT NULL AND p.xlsx_gross_cents IS NULL THEN 'xlsx_gross_sale' END,
        CASE WHEN p.in_api AND p.in_xlsx AND p.api_fees_cents IS NOT NULL AND p.xlsx_fees_cents IS NULL THEN 'xlsx_fees' END,
        CASE WHEN p.in_api AND p.in_xlsx AND p.api_fees_cents IS NULL AND p.xlsx_fees_cents IS NOT NULL THEN 'api_fees' END,
        CASE WHEN p.in_api AND p.in_xlsx AND p.api_refund_cents IS NOT NULL AND p.xlsx_refund_cents IS NULL THEN 'xlsx_refund' END,
        CASE WHEN p.in_api AND p.in_xlsx AND p.api_refund_cents IS NULL AND p.xlsx_refund_cents IS NOT NULL THEN 'api_refund' END,
        CASE WHEN p.in_api AND p.in_xlsx AND p.api_adjustment_cents IS NOT NULL AND p.xlsx_adjustment_cents IS NULL THEN 'xlsx_adjustment' END,
        CASE WHEN p.in_api AND p.in_xlsx AND p.api_adjustment_cents IS NULL AND p.xlsx_adjustment_cents IS NOT NULL THEN 'api_adjustment' END
      ], NULL)::text[] AS missing_components,
      CASE
        WHEN p.api_missing_identity OR p.xlsx_missing_identity THEN 'missing_external_identity'
        WHEN p.api_has_non_order_type5 THEN 'non_order_type5_event'
        WHEN p.xlsx_ambiguous THEN 'multiple_or_unverified_xlsx_statements'
        ELSE NULL
      END AS ambiguity_reason,
      CASE
        WHEN p.order_id IS NOT NULL THEN 'linked'
        WHEN p.api_has_non_order_type5 THEN 'non_order_type5'
        WHEN p.in_api THEN 'missing_internal_order'
        ELSE 'xlsx_only'
      END AS link_diagnosis,
      CASE
        WHEN p.api_missing_identity OR p.xlsx_missing_identity OR p.api_has_non_order_type5 OR p.xlsx_ambiguous
          THEN 'ambiguous_correlation'
        WHEN p.in_api AND NOT p.in_xlsx THEN 'api_only'
        WHEN NOT p.in_api AND p.in_xlsx THEN 'xlsx_only'
        WHEN (p.api_net_cents IS DISTINCT FROM p.xlsx_net_cents)
          OR (p.api_fees_cents IS NOT NULL AND p.xlsx_fees_cents IS NOT NULL AND p.api_fees_cents IS DISTINCT FROM p.xlsx_fees_cents)
          OR (p.api_gross_cents IS NOT NULL AND p.xlsx_gross_cents IS NOT NULL AND p.api_gross_cents IS DISTINCT FROM p.xlsx_gross_cents)
          OR (p.api_refund_cents IS DISTINCT FROM p.xlsx_refund_cents)
          OR (p.api_adjustment_cents IS DISTINCT FROM p.xlsx_adjustment_cents)
          THEN 'monetary_divergence'
        ELSE 'matched'
      END AS comparison_status,
      (COALESCE(p.api_net_cents, 0) - COALESCE(p.xlsx_net_cents, 0))::bigint AS net_delta_cents,
      CASE
        WHEN p.api_fees_cents IS NOT NULL AND p.xlsx_fees_cents IS NOT NULL
          THEN (p.api_fees_cents - p.xlsx_fees_cents)::bigint
        ELSE NULL::bigint
      END AS fees_delta_cents,
      CASE
        WHEN p.api_commission_base_cents IS NOT NULL AND p.xlsx_commission_base_cents IS NOT NULL
          THEN (p.api_commission_base_cents - p.xlsx_commission_base_cents)::bigint
        ELSE NULL::bigint
      END AS commission_base_delta_cents
    FROM normalized_pairs p
  )
  SELECT
    jsonb_build_object(
      'totalCount', (SELECT count(*)::integer FROM classified),
      'matchedCount', (SELECT count(*)::integer FROM classified WHERE comparison_status = 'matched'),
      'monetaryDivergenceCount', (SELECT count(*)::integer FROM classified WHERE comparison_status = 'monetary_divergence'),
      'apiOnlyCount', (SELECT count(*)::integer FROM classified WHERE comparison_status = 'api_only'),
      'xlsxOnlyCount', (SELECT count(*)::integer FROM classified WHERE comparison_status = 'xlsx_only'),
      'ambiguousCorrelationCount', (SELECT count(*)::integer FROM classified WHERE comparison_status = 'ambiguous_correlation'),
      'unlinkedOrderCount', (SELECT count(*)::integer FROM classified WHERE order_id IS NULL),
      'revisedApiOrdersCount', (SELECT count(*)::integer FROM classified WHERE has_api_revision),
      'totalApiNetCents', (SELECT COALESCE(sum(api_net_cents), 0)::bigint FROM classified WHERE comparison_status <> 'ambiguous_correlation'),
      'totalXlsxNetCents', (SELECT COALESCE(sum(xlsx_net_cents), 0)::bigint FROM classified WHERE comparison_status <> 'ambiguous_correlation'),
      'totalDeltaCents', (SELECT COALESCE(sum(net_delta_cents), 0)::bigint FROM classified WHERE comparison_status <> 'ambiguous_correlation'),
      'xlsxStatementsCount', v_xlsx_statements_count,
      'overlappingXlsxStatements', v_overlapping_statements,
      'incompleteXlsxPeriod', v_incomplete_xlsx
    ),
    COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'externalOrderId', c.external_order_id,
        'orderId', c.order_id,
        'comparisonStatus', c.comparison_status,
        'inApi', c.in_api,
        'inXlsx', c.in_xlsx,
        'apiEventCount', c.api_event_count,
        'xlsxEntryCount', c.xlsx_entry_count,
        'hasApiRevision', c.has_api_revision,
        'maxApiRevision', c.max_api_revision,
        'maxDocRevision', c.max_doc_revision,
        'apiGrossCents', c.api_gross_cents,
        'apiCommissionBaseCents', c.api_commission_base_cents,
        'apiFeesCents', c.api_fees_cents,
        'apiCommissionCents', COALESCE(c.api_commission_signed_cents, 0),
        'apiRefundCents', c.api_refund_cents,
        'apiAdjustmentCents', c.api_adjustment_cents,
        'apiNetCents', COALESCE(c.api_net_cents, 0),
        'xlsxGrossCents', c.xlsx_gross_cents,
        'xlsxCommissionBaseCents', c.xlsx_commission_base_cents,
        'xlsxFeesCents', c.xlsx_fees_cents,
        'xlsxRefundCents', c.xlsx_refund_cents,
        'xlsxAdjustmentCents', c.xlsx_adjustment_cents,
        'xlsxNetCents', COALESCE(c.xlsx_net_cents, 0),
        'netDeltaCents', c.net_delta_cents,
        'feesDeltaCents', c.fees_delta_cents,
        'commissionBaseDeltaCents', c.commission_base_delta_cents,
        'missingComponents', c.missing_components,
        'ambiguityReason', c.ambiguity_reason,
        'linkDiagnosis', c.link_diagnosis,
        'eventAt', c.event_at
      ))
      FROM (
        SELECT *
        FROM classified
        ORDER BY (comparison_status IN ('monetary_divergence', 'ambiguous_correlation')) DESC,
                 event_at DESC NULLS LAST,
                 external_order_id ASC
        LIMIT v_limit OFFSET v_offset
      ) c
    ), '[]'::jsonb)
  INTO v_summary, v_items;

  RETURN jsonb_build_object(
    'summary', v_summary,
    'items', v_items,
    'limit', v_limit,
    'offset', v_offset
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.update_marketplace_settlement_entry_evidence(
  p_tenant_id uuid,
  p_store_id uuid,
  p_entry_id uuid,
  p_evidence_json jsonb DEFAULT NULL,
  p_competence_at timestamptz DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.marketplace_settlement_entries
  SET metadata_sanitized = COALESCE(p_evidence_json, metadata_sanitized),
      competence_at = COALESCE(p_competence_at, competence_at)
  WHERE id = p_entry_id
    AND tenant_id = p_tenant_id
    AND store_id = p_store_id;
END;
$$;

-- Permissões estritas nas funções SECURITY DEFINER
REVOKE ALL ON FUNCTION
  public.enforce_finance_ledger_tx_immutability(),
  public.verify_finance_ledger_tx_balanced(),
  public.post_finance_ledger_transaction(uuid, uuid, text, text, text, uuid, uuid, bigint, date, date, text, text, uuid, text, uuid, jsonb, uuid),
  public.reverse_finance_ledger_transaction(uuid, uuid, uuid, text, date, uuid, text, uuid),
  public.compute_finance_account_balances(uuid, uuid),
  public.settle_courier_cash_batch(uuid, uuid, uuid, text, uuid[], bigint, uuid, date, text, uuid, uuid, text),
  public.self_authorize_99food_financial_connection(uuid, uuid, uuid, uuid, text, text, jsonb, text),
  public.admin_set_99food_financial_block(uuid, boolean, text, uuid, uuid, text),
  public.get_99food_financial_reconciliation_summary(uuid, uuid, uuid, timestamptz, timestamptz, integer, text, date, date, boolean, text),
  public.get_99food_api_vs_xlsx_comparison(uuid, uuid, uuid, timestamptz, timestamptz, date, date, integer, integer),
  public.update_marketplace_settlement_entry_evidence(uuid, uuid, uuid, jsonb, timestamptz)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.post_finance_ledger_transaction(uuid, uuid, text, text, text, uuid, uuid, bigint, date, date, text, text, uuid, text, uuid, jsonb, uuid),
  public.reverse_finance_ledger_transaction(uuid, uuid, uuid, text, date, uuid, text, uuid),
  public.compute_finance_account_balances(uuid, uuid),
  public.settle_courier_cash_batch(uuid, uuid, uuid, text, uuid[], bigint, uuid, date, text, uuid, uuid, text),
  public.self_authorize_99food_financial_connection(uuid, uuid, uuid, uuid, text, text, jsonb, text),
  public.admin_set_99food_financial_block(uuid, boolean, text, uuid, uuid, text),
  public.get_99food_financial_reconciliation_summary(uuid, uuid, uuid, timestamptz, timestamptz, integer, text, date, date, boolean, text),
  public.get_99food_api_vs_xlsx_comparison(uuid, uuid, uuid, timestamptz, timestamptz, date, date, integer, integer),
  public.update_marketplace_settlement_entry_evidence(uuid, uuid, uuid, jsonb, timestamptz)
TO service_role;

COMMIT;
