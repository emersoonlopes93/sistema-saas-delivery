-- Migration 20261114010000: MVP-08 Gestão Financeira Avançada e DRE Operacional
-- Tabelas: finance_categories, finance_payables, finance_payable_settlements,
--          finance_manual_receivables, finance_receivable_settlements,
--          finance_reconciliations, finance_audit_logs
-- RPCs: ensure_default_finance_categories, settle_finance_payable, cancel_finance_payable,
--       settle_finance_manual_receivable, cancel_finance_manual_receivable, reconcile_order_payment

BEGIN;

-- 1. Categorias financeiras configuráveis por tenant
CREATE TABLE IF NOT EXISTS public.finance_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  code text NULL,
  name text NOT NULL CHECK (char_length(trim(name)) > 0 AND char_length(trim(name)) <= 100),
  kind text NOT NULL DEFAULT 'expense' CHECK (kind IN ('expense', 'revenue')),
  dre_group text NOT NULL DEFAULT 'operating_expense' CHECK (
    dre_group IN ('operating_expense', 'deduction', 'other_revenue', 'inventory_purchase', 'non_operating')
  ),
  active boolean NOT NULL DEFAULT true,
  is_system boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS finance_categories_tenant_name_kind_uidx
  ON public.finance_categories (tenant_id, kind, lower(trim(name)));

CREATE UNIQUE INDEX IF NOT EXISTS finance_categories_tenant_code_uidx
  ON public.finance_categories (tenant_id, code)
  WHERE code IS NOT NULL;

CREATE INDEX IF NOT EXISTS finance_categories_tenant_active_idx
  ON public.finance_categories (tenant_id, active, kind, name);

CREATE OR REPLACE TRIGGER trigger_finance_categories_updated_at
  BEFORE UPDATE ON public.finance_categories
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- 2. Contas a pagar (obrigações financeiras por loja)
CREATE TABLE IF NOT EXISTS public.finance_payables (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  category_id uuid NOT NULL,
  supplier_name text NOT NULL CHECK (char_length(trim(supplier_name)) > 0 AND char_length(trim(supplier_name)) <= 160),
  description text NOT NULL CHECK (char_length(trim(description)) > 0 AND char_length(trim(description)) <= 300),
  amount_cents integer NOT NULL CHECK (amount_cents > 0 AND amount_cents <= 1000000000),
  paid_amount_cents integer NOT NULL DEFAULT 0 CHECK (paid_amount_cents >= 0 AND paid_amount_cents <= amount_cents),
  competence_date date NOT NULL,
  due_date date NOT NULL,
  paid_at timestamptz NULL,
  payment_method text NULL CHECK (payment_method IS NULL OR payment_method IN ('cash', 'pix', 'card', 'bank_transfer', 'boleto', 'other')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'partially_paid', 'paid', 'canceled')),
  document_ref text NULL CHECK (document_ref IS NULL OR char_length(document_ref) <= 120),
  notes text NULL CHECK (notes IS NULL OR char_length(notes) <= 1000),
  created_by_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  canceled_by_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  canceled_at timestamptz NULL,
  cancel_reason text NULL,
  idempotency_key uuid NULL,
  request_hash text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, category_id) REFERENCES public.finance_categories(tenant_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, store_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS finance_payables_idempotency_uidx
  ON public.finance_payables (tenant_id, store_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS finance_payables_store_due_idx
  ON public.finance_payables (tenant_id, store_id, due_date, status);

CREATE INDEX IF NOT EXISTS finance_payables_store_comp_idx
  ON public.finance_payables (tenant_id, store_id, competence_date);

CREATE OR REPLACE TRIGGER trigger_finance_payables_updated_at
  BEFORE UPDATE ON public.finance_payables
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- 3. Liquidações / baixas de contas a pagar (imutáveis e idempotentes)
CREATE TABLE IF NOT EXISTS public.finance_payable_settlements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  payable_id uuid NOT NULL,
  amount_cents integer NOT NULL CHECK (amount_cents > 0 AND amount_cents <= 1000000000),
  payment_method text NOT NULL CHECK (payment_method IN ('cash', 'pix', 'card', 'bank_transfer', 'boleto', 'other')),
  settled_at timestamptz NOT NULL DEFAULT now(),
  proof_reference text NULL CHECK (proof_reference IS NULL OR char_length(proof_reference) <= 160),
  notes text NULL CHECK (notes IS NULL OR char_length(notes) <= 500),
  performed_by_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  idempotency_key uuid NOT NULL,
  request_hash text NOT NULL CHECK (char_length(request_hash) = 64),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, store_id, payable_id) REFERENCES public.finance_payables(tenant_id, store_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS finance_payable_settlements_idempotency_uidx
  ON public.finance_payable_settlements (tenant_id, store_id, idempotency_key);

CREATE INDEX IF NOT EXISTS finance_payable_settlements_payable_idx
  ON public.finance_payable_settlements (tenant_id, payable_id, settled_at DESC);

CREATE INDEX IF NOT EXISTS finance_payable_settlements_store_date_idx
  ON public.finance_payable_settlements (tenant_id, store_id, settled_at DESC);

-- 4. Recebíveis avulsos manuais (não vinculados a pedidos)
CREATE TABLE IF NOT EXISTS public.finance_manual_receivables (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  customer_id uuid NULL,
  category_id uuid NULL,
  description text NOT NULL CHECK (char_length(trim(description)) > 0 AND char_length(trim(description)) <= 300),
  amount_cents integer NOT NULL CHECK (amount_cents > 0 AND amount_cents <= 1000000000),
  received_amount_cents integer NOT NULL DEFAULT 0 CHECK (received_amount_cents >= 0 AND received_amount_cents <= amount_cents),
  competence_date date NOT NULL,
  due_date date NOT NULL,
  received_at timestamptz NULL,
  payment_method text NOT NULL DEFAULT 'pix' CHECK (payment_method IN ('cash', 'pix', 'card', 'bank_transfer', 'other')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'partially_received', 'received', 'canceled')),
  document_ref text NULL CHECK (document_ref IS NULL OR char_length(document_ref) <= 120),
  notes text NULL CHECK (notes IS NULL OR char_length(notes) <= 1000),
  created_by_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  canceled_by_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  canceled_at timestamptz NULL,
  cancel_reason text NULL,
  idempotency_key uuid NULL,
  request_hash text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, customer_id) REFERENCES public.customers(tenant_id, id) ON DELETE SET NULL,
  FOREIGN KEY (tenant_id, category_id) REFERENCES public.finance_categories(tenant_id, id) ON DELETE SET NULL,
  UNIQUE (tenant_id, store_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS finance_manual_receivables_idempotency_uidx
  ON public.finance_manual_receivables (tenant_id, store_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS finance_manual_receivables_store_due_idx
  ON public.finance_manual_receivables (tenant_id, store_id, due_date, status);

CREATE OR REPLACE TRIGGER trigger_finance_manual_receivables_updated_at
  BEFORE UPDATE ON public.finance_manual_receivables
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- 5. Liquidações de recebíveis avulsos manuais
CREATE TABLE IF NOT EXISTS public.finance_receivable_settlements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  receivable_id uuid NOT NULL,
  amount_cents integer NOT NULL CHECK (amount_cents > 0 AND amount_cents <= 1000000000),
  payment_method text NOT NULL CHECK (payment_method IN ('cash', 'pix', 'card', 'bank_transfer', 'other')),
  settled_at timestamptz NOT NULL DEFAULT now(),
  proof_reference text NULL CHECK (proof_reference IS NULL OR char_length(proof_reference) <= 160),
  notes text NULL CHECK (notes IS NULL OR char_length(notes) <= 500),
  performed_by_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  idempotency_key uuid NOT NULL,
  request_hash text NOT NULL CHECK (char_length(request_hash) = 64),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, store_id, receivable_id) REFERENCES public.finance_manual_receivables(tenant_id, store_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS finance_receivable_settlements_idempotency_uidx
  ON public.finance_receivable_settlements (tenant_id, store_id, idempotency_key);

CREATE INDEX IF NOT EXISTS finance_receivable_settlements_store_date_idx
  ON public.finance_receivable_settlements (tenant_id, store_id, settled_at DESC);

-- 6. Conciliação financeira operacional de pedidos
CREATE TABLE IF NOT EXISTS public.finance_reconciliations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  order_id uuid NOT NULL,
  payment_event_id uuid NULL,
  method text NOT NULL CHECK (method IN ('cash', 'card', 'pix')),
  expected_cents integer NOT NULL CHECK (expected_cents >= 0),
  informed_cents integer NOT NULL CHECK (informed_cents >= 0),
  difference_cents integer NOT NULL,
  status text NOT NULL DEFAULT 'reconciled' CHECK (status IN ('reconciled', 'divergent')),
  notes text NULL CHECK (notes IS NULL OR char_length(notes) <= 500),
  reconciled_by_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  reconciled_at timestamptz NOT NULL DEFAULT now(),
  idempotency_key uuid NOT NULL,
  request_hash text NOT NULL CHECK (char_length(request_hash) = 64),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, store_id, order_id) REFERENCES public.orders(tenant_id, store_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, payment_event_id) REFERENCES public.payment_events(tenant_id, id) ON DELETE SET NULL,
  UNIQUE (tenant_id, store_id, order_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS finance_reconciliations_idempotency_uidx
  ON public.finance_reconciliations (tenant_id, store_id, idempotency_key);

CREATE INDEX IF NOT EXISTS finance_reconciliations_store_date_idx
  ON public.finance_reconciliations (tenant_id, store_id, reconciled_at DESC);

CREATE OR REPLACE TRIGGER trigger_finance_reconciliations_updated_at
  BEFORE UPDATE ON public.finance_reconciliations
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- 7. Auditoria financeira imutável
CREATE TABLE IF NOT EXISTS public.finance_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  store_id uuid NULL,
  entity_type text NOT NULL CHECK (
    entity_type IN ('category', 'payable', 'payable_settlement', 'manual_receivable', 'receivable_settlement', 'reconciliation')
  ),
  entity_id uuid NOT NULL,
  action text NOT NULL,
  actor_user_id uuid NULL,
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS finance_audit_logs_entity_idx
  ON public.finance_audit_logs (tenant_id, entity_type, entity_id, created_at DESC);

-- 8. RLS e Grants restritivos
ALTER TABLE public.finance_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.finance_payables ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.finance_payable_settlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.finance_manual_receivables ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.finance_receivable_settlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.finance_reconciliations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.finance_audit_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON
  public.finance_categories,
  public.finance_payables,
  public.finance_payable_settlements,
  public.finance_manual_receivables,
  public.finance_receivable_settlements,
  public.finance_reconciliations,
  public.finance_audit_logs
FROM anon, authenticated;

-- ============================================================================
-- RPC: ensure_default_finance_categories
-- Cria categorias padrão configuráveis para o tenant caso ainda não existam
-- ============================================================================
CREATE OR REPLACE FUNCTION public.ensure_default_finance_categories(
  p_tenant_id uuid
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.finance_categories (tenant_id, code, name, kind, dre_group, active, is_system)
  VALUES
    (p_tenant_id, 'rent', 'Aluguel', 'expense', 'operating_expense', true, true),
    (p_tenant_id, 'energy', 'Energia', 'expense', 'operating_expense', true, true),
    (p_tenant_id, 'water', 'Água', 'expense', 'operating_expense', true, true),
    (p_tenant_id, 'internet', 'Internet', 'expense', 'operating_expense', true, true),
    (p_tenant_id, 'salaries', 'Salários', 'expense', 'operating_expense', true, true),
    (p_tenant_id, 'services', 'Serviços', 'expense', 'operating_expense', true, true),
    (p_tenant_id, 'marketing', 'Marketing', 'expense', 'operating_expense', true, true),
    (p_tenant_id, 'fees', 'Taxas', 'expense', 'operating_expense', true, true),
    (p_tenant_id, 'maintenance', 'Manutenção', 'expense', 'operating_expense', true, true),
    (p_tenant_id, 'inventory_purchase', 'Compra de Insumos / Estoque', 'expense', 'inventory_purchase', true, true),
    (p_tenant_id, 'other_expenses', 'Outras despesas', 'expense', 'operating_expense', true, true),
    (p_tenant_id, 'other_revenue', 'Outras receitas', 'revenue', 'other_revenue', true, true)
  ON CONFLICT (tenant_id, code) WHERE code IS NOT NULL DO NOTHING;
END;
$$;

-- ============================================================================
-- RPC: settle_finance_payable
-- Baixa parcial ou quitação atômica e idempotente de conta a pagar
-- ============================================================================
CREATE OR REPLACE FUNCTION public.settle_finance_payable(
  p_tenant_id uuid,
  p_store_id uuid,
  p_payable_id uuid,
  p_amount_cents integer,
  p_payment_method text,
  p_settled_at timestamptz,
  p_proof_reference text,
  p_notes text,
  p_actor_id uuid,
  p_idempotency_key uuid,
  p_request_hash text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_existing public.finance_payable_settlements%ROWTYPE;
  v_payable public.finance_payables%ROWTYPE;
  v_settlement_id uuid;
  v_new_paid_cents integer;
  v_new_status text;
  v_effective_settled_at timestamptz := COALESCE(p_settled_at, now());
  v_clean_proof text := NULLIF(trim(p_proof_reference), '');
  v_clean_notes text := NULLIF(trim(p_notes), '');
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'idempotency_key_required' USING ERRCODE = 'P0001';
  END IF;
  IF p_amount_cents IS NULL OR p_amount_cents <= 0 THEN
    RAISE EXCEPTION 'invalid_settlement_amount' USING ERRCODE = 'P0001';
  END IF;

  -- 1. Idempotência pré-lock
  SELECT * INTO v_existing
  FROM public.finance_payable_settlements
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND idempotency_key = p_idempotency_key;

  IF FOUND THEN
    IF v_existing.request_hash <> p_request_hash THEN
      RAISE EXCEPTION 'idempotency_key_mismatch' USING ERRCODE = 'P0001';
    END IF;
    SELECT * INTO v_payable FROM public.finance_payables WHERE id = v_existing.payable_id;
    RETURN jsonb_build_object(
      'replayed', true,
      'settlement_id', v_existing.id,
      'payable_id', v_payable.id,
      'paid_amount_cents', v_payable.paid_amount_cents,
      'status', v_payable.status
    );
  END IF;

  -- 2. Lock na conta a pagar
  SELECT * INTO v_payable
  FROM public.finance_payables
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND id = p_payable_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'payable_not_found' USING ERRCODE = 'P0001';
  END IF;

  -- 3. Revalidação de idempotência pós-lock
  SELECT * INTO v_existing
  FROM public.finance_payable_settlements
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND idempotency_key = p_idempotency_key;

  IF FOUND THEN
    IF v_existing.request_hash <> p_request_hash THEN
      RAISE EXCEPTION 'idempotency_key_mismatch' USING ERRCODE = 'P0001';
    END IF;
    RETURN jsonb_build_object(
      'replayed', true,
      'settlement_id', v_existing.id,
      'payable_id', v_payable.id,
      'paid_amount_cents', v_payable.paid_amount_cents,
      'status', v_payable.status
    );
  END IF;

  IF v_payable.status = 'canceled' THEN
    RAISE EXCEPTION 'payable_canceled' USING ERRCODE = 'P0001';
  END IF;

  IF v_payable.status = 'paid' OR v_payable.paid_amount_cents >= v_payable.amount_cents THEN
    RAISE EXCEPTION 'payable_already_paid' USING ERRCODE = 'P0001';
  END IF;

  v_new_paid_cents := v_payable.paid_amount_cents + p_amount_cents;
  IF v_new_paid_cents > v_payable.amount_cents THEN
    RAISE EXCEPTION 'settlement_exceeds_remaining_balance' USING ERRCODE = 'P0001';
  END IF;

  v_new_status := CASE WHEN v_new_paid_cents = v_payable.amount_cents THEN 'paid' ELSE 'partially_paid' END;

  INSERT INTO public.finance_payable_settlements (
    tenant_id, store_id, payable_id, amount_cents, payment_method,
    settled_at, proof_reference, notes, performed_by_user_id, idempotency_key, request_hash
  ) VALUES (
    p_tenant_id, p_store_id, p_payable_id, p_amount_cents, p_payment_method,
    v_effective_settled_at, v_clean_proof, v_clean_notes, p_actor_id, p_idempotency_key, p_request_hash
  )
  RETURNING id INTO v_settlement_id;

  UPDATE public.finance_payables
  SET paid_amount_cents = v_new_paid_cents,
      status = v_new_status,
      payment_method = p_payment_method,
      paid_at = CASE WHEN v_new_status = 'paid' THEN v_effective_settled_at ELSE paid_at END,
      updated_at = now()
  WHERE id = p_payable_id;

  INSERT INTO public.finance_audit_logs (
    tenant_id, store_id, entity_type, entity_id, action, actor_user_id, payload_json
  ) VALUES (
    p_tenant_id, p_store_id, 'payable_settlement', v_settlement_id, 'settle', p_actor_id,
    jsonb_build_object(
      'payable_id', p_payable_id,
      'amount_cents', p_amount_cents,
      'new_paid_amount_cents', v_new_paid_cents,
      'new_status', v_new_status,
      'payment_method', p_payment_method
    )
  );

  RETURN jsonb_build_object(
    'replayed', false,
    'settlement_id', v_settlement_id,
    'payable_id', p_payable_id,
    'paid_amount_cents', v_new_paid_cents,
    'status', v_new_status
  );
END;
$$;

-- ============================================================================
-- RPC: cancel_finance_payable
-- Cancela conta a pagar em aberto sem baixas prévias
-- ============================================================================
CREATE OR REPLACE FUNCTION public.cancel_finance_payable(
  p_tenant_id uuid,
  p_store_id uuid,
  p_payable_id uuid,
  p_reason text,
  p_actor_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_payable public.finance_payables%ROWTYPE;
  v_clean_reason text := NULLIF(trim(p_reason), '');
BEGIN
  IF v_clean_reason IS NULL OR char_length(v_clean_reason) < 3 THEN
    RAISE EXCEPTION 'cancel_reason_required' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_payable
  FROM public.finance_payables
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND id = p_payable_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'payable_not_found' USING ERRCODE = 'P0001';
  END IF;

  IF v_payable.status = 'canceled' THEN
    RETURN jsonb_build_object('payable_id', v_payable.id, 'status', 'canceled');
  END IF;

  IF v_payable.status IN ('paid', 'partially_paid') OR v_payable.paid_amount_cents > 0 THEN
    RAISE EXCEPTION 'cannot_cancel_settled_payable' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.finance_payables
  SET status = 'canceled',
      canceled_at = now(),
      canceled_by_user_id = p_actor_id,
      cancel_reason = v_clean_reason,
      updated_at = now()
  WHERE id = p_payable_id;

  INSERT INTO public.finance_audit_logs (
    tenant_id, store_id, entity_type, entity_id, action, actor_user_id, payload_json
  ) VALUES (
    p_tenant_id, p_store_id, 'payable', p_payable_id, 'cancel', p_actor_id,
    jsonb_build_object('reason', v_clean_reason)
  );

  RETURN jsonb_build_object('payable_id', p_payable_id, 'status', 'canceled');
END;
$$;

-- ============================================================================
-- RPC: settle_finance_manual_receivable
-- Liquidação parcial ou total de recebível manual avulso
-- ============================================================================
CREATE OR REPLACE FUNCTION public.settle_finance_manual_receivable(
  p_tenant_id uuid,
  p_store_id uuid,
  p_receivable_id uuid,
  p_amount_cents integer,
  p_payment_method text,
  p_settled_at timestamptz,
  p_proof_reference text,
  p_notes text,
  p_actor_id uuid,
  p_idempotency_key uuid,
  p_request_hash text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_existing public.finance_receivable_settlements%ROWTYPE;
  v_rec public.finance_manual_receivables%ROWTYPE;
  v_settlement_id uuid;
  v_new_received_cents integer;
  v_new_status text;
  v_effective_settled_at timestamptz := COALESCE(p_settled_at, now());
  v_clean_proof text := NULLIF(trim(p_proof_reference), '');
  v_clean_notes text := NULLIF(trim(p_notes), '');
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'idempotency_key_required' USING ERRCODE = 'P0001';
  END IF;
  IF p_amount_cents IS NULL OR p_amount_cents <= 0 THEN
    RAISE EXCEPTION 'invalid_settlement_amount' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_existing
  FROM public.finance_receivable_settlements
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND idempotency_key = p_idempotency_key;

  IF FOUND THEN
    IF v_existing.request_hash <> p_request_hash THEN
      RAISE EXCEPTION 'idempotency_key_mismatch' USING ERRCODE = 'P0001';
    END IF;
    SELECT * INTO v_rec FROM public.finance_manual_receivables WHERE id = v_existing.receivable_id;
    RETURN jsonb_build_object(
      'replayed', true,
      'settlement_id', v_existing.id,
      'receivable_id', v_rec.id,
      'received_amount_cents', v_rec.received_amount_cents,
      'status', v_rec.status
    );
  END IF;

  SELECT * INTO v_rec
  FROM public.finance_manual_receivables
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND id = p_receivable_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'receivable_not_found' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_existing
  FROM public.finance_receivable_settlements
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND idempotency_key = p_idempotency_key;

  IF FOUND THEN
    IF v_existing.request_hash <> p_request_hash THEN
      RAISE EXCEPTION 'idempotency_key_mismatch' USING ERRCODE = 'P0001';
    END IF;
    RETURN jsonb_build_object(
      'replayed', true,
      'settlement_id', v_existing.id,
      'receivable_id', v_rec.id,
      'received_amount_cents', v_rec.received_amount_cents,
      'status', v_rec.status
    );
  END IF;

  IF v_rec.status = 'canceled' THEN
    RAISE EXCEPTION 'receivable_canceled' USING ERRCODE = 'P0001';
  END IF;

  IF v_rec.status = 'received' OR v_rec.received_amount_cents >= v_rec.amount_cents THEN
    RAISE EXCEPTION 'receivable_already_received' USING ERRCODE = 'P0001';
  END IF;

  v_new_received_cents := v_rec.received_amount_cents + p_amount_cents;
  IF v_new_received_cents > v_rec.amount_cents THEN
    RAISE EXCEPTION 'settlement_exceeds_remaining_balance' USING ERRCODE = 'P0001';
  END IF;

  v_new_status := CASE WHEN v_new_received_cents = v_rec.amount_cents THEN 'received' ELSE 'partially_received' END;

  INSERT INTO public.finance_receivable_settlements (
    tenant_id, store_id, receivable_id, amount_cents, payment_method,
    settled_at, proof_reference, notes, performed_by_user_id, idempotency_key, request_hash
  ) VALUES (
    p_tenant_id, p_store_id, p_receivable_id, p_amount_cents, p_payment_method,
    v_effective_settled_at, v_clean_proof, v_clean_notes, p_actor_id, p_idempotency_key, p_request_hash
  )
  RETURNING id INTO v_settlement_id;

  UPDATE public.finance_manual_receivables
  SET received_amount_cents = v_new_received_cents,
      status = v_new_status,
      payment_method = p_payment_method,
      received_at = CASE WHEN v_new_status = 'received' THEN v_effective_settled_at ELSE received_at END,
      updated_at = now()
  WHERE id = p_receivable_id;

  INSERT INTO public.finance_audit_logs (
    tenant_id, store_id, entity_type, entity_id, action, actor_user_id, payload_json
  ) VALUES (
    p_tenant_id, p_store_id, 'receivable_settlement', v_settlement_id, 'settle', p_actor_id,
    jsonb_build_object(
      'receivable_id', p_receivable_id,
      'amount_cents', p_amount_cents,
      'new_received_amount_cents', v_new_received_cents,
      'new_status', v_new_status,
      'payment_method', p_payment_method
    )
  );

  RETURN jsonb_build_object(
    'replayed', false,
    'settlement_id', v_settlement_id,
    'receivable_id', p_receivable_id,
    'received_amount_cents', v_new_received_cents,
    'status', v_new_status
  );
END;
$$;

-- ============================================================================
-- RPC: cancel_finance_manual_receivable
-- ============================================================================
CREATE OR REPLACE FUNCTION public.cancel_finance_manual_receivable(
  p_tenant_id uuid,
  p_store_id uuid,
  p_receivable_id uuid,
  p_reason text,
  p_actor_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_rec public.finance_manual_receivables%ROWTYPE;
  v_clean_reason text := NULLIF(trim(p_reason), '');
BEGIN
  IF v_clean_reason IS NULL OR char_length(v_clean_reason) < 3 THEN
    RAISE EXCEPTION 'cancel_reason_required' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_rec
  FROM public.finance_manual_receivables
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND id = p_receivable_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'receivable_not_found' USING ERRCODE = 'P0001';
  END IF;

  IF v_rec.status = 'canceled' THEN
    RETURN jsonb_build_object('receivable_id', v_rec.id, 'status', 'canceled');
  END IF;

  IF v_rec.status IN ('received', 'partially_received') OR v_rec.received_amount_cents > 0 THEN
    RAISE EXCEPTION 'cannot_cancel_settled_receivable' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.finance_manual_receivables
  SET status = 'canceled',
      canceled_at = now(),
      canceled_by_user_id = p_actor_id,
      cancel_reason = v_clean_reason,
      updated_at = now()
  WHERE id = p_receivable_id;

  INSERT INTO public.finance_audit_logs (
    tenant_id, store_id, entity_type, entity_id, action, actor_user_id, payload_json
  ) VALUES (
    p_tenant_id, p_store_id, 'manual_receivable', p_receivable_id, 'cancel', p_actor_id,
    jsonb_build_object('reason', v_clean_reason)
  );

  RETURN jsonb_build_object('receivable_id', p_receivable_id, 'status', 'canceled');
END;
$$;

-- ============================================================================
-- RPC: reconcile_order_payment
-- Conciliação financeira operacional por pedido com cálculo de diferença
-- ============================================================================
CREATE OR REPLACE FUNCTION public.reconcile_order_payment(
  p_tenant_id uuid,
  p_store_id uuid,
  p_order_id uuid,
  p_informed_cents integer,
  p_notes text,
  p_actor_id uuid,
  p_idempotency_key uuid,
  p_request_hash text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_existing public.finance_reconciliations%ROWTYPE;
  v_order public.orders%ROWTYPE;
  v_event_id uuid;
  v_expected_cents integer;
  v_difference_cents integer;
  v_status text;
  v_reconciliation_id uuid;
  v_clean_notes text := NULLIF(trim(p_notes), '');
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'idempotency_key_required' USING ERRCODE = 'P0001';
  END IF;
  IF p_informed_cents IS NULL OR p_informed_cents < 0 THEN
    RAISE EXCEPTION 'invalid_informed_amount' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_existing
  FROM public.finance_reconciliations
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND idempotency_key = p_idempotency_key;

  IF FOUND THEN
    IF v_existing.request_hash <> p_request_hash THEN
      RAISE EXCEPTION 'idempotency_key_mismatch' USING ERRCODE = 'P0001';
    END IF;
    RETURN jsonb_build_object(
      'replayed', true,
      'reconciliation_id', v_existing.id,
      'order_id', v_existing.order_id,
      'expected_cents', v_existing.expected_cents,
      'informed_cents', v_existing.informed_cents,
      'difference_cents', v_existing.difference_cents,
      'status', v_existing.status
    );
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'order_not_found' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_existing
  FROM public.finance_reconciliations
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND idempotency_key = p_idempotency_key;

  IF FOUND THEN
    IF v_existing.request_hash <> p_request_hash THEN
      RAISE EXCEPTION 'idempotency_key_mismatch' USING ERRCODE = 'P0001';
    END IF;
    RETURN jsonb_build_object(
      'replayed', true,
      'reconciliation_id', v_existing.id,
      'order_id', v_existing.order_id,
      'expected_cents', v_existing.expected_cents,
      'informed_cents', v_existing.informed_cents,
      'difference_cents', v_existing.difference_cents,
      'status', v_existing.status
    );
  END IF;

  SELECT id INTO v_event_id
  FROM public.payment_events
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND order_id = p_order_id AND action = 'confirm'
  ORDER BY created_at DESC
  LIMIT 1;

  v_expected_cents := CASE WHEN v_order.payment_status = 'paid' THEN v_order.total_cents ELSE 0 END;
  v_difference_cents := p_informed_cents - v_expected_cents;
  v_status := CASE WHEN v_difference_cents = 0 THEN 'reconciled' ELSE 'divergent' END;

  INSERT INTO public.finance_reconciliations (
    tenant_id, store_id, order_id, payment_event_id, method,
    expected_cents, informed_cents, difference_cents, status, notes,
    reconciled_by_user_id, reconciled_at, idempotency_key, request_hash
  ) VALUES (
    p_tenant_id, p_store_id, p_order_id, v_event_id, v_order.payment_method,
    v_expected_cents, p_informed_cents, v_difference_cents, v_status, v_clean_notes,
    p_actor_id, now(), p_idempotency_key, p_request_hash
  )
  ON CONFLICT (tenant_id, store_id, order_id)
  DO UPDATE SET
    payment_event_id = EXCLUDED.payment_event_id,
    method = EXCLUDED.method,
    expected_cents = EXCLUDED.expected_cents,
    informed_cents = EXCLUDED.informed_cents,
    difference_cents = EXCLUDED.difference_cents,
    status = EXCLUDED.status,
    notes = EXCLUDED.notes,
    reconciled_by_user_id = EXCLUDED.reconciled_by_user_id,
    reconciled_at = EXCLUDED.reconciled_at,
    idempotency_key = EXCLUDED.idempotency_key,
    request_hash = EXCLUDED.request_hash,
    updated_at = now()
  RETURNING id INTO v_reconciliation_id;

  INSERT INTO public.finance_audit_logs (
    tenant_id, store_id, entity_type, entity_id, action, actor_user_id, payload_json
  ) VALUES (
    p_tenant_id, p_store_id, 'reconciliation', v_reconciliation_id, 'reconcile', p_actor_id,
    jsonb_build_object(
      'order_id', p_order_id,
      'expected_cents', v_expected_cents,
      'informed_cents', p_informed_cents,
      'difference_cents', v_difference_cents,
      'status', v_status
    )
  );

  RETURN jsonb_build_object(
    'replayed', false,
    'reconciliation_id', v_reconciliation_id,
    'order_id', p_order_id,
    'expected_cents', v_expected_cents,
    'informed_cents', p_informed_cents,
    'difference_cents', v_difference_cents,
    'status', v_status
  );
END;
$$;

-- Restringir execução das RPCs exclusivamente ao service_role
REVOKE ALL ON FUNCTION public.ensure_default_finance_categories(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ensure_default_finance_categories(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.settle_finance_payable(uuid, uuid, uuid, integer, text, timestamptz, text, text, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_finance_payable(uuid, uuid, uuid, integer, text, timestamptz, text, text, uuid, uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.cancel_finance_payable(uuid, uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_finance_payable(uuid, uuid, uuid, text, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.settle_finance_manual_receivable(uuid, uuid, uuid, integer, text, timestamptz, text, text, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_finance_manual_receivable(uuid, uuid, uuid, integer, text, timestamptz, text, text, uuid, uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.cancel_finance_manual_receivable(uuid, uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_finance_manual_receivable(uuid, uuid, uuid, text, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.reconcile_order_payment(uuid, uuid, uuid, integer, text, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_order_payment(uuid, uuid, uuid, integer, text, uuid, uuid, text) TO service_role;

COMMIT;

