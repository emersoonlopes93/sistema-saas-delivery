-- Migration 20261112230000: MVP-05 Gestão de Pagamentos e Fechamento de Caixa
-- Tabelas: cash_sessions, cash_movements, payment_events
-- RPCs: confirm_order_payment, refund_order_payment, open_cash_session, add_cash_movement, close_cash_session, get_cash_session_metrics, transition_order_status

BEGIN;

-- 0. Garantir constraint única composta em orders para suporte a FKs multi-loja (tenant_id, store_id, id)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'orders_tenant_store_id_key'
  ) THEN
    ALTER TABLE public.orders ADD CONSTRAINT orders_tenant_store_id_key UNIQUE (tenant_id, store_id, id);
  END IF;
END $$;

-- 1. Tabela de sessões de caixa (cash_sessions)
CREATE TABLE IF NOT EXISTS public.cash_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  opened_by_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  closed_by_user_id uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  opened_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  opening_balance_cents integer NOT NULL CHECK (opening_balance_cents >= 0 AND opening_balance_cents <= 100000000),
  closing_balance_cents integer CHECK (closing_balance_cents >= 0 AND closing_balance_cents <= 100000000),
  expected_balance_cents integer CHECK (expected_balance_cents >= 0 AND expected_balance_cents <= 100000000),
  difference_cents integer,
  difference_reason text,
  notes text,
  idempotency_key uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, store_id, id),
  CHECK (status = 'open' OR (closed_at IS NOT NULL AND closed_by_user_id IS NOT NULL AND closing_balance_cents IS NOT NULL AND expected_balance_cents IS NOT NULL)),
  CHECK (difference_cents IS NULL OR difference_cents = 0 OR (difference_reason IS NOT NULL AND length(trim(difference_reason)) >= 3))
);

-- Apenas uma sessão de caixa aberta por loja simultaneamente
CREATE UNIQUE INDEX IF NOT EXISTS cash_sessions_single_open_idx
  ON public.cash_sessions (tenant_id, store_id)
  WHERE (status = 'open');

CREATE UNIQUE INDEX IF NOT EXISTS cash_sessions_idempotency_idx
  ON public.cash_sessions (tenant_id, store_id, idempotency_key)
  WHERE (idempotency_key IS NOT NULL);

CREATE INDEX IF NOT EXISTS cash_sessions_store_opened_idx
  ON public.cash_sessions (tenant_id, store_id, opened_at DESC);

-- 2. Tabela de movimentações de caixa (cash_movements)
CREATE TABLE IF NOT EXISTS public.cash_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  cash_session_id uuid NOT NULL,
  type text NOT NULL CHECK (type IN ('supply', 'bleed')),
  amount_cents integer NOT NULL CHECK (amount_cents > 0 AND amount_cents <= 100000000),
  reason text NOT NULL CHECK (length(trim(reason)) >= 3),
  performed_by_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  idempotency_key uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, store_id, cash_session_id) REFERENCES public.cash_sessions(tenant_id, store_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS cash_movements_idempotency_idx
  ON public.cash_movements (tenant_id, store_id, idempotency_key)
  WHERE (idempotency_key IS NOT NULL);

CREATE INDEX IF NOT EXISTS cash_movements_session_idx
  ON public.cash_movements (tenant_id, store_id, cash_session_id, created_at DESC);

-- 3. Tabela de eventos de pagamento (payment_events)
CREATE TABLE IF NOT EXISTS public.payment_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  order_id uuid NOT NULL,
  cash_session_id uuid,
  action text NOT NULL CHECK (action IN ('confirm', 'cancel', 'refund')),
  method text NOT NULL CHECK (method IN ('cash', 'card', 'pix')),
  amount_cents integer NOT NULL CHECK (amount_cents >= 0 AND amount_cents <= 100000000),
  change_cents integer NOT NULL DEFAULT 0 CHECK (change_cents >= 0 AND change_cents <= 100000000),
  performed_by_user_id uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
  proof_reference text,
  reason text,
  idempotency_key uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, store_id, order_id) REFERENCES public.orders(tenant_id, store_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, order_id) REFERENCES public.payment_records(tenant_id, order_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, store_id, cash_session_id) REFERENCES public.cash_sessions(tenant_id, store_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS payment_events_idempotency_idx
  ON public.payment_events (tenant_id, store_id, idempotency_key)
  WHERE (idempotency_key IS NOT NULL);

CREATE INDEX IF NOT EXISTS payment_events_order_idx
  ON public.payment_events (tenant_id, order_id, created_at DESC);

CREATE INDEX IF NOT EXISTS payment_events_session_idx
  ON public.payment_events (tenant_id, store_id, cash_session_id)
  WHERE (cash_session_id IS NOT NULL);

-- Habilitar RLS estritamente apenas para as novas tabelas
ALTER TABLE public.cash_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_events ENABLE ROW LEVEL SECURITY;

-- REVOKE específico para as novas tabelas, preservando permissões de tabelas legadas
REVOKE ALL ON public.cash_sessions, public.cash_movements, public.payment_events FROM anon, authenticated;

-- ============================================================================
-- RPC: confirm_order_payment
-- Confirma recebimento manual de forma atômica e consistente
-- Bloqueia pedidos cancelados, suporta replay idempotente e associa sessão de caixa
-- ============================================================================
CREATE OR REPLACE FUNCTION public.confirm_order_payment(
  p_tenant_id uuid,
  p_store_id uuid,
  p_order_id uuid,
  p_actor_id uuid,
  p_idempotency_key uuid,
  p_proof_reference text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_payrec public.payment_records%ROWTYPE;
  v_existing_event public.payment_events%ROWTYPE;
  v_cash_session public.cash_sessions%ROWTYPE;
  v_cash_session_id uuid := NULL;
  v_event_id uuid;
  v_change_cents integer := 0;
  v_clean_proof text := NULLIF(trim(p_proof_reference), '');
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'idempotency_key_required' USING ERRCODE = 'P0001';
  END IF;

  -- 1. Idempotência por chave
  SELECT * INTO v_existing_event
  FROM public.payment_events
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND idempotency_key = p_idempotency_key;

  IF FOUND THEN
    IF v_existing_event.order_id <> p_order_id 
       OR v_existing_event.action <> 'confirm' 
       OR (v_clean_proof IS NOT NULL AND v_existing_event.proof_reference IS DISTINCT FROM v_clean_proof) THEN
      RAISE EXCEPTION 'idempotency_key_mismatch' USING ERRCODE = 'P0001';
    END IF;

    RETURN jsonb_build_object(
      'orderId', v_existing_event.order_id,
      'paymentStatus', 'paid',
      'method', v_existing_event.method,
      'amountCents', v_existing_event.amount_cents,
      'changeCents', v_existing_event.change_cents,
      'cashSessionId', v_existing_event.cash_session_id,
      'eventId', v_existing_event.id,
      'replayed', true
    );
  END IF;

  -- 2. Lock FOR UPDATE no pedido e registro de pagamento
  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id AND tenant_id = p_tenant_id AND store_id = p_store_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'order_not_found' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_payrec
  FROM public.payment_records
  WHERE tenant_id = p_tenant_id AND order_id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    -- Compatibilidade com pedidos legados sem registro prévio de pagamento
    INSERT INTO public.payment_records (
      tenant_id, order_id, method, status, amount_cents, created_at, updated_at
    ) VALUES (
      p_tenant_id, p_order_id, v_order.payment_method, 'pending', v_order.total_cents, now(), now()
    )
    RETURNING * INTO v_payrec;
  END IF;

  -- Revalidação de idempotência pós-lock (para transações concorrentes com mesma chave que aguardaram o lock)
  IF p_idempotency_key IS NOT NULL THEN
    SELECT * INTO v_existing_event
    FROM public.payment_events
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND idempotency_key = p_idempotency_key;

    IF FOUND THEN
      IF v_existing_event.order_id <> p_order_id 
         OR v_existing_event.action <> 'confirm' 
         OR (v_clean_proof IS NOT NULL AND v_existing_event.proof_reference IS DISTINCT FROM v_clean_proof) THEN
        RAISE EXCEPTION 'idempotency_key_mismatch' USING ERRCODE = 'P0001';
      END IF;

      RETURN jsonb_build_object(
        'orderId', v_existing_event.order_id,
        'paymentStatus', 'paid',
        'method', v_existing_event.method,
        'amountCents', v_existing_event.amount_cents,
        'changeCents', v_existing_event.change_cents,
        'cashSessionId', v_existing_event.cash_session_id,
        'eventId', v_existing_event.id,
        'replayed', true
      );
    END IF;
  END IF;

  -- 3. Validação de status operacional e financeiro
  IF v_order.operational_status = 'canceled' THEN
    RAISE SQLSTATE 'PT409' USING MESSAGE = 'cannot_pay_canceled_order';
  END IF;
  IF v_order.payment_status = 'canceled' THEN
    RAISE SQLSTATE 'PT409' USING MESSAGE = 'order_payment_canceled';
  END IF;
  IF v_order.payment_status = 'paid' THEN
    RAISE SQLSTATE 'PT409' USING MESSAGE = 'payment_already_confirmed';
  END IF;
  IF v_order.payment_status = 'refunded' THEN
    RAISE SQLSTATE 'PT409' USING MESSAGE = 'order_payment_refunded';
  END IF;
  IF v_order.payment_status <> 'pending' THEN
    RAISE EXCEPTION 'invalid_payment_status' USING ERRCODE = 'P0001';
  END IF;

  -- 4. Associação de sessão de caixa e validação de dinheiro
  SELECT * INTO v_cash_session
  FROM public.cash_sessions
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND status = 'open'
  FOR UPDATE;

  IF FOUND THEN
    v_cash_session_id := v_cash_session.id;
  END IF;

  IF v_order.payment_method = 'cash' THEN
    IF v_cash_session_id IS NULL THEN
      RAISE EXCEPTION 'cash_session_required' USING ERRCODE = 'P0001';
    END IF;

    IF v_order.change_for_cents IS NOT NULL AND v_order.change_for_cents > v_order.total_cents THEN
      v_change_cents := v_order.change_for_cents - v_order.total_cents;
    END IF;
  END IF;

  -- 5. Atualização atômica
  UPDATE public.orders
  SET payment_status = 'paid', updated_at = now()
  WHERE id = v_order.id;

  UPDATE public.payment_records
  SET status = 'paid', updated_at = now()
  WHERE id = v_payrec.id;

  BEGIN
    INSERT INTO public.payment_events (
      tenant_id, store_id, order_id, cash_session_id,
      action, method, amount_cents, change_cents, performed_by_user_id,
      proof_reference, idempotency_key, created_at
    ) VALUES (
      p_tenant_id, p_store_id, v_order.id, v_cash_session_id,
      'confirm', v_order.payment_method, v_order.total_cents, v_change_cents, p_actor_id,
      v_clean_proof, p_idempotency_key, now()
    ) RETURNING id INTO v_event_id;
  EXCEPTION WHEN unique_violation THEN
    -- Resolução concorrente: consulta evento inserido simultaneamente
    SELECT * INTO v_existing_event
    FROM public.payment_events
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND idempotency_key = p_idempotency_key;

    IF FOUND THEN
      IF v_existing_event.order_id <> p_order_id OR v_existing_event.action <> 'confirm' THEN
        RAISE EXCEPTION 'idempotency_key_mismatch' USING ERRCODE = 'P0001';
      END IF;

      RETURN jsonb_build_object(
        'orderId', v_existing_event.order_id,
        'paymentStatus', 'paid',
        'method', v_existing_event.method,
        'amountCents', v_existing_event.amount_cents,
        'changeCents', v_existing_event.change_cents,
        'cashSessionId', v_existing_event.cash_session_id,
        'eventId', v_existing_event.id,
        'replayed', true
      );
    ELSE
      RAISE SQLSTATE 'PT409' USING MESSAGE = 'concurrent_payment_conflict';
    END IF;
  END;

  RETURN jsonb_build_object(
    'orderId', v_order.id,
    'paymentStatus', 'paid',
    'method', v_order.payment_method,
    'amountCents', v_order.total_cents,
    'changeCents', v_change_cents,
    'cashSessionId', v_cash_session_id,
    'eventId', v_event_id,
    'replayed', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_order_payment(uuid, uuid, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_order_payment(uuid, uuid, uuid, uuid, uuid, text) TO service_role;

-- ============================================================================
-- RPC: refund_order_payment
-- Estorno financeiro auditável de recebimento comprovado
-- Se pagamento foi em dinheiro:
--   - Exige sessão aberta no momento para a devolução física
--   - Valida saldo disponível na gaveta física aberta
--   - Preserva intocada qualquer sessão anterior que já esteja fechada
--   - Registra o evento no caixa aberto atual mantendo rastreabilidade completa
-- ============================================================================
CREATE OR REPLACE FUNCTION public.refund_order_payment(
  p_tenant_id uuid,
  p_store_id uuid,
  p_order_id uuid,
  p_actor_id uuid,
  p_reason text,
  p_idempotency_key uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_payrec public.payment_records%ROWTYPE;
  v_existing_event public.payment_events%ROWTYPE;
  v_original_cash_session_id uuid := NULL;
  v_cash_session public.cash_sessions%ROWTYPE;
  v_cash_session_id uuid := NULL;
  v_event_id uuid;
  v_clean_reason text := NULLIF(trim(p_reason), '');
  v_cash_sales integer := 0;
  v_cash_refunds integer := 0;
  v_supplies integer := 0;
  v_bleeds integer := 0;
  v_current_balance integer := 0;
BEGIN
  IF v_clean_reason IS NULL OR length(v_clean_reason) < 3 THEN
    RAISE EXCEPTION 'refund_reason_required' USING ERRCODE = 'P0001';
  END IF;

  -- 1. Idempotência por chave
  IF p_idempotency_key IS NOT NULL THEN
    SELECT * INTO v_existing_event
    FROM public.payment_events
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND idempotency_key = p_idempotency_key;

    IF FOUND THEN
      IF v_existing_event.order_id <> p_order_id 
         OR v_existing_event.action <> 'refund' 
         OR (v_existing_event.reason IS DISTINCT FROM v_clean_reason) THEN
        RAISE EXCEPTION 'idempotency_key_mismatch' USING ERRCODE = 'P0001';
      END IF;

      RETURN jsonb_build_object(
        'orderId', v_existing_event.order_id,
        'paymentStatus', 'refunded',
        'method', v_existing_event.method,
        'amountCents', v_existing_event.amount_cents,
        'cashSessionId', v_existing_event.cash_session_id,
        'eventId', v_existing_event.id,
        'replayed', true
      );
    END IF;
  END IF;

  -- 2. Lock FOR UPDATE no pedido e no registro de pagamento
  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id AND tenant_id = p_tenant_id AND store_id = p_store_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'order_not_found' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_payrec
  FROM public.payment_records
  WHERE tenant_id = p_tenant_id AND order_id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.payment_records (
      tenant_id, order_id, method, status, amount_cents, created_at, updated_at
    ) VALUES (
      p_tenant_id, p_order_id, v_order.payment_method, v_order.payment_status, v_order.total_cents, now(), now()
    )
    RETURNING * INTO v_payrec;
  END IF;

  -- Revalidação de idempotência pós-lock (para concorrência com mesma chave)
  IF p_idempotency_key IS NOT NULL THEN
    SELECT * INTO v_existing_event
    FROM public.payment_events
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND idempotency_key = p_idempotency_key;

    IF FOUND THEN
      IF v_existing_event.order_id <> p_order_id 
         OR v_existing_event.action <> 'refund' 
         OR (v_existing_event.reason IS DISTINCT FROM v_clean_reason) THEN
        RAISE EXCEPTION 'idempotency_key_mismatch' USING ERRCODE = 'P0001';
      END IF;

      RETURN jsonb_build_object(
        'orderId', v_existing_event.order_id,
        'paymentStatus', 'refunded',
        'method', v_existing_event.method,
        'amountCents', v_existing_event.amount_cents,
        'cashSessionId', v_existing_event.cash_session_id,
        'eventId', v_existing_event.id,
        'replayed', true
      );
    END IF;
  END IF;

  -- 3. Validação de status: somente pedidos pagos podem ser estornados
  IF v_order.payment_status = 'refunded' THEN
    RAISE SQLSTATE 'PT409' USING MESSAGE = 'order_already_refunded';
  ELSIF v_order.payment_status <> 'paid' THEN
    RAISE SQLSTATE 'PT409' USING MESSAGE = 'cannot_refund_unpaid_order';
  END IF;

  -- 4. Tratamento seguro para estorno de dinheiro físico
  IF v_order.payment_method = 'cash' THEN
    -- Obter a sessão de caixa onde o pagamento foi originalmente confirmado
    SELECT cash_session_id INTO v_original_cash_session_id
    FROM public.payment_events
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND order_id = p_order_id AND action = 'confirm'
    ORDER BY created_at DESC
    LIMIT 1;

    -- Devolução física em dinheiro EXIGE sessão de caixa aberta no momento
    SELECT * INTO v_cash_session
    FROM public.cash_sessions
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND status = 'open'
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'cash_session_required_for_cash_refund' USING ERRCODE = 'P0001';
    END IF;

    -- Validar se a gaveta da sessão aberta tem saldo suficiente para a devolução
    SELECT COALESCE(SUM(amount_cents), 0) INTO v_cash_sales
    FROM public.payment_events
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND cash_session_id = v_cash_session.id AND action = 'confirm' AND method = 'cash';

    SELECT COALESCE(SUM(amount_cents), 0) INTO v_cash_refunds
    FROM public.payment_events
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND cash_session_id = v_cash_session.id AND action = 'refund' AND method = 'cash';

    SELECT COALESCE(SUM(amount_cents), 0) INTO v_supplies
    FROM public.cash_movements
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND cash_session_id = v_cash_session.id AND type = 'supply';

    SELECT COALESCE(SUM(amount_cents), 0) INTO v_bleeds
    FROM public.cash_movements
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND cash_session_id = v_cash_session.id AND type = 'bleed';

    v_current_balance := v_cash_session.opening_balance_cents + v_cash_sales - v_cash_refunds + v_supplies - v_bleeds;

    IF v_order.total_cents > v_current_balance THEN
      RAISE EXCEPTION 'insufficient_cash_balance_for_refund' USING ERRCODE = 'P0001';
    END IF;

    v_cash_session_id := v_cash_session.id;
  END IF;

  -- 5. Atualização atômica
  UPDATE public.orders
  SET payment_status = 'refunded', updated_at = now()
  WHERE id = v_order.id;

  UPDATE public.payment_records
  SET status = 'refunded', updated_at = now()
  WHERE id = v_payrec.id;

  BEGIN
    INSERT INTO public.payment_events (
      tenant_id, store_id, order_id, cash_session_id,
      action, method, amount_cents, change_cents, performed_by_user_id,
      reason, idempotency_key, created_at
    ) VALUES (
      p_tenant_id, p_store_id, v_order.id, v_cash_session_id,
      'refund', v_order.payment_method, v_order.total_cents, 0, p_actor_id,
      v_clean_reason, p_idempotency_key, now()
    ) RETURNING id INTO v_event_id;
  EXCEPTION WHEN unique_violation THEN
    SELECT * INTO v_existing_event
    FROM public.payment_events
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND idempotency_key = p_idempotency_key;

    IF FOUND THEN
      IF v_existing_event.order_id <> p_order_id OR v_existing_event.action <> 'refund' THEN
        RAISE EXCEPTION 'idempotency_key_mismatch' USING ERRCODE = 'P0001';
      END IF;

      RETURN jsonb_build_object(
        'orderId', v_existing_event.order_id,
        'paymentStatus', 'refunded',
        'method', v_existing_event.method,
        'amountCents', v_existing_event.amount_cents,
        'cashSessionId', v_existing_event.cash_session_id,
        'eventId', v_existing_event.id,
        'replayed', true
      );
    ELSE
      RAISE SQLSTATE 'PT409' USING MESSAGE = 'concurrent_refund_conflict';
    END IF;
  END;

  RETURN jsonb_build_object(
    'orderId', v_order.id,
    'paymentStatus', 'refunded',
    'method', v_order.payment_method,
    'amountCents', v_order.total_cents,
    'cashSessionId', v_cash_session_id,
    'originalCashSessionId', v_original_cash_session_id,
    'eventId', v_event_id,
    'replayed', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.refund_order_payment(uuid, uuid, uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refund_order_payment(uuid, uuid, uuid, uuid, text, uuid) TO service_role;

-- ============================================================================
-- RPC: open_cash_session
-- Abertura segura de caixa com proteção contra concorrência e idempotência
-- ============================================================================
CREATE OR REPLACE FUNCTION public.open_cash_session(
  p_tenant_id uuid,
  p_store_id uuid,
  p_actor_id uuid,
  p_opening_balance_cents integer,
  p_notes text DEFAULT NULL,
  p_idempotency_key uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_existing public.cash_sessions%ROWTYPE;
  v_new_id uuid;
  v_clean_notes text := NULLIF(trim(p_notes), '');
BEGIN
  IF p_opening_balance_cents < 0 OR p_opening_balance_cents > 100000000 THEN
    RAISE EXCEPTION 'invalid_opening_balance' USING ERRCODE = 'P0001';
  END IF;

  -- 1. Idempotência por chave
  IF p_idempotency_key IS NOT NULL THEN
    SELECT * INTO v_existing
    FROM public.cash_sessions
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND idempotency_key = p_idempotency_key;

    IF FOUND THEN
      IF v_existing.opening_balance_cents <> p_opening_balance_cents THEN
        RAISE EXCEPTION 'idempotency_key_mismatch' USING ERRCODE = 'P0001';
      END IF;

      RETURN jsonb_build_object(
        'id', v_existing.id,
        'tenantId', v_existing.tenant_id,
        'storeId', v_existing.store_id,
        'status', v_existing.status,
        'openingBalanceCents', v_existing.opening_balance_cents,
        'openedAt', v_existing.opened_at,
        'replayed', true
      );
    END IF;
  END IF;

  -- 2. Verificar se já existe caixa aberto com lock FOR UPDATE
  SELECT * INTO v_existing
  FROM public.cash_sessions
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND status = 'open'
  LIMIT 1
  FOR UPDATE;

  IF FOUND THEN
    -- Revalidação de idempotência pós-lock (para transação concorrente idêntica que acabou de abrir)
    IF p_idempotency_key IS NOT NULL AND v_existing.idempotency_key = p_idempotency_key THEN
      IF v_existing.opening_balance_cents <> p_opening_balance_cents THEN
        RAISE EXCEPTION 'idempotency_key_mismatch' USING ERRCODE = 'P0001';
      END IF;

      RETURN jsonb_build_object(
        'id', v_existing.id,
        'tenantId', v_existing.tenant_id,
        'storeId', v_existing.store_id,
        'status', v_existing.status,
        'openingBalanceCents', v_existing.opening_balance_cents,
        'openedAt', v_existing.opened_at,
        'replayed', true
      );
    END IF;

    RAISE SQLSTATE 'PT409' USING MESSAGE = 'cash_session_already_open';
  END IF;

  -- 3. Inserção protegida pelo índice parcial e idempotência
  BEGIN
    INSERT INTO public.cash_sessions (
      tenant_id, store_id, opened_by_user_id, status, opened_at,
      opening_balance_cents, notes, idempotency_key, created_at, updated_at
    ) VALUES (
      p_tenant_id, p_store_id, p_actor_id, 'open', now(),
      p_opening_balance_cents, v_clean_notes, p_idempotency_key, now(), now()
    ) RETURNING id INTO v_new_id;
  EXCEPTION WHEN unique_violation THEN
    IF p_idempotency_key IS NOT NULL THEN
      SELECT * INTO v_existing
      FROM public.cash_sessions
      WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND idempotency_key = p_idempotency_key;

      IF FOUND THEN
        IF v_existing.opening_balance_cents <> p_opening_balance_cents THEN
          RAISE EXCEPTION 'idempotency_key_mismatch' USING ERRCODE = 'P0001';
        END IF;

        RETURN jsonb_build_object(
          'id', v_existing.id,
          'tenantId', v_existing.tenant_id,
          'storeId', v_existing.store_id,
          'status', v_existing.status,
          'openingBalanceCents', v_existing.opening_balance_cents,
          'openedAt', v_existing.opened_at,
          'replayed', true
        );
      END IF;
    END IF;

    RAISE SQLSTATE 'PT409' USING MESSAGE = 'cash_session_already_open';
  END;

  RETURN jsonb_build_object(
    'id', v_new_id,
    'tenantId', p_tenant_id,
    'storeId', p_store_id,
    'status', 'open',
    'openingBalanceCents', p_opening_balance_cents,
    'openedAt', now(),
    'replayed', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.open_cash_session(uuid, uuid, uuid, integer, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.open_cash_session(uuid, uuid, uuid, integer, text, uuid) TO service_role;

-- ============================================================================
-- RPC: add_cash_movement
-- Suprimento ou sangria de caixa com verificação atômica de saldo disponível e idempotência
-- ============================================================================
CREATE OR REPLACE FUNCTION public.add_cash_movement(
  p_tenant_id uuid,
  p_store_id uuid,
  p_session_id uuid,
  p_actor_id uuid,
  p_type text,
  p_amount_cents integer,
  p_reason text,
  p_idempotency_key uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_session public.cash_sessions%ROWTYPE;
  v_clean_reason text := NULLIF(trim(p_reason), '');
  v_cash_sales integer := 0;
  v_cash_refunds integer := 0;
  v_supplies integer := 0;
  v_bleeds integer := 0;
  v_current_balance integer := 0;
  v_movement_id uuid;
  v_existing_movement public.cash_movements%ROWTYPE;
BEGIN
  IF p_type NOT IN ('supply', 'bleed') THEN
    RAISE EXCEPTION 'invalid_movement_type' USING ERRCODE = 'P0001';
  END IF;
  IF p_amount_cents <= 0 OR p_amount_cents > 100000000 THEN
    RAISE EXCEPTION 'invalid_movement_amount' USING ERRCODE = 'P0001';
  END IF;
  IF v_clean_reason IS NULL OR length(v_clean_reason) < 3 THEN
    RAISE EXCEPTION 'movement_reason_required' USING ERRCODE = 'P0001';
  END IF;

  -- 1. Idempotência por chave
  IF p_idempotency_key IS NOT NULL THEN
    SELECT * INTO v_existing_movement
    FROM public.cash_movements
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND idempotency_key = p_idempotency_key;

    IF FOUND THEN
      IF v_existing_movement.cash_session_id <> p_session_id 
         OR v_existing_movement.type <> p_type 
         OR v_existing_movement.amount_cents <> p_amount_cents
         OR v_existing_movement.reason <> v_clean_reason THEN
        RAISE EXCEPTION 'idempotency_key_mismatch' USING ERRCODE = 'P0001';
      END IF;

      RETURN jsonb_build_object(
        'id', v_existing_movement.id,
        'cashSessionId', v_existing_movement.cash_session_id,
        'type', v_existing_movement.type,
        'amountCents', v_existing_movement.amount_cents,
        'reason', v_existing_movement.reason,
        'replayed', true
      );
    END IF;
  END IF;

  -- 2. Lock FOR UPDATE na sessão
  SELECT * INTO v_session
  FROM public.cash_sessions
  WHERE id = p_session_id AND tenant_id = p_tenant_id AND store_id = p_store_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'cash_session_not_found' USING ERRCODE = 'P0001';
  END IF;

  -- Revalidação de idempotência pós-lock (para requisições simultâneas com mesma chave)
  IF p_idempotency_key IS NOT NULL THEN
    SELECT * INTO v_existing_movement
    FROM public.cash_movements
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND idempotency_key = p_idempotency_key;

    IF FOUND THEN
      IF v_existing_movement.cash_session_id <> p_session_id 
         OR v_existing_movement.type <> p_type 
         OR v_existing_movement.amount_cents <> p_amount_cents
         OR v_existing_movement.reason <> v_clean_reason THEN
        RAISE EXCEPTION 'idempotency_key_mismatch' USING ERRCODE = 'P0001';
      END IF;

      RETURN jsonb_build_object(
        'id', v_existing_movement.id,
        'cashSessionId', v_existing_movement.cash_session_id,
        'type', v_existing_movement.type,
        'amountCents', v_existing_movement.amount_cents,
        'reason', v_existing_movement.reason,
        'replayed', true
      );
    END IF;
  END IF;

  IF v_session.status <> 'open' THEN
    RAISE SQLSTATE 'PT409' USING MESSAGE = 'cash_session_closed';
  END IF;

  -- 3. Se for sangria, verificar saldo em dinheiro disponível
  IF p_type = 'bleed' THEN
    SELECT COALESCE(SUM(amount_cents), 0) INTO v_cash_sales
    FROM public.payment_events
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND cash_session_id = p_session_id AND action = 'confirm' AND method = 'cash';

    SELECT COALESCE(SUM(amount_cents), 0) INTO v_cash_refunds
    FROM public.payment_events
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND cash_session_id = p_session_id AND action = 'refund' AND method = 'cash';

    SELECT COALESCE(SUM(amount_cents), 0) INTO v_supplies
    FROM public.cash_movements
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND cash_session_id = p_session_id AND type = 'supply';

    SELECT COALESCE(SUM(amount_cents), 0) INTO v_bleeds
    FROM public.cash_movements
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND cash_session_id = p_session_id AND type = 'bleed';

    v_current_balance := v_session.opening_balance_cents + v_cash_sales - v_cash_refunds + v_supplies - v_bleeds;

    IF p_amount_cents > v_current_balance THEN
      RAISE EXCEPTION 'insufficient_cash_balance' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  BEGIN
    INSERT INTO public.cash_movements (
      tenant_id, store_id, cash_session_id, type, amount_cents,
      reason, performed_by_user_id, idempotency_key, created_at
    ) VALUES (
      p_tenant_id, p_store_id, p_session_id, p_type, p_amount_cents,
      v_clean_reason, p_actor_id, p_idempotency_key, now()
    ) RETURNING id INTO v_movement_id;
  EXCEPTION WHEN unique_violation THEN
    SELECT * INTO v_existing_movement
    FROM public.cash_movements
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND idempotency_key = p_idempotency_key;

    IF FOUND THEN
      IF v_existing_movement.cash_session_id <> p_session_id 
         OR v_existing_movement.type <> p_type 
         OR v_existing_movement.amount_cents <> p_amount_cents
         OR v_existing_movement.reason <> v_clean_reason THEN
        RAISE EXCEPTION 'idempotency_key_mismatch' USING ERRCODE = 'P0001';
      END IF;

      RETURN jsonb_build_object(
        'id', v_existing_movement.id,
        'cashSessionId', v_existing_movement.cash_session_id,
        'type', v_existing_movement.type,
        'amountCents', v_existing_movement.amount_cents,
        'reason', v_existing_movement.reason,
        'replayed', true
      );
    ELSE
      RAISE SQLSTATE 'PT409' USING MESSAGE = 'concurrent_movement_conflict';
    END IF;
  END;

  RETURN jsonb_build_object(
    'id', v_movement_id,
    'cashSessionId', p_session_id,
    'type', p_type,
    'amountCents', p_amount_cents,
    'reason', v_clean_reason,
    'replayed', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.add_cash_movement(uuid, uuid, uuid, uuid, text, integer, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.add_cash_movement(uuid, uuid, uuid, uuid, text, integer, text, uuid) TO service_role;

-- ============================================================================
-- RPC: close_cash_session
-- Fechamento atômico do caixa com cálculo do saldo esperado e conferência cega
-- ============================================================================
CREATE OR REPLACE FUNCTION public.close_cash_session(
  p_tenant_id uuid,
  p_store_id uuid,
  p_session_id uuid,
  p_actor_id uuid,
  p_closing_balance_cents integer,
  p_difference_reason text DEFAULT NULL,
  p_notes text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_session public.cash_sessions%ROWTYPE;
  v_cash_sales integer := 0;
  v_cash_refunds integer := 0;
  v_supplies integer := 0;
  v_bleeds integer := 0;
  v_expected integer := 0;
  v_difference integer := 0;
  v_clean_diff_reason text := NULLIF(trim(p_difference_reason), '');
  v_pix_sales integer := 0;
  v_card_sales integer := 0;
BEGIN
  IF p_closing_balance_cents < 0 OR p_closing_balance_cents > 100000000 THEN
    RAISE EXCEPTION 'invalid_closing_balance' USING ERRCODE = 'P0001';
  END IF;

  -- 1. Lock FOR UPDATE na sessão
  SELECT * INTO v_session
  FROM public.cash_sessions
  WHERE id = p_session_id AND tenant_id = p_tenant_id AND store_id = p_store_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'cash_session_not_found' USING ERRCODE = 'P0001';
  END IF;

  IF v_session.status <> 'open' THEN
    RAISE SQLSTATE 'PT409' USING MESSAGE = 'cash_session_already_closed';
  END IF;

  -- 2. Cálculo autoritativo do saldo físico esperado no servidor (somente dinheiro e movimentações)
  SELECT COALESCE(SUM(amount_cents), 0) INTO v_cash_sales
  FROM public.payment_events
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND cash_session_id = p_session_id AND action = 'confirm' AND method = 'cash';

  SELECT COALESCE(SUM(amount_cents), 0) INTO v_cash_refunds
  FROM public.payment_events
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND cash_session_id = p_session_id AND action = 'refund' AND method = 'cash';

  SELECT COALESCE(SUM(amount_cents), 0) INTO v_supplies
  FROM public.cash_movements
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND cash_session_id = p_session_id AND type = 'supply';

  SELECT COALESCE(SUM(amount_cents), 0) INTO v_bleeds
  FROM public.cash_movements
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND cash_session_id = p_session_id AND type = 'bleed';

  v_expected := v_session.opening_balance_cents + v_cash_sales - v_cash_refunds + v_supplies - v_bleeds;
  v_difference := p_closing_balance_cents - v_expected;

  -- 3. Se houver diferença (quebra ou sobra), exigir justificativa obrigatória
  IF v_difference <> 0 AND (v_clean_diff_reason IS NULL OR length(v_clean_diff_reason) < 3) THEN
    RAISE EXCEPTION 'difference_reason_required' USING ERRCODE = 'P0001';
  END IF;

  -- 4. Métricas adicionais de Pix e Cartão associadas ao turno (não compõem o saldo físico da gaveta)
  SELECT COALESCE(SUM(amount_cents), 0) INTO v_pix_sales
  FROM public.payment_events
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND cash_session_id = p_session_id AND action = 'confirm' AND method = 'pix';

  SELECT COALESCE(SUM(amount_cents), 0) INTO v_card_sales
  FROM public.payment_events
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND cash_session_id = p_session_id AND action = 'confirm' AND method = 'card';

  -- 5. Atualização definitiva e imutável do fechamento
  UPDATE public.cash_sessions
  SET
    status = 'closed',
    closed_at = now(),
    closed_by_user_id = p_actor_id,
    closing_balance_cents = p_closing_balance_cents,
    expected_balance_cents = v_expected,
    difference_cents = v_difference,
    difference_reason = v_clean_diff_reason,
    notes = COALESCE(NULLIF(trim(p_notes), ''), notes),
    updated_at = now()
  WHERE id = v_session.id;

  RETURN jsonb_build_object(
    'id', v_session.id,
    'status', 'closed',
    'openedAt', v_session.opened_at,
    'closedAt', now(),
    'openingBalanceCents', v_session.opening_balance_cents,
    'expectedBalanceCents', v_expected,
    'closingBalanceCents', p_closing_balance_cents,
    'differenceCents', v_difference,
    'differenceReason', v_clean_diff_reason,
    'cashSalesCents', v_cash_sales,
    'cashRefundsCents', v_cash_refunds,
    'suppliesCents', v_supplies,
    'bleedsCents', v_bleeds,
    'pixSalesCents', v_pix_sales,
    'cardSalesCents', v_card_sales
  );
END;
$$;

REVOKE ALL ON FUNCTION public.close_cash_session(uuid, uuid, uuid, uuid, integer, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.close_cash_session(uuid, uuid, uuid, uuid, integer, text, text) TO service_role;

-- ============================================================================
-- RPC: get_cash_session_metrics
-- Agregação direta no PostgreSQL de métricas financeiras da sessão de caixa
-- Elimina riscos de paginação e truncamento da Supabase Data API
-- ============================================================================
CREATE OR REPLACE FUNCTION public.get_cash_session_metrics(
  p_tenant_id uuid,
  p_store_id uuid,
  p_session_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_session public.cash_sessions%ROWTYPE;
  v_cash_sales integer := 0;
  v_cash_refunds integer := 0;
  v_pix_sales integer := 0;
  v_card_sales integer := 0;
  v_supplies integer := 0;
  v_bleeds integer := 0;
  v_opening integer := 0;
  v_expected integer := 0;
  v_current integer := 0;
BEGIN
  SELECT * INTO v_session
  FROM public.cash_sessions
  WHERE id = p_session_id AND tenant_id = p_tenant_id AND store_id = p_store_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'cash_session_not_found' USING ERRCODE = 'P0001';
  END IF;

  SELECT COALESCE(SUM(amount_cents), 0) INTO v_cash_sales
  FROM public.payment_events
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND cash_session_id = p_session_id AND action = 'confirm' AND method = 'cash';

  SELECT COALESCE(SUM(amount_cents), 0) INTO v_cash_refunds
  FROM public.payment_events
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND cash_session_id = p_session_id AND action = 'refund' AND method = 'cash';

  SELECT COALESCE(SUM(amount_cents), 0) INTO v_pix_sales
  FROM public.payment_events
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND cash_session_id = p_session_id AND action = 'confirm' AND method = 'pix';

  SELECT COALESCE(SUM(amount_cents), 0) INTO v_card_sales
  FROM public.payment_events
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND cash_session_id = p_session_id AND action = 'confirm' AND method = 'card';

  SELECT COALESCE(SUM(amount_cents), 0) INTO v_supplies
  FROM public.cash_movements
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND cash_session_id = p_session_id AND type = 'supply';

  SELECT COALESCE(SUM(amount_cents), 0) INTO v_bleeds
  FROM public.cash_movements
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND cash_session_id = p_session_id AND type = 'bleed';

  v_opening := v_session.opening_balance_cents;
  v_expected := v_opening + v_cash_sales - v_cash_refunds + v_supplies - v_bleeds;
  v_current := CASE WHEN v_session.status = 'closed' AND v_session.closing_balance_cents IS NOT NULL
                    THEN v_session.closing_balance_cents
                    ELSE v_expected
               END;

  RETURN jsonb_build_object(
    'cashSalesCents', v_cash_sales,
    'cashRefundsCents', v_cash_refunds,
    'pixSalesCents', v_pix_sales,
    'cardSalesCents', v_card_sales,
    'suppliesCents', v_supplies,
    'bleedsCents', v_bleeds,
    'openingBalanceCents', v_opening,
    'expectedBalanceCents', v_expected,
    'currentBalanceCents', v_current
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_cash_session_metrics(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_cash_session_metrics(uuid, uuid, uuid) TO service_role;

-- ============================================================================
-- RPC: transition_order_status (Evolução MVP-05)
-- Sincroniza atomicamente cancelamento operacional com cancelamento financeiro
-- Protege pedidos pagos (payment_status = 'paid') de cancelamento sem fluxo de estorno
-- ============================================================================
CREATE OR REPLACE FUNCTION public.transition_order_status(
  p_tenant_id uuid,
  p_store_id uuid,
  p_order_id uuid,
  p_expected_status text,
  p_next_status text,
  p_actor_id uuid,
  p_reason text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_reason text := NULLIF(trim(p_reason), '');
BEGIN
  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id AND tenant_id = p_tenant_id AND store_id = p_store_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'order_not_found' USING ERRCODE = 'P0001';
  END IF;
  IF v_order.operational_status <> p_expected_status THEN
    RAISE SQLSTATE 'PT409' USING MESSAGE = 'stale_order_status';
  END IF;

  IF p_next_status = 'accepted' AND v_order.operational_status = 'pending' THEN NULL;
  ELSIF p_next_status = 'preparing' AND v_order.operational_status = 'accepted' THEN NULL;
  ELSIF p_next_status = 'ready' AND v_order.operational_status = 'preparing' THEN NULL;
  ELSIF p_next_status = 'dispatched' AND v_order.operational_status = 'ready' AND v_order.fulfillment_type = 'delivery' THEN NULL;
  ELSIF p_next_status = 'delivered' AND ((v_order.operational_status = 'ready' AND v_order.fulfillment_type = 'pickup') OR (v_order.operational_status = 'dispatched' AND v_order.fulfillment_type = 'delivery')) THEN NULL;
  ELSIF p_next_status = 'canceled' AND v_order.operational_status IN ('pending', 'accepted') AND v_reason IS NOT NULL THEN NULL;
  ELSE
    RAISE EXCEPTION 'invalid_order_transition' USING ERRCODE = 'P0001';
  END IF;

  IF p_next_status = 'canceled' THEN
    IF v_order.payment_status = 'pending' THEN
      UPDATE public.orders
      SET operational_status = 'canceled', payment_status = 'canceled', updated_at = now()
      WHERE id = v_order.id AND operational_status = p_expected_status;

      -- Compatibilidade com pedidos legados sem payment_records prévio
      INSERT INTO public.payment_records (
        tenant_id, order_id, method, status, amount_cents, created_at, updated_at
      ) VALUES (
        p_tenant_id, v_order.id, v_order.payment_method, 'canceled', v_order.total_cents, now(), now()
      )
      ON CONFLICT (tenant_id, order_id)
      DO UPDATE SET status = 'canceled', updated_at = now()
      WHERE public.payment_records.status = 'pending';

      INSERT INTO public.payment_events (
        tenant_id, store_id, order_id, action, method, amount_cents, performed_by_user_id, reason, created_at
      ) VALUES (
        p_tenant_id, p_store_id, v_order.id, 'cancel', v_order.payment_method, v_order.total_cents, p_actor_id, v_reason, now()
      );
    ELSE
      -- Pedidos já pagos ou estornados: mantém integridade financeira inalterada (exige estorno explícito)
      UPDATE public.orders
      SET operational_status = 'canceled', updated_at = now()
      WHERE id = v_order.id AND operational_status = p_expected_status;
    END IF;
  ELSE
    UPDATE public.orders SET operational_status = p_next_status, updated_at = now()
    WHERE id = v_order.id AND operational_status = p_expected_status;
  END IF;

  INSERT INTO public.order_status_history (tenant_id, order_id, previous_status, new_status, changed_by_user_id, source, reason)
  VALUES (p_tenant_id, v_order.id, v_order.operational_status, p_next_status, p_actor_id, 'store', v_reason);

  RETURN jsonb_build_object(
    'id', v_order.id,
    'operationalStatus', p_next_status,
    'previousStatus', v_order.operational_status,
    'updatedAt', now()
  );
END;
$$;

REVOKE ALL ON FUNCTION public.transition_order_status(uuid, uuid, uuid, text, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.transition_order_status(uuid, uuid, uuid, text, text, uuid, text) TO service_role;

COMMIT;
