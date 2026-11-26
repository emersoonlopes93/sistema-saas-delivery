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

CREATE OR REPLACE FUNCTION public.enforce_finance_bank_account_invariants()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_old_group text;
  v_new_group text;
BEGIN
  IF OLD.opening_balance_audited_at IS NOT NULL
     OR EXISTS (SELECT 1 FROM public.finance_ledger_entries e WHERE e.account_id = OLD.id) THEN
    IF NEW.opening_balance_cents IS DISTINCT FROM OLD.opening_balance_cents
       OR NEW.opening_balance_audited_at IS DISTINCT FROM OLD.opening_balance_audited_at
       OR NEW.opening_balance_audited_by_user_id IS DISTINCT FROM OLD.opening_balance_audited_by_user_id THEN
      RAISE EXCEPTION 'opening_balance_immutable' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF NEW.canonical_type IS DISTINCT FROM OLD.canonical_type THEN
    v_old_group := CASE
      WHEN OLD.canonical_type IN ('cash_register', 'bank_account', 'digital_wallet') THEN 'liquid'
      WHEN OLD.canonical_type IN ('marketplace_receivable', 'gateway_receivable', 'acquirer_receivable') THEN 'receivable'
      ELSE 'transit'
    END;
    v_new_group := CASE
      WHEN NEW.canonical_type IN ('cash_register', 'bank_account', 'digital_wallet') THEN 'liquid'
      WHEN NEW.canonical_type IN ('marketplace_receivable', 'gateway_receivable', 'acquirer_receivable') THEN 'receivable'
      ELSE 'transit'
    END;
    IF v_old_group <> v_new_group THEN
      RAISE EXCEPTION 'account_type_reclassification_forbidden' USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trigger_finance_bank_accounts_invariants ON public.finance_bank_accounts;
CREATE TRIGGER trigger_finance_bank_accounts_invariants
  BEFORE UPDATE ON public.finance_bank_accounts
  FOR EACH ROW EXECUTE FUNCTION public.enforce_finance_bank_account_invariants();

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
  semantic_key text NULL CHECK (semantic_key IS NULL OR char_length(btrim(semantic_key)) BETWEEN 3 AND 200),
  request_hash text NOT NULL CHECK (char_length(request_hash) = 64),
  locked_for_entries boolean NOT NULL DEFAULT false,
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

CREATE UNIQUE INDEX IF NOT EXISTS uq_finance_ledger_semantic_key
  ON public.finance_ledger_transactions (tenant_id, store_id, semantic_key)
  WHERE semantic_key IS NOT NULL;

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
    IF current_setting('pedehub.allow_ledger_lock_seal', true) = '1'
       AND OLD.locked_for_entries = false
       AND NEW.locked_for_entries = true
       AND OLD.status = NEW.status
       AND OLD.amount_cents = NEW.amount_cents
       AND OLD.idempotency_key = NEW.idempotency_key
       AND OLD.semantic_key IS NOT DISTINCT FROM NEW.semantic_key
       AND OLD.entry_kind = NEW.entry_kind THEN
      RETURN NEW;
    END IF;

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

CREATE OR REPLACE FUNCTION public.enforce_finance_ledger_entry_insert_lock()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_locked boolean;
BEGIN
  SELECT locked_for_entries INTO v_locked
  FROM public.finance_ledger_transactions
  WHERE id = NEW.transaction_id
    AND tenant_id = NEW.tenant_id
    AND store_id = NEW.store_id;

  IF NOT FOUND OR v_locked IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'finance_ledger_transaction_locked' USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trigger_finance_ledger_entries_block_post_seal ON public.finance_ledger_entries;
CREATE TRIGGER trigger_finance_ledger_entries_block_post_seal
  BEFORE INSERT ON public.finance_ledger_entries
  FOR EACH ROW EXECUTE FUNCTION public.enforce_finance_ledger_entry_insert_lock();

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
  payment_confirmed_at timestamptz NULL,
  payment_evidence_ref text NULL CHECK (payment_evidence_ref IS NULL OR char_length(payment_evidence_ref) <= 200),
  ledger_transaction_id uuid NULL,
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
  p_reversal_of_id uuid DEFAULT NULL,
  p_semantic_key text DEFAULT NULL,
  p_allow_negative_balance boolean DEFAULT false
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
  v_inactive_count integer;
  v_item jsonb;
  v_acc_id uuid;
  v_acc_rec record;
  v_nom_code text;
  v_side text;
  v_amt bigint;
  v_bucket text;
  v_rev_impact boolean;
  v_exp_impact boolean;
  v_sem_key text := NULLIF(btrim(p_semantic_key), '');
  v_projected_after bigint;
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
  IF v_sem_key IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('sem:' || p_tenant_id::text || ':' || p_store_id::text || ':' || v_sem_key, 0)
    );
  END IF;

  SELECT * INTO v_existing
  FROM public.finance_ledger_transactions
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND (
      idempotency_key = p_idempotency_key
      OR (v_sem_key IS NOT NULL AND semantic_key = v_sem_key)
    )
  ORDER BY (idempotency_key = p_idempotency_key) DESC
  LIMIT 1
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

  PERFORM public.assert_finance_ledger_store_posting_enabled(p_tenant_id, p_store_id);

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
    SELECT count(*)::integer,
           count(*) FILTER (WHERE active IS DISTINCT FROM true)::integer
    INTO v_locked_count, v_inactive_count
    FROM (
      SELECT id, active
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
    IF p_entry_kind <> 'refund_reversal' AND p_reversal_of_id IS NULL AND v_inactive_count > 0 THEN
      RAISE EXCEPTION 'finance_account_archived' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  v_now := clock_timestamp();

  INSERT INTO public.finance_ledger_transactions (
    tenant_id, store_id, entry_kind, status, origin_domain, origin_entity_id,
    from_account_id, to_account_id, amount_cents, currency,
    competence_date, effective_date, reason, reference,
    idempotency_key, semantic_key, request_hash, locked_for_entries,
    reversal_of_transaction_id, actor_user_id, posted_at, created_at
  ) VALUES (
    p_tenant_id, p_store_id, p_entry_kind, 'posted', p_origin_domain, p_origin_entity_id,
    p_from_account_id, p_to_account_id, p_amount_cents, 'BRL',
    p_competence_date, p_effective_date, p_reason, p_reference,
    p_idempotency_key, v_sem_key, p_request_hash, false,
    p_reversal_of_id, p_actor_user_id, v_now, v_now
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

    IF v_acc_id IS NOT NULL THEN
      SELECT canonical_type, opening_balance_cents INTO v_acc_rec
      FROM public.finance_bank_accounts
      WHERE id = v_acc_id AND tenant_id = p_tenant_id AND store_id = p_store_id;

      IF v_acc_rec.canonical_type IN ('marketplace_receivable', 'gateway_receivable', 'acquirer_receivable')
         AND v_bucket <> 'projected' THEN
        RAISE EXCEPTION 'incompatible_account_bucket' USING ERRCODE = '22023';
      END IF;
      IF v_acc_rec.canonical_type IN ('in_transit', 'courier_cash')
         AND v_bucket <> 'in_transit' THEN
        RAISE EXCEPTION 'incompatible_account_bucket' USING ERRCODE = '22023';
      END IF;
      IF v_acc_rec.canonical_type IN ('cash_register', 'bank_account', 'digital_wallet')
         AND v_bucket NOT IN ('available', 'blocked') THEN
        RAISE EXCEPTION 'incompatible_account_bucket' USING ERRCODE = '22023';
      END IF;

      IF NOT p_allow_negative_balance
         AND p_reversal_of_id IS NULL
         AND v_side = 'credit'
         AND v_acc_rec.canonical_type IN ('cash_register', 'bank_account', 'digital_wallet')
         AND v_bucket = 'available' THEN
        SELECT
          (CASE WHEN v_bucket = 'available' THEN COALESCE(v_acc_rec.opening_balance_cents, 0) ELSE 0 END)
          + COALESCE(SUM(e.signed_delta_cents), 0) - v_amt
        INTO v_projected_after
        FROM public.finance_ledger_entries e
        WHERE e.tenant_id = p_tenant_id
          AND e.store_id = p_store_id
          AND e.account_id = v_acc_id
          AND e.balance_bucket = 'available';

        IF v_projected_after < 0 THEN
          RAISE EXCEPTION 'negative_balance_not_allowed' USING ERRCODE = 'P0001';
        END IF;
      END IF;

      IF p_entry_kind = 'settlement_liquidation'
         AND p_reversal_of_id IS NULL
         AND v_side = 'credit'
         AND v_acc_rec.canonical_type IN ('marketplace_receivable', 'gateway_receivable', 'acquirer_receivable')
         AND v_bucket = 'projected' THEN
        SELECT COALESCE(SUM(e.signed_delta_cents), 0) - v_amt
        INTO v_projected_after
        FROM public.finance_ledger_entries e
        WHERE e.tenant_id = p_tenant_id
          AND e.store_id = p_store_id
          AND e.account_id = v_acc_id
          AND e.balance_bucket = 'projected';

        IF v_projected_after < 0 THEN
          RAISE EXCEPTION 'insufficient_recognized_receivable_balance' USING ERRCODE = 'P0001';
        END IF;
      END IF;
    END IF;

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

  PERFORM set_config('pedehub.allow_ledger_lock_seal', '1', true);
  UPDATE public.finance_ledger_transactions
  SET locked_for_entries = true
  WHERE id = v_tx_id;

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

  PERFORM public.assert_finance_ledger_store_posting_enabled(p_tenant_id, p_store_id);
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
    v_orig.id,
    'rev:' || v_orig.id::text,
    true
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

DROP FUNCTION IF EXISTS public.settle_courier_cash_batch(uuid, uuid, uuid, text, uuid[], bigint, uuid, date, text, uuid, uuid, text);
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
  p_request_hash text,
  p_post_to_ledger boolean DEFAULT false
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

  IF p_post_to_ledger AND p_received_total_cents > 0 THEN
    PERFORM public.assert_finance_ledger_store_posting_enabled(p_tenant_id, p_store_id);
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
      p_idempotency_key,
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
      ),
      NULL,
      'courier_batch:' || (
        SELECT string_agg(x::text, ',' ORDER BY x ASC)
        FROM unnest(p_holding_ids) AS x
      ),
      false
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
  IF COALESCE(p_verified_evidence->>'externalVerified', 'false') <> 'true'
     OR v_conn.financial_auth_state <> 'verifying'
     OR v_conn.financial_verification_attempt_id IS NULL
     OR v_conn.financial_verification_expires_at IS NULL
     OR v_conn.financial_verification_expires_at < v_now
     OR NULLIF(btrim(p_verified_evidence->>'attemptId'), '') IS DISTINCT FROM v_conn.financial_verification_attempt_id::text THEN
    RAISE EXCEPTION 'external_financial_verification_required' USING ERRCODE = 'P0001';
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
        WHEN (p.api_gross_cents IS NOT NULL AND p.xlsx_gross_cents IS NULL)
          OR (p.api_gross_cents IS NULL AND p.xlsx_gross_cents IS NOT NULL)
          OR (p.api_fees_cents IS NOT NULL AND p.xlsx_fees_cents IS NULL)
          OR (p.api_fees_cents IS NULL AND p.xlsx_fees_cents IS NOT NULL)
          OR (p.api_refund_cents IS NOT NULL AND p.xlsx_refund_cents IS NULL)
          OR (p.api_refund_cents IS NULL AND p.xlsx_refund_cents IS NOT NULL)
          OR (p.api_adjustment_cents IS NOT NULL AND p.xlsx_adjustment_cents IS NULL)
          OR (p.api_adjustment_cents IS NULL AND p.xlsx_adjustment_cents IS NOT NULL)
          THEN 'incomplete_components'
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

-- ============================================================================
-- 12. Política de Rollout do Ledger por Loja + RPCs Atômicas de Revisão Final
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.finance_ledger_rollout_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  ledger_posting_enabled boolean NOT NULL DEFAULT false,
  allow_manual_in_shadow boolean NOT NULL DEFAULT false,
  allow_negative_cash_balance boolean NOT NULL DEFAULT false,
  activated_at timestamptz NULL,
  activated_by_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  notes text NULL CHECK (notes IS NULL OR char_length(notes) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  UNIQUE (tenant_id, store_id)
);

ALTER TABLE public.finance_ledger_rollout_policies ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.finance_ledger_rollout_policies FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.finance_ledger_rollout_policies TO service_role;

DROP POLICY IF EXISTS finance_ledger_rollout_tenant_select ON public.finance_ledger_rollout_policies;
CREATE POLICY finance_ledger_rollout_tenant_select ON public.finance_ledger_rollout_policies
  FOR SELECT TO authenticated USING (private.is_tenant_member(tenant_id));

CREATE TABLE IF NOT EXISTS public.finance_ledger_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  semantic_key text NOT NULL,
  idempotency_key uuid NOT NULL,
  entry_kind text NOT NULL,
  origin_domain text NOT NULL,
  origin_entity_id text NOT NULL,
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'posted', 'failed_blocked', 'dead_letter')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error text NULL,
  ledger_transaction_id uuid NULL REFERENCES public.finance_ledger_transactions(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  UNIQUE (tenant_id, store_id, semantic_key)
);

ALTER TABLE public.finance_ledger_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.finance_ledger_outbox FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.finance_ledger_outbox TO service_role;

DROP POLICY IF EXISTS finance_ledger_outbox_tenant_select ON public.finance_ledger_outbox;
CREATE POLICY finance_ledger_outbox_tenant_select ON public.finance_ledger_outbox
  FOR SELECT TO authenticated USING (private.is_tenant_member(tenant_id));

CREATE OR REPLACE FUNCTION public.assert_finance_ledger_store_posting_enabled(
  p_tenant_id uuid,
  p_store_id uuid
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_enabled boolean;
BEGIN
  SELECT ledger_posting_enabled INTO v_enabled
  FROM public.finance_ledger_rollout_policies
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
  FOR SHARE;

  IF NOT FOUND OR v_enabled IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'finance_ledger_posting_disabled_for_store' USING ERRCODE = '42501';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.reconcile_finance_account_statement(
  p_tenant_id uuid,
  p_store_id uuid,
  p_account_id uuid,
  p_statement_date date,
  p_statement_balance_cents bigint,
  p_create_adjustment_if_divergent boolean,
  p_notes text,
  p_actor_user_id uuid,
  p_idempotency_key uuid,
  p_request_hash text,
  p_allow_negative_balance boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_existing public.finance_account_reconciliations%ROWTYPE;
  v_acc public.finance_bank_accounts%ROWTYPE;
  v_bucket text;
  v_opening_eff bigint := 0;
  v_ledger_eff bigint := 0;
  v_computed_cents bigint;
  v_diff bigint;
  v_adj_tx_id uuid := NULL;
  v_adj_idemp uuid;
  v_recon_id uuid;
  v_now timestamptz := clock_timestamp();
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'ledger_idempotency_key_required' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('recon:' || p_tenant_id::text || ':' || p_store_id::text || ':' || p_idempotency_key::text, 0)
  );

  SELECT * INTO v_existing
  FROM public.finance_account_reconciliations
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND idempotency_key = p_idempotency_key
  FOR UPDATE;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'replayed', true,
      'reconciliationId', v_existing.id,
      'statementBalanceCents', v_existing.statement_balance_cents,
      'computedBalanceCents', v_existing.computed_balance_cents,
      'differenceCents', v_existing.difference_cents,
      'adjustmentTransactionId', v_existing.adjustment_transaction_id
    );
  END IF;

  SELECT * INTO v_acc
  FROM public.finance_bank_accounts
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND id = p_account_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'finance_account_not_found_for_store' USING ERRCODE = 'P0002';
  END IF;
  IF v_acc.active IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'finance_account_archived' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_existing
  FROM public.finance_account_reconciliations
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND account_id = p_account_id
    AND statement_date = p_statement_date
    AND statement_balance_cents = p_statement_balance_cents
    AND difference_cents <> 0
    AND adjustment_transaction_id IS NOT NULL
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'replayed', true,
      'reconciliationId', v_existing.id,
      'statementBalanceCents', v_existing.statement_balance_cents,
      'computedBalanceCents', v_existing.computed_balance_cents,
      'differenceCents', v_existing.difference_cents,
      'adjustmentTransactionId', v_existing.adjustment_transaction_id
    );
  END IF;

  v_bucket := CASE
    WHEN v_acc.canonical_type IN ('marketplace_receivable', 'gateway_receivable', 'acquirer_receivable') THEN 'projected'
    WHEN v_acc.canonical_type IN ('in_transit', 'courier_cash') THEN 'in_transit'
    ELSE 'available'
  END;

  IF NOT p_allow_negative_balance
     AND v_acc.canonical_type IN ('cash_register', 'bank_account', 'digital_wallet')
     AND p_statement_balance_cents < 0 THEN
    RAISE EXCEPTION 'negative_balance_not_allowed' USING ERRCODE = 'P0001';
  END IF;

  IF v_acc.opening_balance_audited_at IS NULL
     OR (v_acc.opening_balance_audited_at AT TIME ZONE 'UTC')::date <= p_statement_date THEN
    v_opening_eff := COALESCE(v_acc.opening_balance_cents, 0);
  END IF;

  SELECT COALESCE(SUM(e.signed_delta_cents), 0)::bigint
  INTO v_ledger_eff
  FROM public.finance_ledger_entries e
  JOIN public.finance_ledger_transactions t
    ON t.id = e.transaction_id
   AND t.tenant_id = e.tenant_id
   AND t.store_id = e.store_id
  WHERE e.tenant_id = p_tenant_id
    AND e.store_id = p_store_id
    AND e.account_id = p_account_id
    AND e.balance_bucket = v_bucket
    AND t.effective_date <= p_statement_date;

  v_computed_cents := v_opening_eff + v_ledger_eff;
  v_diff := p_statement_balance_cents - v_computed_cents;

  IF p_create_adjustment_if_divergent AND v_diff <> 0 THEN
    v_adj_idemp := (
      substr(md5('adj:' || p_account_id::text || ':' || p_idempotency_key::text), 1, 8) || '-' ||
      substr(md5('adj:' || p_account_id::text || ':' || p_idempotency_key::text), 9, 4) || '-4' ||
      substr(md5('adj:' || p_account_id::text || ':' || p_idempotency_key::text), 14, 3) || '-a' ||
      substr(md5('adj:' || p_account_id::text || ':' || p_idempotency_key::text), 18, 3) || '-' ||
      substr(md5('adj:' || p_account_id::text || ':' || p_idempotency_key::text), 21, 12)
    )::uuid;

    SELECT (public.post_finance_ledger_transaction(
      p_tenant_id,
      p_store_id,
      'manual_adjustment',
      'account_reconciliation',
      p_account_id::text || ':' || p_statement_date::text,
      CASE WHEN v_diff > 0 THEN NULL ELSE p_account_id END,
      CASE WHEN v_diff > 0 THEN p_account_id ELSE NULL END,
      abs(v_diff),
      p_statement_date,
      p_statement_date,
      'Ajuste de conciliação de extrato (' || p_statement_date::text || '): ' || COALESCE(NULLIF(btrim(p_notes), ''), 'diferença de conferência'),
      'recon:' || p_account_id::text || ':' || p_statement_date::text,
      v_adj_idemp,
      p_request_hash,
      p_actor_user_id,
      jsonb_build_array(
        jsonb_build_object(
          'accountId', p_account_id,
          'entrySide', CASE WHEN v_diff > 0 THEN 'debit' ELSE 'credit' END,
          'amountCents', abs(v_diff),
          'balanceBucket', v_bucket,
          'isRevenueImpact', false,
          'isExpenseImpact', false
        ),
        jsonb_build_object(
          'nominalCode', 'ADJUSTMENT_CONTRA',
          'entrySide', CASE WHEN v_diff > 0 THEN 'credit' ELSE 'debit' END,
          'amountCents', abs(v_diff),
          'balanceBucket', v_bucket,
          'isRevenueImpact', false,
          'isExpenseImpact', false
        )
      ),
      NULL,
      'acct_recon_adj:' || p_account_id::text || ':' || p_idempotency_key::text,
      p_allow_negative_balance
    )->>'transactionId')::uuid INTO v_adj_tx_id;
  END IF;

  INSERT INTO public.finance_account_reconciliations (
    tenant_id, store_id, account_id, statement_date,
    statement_balance_cents, computed_balance_cents, difference_cents,
    adjustment_transaction_id, notes, reconciled_by_user_id, idempotency_key, created_at
  ) VALUES (
    p_tenant_id, p_store_id, p_account_id, p_statement_date,
    p_statement_balance_cents, v_computed_cents, v_diff,
    v_adj_tx_id, NULLIF(btrim(p_notes), ''), p_actor_user_id, p_idempotency_key, v_now
  )
  RETURNING id INTO v_recon_id;

  UPDATE public.finance_bank_accounts
  SET last_reconciled_at = v_now,
      last_reconciled_balance_cents = p_statement_balance_cents,
      updated_at = v_now
  WHERE id = p_account_id
    AND tenant_id = p_tenant_id
    AND store_id = p_store_id;

  RETURN jsonb_build_object(
    'replayed', false,
    'reconciliationId', v_recon_id,
    'statementBalanceCents', p_statement_balance_cents,
    'computedBalanceCents', v_computed_cents,
    'differenceCents', v_diff,
    'adjustmentTransactionId', v_adj_tx_id
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.upsert_order_payment_allocations_atomic(
  p_tenant_id uuid,
  p_store_id uuid,
  p_order_id uuid,
  p_actor_user_id uuid,
  p_allocations jsonb,
  p_post_to_ledger boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_existing_posted integer;
  v_sum bigint := 0;
  v_idx integer := 0;
  v_item jsonb;
  v_alloc_id uuid;
  v_status text;
  v_confirmed boolean;
  v_evidence text;
  v_routed_acc uuid;
  v_timing text;
  v_resp text;
  v_is_adv boolean;
  v_amt bigint;
  v_bucket text;
  v_tx_id uuid;
  v_idemp uuid;
  v_now timestamptz := clock_timestamp();
  v_result jsonb := '[]'::jsonb;
BEGIN
  SELECT * INTO v_order
  FROM public.orders
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'order_not_found' USING ERRCODE = 'P0002';
  END IF;

  SELECT count(*)::integer INTO v_existing_posted
  FROM public.order_payment_allocations
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND order_id = p_order_id
    AND ledger_transaction_id IS NOT NULL;

  IF v_existing_posted > 0 THEN
    RAISE EXCEPTION 'order_allocation_already_posted_to_ledger' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(SUM((x->>'amountCents')::bigint), 0)
  INTO v_sum
  FROM jsonb_array_elements(p_allocations) AS x;

  IF v_sum <> v_order.total_cents THEN
    RAISE EXCEPTION 'order_allocations_sum_mismatch' USING ERRCODE = '22023';
  END IF;

  DELETE FROM public.order_payment_allocations
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND order_id = p_order_id;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_allocations)
  LOOP
    v_idx := v_idx + 1;
    v_amt := (v_item->>'amountCents')::bigint;
    v_is_adv := COALESCE((v_item->>'isAdvancePayment')::boolean, false);
    v_confirmed := COALESCE((v_item->>'paymentConfirmed')::boolean, false);
    v_evidence := NULLIF(btrim(v_item->>'paymentEvidenceRef'), '');
    v_routed_acc := NULLIF(v_item->>'routedAccountId', '')::uuid;
    v_timing := COALESCE(NULLIF(btrim(v_item->>'paymentTiming'), ''), 'immediate_counter');
    v_resp := COALESCE(NULLIF(btrim(v_item->>'collectionResponsibility'), ''), 'store');

    -- Nunca considerar pago apenas por isAdvancePayment=true; exige confirmação + evidência
    IF v_confirmed AND v_evidence IS NOT NULL THEN
      v_status := 'paid';
    ELSIF v_resp = 'courier' AND COALESCE((v_item->>'courierConfirmed')::boolean, false) THEN
      v_status := 'collected_by_courier';
    ELSE
      v_status := 'pending';
    END IF;

    v_tx_id := NULL;
    INSERT INTO public.order_payment_allocations (
      tenant_id, store_id, order_id, allocation_index,
      payment_method, provider_code, amount_cents,
      collection_responsibility, receipt_modality, payment_timing,
      is_advance_payment, status, routed_account_id, routing_rule_id,
      routing_rule_snapshot, external_reference,
      payment_confirmed_at, payment_evidence_ref, ledger_transaction_id,
      collected_at, created_at, updated_at
    ) VALUES (
      p_tenant_id, p_store_id, p_order_id, v_idx,
      v_item->>'paymentMethod', NULLIF(btrim(v_item->>'providerCode'), ''), v_amt,
      v_resp, COALESCE(NULLIF(btrim(v_item->>'receiptModality'), ''), 'immediate'), v_timing,
      v_is_adv, v_status, v_routed_acc, NULLIF(v_item->>'routingRuleId', '')::uuid,
      v_item->'routingRuleSnapshot', NULLIF(btrim(v_item->>'externalReference'), ''),
      CASE WHEN v_status = 'paid' THEN v_now ELSE NULL END,
      v_evidence,
      NULL,
      CASE WHEN v_status = 'collected_by_courier' THEN v_now ELSE NULL END,
      v_now, v_now
    )
    RETURNING id INTO v_alloc_id;

    IF p_post_to_ledger AND v_status = 'paid' AND v_routed_acc IS NOT NULL THEN
      v_bucket := CASE
        WHEN v_resp IN ('marketplace', 'gateway') THEN 'projected'
        ELSE 'available'
      END;
      v_idemp := (
        substr(md5('alloc:' || p_order_id::text || ':' || v_idx::text), 1, 8) || '-' ||
        substr(md5('alloc:' || p_order_id::text || ':' || v_idx::text), 9, 4) || '-4' ||
        substr(md5('alloc:' || p_order_id::text || ':' || v_idx::text), 14, 3) || '-a' ||
        substr(md5('alloc:' || p_order_id::text || ':' || v_idx::text), 18, 3) || '-' ||
        substr(md5('alloc:' || p_order_id::text || ':' || v_idx::text), 21, 12)
      )::uuid;

      SELECT (public.post_finance_ledger_transaction(
        p_tenant_id,
        p_store_id,
        CASE WHEN v_is_adv THEN 'customer_advance' ELSE 'sale_revenue' END,
        'order_payment_allocation',
        p_order_id::text || ':' || v_idx::text,
        NULL,
        v_routed_acc,
        v_amt,
        (v_order.created_at AT TIME ZONE 'UTC')::date,
        (v_now AT TIME ZONE 'UTC')::date,
        CASE WHEN v_is_adv THEN 'Adiantamento confirmado pedido ' ELSE 'Recebimento confirmado pedido ' END || p_order_id::text || ' (parcela #' || v_idx::text || ')',
        v_evidence,
        v_idemp,
        encode(digest(p_order_id::text || ':' || v_idx::text || ':' || v_amt::text || ':' || v_evidence, 'sha256'), 'hex'),
        p_actor_user_id,
        jsonb_build_array(
          jsonb_build_object(
            'accountId', v_routed_acc,
            'entrySide', 'debit',
            'amountCents', v_amt,
            'balanceBucket', v_bucket,
            'isRevenueImpact', NOT v_is_adv,
            'isExpenseImpact', false
          ),
          jsonb_build_object(
            'nominalCode', CASE WHEN v_is_adv THEN 'CUSTOMER_ADVANCE_LIABILITY' ELSE 'REVENUE_SALES' END,
            'entrySide', 'credit',
            'amountCents', v_amt,
            'balanceBucket', v_bucket,
            'isRevenueImpact', NOT v_is_adv,
            'isExpenseImpact', false
          )
        ),
        NULL,
        'order_alloc:' || p_order_id::text || ':' || v_idx::text || ':' || CASE WHEN v_is_adv THEN 'advance' ELSE 'sale' END,
        false
      )->>'transactionId')::uuid INTO v_tx_id;

      UPDATE public.order_payment_allocations
      SET ledger_transaction_id = v_tx_id
      WHERE id = v_alloc_id;
    END IF;

    v_result := v_result || jsonb_build_array(jsonb_build_object(
      'id', v_alloc_id,
      'allocationIndex', v_idx,
      'status', v_status,
      'amountCents', v_amt,
      'routedAccountId', v_routed_acc,
      'ledgerTransactionId', v_tx_id
    ));
  END LOOP;

  RETURN jsonb_build_object('orderId', p_order_id, 'allocations', v_result);
END;
$$;

CREATE OR REPLACE FUNCTION public.create_driver_delivery_payout_atomic(
  p_tenant_id uuid,
  p_store_id uuid,
  p_driver_user_id uuid,
  p_driver_name text,
  p_delivery_run_count integer,
  p_amount_cents bigint,
  p_source_account_id uuid,
  p_payment_method text,
  p_competence_date date,
  p_effective_date date,
  p_notes text,
  p_actor_user_id uuid,
  p_idempotency_key uuid,
  p_request_hash text,
  p_post_to_ledger boolean DEFAULT false,
  p_allow_negative_balance boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_existing public.driver_delivery_payouts%ROWTYPE;
  v_acc public.finance_bank_accounts%ROWTYPE;
  v_tx_id uuid := NULL;
  v_payout_id uuid;
  v_now timestamptz := clock_timestamp();
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'ledger_idempotency_key_required' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('driver_payout:' || p_tenant_id::text || ':' || p_store_id::text || ':' || p_idempotency_key::text, 0)
  );

  SELECT * INTO v_existing
  FROM public.driver_delivery_payouts
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND idempotency_key = p_idempotency_key
  FOR UPDATE;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'replayed', true,
      'id', v_existing.id,
      'ledgerTransactionId', v_existing.ledger_transaction_id,
      'amountCents', v_existing.amount_cents
    );
  END IF;

  SELECT * INTO v_acc
  FROM public.finance_bank_accounts
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND id = p_source_account_id
  FOR UPDATE;

  IF NOT FOUND OR v_acc.active IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'finance_account_not_found_for_store' USING ERRCODE = 'P0002';
  END IF;
  IF v_acc.canonical_type NOT IN ('cash_register', 'bank_account', 'digital_wallet') THEN
    RAISE EXCEPTION 'incompatible_account_bucket' USING ERRCODE = '22023';
  END IF;

  IF p_post_to_ledger THEN
    SELECT (public.post_finance_ledger_transaction(
      p_tenant_id,
      p_store_id,
      'driver_payout',
      'driver_delivery_payout',
      p_idempotency_key::text,
      p_source_account_id,
      NULL,
      p_amount_cents,
      p_competence_date,
      p_effective_date,
      'Pagamento entregador ' || btrim(p_driver_name) || ' (' || p_delivery_run_count::text || ' entregas)',
      NULL,
      p_idempotency_key,
      p_request_hash,
      p_actor_user_id,
      jsonb_build_array(
        jsonb_build_object(
          'accountId', p_source_account_id,
          'entrySide', 'credit',
          'amountCents', p_amount_cents,
          'balanceBucket', 'available',
          'isRevenueImpact', false,
          'isExpenseImpact', true
        ),
        jsonb_build_object(
          'nominalCode', 'EXPENSE_OPERATIONAL',
          'entrySide', 'debit',
          'amountCents', p_amount_cents,
          'balanceBucket', 'available',
          'isRevenueImpact', false,
          'isExpenseImpact', true
        )
      ),
      NULL,
      'driver_payout:' || p_tenant_id::text || ':' || p_store_id::text || ':' || p_idempotency_key::text,
      p_allow_negative_balance
    )->>'transactionId')::uuid INTO v_tx_id;
  END IF;

  INSERT INTO public.driver_delivery_payouts (
    tenant_id, store_id, driver_user_id, driver_name,
    delivery_run_count, amount_cents, source_account_id, payment_method,
    competence_date, effective_date, notes, ledger_transaction_id,
    paid_by_user_id, idempotency_key, created_at
  ) VALUES (
    p_tenant_id, p_store_id, p_driver_user_id, btrim(p_driver_name),
    p_delivery_run_count, p_amount_cents, p_source_account_id, p_payment_method,
    p_competence_date, p_effective_date, NULLIF(btrim(p_notes), ''), v_tx_id,
    p_actor_user_id, p_idempotency_key, v_now
  )
  RETURNING id INTO v_payout_id;

  RETURN jsonb_build_object(
    'replayed', false,
    'id', v_payout_id,
    'ledgerTransactionId', v_tx_id,
    'amountCents', p_amount_cents
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.upsert_order_financial_projections_atomic(
  p_tenant_id uuid,
  p_store_id uuid,
  p_trigger_source text,
  p_items jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_item jsonb;
  v_order_id uuid;
  v_existing public.order_financial_projections%ROWTYPE;
  v_proj_id uuid;
  v_next_rev integer;
  v_now timestamptz := clock_timestamp();
  v_upserted integer := 0;
BEGIN
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'projection_items_array_required' USING ERRCODE = '22023';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) ORDER BY value->>'order_id' ASC
  LOOP
    v_order_id := (v_item->>'order_id')::uuid;

    SELECT * INTO v_existing
    FROM public.order_financial_projections
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND order_id = v_order_id
    FOR UPDATE;

    IF FOUND AND v_existing.facts_sha256 = (v_item->>'facts_sha256') THEN
      CONTINUE;
    END IF;

    v_next_rev := CASE WHEN FOUND THEN v_existing.revision + 1 ELSE 1 END;

    INSERT INTO public.order_financial_projections (
      tenant_id, store_id, order_id, sales_channel, delivery_mode, competence_date,
      operational_status, payment_timing, primary_financial_source, has_api_fact, has_xlsx_fact,
      revision, cmv_state, financial_state,
      announced_price_cents, announced_price_state,
      effective_gross_sale_cents, effective_gross_sale_state,
      customer_paid_cents, customer_paid_state,
      merchant_discounts_cents, merchant_discounts_state,
      marketplace_subsidies_cents, marketplace_subsidies_state,
      commission_cents, commission_state,
      payment_fees_cents, payment_fees_state,
      logistics_costs_cents, logistics_costs_state,
      other_adjustments_cents, other_adjustments_state,
      estimated_receivable_cents, estimated_receivable_state,
      calculated_receivable_cents, calculated_receivable_state,
      processed_payout_cents, processed_payout_state,
      confirmed_bank_receipt_cents, confirmed_bank_receipt_state,
      historical_cmv_cents, historical_cmv_state,
      contribution_margin_cents, contribution_margin_state,
      unrecoverable_cancelled_cmv_cents, provenance_json, facts_sha256,
      created_at, updated_at
    ) VALUES (
      p_tenant_id, p_store_id, v_order_id,
      v_item->>'sales_channel', v_item->>'delivery_mode', (v_item->>'competence_date')::date,
      v_item->>'operational_status', v_item->>'payment_timing', v_item->>'primary_financial_source',
      COALESCE((v_item->>'has_api_fact')::boolean, false), COALESCE((v_item->>'has_xlsx_fact')::boolean, false),
      v_next_rev, v_item->>'cmv_state', v_item->>'financial_state',
      NULLIF(v_item->>'announced_price_cents', '')::bigint, v_item->>'announced_price_state',
      NULLIF(v_item->>'effective_gross_sale_cents', '')::bigint, v_item->>'effective_gross_sale_state',
      NULLIF(v_item->>'customer_paid_cents', '')::bigint, v_item->>'customer_paid_state',
      NULLIF(v_item->>'merchant_discounts_cents', '')::bigint, v_item->>'merchant_discounts_state',
      NULLIF(v_item->>'marketplace_subsidies_cents', '')::bigint, v_item->>'marketplace_subsidies_state',
      NULLIF(v_item->>'commission_cents', '')::bigint, v_item->>'commission_state',
      NULLIF(v_item->>'payment_fees_cents', '')::bigint, v_item->>'payment_fees_state',
      NULLIF(v_item->>'logistics_costs_cents', '')::bigint, v_item->>'logistics_costs_state',
      NULLIF(v_item->>'other_adjustments_cents', '')::bigint, v_item->>'other_adjustments_state',
      NULLIF(v_item->>'estimated_receivable_cents', '')::bigint, v_item->>'estimated_receivable_state',
      NULLIF(v_item->>'calculated_receivable_cents', '')::bigint, v_item->>'calculated_receivable_state',
      NULLIF(v_item->>'processed_payout_cents', '')::bigint, v_item->>'processed_payout_state',
      NULLIF(v_item->>'confirmed_bank_receipt_cents', '')::bigint, v_item->>'confirmed_bank_receipt_state',
      NULLIF(v_item->>'historical_cmv_cents', '')::bigint, v_item->>'historical_cmv_state',
      NULLIF(v_item->>'contribution_margin_cents', '')::bigint, v_item->>'contribution_margin_state',
      NULLIF(v_item->>'unrecoverable_cancelled_cmv_cents', '')::bigint,
      v_item->'provenance_json', v_item->>'facts_sha256',
      v_now, v_now
    )
    ON CONFLICT (tenant_id, store_id, order_id) DO UPDATE SET
      sales_channel = EXCLUDED.sales_channel,
      delivery_mode = EXCLUDED.delivery_mode,
      competence_date = EXCLUDED.competence_date,
      operational_status = EXCLUDED.operational_status,
      payment_timing = EXCLUDED.payment_timing,
      primary_financial_source = EXCLUDED.primary_financial_source,
      has_api_fact = EXCLUDED.has_api_fact,
      has_xlsx_fact = EXCLUDED.has_xlsx_fact,
      revision = EXCLUDED.revision,
      cmv_state = EXCLUDED.cmv_state,
      financial_state = EXCLUDED.financial_state,
      announced_price_cents = EXCLUDED.announced_price_cents,
      announced_price_state = EXCLUDED.announced_price_state,
      effective_gross_sale_cents = EXCLUDED.effective_gross_sale_cents,
      effective_gross_sale_state = EXCLUDED.effective_gross_sale_state,
      customer_paid_cents = EXCLUDED.customer_paid_cents,
      customer_paid_state = EXCLUDED.customer_paid_state,
      merchant_discounts_cents = EXCLUDED.merchant_discounts_cents,
      merchant_discounts_state = EXCLUDED.merchant_discounts_state,
      marketplace_subsidies_cents = EXCLUDED.marketplace_subsidies_cents,
      marketplace_subsidies_state = EXCLUDED.marketplace_subsidies_state,
      commission_cents = EXCLUDED.commission_cents,
      commission_state = EXCLUDED.commission_state,
      payment_fees_cents = EXCLUDED.payment_fees_cents,
      payment_fees_state = EXCLUDED.payment_fees_state,
      logistics_costs_cents = EXCLUDED.logistics_costs_cents,
      logistics_costs_state = EXCLUDED.logistics_costs_state,
      other_adjustments_cents = EXCLUDED.other_adjustments_cents,
      other_adjustments_state = EXCLUDED.other_adjustments_state,
      estimated_receivable_cents = EXCLUDED.estimated_receivable_cents,
      estimated_receivable_state = EXCLUDED.estimated_receivable_state,
      calculated_receivable_cents = EXCLUDED.calculated_receivable_cents,
      calculated_receivable_state = EXCLUDED.calculated_receivable_state,
      processed_payout_cents = EXCLUDED.processed_payout_cents,
      processed_payout_state = EXCLUDED.processed_payout_state,
      confirmed_bank_receipt_cents = EXCLUDED.confirmed_bank_receipt_cents,
      confirmed_bank_receipt_state = EXCLUDED.confirmed_bank_receipt_state,
      historical_cmv_cents = EXCLUDED.historical_cmv_cents,
      historical_cmv_state = EXCLUDED.historical_cmv_state,
      contribution_margin_cents = EXCLUDED.contribution_margin_cents,
      contribution_margin_state = EXCLUDED.contribution_margin_state,
      unrecoverable_cancelled_cmv_cents = EXCLUDED.unrecoverable_cancelled_cmv_cents,
      provenance_json = EXCLUDED.provenance_json,
      facts_sha256 = EXCLUDED.facts_sha256,
      updated_at = v_now
    RETURNING id INTO v_proj_id;

    IF v_next_rev > 1 THEN
      INSERT INTO public.order_financial_projection_revisions (
        tenant_id, store_id, projection_id, order_id, revision,
        trigger_source, previous_facts, next_facts, recorded_at
      ) VALUES (
        p_tenant_id, p_store_id, v_proj_id, v_order_id, v_next_rev,
        COALESCE(NULLIF(btrim(p_trigger_source), ''), 'profitability_refresh'),
        v_existing.provenance_json,
        v_item->'facts_snapshot',
        v_now
      );
    END IF;

    v_upserted := v_upserted + 1;
  END LOOP;

  RETURN jsonb_build_object('upsertedCount', v_upserted);
END;
$$;

CREATE OR REPLACE FUNCTION public.get_profitability_analytics(
  p_tenant_id uuid,
  p_store_id uuid,
  p_start_date date,
  p_end_date date,
  p_channel text DEFAULT NULL,
  p_delivery_mode text DEFAULT NULL,
  p_search text DEFAULT NULL,
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100);
  v_offset integer := GREATEST(COALESCE(p_offset, 0), 0);
  v_search text := NULLIF(lower(btrim(COALESCE(p_search, ''))), '');
  v_summary jsonb;
  v_coverage jsonb;
  v_by_channel jsonb;
  v_by_mode jsonb;
  v_by_product jsonb;
  v_orders jsonb;
  v_total_filtered integer := 0;
BEGIN
  WITH filtered AS (
    SELECT p.*
    FROM public.order_financial_projections p
    WHERE p.tenant_id = p_tenant_id
      AND p.store_id = p_store_id
      AND p.competence_date >= p_start_date
      AND p.competence_date <= p_end_date
      AND (p_channel IS NULL OR p_channel = 'all' OR p.sales_channel = p_channel)
      AND (
        p_delivery_mode IS NULL OR p_delivery_mode = 'all'
        OR (p_delivery_mode = 'delivery' AND p.delivery_mode IN ('own_delivery', 'marketplace_delivery', 'delivery'))
        OR (p_delivery_mode = 'pickup' AND p.delivery_mode = 'pickup')
        OR (p_delivery_mode NOT IN ('delivery', 'pickup') AND p.delivery_mode = p_delivery_mode)
      )
      AND (
        v_search IS NULL
        OR lower(COALESCE(p.provenance_json->>'orderNumber', '')) LIKE '%' || v_search || '%'
        OR lower(p.sales_channel) LIKE '%' || v_search || '%'
      )
  ),
  agg AS (
    SELECT
      count(*)::integer AS total_rows,
      count(*) FILTER (WHERE operational_status <> 'canceled')::integer AS active_orders_count,
      count(*) FILTER (WHERE operational_status <> 'canceled' AND cmv_state = 'known')::integer AS known_cmv_count,
      count(*) FILTER (WHERE operational_status <> 'canceled' AND cmv_state = 'partial')::integer AS partial_cmv_count,
      count(*) FILTER (WHERE operational_status <> 'canceled' AND cmv_state NOT IN ('known', 'partial'))::integer AS unavailable_cmv_count,
      count(*) FILTER (WHERE operational_status <> 'canceled' AND financial_state = 'known')::integer AS known_fin_count,
      count(*) FILTER (WHERE operational_status <> 'canceled' AND financial_state IN ('estimated', 'partial'))::integer AS est_fin_count,
      count(*) FILTER (WHERE operational_status <> 'canceled' AND financial_state NOT IN ('known', 'estimated', 'partial'))::integer AS unavail_fin_count,
      COALESCE(SUM(COALESCE(announced_price_cents, 0)) FILTER (WHERE operational_status <> 'canceled'), 0)::bigint AS announced_total,
      COALESCE(SUM(COALESCE(effective_gross_sale_cents, 0)) FILTER (WHERE operational_status <> 'canceled'), 0)::bigint AS effective_gross_total,
      COALESCE(SUM(COALESCE(calculated_receivable_cents, estimated_receivable_cents, 0)), 0)::bigint AS net_receivable_total,
      COALESCE(SUM(COALESCE(confirmed_bank_receipt_cents, 0)), 0)::bigint AS confirmed_bank_total,
      COALESCE(SUM(COALESCE(commission_cents, 0)), 0)::bigint AS commission_total,
      COALESCE(SUM(COALESCE(payment_fees_cents, 0)), 0)::bigint AS payment_fees_total,
      COALESCE(SUM(COALESCE(logistics_costs_cents, 0)), 0)::bigint AS logistics_total,
      COALESCE(SUM(COALESCE(merchant_discounts_cents, 0)), 0)::bigint AS merchant_disc_total,
      COALESCE(SUM(COALESCE(marketplace_subsidies_cents, 0)), 0)::bigint AS subsidies_total,
      COALESCE(SUM(COALESCE(historical_cmv_cents, 0)) FILTER (WHERE operational_status <> 'canceled' AND cmv_state = 'known'), 0)::bigint AS historical_cmv_total,
      COALESCE(SUM(COALESCE(unrecoverable_cancelled_cmv_cents, 0)), 0)::bigint AS unrec_cmv_total,
      COALESCE(SUM(
        CASE
          WHEN operational_status <> 'canceled' AND cmv_state = 'known'
            THEN COALESCE(calculated_receivable_cents, estimated_receivable_cents, 0) - COALESCE(historical_cmv_cents, 0)
          ELSE 0
        END
      ), 0)::bigint AS contribution_total
    FROM filtered
  ),
  channel_agg AS (
    SELECT
      sales_channel,
      count(*) FILTER (WHERE operational_status <> 'canceled')::integer AS orders_count,
      COALESCE(SUM(COALESCE(announced_price_cents, 0)) FILTER (WHERE operational_status <> 'canceled'), 0)::bigint AS announced_price_cents,
      COALESCE(SUM(COALESCE(effective_gross_sale_cents, 0)) FILTER (WHERE operational_status <> 'canceled'), 0)::bigint AS effective_gross_sale_cents,
      COALESCE(SUM(COALESCE(merchant_discounts_cents, 0)), 0)::bigint AS merchant_discounts_cents,
      COALESCE(SUM(COALESCE(marketplace_subsidies_cents, 0)), 0)::bigint AS marketplace_subsidies_cents,
      COALESCE(SUM(COALESCE(commission_cents, 0)), 0)::bigint AS commission_cents,
      COALESCE(SUM(COALESCE(payment_fees_cents, 0)), 0)::bigint AS payment_fees_cents,
      COALESCE(SUM(COALESCE(logistics_costs_cents, 0)), 0)::bigint AS logistics_costs_cents,
      COALESCE(SUM(COALESCE(calculated_receivable_cents, estimated_receivable_cents, 0)), 0)::bigint AS net_receivable_cents,
      COALESCE(SUM(COALESCE(confirmed_bank_receipt_cents, 0)), 0)::bigint AS confirmed_bank_receipt_cents,
      count(*) FILTER (WHERE operational_status <> 'canceled' AND cmv_state = 'known')::integer AS cmv_known_orders_count,
      count(*) FILTER (WHERE operational_status <> 'canceled' AND financial_state = 'known')::integer AS financial_known_orders_count,
      COALESCE(SUM(COALESCE(historical_cmv_cents, 0)) FILTER (WHERE operational_status <> 'canceled' AND cmv_state = 'known'), 0)::bigint AS historical_cmv_cents,
      COALESCE(SUM(COALESCE(calculated_receivable_cents, estimated_receivable_cents, 0) - COALESCE(historical_cmv_cents, 0)) FILTER (WHERE operational_status <> 'canceled' AND cmv_state = 'known'), 0)::bigint AS contribution_after_cmv_cents
    FROM filtered
    GROUP BY sales_channel
  ),
  mode_agg AS (
    SELECT
      delivery_mode,
      count(*) FILTER (WHERE operational_status <> 'canceled')::integer AS orders_count,
      COALESCE(SUM(COALESCE(effective_gross_sale_cents, 0)) FILTER (WHERE operational_status <> 'canceled'), 0)::bigint AS effective_gross_sale_cents,
      COALESCE(SUM(COALESCE(calculated_receivable_cents, estimated_receivable_cents, 0)), 0)::bigint AS net_receivable_cents,
      COALESCE(SUM(COALESCE(logistics_costs_cents, 0)), 0)::bigint AS logistics_costs_cents,
      bool_or(operational_status <> 'canceled' AND cmv_state = 'known') AS has_known_cmv,
      COALESCE(SUM(COALESCE(historical_cmv_cents, 0)) FILTER (WHERE operational_status <> 'canceled' AND cmv_state = 'known'), 0)::bigint AS historical_cmv_cents,
      COALESCE(SUM(COALESCE(calculated_receivable_cents, estimated_receivable_cents, 0) - COALESCE(historical_cmv_cents, 0)) FILTER (WHERE operational_status <> 'canceled' AND cmv_state = 'known'), 0)::bigint AS contribution_after_cmv_cents
    FROM filtered
    GROUP BY delivery_mode
  ),
  order_items_enriched AS (
    SELECT
      f.order_id,
      COALESCE(f.calculated_receivable_cents, f.estimated_receivable_cents, 0)::numeric AS order_net,
      (f.cmv_state = 'known' AND f.historical_cmv_cents IS NOT NULL) AS cmv_known,
      COALESCE(f.historical_cmv_cents, 0)::numeric AS order_cmv,
      oi.product_id,
      oi.product_name,
      oi.quantity,
      oi.total_cents AS item_total_cents,
      pr.category_id,
      cat.name AS category_name,
      count(*) OVER (PARTITION BY f.order_id) AS items_in_order,
      SUM(oi.total_cents) OVER (PARTITION BY f.order_id) AS order_items_sum
    FROM filtered f
    JOIN public.order_items oi
      ON oi.tenant_id = p_tenant_id
     AND oi.order_id = f.order_id
    LEFT JOIN public.catalog_products pr ON pr.id = oi.product_id
    LEFT JOIN public.catalog_categories cat ON cat.id = pr.category_id
    WHERE f.operational_status <> 'canceled'
  ),
  prod_agg AS (
    SELECT
      COALESCE(product_id::text, 'unmapped:' || product_name) AS product_id,
      MAX(product_name) AS product_name,
      MAX(category_id::text) AS category_id,
      MAX(category_name) AS category_name,
      SUM(COALESCE(quantity, 1))::integer AS units_sold,
      count(*) FILTER (WHERE items_in_order = 1)::integer AS direct_orders_count,
      count(*) FILTER (WHERE items_in_order > 1)::integer AS multi_item_allocated_orders_count,
      SUM(COALESCE(item_total_cents, 0))::bigint AS effective_gross_sale_cents,
      SUM(ROUND(order_net * (CASE WHEN items_in_order = 1 OR order_items_sum <= 0 THEN 1.0 / items_in_order ELSE COALESCE(item_total_cents, 0)::numeric / order_items_sum END)))::bigint AS estimated_net_receivable_cents,
      SUM(CASE WHEN cmv_known THEN ROUND(order_cmv * (CASE WHEN items_in_order = 1 OR order_items_sum <= 0 THEN 1.0 / items_in_order ELSE COALESCE(item_total_cents, 0)::numeric / order_items_sum END)) ELSE 0 END)::bigint AS historical_cmv_cents,
      SUM(CASE WHEN cmv_known THEN ROUND(order_net * (CASE WHEN items_in_order = 1 OR order_items_sum <= 0 THEN 1.0 / items_in_order ELSE COALESCE(item_total_cents, 0)::numeric / order_items_sum END)) - ROUND(order_cmv * (CASE WHEN items_in_order = 1 OR order_items_sum <= 0 THEN 1.0 / items_in_order ELSE COALESCE(item_total_cents, 0)::numeric / order_items_sum END)) ELSE 0 END)::bigint AS post_cmv_contribution_cents,
      count(*) FILTER (WHERE cmv_known)::integer AS cmv_known_count,
      count(*)::integer AS total_appearances
    FROM order_items_enriched
    GROUP BY COALESCE(product_id::text, 'unmapped:' || product_name)
    ORDER BY effective_gross_sale_cents DESC
    LIMIT 100
  ),
  paged_orders AS (
    SELECT *
    FROM filtered
    ORDER BY competence_date DESC, updated_at DESC, order_id DESC
    LIMIT v_limit OFFSET v_offset
  )
  SELECT
    agg.total_rows,
    jsonb_build_object(
      'ordersCount', agg.active_orders_count,
      'announcedPriceTotalCents', agg.announced_total,
      'effectiveGrossSaleCents', agg.effective_gross_total,
      'netReceivableTotalCents', agg.net_receivable_total,
      'confirmedBankReceiptCents', agg.confirmed_bank_total,
      'marketplaceCommissionTotalCents', agg.commission_total,
      'gatewayFeesTotalCents', agg.payment_fees_total,
      'logisticsCostsTotalCents', agg.logistics_total,
      'merchantDiscountsTotalCents', agg.merchant_disc_total,
      'marketplaceSubsidiesTotalCents', agg.subsidies_total,
      'historicalCmvTotalCents', agg.historical_cmv_total,
      'unrecoverableCancelledCmvCents', agg.unrec_cmv_total,
      'grossMarginBeforeChannelFeesCents', (agg.effective_gross_total - agg.historical_cmv_total),
      'contributionMarginAfterCmvCents', agg.contribution_total
    ),
    jsonb_build_object(
      'totalOrdersCount', agg.active_orders_count,
      'knownCmvOrdersCount', agg.known_cmv_count,
      'partialCmvOrdersCount', agg.partial_cmv_count,
      'unavailableCmvOrdersCount', agg.unavailable_cmv_count,
      'cmvCoveragePercent', CASE WHEN agg.active_orders_count > 0 THEN ROUND((agg.known_cmv_count::numeric / agg.active_orders_count) * 100)::integer ELSE 100 END,
      'knownFinancialOrdersCount', agg.known_fin_count,
      'estimatedFinancialOrdersCount', agg.est_fin_count,
      'unavailableFinancialOrdersCount', agg.unavail_fin_count,
      'financialCoveragePercent', CASE WHEN agg.active_orders_count > 0 THEN ROUND(((agg.known_fin_count + agg.est_fin_count)::numeric / agg.active_orders_count) * 100)::integer ELSE 100 END,
      'isPartial', (agg.unavailable_cmv_count > 0 OR agg.unavail_fin_count > 0)
    ),
    COALESCE((SELECT jsonb_agg(to_jsonb(channel_agg)) FROM channel_agg), '[]'::jsonb),
    COALESCE((SELECT jsonb_agg(to_jsonb(mode_agg)) FROM mode_agg), '[]'::jsonb),
    COALESCE((SELECT jsonb_agg(to_jsonb(prod_agg)) FROM prod_agg), '[]'::jsonb),
    COALESCE((SELECT jsonb_agg(to_jsonb(paged_orders)) FROM paged_orders), '[]'::jsonb)
  INTO v_total_filtered, v_summary, v_coverage, v_by_channel, v_by_mode, v_by_product, v_orders
  FROM agg;

  RETURN jsonb_build_object(
    'totalFiltered', v_total_filtered,
    'summary', v_summary,
    'coverage', v_coverage,
    'byChannel', v_by_channel,
    'byDeliveryMode', v_by_mode,
    'byProduct', v_by_product,
    'orders', v_orders,
    'limit', v_limit,
    'offset', v_offset
  );
END;
$$;

ALTER TABLE public.integration_connections
  ADD COLUMN IF NOT EXISTS financial_verification_attempt_id uuid NULL,
  ADD COLUMN IF NOT EXISTS financial_verification_expires_at timestamptz NULL;

CREATE OR REPLACE FUNCTION public.begin_99food_financial_self_verification(
  p_tenant_id uuid,
  p_store_id uuid,
  p_connection_id uuid,
  p_actor_user_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_member record;
  v_conn public.integration_connections%ROWTYPE;
  v_app_shop_id text;
  v_now timestamptz;
  v_attempt_id uuid;
  v_expires_at timestamptz;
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

  v_app_shop_id := public.resolve_99food_effective_app_shop_id(v_conn);
  IF v_app_shop_id IS NULL THEN
    RAISE EXCEPTION 'financial_app_shop_id_mismatch' USING ERRCODE = 'P0001';
  END IF;

  PERFORM public.assert_99food_financial_entitlements(v_conn.tenant_id, v_conn.store_id, v_now);

  v_attempt_id := gen_random_uuid();
  v_expires_at := v_now + interval '2 minutes';

  PERFORM set_config('pedehub.skip_fin_deauth_trigger', '1', true);
  UPDATE public.integration_connections
  SET financial_auth_state = 'verifying',
      financial_api_authorized = false,
      financial_verification_attempt_id = v_attempt_id,
      financial_verification_expires_at = v_expires_at,
      updated_at = v_now
  WHERE id = v_conn.id;

  RETURN jsonb_build_object(
    'connectionId', v_conn.id,
    'environment', v_conn.environment,
    'externalStoreId', v_conn.external_store_id,
    'effectiveAppShopId', v_app_shop_id,
    'financialAuthState', 'verifying',
    'attemptId', v_attempt_id,
    'expiresAt', v_expires_at
  );
END;
$$;

DROP FUNCTION IF EXISTS public.complete_99food_financial_self_verification(uuid, uuid, uuid, uuid, text, text, text, text, boolean, text, text, jsonb, text);
CREATE OR REPLACE FUNCTION public.complete_99food_financial_self_verification(
  p_tenant_id uuid,
  p_store_id uuid,
  p_connection_id uuid,
  p_actor_user_id uuid,
  p_expected_environment text,
  p_expected_external_store_id text,
  p_expected_app_shop_id text,
  p_app_id text,
  p_verified boolean,
  p_failure_code text DEFAULT NULL,
  p_failure_message text DEFAULT NULL,
  p_verified_evidence jsonb DEFAULT '{}'::jsonb,
  p_correlation_id text DEFAULT NULL,
  p_attempt_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_member record;
  v_conn public.integration_connections%ROWTYPE;
  v_current_app_shop_id text;
  v_now timestamptz;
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

  v_current_app_shop_id := public.resolve_99food_effective_app_shop_id(v_conn);
  v_before := jsonb_build_object(
    'financialApiAuthorized', v_conn.financial_api_authorized,
    'financialAuthState', v_conn.financial_auth_state,
    'environment', v_conn.environment,
    'externalStoreId', v_conn.external_store_id,
    'attemptId', v_conn.financial_verification_attempt_id
  );

  -- Sem RAISE após UPDATE: persiste estado 'blocked' atomicamente e retorna para o backend lançar 403
  IF v_conn.financial_emergency_blocked THEN
    PERFORM set_config('pedehub.skip_fin_deauth_trigger', '1', true);
    UPDATE public.integration_connections
    SET financial_api_authorized = false,
        financial_api_enabled = false,
        financial_auth_state = 'blocked',
        financial_verification_attempt_id = NULL,
        financial_verification_expires_at = NULL,
        updated_at = v_now
    WHERE id = v_conn.id;
    RETURN jsonb_build_object(
      'connectionId', v_conn.id,
      'financialApiAuthorized', false,
      'financialAuthState', 'blocked',
      'failureCode', 'financial_connection_emergency_blocked',
      'failureMessage', 'Conexão bloqueada pela governança da plataforma.'
    );
  END IF;

  -- Fencing contra tentativa antiga, revogação concorrente ou expiração
  IF v_conn.financial_auth_state <> 'verifying'
     OR v_conn.financial_verification_attempt_id IS NULL
     OR (p_attempt_id IS NOT NULL AND v_conn.financial_verification_attempt_id IS DISTINCT FROM p_attempt_id) THEN
    RETURN jsonb_build_object(
      'connectionId', v_conn.id,
      'financialApiAuthorized', false,
      'financialAuthState', v_conn.financial_auth_state,
      'failureCode', 'verification_attempt_superseded',
      'failureMessage', 'Tentativa de verificação substituída por outra mais recente ou revogada.'
    );
  END IF;

  IF v_conn.financial_verification_expires_at IS NULL OR v_conn.financial_verification_expires_at < v_now THEN
    PERFORM set_config('pedehub.skip_fin_deauth_trigger', '1', true);
    UPDATE public.integration_connections
    SET financial_api_authorized = false,
        financial_auth_state = 'rejected',
        financial_verification_attempt_id = NULL,
        financial_verification_expires_at = NULL,
        financial_last_error = 'Tentativa de verificação externa expirada.',
        financial_last_error_at = v_now,
        updated_at = v_now
    WHERE id = v_conn.id;
    RETURN jsonb_build_object(
      'connectionId', v_conn.id,
      'financialApiAuthorized', false,
      'financialAuthState', 'rejected',
      'failureCode', 'verification_attempt_expired',
      'failureMessage', 'Tentativa de verificação financeira externa expirada.'
    );
  END IF;

  IF v_conn.status <> 'connected'
     OR v_conn.enabled IS DISTINCT FROM true
     OR v_conn.environment IS DISTINCT FROM p_expected_environment
     OR v_conn.external_store_id IS DISTINCT FROM p_expected_external_store_id
     OR v_current_app_shop_id IS DISTINCT FROM p_expected_app_shop_id
     OR (NULLIF(btrim(v_conn.client_id), '') IS NOT NULL AND v_conn.client_id IS DISTINCT FROM p_app_id) THEN
    PERFORM set_config('pedehub.skip_fin_deauth_trigger', '1', true);
    UPDATE public.integration_connections
    SET financial_api_authorized = false,
        financial_auth_state = 'rejected',
        financial_verification_attempt_id = NULL,
        financial_verification_expires_at = NULL,
        financial_last_error = 'Identidade ou estado da conexão alterado durante verificação financeira externa.',
        financial_last_error_at = v_now,
        updated_at = v_now
    WHERE id = v_conn.id;
    RETURN jsonb_build_object(
      'connectionId', v_conn.id,
      'financialApiAuthorized', false,
      'financialAuthState', 'rejected',
      'failureCode', 'identity_changed_during_verification',
      'failureMessage', 'Identidade ou estado da conexão alterado durante verificação financeira externa.'
    );
  END IF;

  IF NOT p_verified THEN
    PERFORM set_config('pedehub.skip_fin_deauth_trigger', '1', true);
    UPDATE public.integration_connections
    SET financial_api_authorized = false,
        financial_auth_state = 'rejected',
        financial_verification_attempt_id = NULL,
        financial_verification_expires_at = NULL,
        financial_verified_evidence = COALESCE(p_verified_evidence, '{}'::jsonb),
        financial_last_error = COALESCE(NULLIF(btrim(p_failure_message), ''), 'Verificação financeira externa recusada.'),
        financial_last_error_at = v_now,
        updated_at = v_now
    WHERE id = v_conn.id;

    INSERT INTO public.marketplace_financial_authorizations (
      tenant_id, store_id, connection_id, provider, action, contract_version,
      authorized_environment, authorized_external_store_id, authorized_app_id, authorized_app_shop_id,
      external_evidence_ref, reason, actor_platform_user_id, actor_auth_user_id,
      correlation_id, previous_state, new_state, created_at
    ) VALUES (
      v_conn.tenant_id, v_conn.store_id, v_conn.id, '99food', 'self_rejected',
      'v3', v_conn.environment, v_conn.external_store_id, p_app_id, v_current_app_shop_id,
      COALESCE(NULLIF(btrim(p_failure_code), ''), 'EXTERNAL_CHECK_FAILED'),
      COALESCE(NULLIF(btrim(p_failure_message), ''), 'Verificação financeira externa recusada pela 99Food.'),
      NULL, p_actor_user_id, NULLIF(btrim(p_correlation_id), ''),
      v_before,
      jsonb_build_object('financialApiAuthorized', false, 'financialAuthState', 'rejected', 'failureCode', p_failure_code),
      v_now
    );

    RETURN jsonb_build_object(
      'connectionId', v_conn.id,
      'financialApiAuthorized', false,
      'financialAuthState', 'rejected',
      'failureCode', p_failure_code,
      'failureMessage', p_failure_message
    );
  END IF;

  PERFORM public.assert_99food_financial_entitlements(v_conn.tenant_id, v_conn.store_id, v_now);

  v_evidence_ref := COALESCE(
    NULLIF(btrim(p_verified_evidence->>'evidenceRef'), ''),
    'self-verified:' || to_char(v_now, 'YYYYMMDDHH24MISS')
  );

  PERFORM set_config('pedehub.skip_fin_deauth_trigger', '1', true);
  UPDATE public.integration_connections
  SET financial_api_authorized = true,
      financial_api_enabled = true,
      financial_auth_state = 'authorized',
      merchant_self_enabled = true,
      financial_contract_version = 'v3',
      financial_authorized_environment = v_conn.environment,
      financial_authorized_external_store_id = v_conn.external_store_id,
      financial_authorized_app_id = p_app_id,
      financial_authorized_app_shop_id = v_current_app_shop_id,
      financial_api_authorized_at = v_now,
      financial_api_authorization_evidence_ref = v_evidence_ref,
      financial_verified_evidence = COALESCE(p_verified_evidence, '{}'::jsonb),
      financial_verification_attempt_id = NULL,
      financial_verification_expires_at = NULL,
      financial_api_revoked_at = NULL,
      financial_api_revocation_reason = NULL,
      financial_last_error = NULL,
      updated_at = v_now
  WHERE id = v_conn.id;

  v_after := jsonb_build_object(
    'financialApiAuthorized', true,
    'financialAuthState', 'authorized',
    'financialApiEnabled', true,
    'merchantSelfEnabled', true,
    'authorizedEnvironment', v_conn.environment,
    'authorizedExternalStoreId', v_conn.external_store_id,
    'authorizedAppId', p_app_id,
    'authorizedAppShopId', v_current_app_shop_id,
    'authorizedAt', v_now
  );

  INSERT INTO public.marketplace_financial_authorizations (
    tenant_id, store_id, connection_id, provider, action, contract_version,
    authorized_environment, authorized_external_store_id, authorized_app_id, authorized_app_shop_id,
    external_evidence_ref, reason, actor_platform_user_id, actor_auth_user_id,
    correlation_id, previous_state, new_state, created_at
  ) VALUES (
    v_conn.tenant_id, v_conn.store_id, v_conn.id, '99food', 'self_authorized',
    'v3', v_conn.environment, v_conn.external_store_id, p_app_id, v_current_app_shop_id,
    v_evidence_ref,
    'Auto-ativação financeira comprovada por verificação externa controlada da Financial API 99Food.',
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
    'authorizedAppShopId', v_current_app_shop_id,
    'authorizedAt', v_now
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.get_dre_analytics(
  p_tenant_id uuid,
  p_store_id uuid,
  p_start_utc timestamptz,
  p_end_utc timestamptz,
  p_start_date date,
  p_end_date date
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_orders jsonb;
  v_cmv_cents bigint := 0;
  v_unrec_cmv_cents bigint := 0;
  v_gateway_fallback_cents bigint := 0;
  v_other_rev_cents bigint := 0;
  v_expenses jsonb;
BEGIN
  WITH ord_base AS (
    SELECT
      o.id,
      o.operational_status,
      o.payment_status,
      o.external_provider,
      o.total_cents,
      o.subtotal_cents,
      o.delivery_fee_cents,
      o.discount_cents,
      o.merchant_funded_discount_cents,
      o.platform_funded_discount_cents,
      o.platform_commission_cents,
      o.platform_fee_cents,
      o.payment_processing_fee_cents,
      o.platform_logistics_cost_cents,
      p.order_id AS proj_order_id,
      p.financial_state,
      p.effective_gross_sale_cents,
      p.merchant_discounts_cents,
      p.marketplace_subsidies_cents,
      p.commission_cents,
      p.payment_fees_cents,
      p.logistics_costs_cents
    FROM public.orders o
    LEFT JOIN public.order_financial_projections p
      ON p.tenant_id = o.tenant_id
     AND p.store_id = o.store_id
     AND p.order_id = o.id
    WHERE o.tenant_id = p_tenant_id
      AND o.store_id = p_store_id
      AND o.created_at >= p_start_utc
      AND o.created_at < p_end_utc
  ),
  ord_calc AS (
    SELECT
      id,
      operational_status,
      payment_status,
      external_provider,
      (proj_order_id IS NOT NULL) AS has_proj,
      (proj_order_id IS NOT NULL AND payment_fees_cents IS NOT NULL) AS has_canonical_fees,
      CASE
        WHEN proj_order_id IS NOT NULL
         AND financial_state = 'known'
         AND effective_gross_sale_cents IS NOT NULL
          THEN effective_gross_sale_cents
        ELSE COALESCE(subtotal_cents, 0) + COALESCE(delivery_fee_cents, 0)
      END AS order_gross_cents,
      CASE
        WHEN proj_order_id IS NOT NULL AND merchant_discounts_cents IS NOT NULL
          THEN merchant_discounts_cents
        WHEN merchant_funded_discount_cents IS NOT NULL
          THEN merchant_funded_discount_cents
        ELSE COALESCE(discount_cents, 0)
      END AS order_discount_cents,
      CASE
        WHEN proj_order_id IS NOT NULL AND commission_cents IS NOT NULL
          THEN ABS(commission_cents)
        ELSE ABS(COALESCE(platform_commission_cents, platform_fee_cents, 0))
      END AS order_comm_cents,
      CASE
        WHEN proj_order_id IS NOT NULL AND payment_fees_cents IS NOT NULL
          THEN ABS(payment_fees_cents)
        ELSE ABS(COALESCE(payment_processing_fee_cents, 0))
      END AS order_pay_fee_cents,
      CASE
        WHEN proj_order_id IS NOT NULL AND logistics_costs_cents IS NOT NULL
          THEN ABS(logistics_costs_cents)
        ELSE ABS(COALESCE(platform_logistics_cost_cents, 0))
      END AS order_logi_cents,
      CASE
        WHEN proj_order_id IS NOT NULL AND marketplace_subsidies_cents IS NOT NULL
          THEN ABS(marketplace_subsidies_cents)
        ELSE ABS(COALESCE(platform_funded_discount_cents, 0))
      END AS order_subs_cents,
      (
        CASE
          WHEN proj_order_id IS NOT NULL THEN financial_state = 'known'
          ELSE (external_provider IS NULL OR platform_commission_cents IS NOT NULL OR COALESCE(platform_fee_cents, 0) > 0)
        END
      ) AS is_known_fin
    FROM ord_base
  )
  SELECT jsonb_build_object(
    'totalOrdersCount', count(*)::integer,
    'pendingProjectionOrdersCount', count(*) FILTER (WHERE NOT has_proj)::integer,
    'eligibleOrdersCount', count(*) FILTER (WHERE operational_status <> 'canceled' AND payment_status <> 'refunded')::integer,
    'knownFinancialOrdersCount', count(*) FILTER (WHERE operational_status <> 'canceled' AND payment_status <> 'refunded' AND is_known_fin)::integer,
    'grossRevenueCents', COALESCE(SUM(order_gross_cents), 0)::bigint,
    'discountsCents', COALESCE(SUM(order_discount_cents), 0)::bigint,
    'canceledOrdersCents', COALESCE(SUM(GREATEST(0, order_gross_cents - order_discount_cents)) FILTER (WHERE operational_status = 'canceled'), 0)::bigint,
    'refundedOrdersCents', COALESCE(SUM(GREATEST(0, order_gross_cents - order_discount_cents)) FILTER (WHERE operational_status <> 'canceled' AND payment_status = 'refunded'), 0)::bigint,
    'marketplaceFeesCents', COALESCE(SUM(order_comm_cents) FILTER (WHERE operational_status <> 'canceled' AND payment_status <> 'refunded'), 0)::bigint,
    'orderPaymentProcessingFeesCents', COALESCE(SUM(order_pay_fee_cents) FILTER (WHERE operational_status <> 'canceled' AND payment_status <> 'refunded'), 0)::bigint,
    'logisticsCostsCents', COALESCE(SUM(order_logi_cents) FILTER (WHERE operational_status <> 'canceled' AND payment_status <> 'refunded'), 0)::bigint,
    'marketplaceSubsidiesCents', COALESCE(SUM(order_subs_cents) FILTER (WHERE operational_status <> 'canceled' AND payment_status <> 'refunded'), 0)::bigint
  )
  INTO v_orders
  FROM ord_calc;

  SELECT COALESCE(SUM(pc.gateway_fee_cents), 0)::bigint
  INTO v_gateway_fallback_cents
  FROM public.payment_charges pc
  JOIN public.orders o
    ON o.tenant_id = pc.tenant_id
   AND o.store_id = pc.store_id
   AND o.id = pc.order_id
  LEFT JOIN public.order_financial_projections p
    ON p.tenant_id = o.tenant_id
   AND p.store_id = o.store_id
   AND p.order_id = o.id
  WHERE pc.tenant_id = p_tenant_id
    AND pc.store_id = p_store_id
    AND pc.status IN ('confirmed', 'partially_refunded', 'refunded')
    AND o.created_at >= p_start_utc
    AND o.created_at < p_end_utc
    AND o.operational_status <> 'canceled'
    AND o.payment_status <> 'refunded'
    AND (p.order_id IS NULL OR p.payment_fees_cents IS NULL);

  SELECT
    COALESCE(SUM(c.total_cost_cents) FILTER (WHERE o.operational_status <> 'canceled' AND o.payment_status <> 'refunded'), 0)::bigint,
    COALESCE(SUM(c.total_cost_cents) FILTER (WHERE o.operational_status = 'canceled'), 0)::bigint
  INTO v_cmv_cents, v_unrec_cmv_cents
  FROM public.order_inventory_consumptions c
  JOIN public.orders o
    ON o.tenant_id = c.tenant_id
   AND o.store_id = c.store_id
   AND o.id = c.order_id
  WHERE c.tenant_id = p_tenant_id
    AND c.store_id = p_store_id
    AND c.status = 'consumed'
    AND o.created_at >= p_start_utc
    AND o.created_at < p_end_utc;

  SELECT COALESCE(SUM(r.amount_cents), 0)::bigint
  INTO v_other_rev_cents
  FROM public.finance_manual_receivables r
  WHERE r.tenant_id = p_tenant_id
    AND r.store_id = p_store_id
    AND r.status <> 'canceled'
    AND r.due_date >= p_start_date
    AND r.due_date <= p_end_date;

  WITH pay_agg AS (
    SELECT
      fp.category_id,
      COALESCE(fc.name, 'Sem categoria') AS category_name,
      COALESCE(fc.dre_group, 'operating_expense') AS dre_group,
      SUM(fp.amount_cents)::bigint AS total_cents
    FROM public.finance_payables fp
    LEFT JOIN public.finance_categories fc
      ON fc.id = fp.category_id
    WHERE fp.tenant_id = p_tenant_id
      AND fp.store_id = p_store_id
      AND fp.status <> 'canceled'
      AND fp.due_date >= p_start_date
      AND fp.due_date <= p_end_date
    GROUP BY fp.category_id, COALESCE(fc.name, 'Sem categoria'), COALESCE(fc.dre_group, 'operating_expense')
  )
  SELECT jsonb_build_object(
    'operatingExpensesCents', COALESCE(SUM(total_cents) FILTER (WHERE dre_group <> 'inventory_purchase'), 0)::bigint,
    'inventoryPurchasesCents', COALESCE(SUM(total_cents) FILTER (WHERE dre_group = 'inventory_purchase'), 0)::bigint,
    'categories', COALESCE(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'categoryId', category_id,
            'categoryName', category_name,
            'dreGroup', dre_group,
            'totalCents', total_cents
          )
          ORDER BY total_cents DESC
        )
        FROM pay_agg
      ),
      '[]'::jsonb
    )
  )
  INTO v_expenses
  FROM pay_agg;

  RETURN jsonb_build_object(
    'orders', v_orders,
    'gatewayFallbackFeesCents', ABS(COALESCE(v_gateway_fallback_cents, 0)),
    'cmvCents', COALESCE(v_cmv_cents, 0),
    'unrecoverableCancelledCmvCents', COALESCE(v_unrec_cmv_cents, 0),
    'otherRevenueCents', COALESCE(v_other_rev_cents, 0),
    'expenses', v_expenses
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.confirm_99food_settlement_bank_receipt(
  p_tenant_id uuid,
  p_store_id uuid,
  p_settlement_id uuid,
  p_bank_account_id uuid,
  p_confirmed_amount_cents bigint,
  p_confirmed_date date,
  p_bank_reference text,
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
  v_existing public.marketplace_financial_settlement_confirmations%ROWTYPE;
  v_settlement public.marketplace_financial_settlements%ROWTYPE;
  v_account public.finance_bank_accounts%ROWTYPE;
  v_conf_id uuid;
  v_now timestamptz;
  v_ref text := NULLIF(btrim(p_bank_reference), '');
  v_notes text := NULLIF(btrim(p_notes), '');
  v_status text;
  v_div jsonb := NULL;
  v_policy_enabled boolean := false;
  v_rec_account_id uuid := NULL;
  v_sem_key text;
  v_outbox_payload jsonb;
BEGIN
  IF p_idempotency_key IS NULL OR p_request_hash IS NULL OR char_length(p_request_hash) <> 64 THEN
    RAISE EXCEPTION 'idempotency_key_required' USING ERRCODE = '22023';
  END IF;
  IF p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'actor_required' USING ERRCODE = '22023';
  END IF;
  IF v_ref IS NULL OR char_length(v_ref) < 3 OR char_length(v_ref) > 160 THEN
    RAISE EXCEPTION 'bank_reference_required' USING ERRCODE = '22023';
  END IF;
  IF p_confirmed_amount_cents IS NULL OR p_confirmed_date IS NULL THEN
    RAISE EXCEPTION 'confirmed_amount_and_date_required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_settlement
  FROM public.marketplace_financial_settlements
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND id = p_settlement_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'settlement_not_found' USING ERRCODE = 'P0002';
  END IF;

  v_now := clock_timestamp();
  PERFORM public.assert_99food_financial_entitlements(p_tenant_id, p_store_id, v_now);

  SELECT * INTO v_existing
  FROM public.marketplace_financial_settlement_confirmations
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND idempotency_key = p_idempotency_key;

  IF FOUND THEN
    IF v_existing.request_hash <> p_request_hash THEN
      RAISE EXCEPTION 'idempotency_key_mismatch' USING ERRCODE = 'P0001';
    END IF;
    RETURN jsonb_build_object(
      'replayed', true,
      'confirmationId', v_existing.id,
      'settlementId', v_existing.settlement_id,
      'bankAccountId', v_existing.bank_account_id,
      'confirmedAmountCents', v_existing.confirmed_amount_cents,
      'confirmedDate', v_existing.confirmed_date,
      'status', v_existing.status,
      'confirmedAt', v_existing.confirmed_at
    );
  END IF;

  SELECT * INTO v_account
  FROM public.finance_bank_accounts
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND id = p_bank_account_id AND active = true
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'bank_account_not_found_or_inactive' USING ERRCODE = 'P0001';
  END IF;

  IF v_settlement.currency <> 'BRL' THEN
    RAISE EXCEPTION 'invalid_settlement_currency' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.marketplace_financial_settlement_confirmations
    WHERE settlement_id = p_settlement_id
  ) THEN
    RAISE EXCEPTION 'settlement_already_confirmed' USING ERRCODE = 'P0001';
  END IF;

  IF v_settlement.provider_status = 'reconciliation_discrepancy' THEN
    RAISE EXCEPTION 'settlement_has_provider_discrepancy' USING ERRCODE = 'P0001';
  END IF;

  IF p_confirmed_amount_cents <> v_settlement.withdraw_amount_cents
     OR p_confirmed_date <> v_settlement.withdraw_date THEN
    v_status := 'post_confirm_divergence';
    v_div := jsonb_build_object(
      'reason', 'confirmed_value_or_date_differs_from_provider',
      'providerWithdrawAmountCents', v_settlement.withdraw_amount_cents,
      'providerWithdrawDate', v_settlement.withdraw_date,
      'confirmedAmountCents', p_confirmed_amount_cents,
      'confirmedDate', p_confirmed_date
    );
  ELSE
    v_status := 'confirmed';
  END IF;

  INSERT INTO public.marketplace_financial_settlement_confirmations (
    tenant_id, store_id, settlement_id, bank_account_id,
    confirmed_amount_cents, confirmed_date, currency, bank_reference, notes,
    status, provider_amount_at_confirm_cents, provider_date_at_confirm, divergence_details,
    confirmed_by_user_id, confirmed_at, idempotency_key, request_hash, created_at, updated_at
  ) VALUES (
    p_tenant_id, p_store_id, p_settlement_id, p_bank_account_id,
    p_confirmed_amount_cents, p_confirmed_date, 'BRL', v_ref, v_notes,
    v_status, v_settlement.withdraw_amount_cents, v_settlement.withdraw_date, v_div,
    p_actor_user_id, v_now, p_idempotency_key, p_request_hash, v_now, v_now
  )
  RETURNING id INTO v_conf_id;

  INSERT INTO public.marketplace_financial_settlement_confirmation_audits (
    tenant_id, store_id, settlement_id, confirmation_id, action, actor_user_id, payload_json, created_at
  ) VALUES (
    p_tenant_id, p_store_id, p_settlement_id, v_conf_id,
    'confirmed', p_actor_user_id,
    jsonb_build_object(
      'declarationType', 'merchant_declared_manual_evidence',
      'bankAccountId', p_bank_account_id,
      'bankAccountName', v_account.name,
      'confirmedAmountCents', p_confirmed_amount_cents,
      'confirmedDate', p_confirmed_date,
      'bankReference', v_ref,
      'providerWithdrawAmountCents', v_settlement.withdraw_amount_cents,
      'status', v_status
    ),
    v_now
  );

  -- Criação atômica da outbox durável na mesma transação quando a política da loja está habilitada
  IF p_confirmed_amount_cents > 0 THEN
    SELECT COALESCE(ledger_posting_enabled, false) INTO v_policy_enabled
    FROM public.finance_ledger_rollout_policies
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id
    FOR SHARE;

    IF COALESCE(v_policy_enabled, false) THEN
      SELECT a.id INTO v_rec_account_id
      FROM public.finance_receipt_routing_rules r
      JOIN public.finance_bank_accounts a
        ON a.tenant_id = r.tenant_id AND a.store_id = r.store_id AND a.id = r.destination_account_id
      WHERE r.tenant_id = p_tenant_id
        AND r.store_id = p_store_id
        AND r.active = true
        AND a.active = true
        AND a.canonical_type = 'marketplace_receivable'
        AND (a.provider_code IS NULL OR a.provider_code = '99food')
        AND r.sales_channel IN ('99food', 'all')
        AND (r.provider_code IS NULL OR r.provider_code = '99food')
        AND (r.connection_id IS NULL OR r.connection_id = v_settlement.connection_id)
        AND r.collection_responsibility IN ('marketplace', 'all')
        AND r.receipt_modality IN ('settlement', 'all')
      ORDER BY r.priority ASC, r.created_at ASC
      LIMIT 1;

      v_sem_key := 'mkt_confirm:' || p_settlement_id::text;

      IF v_rec_account_id IS NULL THEN
        INSERT INTO public.finance_routing_issues (
          tenant_id, store_id, origin_domain, origin_entity_id,
          sales_channel, payment_method, provider_code, amount_cents,
          reason_code, reason_message, status, updated_at
        ) VALUES (
          p_tenant_id, p_store_id, 'marketplace_settlement_confirmation', p_settlement_id::text,
          '99food', 'bank_transfer', '99food', p_confirmed_amount_cents,
          'NO_ROUTING_RULE',
          'Nenhuma regra ativa de roteamento aponta para uma conta de recebíveis 99Food válida para liquidar este repasse.',
          'open', v_now
        )
        ON CONFLICT (tenant_id, store_id, origin_domain, origin_entity_id) DO UPDATE
          SET reason_code = EXCLUDED.reason_code,
              reason_message = EXCLUDED.reason_message,
              status = 'open',
              updated_at = v_now;

        INSERT INTO public.finance_ledger_outbox (
          tenant_id, store_id, semantic_key, idempotency_key, entry_kind,
          origin_domain, origin_entity_id, status, last_error, payload_json, updated_at
        ) VALUES (
          p_tenant_id, p_store_id, v_sem_key, p_idempotency_key, 'settlement_liquidation',
          'marketplace_settlement_confirmation', p_settlement_id::text, 'failed_blocked',
          'NO_ROUTING_RULE: conta de recebíveis 99Food não roteada.',
          jsonb_build_object(
            'settlementId', p_settlement_id,
            'bankAccountId', p_bank_account_id,
            'confirmedAmountCents', p_confirmed_amount_cents,
            'confirmedDate', p_confirmed_date
          ),
          v_now
        )
        ON CONFLICT (tenant_id, store_id, semantic_key) DO NOTHING;
      ELSE
        v_outbox_payload := jsonb_build_object(
          'p_tenant_id', p_tenant_id,
          'p_store_id', p_store_id,
          'p_entry_kind', 'settlement_liquidation',
          'p_origin_domain', 'marketplace_settlement_confirmation',
          'p_origin_entity_id', p_settlement_id::text,
          'p_from_account_id', v_rec_account_id,
          'p_to_account_id', p_bank_account_id,
          'p_amount_cents', p_confirmed_amount_cents,
          'p_competence_date', p_confirmed_date,
          'p_effective_date', p_confirmed_date,
          'p_reason', 'Liquidação bancária repasse 99Food (' || v_ref || ')',
          'p_reference', v_ref,
          'p_idempotency_key', p_idempotency_key,
          'p_request_hash', p_request_hash,
          'p_actor_user_id', p_actor_user_id,
          'p_entries', jsonb_build_array(
            jsonb_build_object(
              'accountId', v_rec_account_id,
              'entrySide', 'credit',
              'amountCents', p_confirmed_amount_cents,
              'balanceBucket', 'projected',
              'isRevenueImpact', false,
              'isExpenseImpact', false
            ),
            jsonb_build_object(
              'accountId', p_bank_account_id,
              'entrySide', 'debit',
              'amountCents', p_confirmed_amount_cents,
              'balanceBucket', 'available',
              'isRevenueImpact', false,
              'isExpenseImpact', false
            )
          ),
          'p_reversal_of_id', NULL,
          'p_semantic_key', v_sem_key,
          'p_allow_negative_balance', false
        );

        INSERT INTO public.finance_ledger_outbox (
          tenant_id, store_id, semantic_key, idempotency_key, entry_kind,
          origin_domain, origin_entity_id, status, payload_json, updated_at
        ) VALUES (
          p_tenant_id, p_store_id, v_sem_key, p_idempotency_key, 'settlement_liquidation',
          'marketplace_settlement_confirmation', p_settlement_id::text, 'pending',
          v_outbox_payload, v_now
        )
        ON CONFLICT (tenant_id, store_id, semantic_key) DO NOTHING;
      END IF;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'replayed', false,
    'confirmationId', v_conf_id,
    'settlementId', p_settlement_id,
    'bankAccountId', p_bank_account_id,
    'confirmedAmountCents', p_confirmed_amount_cents,
    'confirmedDate', p_confirmed_date,
    'status', v_status,
    'confirmedAt', v_now
  );
END;
$$;

-- Permissões estritas nas funções SECURITY DEFINER
REVOKE ALL ON FUNCTION
  public.confirm_99food_settlement_bank_receipt(uuid, uuid, uuid, uuid, bigint, date, text, text, uuid, uuid, text),
  public.enforce_finance_bank_account_invariants(),
  public.enforce_finance_ledger_tx_immutability(),
  public.enforce_finance_ledger_entry_insert_lock(),
  public.verify_finance_ledger_tx_balanced(),
  public.assert_finance_ledger_store_posting_enabled(uuid, uuid),
  public.post_finance_ledger_transaction(uuid, uuid, text, text, text, uuid, uuid, bigint, date, date, text, text, uuid, text, uuid, jsonb, uuid, text, boolean),
  public.reverse_finance_ledger_transaction(uuid, uuid, uuid, text, date, uuid, text, uuid),
  public.compute_finance_account_balances(uuid, uuid),
  public.settle_courier_cash_batch(uuid, uuid, uuid, text, uuid[], bigint, uuid, date, text, uuid, uuid, text, boolean),
  public.reconcile_finance_account_statement(uuid, uuid, uuid, date, bigint, boolean, text, uuid, uuid, text, boolean),
  public.upsert_order_payment_allocations_atomic(uuid, uuid, uuid, uuid, jsonb, boolean),
  public.create_driver_delivery_payout_atomic(uuid, uuid, uuid, text, integer, bigint, uuid, text, date, date, text, uuid, uuid, text, boolean, boolean),
  public.upsert_order_financial_projections_atomic(uuid, uuid, text, jsonb),
  public.get_profitability_analytics(uuid, uuid, date, date, text, text, text, integer, integer),
  public.get_dre_analytics(uuid, uuid, timestamptz, timestamptz, date, date),
  public.self_authorize_99food_financial_connection(uuid, uuid, uuid, uuid, text, text, jsonb, text),
  public.begin_99food_financial_self_verification(uuid, uuid, uuid, uuid),
  public.complete_99food_financial_self_verification(uuid, uuid, uuid, uuid, text, text, text, text, boolean, text, text, jsonb, text, uuid),
  public.admin_set_99food_financial_block(uuid, boolean, text, uuid, uuid, text),
  public.get_99food_financial_reconciliation_summary(uuid, uuid, uuid, timestamptz, timestamptz, integer, text, date, date, boolean, text),
  public.get_99food_api_vs_xlsx_comparison(uuid, uuid, uuid, timestamptz, timestamptz, date, date, integer, integer),
  public.update_marketplace_settlement_entry_evidence(uuid, uuid, uuid, jsonb, timestamptz)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.confirm_99food_settlement_bank_receipt(uuid, uuid, uuid, uuid, bigint, date, text, text, uuid, uuid, text),
  public.assert_finance_ledger_store_posting_enabled(uuid, uuid),
  public.post_finance_ledger_transaction(uuid, uuid, text, text, text, uuid, uuid, bigint, date, date, text, text, uuid, text, uuid, jsonb, uuid, text, boolean),
  public.reverse_finance_ledger_transaction(uuid, uuid, uuid, text, date, uuid, text, uuid),
  public.compute_finance_account_balances(uuid, uuid),
  public.settle_courier_cash_batch(uuid, uuid, uuid, text, uuid[], bigint, uuid, date, text, uuid, uuid, text, boolean),
  public.reconcile_finance_account_statement(uuid, uuid, uuid, date, bigint, boolean, text, uuid, uuid, text, boolean),
  public.upsert_order_payment_allocations_atomic(uuid, uuid, uuid, uuid, jsonb, boolean),
  public.create_driver_delivery_payout_atomic(uuid, uuid, uuid, text, integer, bigint, uuid, text, date, date, text, uuid, uuid, text, boolean, boolean),
  public.upsert_order_financial_projections_atomic(uuid, uuid, text, jsonb),
  public.get_profitability_analytics(uuid, uuid, date, date, text, text, text, integer, integer),
  public.get_dre_analytics(uuid, uuid, timestamptz, timestamptz, date, date),
  public.self_authorize_99food_financial_connection(uuid, uuid, uuid, uuid, text, text, jsonb, text),
  public.begin_99food_financial_self_verification(uuid, uuid, uuid, uuid),
  public.complete_99food_financial_self_verification(uuid, uuid, uuid, uuid, text, text, text, text, boolean, text, text, jsonb, text, uuid),
  public.admin_set_99food_financial_block(uuid, boolean, text, uuid, uuid, text),
  public.get_99food_financial_reconciliation_summary(uuid, uuid, uuid, timestamptz, timestamptz, integer, text, date, date, boolean, text),
  public.get_99food_api_vs_xlsx_comparison(uuid, uuid, uuid, timestamptz, timestamptz, date, date, integer, integer),
  public.update_marketplace_settlement_entry_evidence(uuid, uuid, uuid, jsonb, timestamptz)
TO service_role;

COMMIT;
