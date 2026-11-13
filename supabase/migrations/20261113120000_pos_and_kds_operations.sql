-- ============================================================================
-- MVP-06: OPERAÇÕES DE LOJA (PDV DE BALCÃO E KDS DE COZINHA)
-- Reutiliza orders, order_items, order_item_modifiers, order_status_history,
-- payment_records, payment_events e cash_sessions sem duplicação.
-- Garante compatibilidade integral com os pedidos legados e storefront.
-- ============================================================================

BEGIN;

-- 1. Evolução segura de public.orders para suportar pedidos presenciais (PDV)
-- Permite pedidos de balcão sem cliente cadastrado (sem criar registros falsos)
ALTER TABLE public.orders
  ALTER COLUMN customer_id DROP NOT NULL;

ALTER TABLE public.orders
  ALTER COLUMN customer_phone DROP NOT NULL;

-- Atualiza constraint de source para aceitar 'storefront' e 'pos'
DO $$
DECLARE
  v_constraint_name text;
BEGIN
  SELECT conname INTO v_constraint_name
  FROM pg_constraint
  WHERE conrelid = 'public.orders'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%source%'
  LIMIT 1;

  IF v_constraint_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.orders DROP CONSTRAINT %I', v_constraint_name);
  END IF;
END $$;

ALTER TABLE public.orders
  ADD CONSTRAINT orders_source_check CHECK (source IN ('storefront', 'pos'));

-- Rastreabilidade opcional do operador que lançou o pedido no PDV
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS created_by_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL;

-- Observações por item para exibição fiel no KDS e Central de Pedidos
ALTER TABLE public.order_items
  ADD COLUMN IF NOT EXISTS notes text CHECK (notes IS NULL OR length(notes) <= 300);

-- Índice dedicado para leitura rápida do monitor KDS por unidade e status
CREATE INDEX IF NOT EXISTS orders_kds_active_idx
  ON public.orders (tenant_id, store_id, operational_status, created_at ASC)
  WHERE operational_status IN ('pending', 'accepted', 'preparing', 'ready');

-- 2. RPC: create_pos_order
-- Cria atomicamente o pedido presencial (source = 'pos', fulfillment = 'pickup'),
-- vincula cliente opcional ou mantém balcão anônimo, cria payment_records e,
-- quando confirmado e autorizado, registra payment_events vinculado ao caixa aberto.
CREATE OR REPLACE FUNCTION public.create_pos_order(
  p_tenant_id uuid,
  p_store_id uuid,
  p_actor_id uuid,
  p_idempotency_key uuid,
  p_request_hash text,
  p_payload jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_existing public.orders%ROWTYPE;
  v_existing_event public.payment_events%ROWTYPE;
  v_settings public.store_order_settings%ROWTYPE;
  v_customer public.customers%ROWTYPE;
  v_cash_session public.cash_sessions%ROWTYPE;
  v_customer_id uuid := NULL;
  v_customer_name text;
  v_customer_phone text := NULL;
  v_order_id uuid;
  v_item_id uuid;
  v_number integer;
  v_item jsonb;
  v_modifier jsonb;
  v_subtotal integer := 0;
  v_total integer;
  v_payment_method text;
  v_payment_status text := 'pending';
  v_confirm_payment boolean := false;
  v_change_for_cents integer := NULL;
  v_change_cents integer := 0;
  v_cash_session_id uuid := NULL;
  v_proof_reference text;
  v_notes text;
  v_customer_id_raw text;
BEGIN
  IF p_tenant_id IS NULL OR p_store_id IS NULL OR p_actor_id IS NULL OR p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'invalid_pos_context' USING ERRCODE = 'P0001';
  END IF;

  IF p_request_hash !~ '^[0-9a-f]{64}$'
     OR jsonb_typeof(p_payload) <> 'object'
     OR jsonb_typeof(p_payload->'items') <> 'array'
     OR jsonb_array_length(p_payload->'items') NOT BETWEEN 1 AND 30 THEN
    RAISE EXCEPTION 'invalid_order_payload' USING ERRCODE = 'P0001';
  END IF;

  -- Lock transacional por chave de idempotência para serializar submissões concorrentes da mesma venda
  PERFORM pg_advisory_xact_lock(
    hashtext('pos_order:' || p_tenant_id::text || ':' || p_store_id::text || ':' || p_idempotency_key::text)
  );

  SELECT * INTO v_existing
  FROM public.orders
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND idempotency_key = p_idempotency_key;

  IF FOUND THEN
    IF v_existing.request_hash <> p_request_hash THEN
      RAISE EXCEPTION 'idempotency_key_reused' USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO v_existing_event
    FROM public.payment_events
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND order_id = v_existing.id
      AND action = 'confirm'
    ORDER BY created_at DESC
    LIMIT 1;

    RETURN jsonb_build_object(
      'id', v_existing.id,
      'publicToken', v_existing.public_token,
      'orderNumber', v_existing.order_number,
      'source', v_existing.source,
      'fulfillmentType', v_existing.fulfillment_type,
      'customerId', v_existing.customer_id,
      'customerName', v_existing.customer_name,
      'subtotalCents', v_existing.subtotal_cents,
      'totalCents', v_existing.total_cents,
      'operationalStatus', v_existing.operational_status,
      'paymentMethod', v_existing.payment_method,
      'paymentStatus', v_existing.payment_status,
      'changeForCents', v_existing.change_for_cents,
      'changeCents', COALESCE(v_existing_event.change_cents, 0),
      'cashSessionId', v_existing_event.cash_session_id,
      'replayed', true
    );
  END IF;

  -- Validação de configurações da unidade e forma de pagamento
  SELECT * INTO v_settings
  FROM public.store_order_settings
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'checkout_not_configured' USING ERRCODE = 'P0001';
  END IF;

  v_payment_method := p_payload->>'paymentMethod';
  IF v_payment_method NOT IN ('cash', 'card', 'pix') THEN
    RAISE EXCEPTION 'invalid_payment_method' USING ERRCODE = 'P0001';
  END IF;

  IF (v_payment_method = 'cash' AND NOT v_settings.cash_enabled)
     OR (v_payment_method = 'card' AND NOT v_settings.card_enabled)
     OR (v_payment_method = 'pix' AND NOT v_settings.pix_enabled) THEN
    RAISE EXCEPTION 'payment_method_not_available' USING ERRCODE = 'P0001';
  END IF;

  -- Vinculação opcional de cliente sem criar registros falsos para balcão anônimo
  v_customer_id_raw := NULLIF(trim(COALESCE(p_payload->>'customerId', '')), '');
  IF v_customer_id_raw IS NOT NULL THEN
    SELECT * INTO v_customer
    FROM public.customers
    WHERE id = v_customer_id_raw::uuid
      AND tenant_id = p_tenant_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'customer_not_found' USING ERRCODE = 'P0001';
    END IF;

    v_customer_id := v_customer.id;
    v_customer_name := v_customer.name;
    v_customer_phone := v_customer.phone;
  ELSE
    v_customer_id := NULL;
    v_customer_name := COALESCE(NULLIF(trim(COALESCE(p_payload->>'customerName', '')), ''), 'Cliente Balcão');
    v_customer_phone := NULLIF(regexp_replace(COALESCE(p_payload->>'customerPhone', ''), '\D', '', 'g'), '');
  END IF;

  -- Consolidação e conferência estrita dos snapshots de itens já precificados no servidor
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_payload->'items') LOOP
    IF COALESCE((v_item->>'quantity')::integer, 0) NOT BETWEEN 1 AND 50
       OR COALESCE((v_item->>'unitPriceCents')::integer, -1) < 0
       OR COALESCE((v_item->>'extrasCents')::integer, -1) < 0
       OR COALESCE((v_item->>'totalCents')::integer, -1) <> (v_item->>'quantity')::integer * ((v_item->>'unitPriceCents')::integer + (v_item->>'extrasCents')::integer) THEN
      RAISE EXCEPTION 'invalid_item_snapshot' USING ERRCODE = 'P0001';
    END IF;
    v_subtotal := v_subtotal + (v_item->>'totalCents')::integer;
  END LOOP;

  v_total := v_subtotal;
  v_confirm_payment := COALESCE((p_payload->>'confirmPayment')::boolean, false);
  v_proof_reference := NULLIF(trim(COALESCE(p_payload->>'proofReference', '')), '');
  v_notes := NULLIF(trim(COALESCE(p_payload->>'notes', '')), '');

  IF p_payload ? 'changeForCents' AND p_payload->>'changeForCents' IS NOT NULL THEN
    IF v_payment_method <> 'cash' THEN
      RAISE EXCEPTION 'invalid_change_payment_method' USING ERRCODE = 'P0001';
    END IF;
    v_change_for_cents := (p_payload->>'changeForCents')::integer;
    IF v_change_for_cents < v_total THEN
      RAISE EXCEPTION 'invalid_change_amount' USING ERRCODE = 'P0001';
    END IF;
    IF v_change_for_cents > v_total THEN
      v_change_cents := v_change_for_cents - v_total;
    END IF;
  END IF;

  IF v_confirm_payment THEN
    SELECT * INTO v_cash_session
    FROM public.cash_sessions
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND status = 'open'
    FOR UPDATE;

    IF FOUND THEN
      v_cash_session_id := v_cash_session.id;
    END IF;

    IF v_payment_method = 'cash' AND v_cash_session_id IS NULL THEN
      RAISE EXCEPTION 'cash_session_required' USING ERRCODE = 'P0001';
    END IF;

    v_payment_status := 'paid';
  ELSE
    v_payment_status := 'pending';
  END IF;

  -- Incremento sequencial por unidade
  INSERT INTO public.store_order_counters (tenant_id, store_id, next_number)
  VALUES (p_tenant_id, p_store_id, 1)
  ON CONFLICT (tenant_id, store_id)
  DO UPDATE SET next_number = public.store_order_counters.next_number + 1
  RETURNING next_number INTO v_number;

  -- Criação do pedido presencial já aceito para a fila de preparo/KDS
  INSERT INTO public.orders (
    tenant_id,
    store_id,
    customer_id,
    order_number,
    idempotency_key,
    request_hash,
    source,
    fulfillment_type,
    customer_name,
    customer_phone,
    subtotal_cents,
    delivery_fee_cents,
    discount_cents,
    total_cents,
    payment_method,
    payment_status,
    operational_status,
    change_for_cents,
    notes,
    created_by_user_id
  ) VALUES (
    p_tenant_id,
    p_store_id,
    v_customer_id,
    v_number,
    p_idempotency_key,
    p_request_hash,
    'pos',
    'pickup',
    v_customer_name,
    v_customer_phone,
    v_subtotal,
    0,
    0,
    v_total,
    v_payment_method,
    v_payment_status,
    'accepted',
    v_change_for_cents,
    v_notes,
    p_actor_id
  )
  RETURNING id INTO v_order_id;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_payload->'items') LOOP
    INSERT INTO public.order_items (
      tenant_id,
      order_id,
      product_id,
      product_name,
      variant_id,
      variant_name,
      quantity,
      unit_price_cents,
      extras_cents,
      total_cents,
      notes
    ) VALUES (
      p_tenant_id,
      v_order_id,
      (v_item->>'productId')::uuid,
      v_item->>'productName',
      (v_item->>'variantId')::uuid,
      v_item->>'variantName',
      (v_item->>'quantity')::integer,
      (v_item->>'unitPriceCents')::integer,
      (v_item->>'extrasCents')::integer,
      (v_item->>'totalCents')::integer,
      NULLIF(trim(COALESCE(v_item->>'notes', '')), '')
    )
    RETURNING id INTO v_item_id;

    FOR v_modifier IN SELECT value FROM jsonb_array_elements(COALESCE(v_item->'modifiers', '[]'::jsonb)) LOOP
      INSERT INTO public.order_item_modifiers (
        tenant_id,
        order_item_id,
        group_id,
        group_name,
        option_id,
        option_name,
        quantity,
        unit_price_cents,
        total_cents
      ) VALUES (
        p_tenant_id,
        v_item_id,
        (v_modifier->>'groupId')::uuid,
        v_modifier->>'groupName',
        (v_modifier->>'optionId')::uuid,
        v_modifier->>'optionName',
        (v_modifier->>'quantity')::integer,
        (v_modifier->>'unitPriceCents')::integer,
        (v_modifier->>'totalCents')::integer
      );
    END LOOP;
  END LOOP;

  -- Auditoria inicial de status operacional e registro financeiro
  INSERT INTO public.order_status_history (
    tenant_id, order_id, previous_status, new_status, changed_by_user_id, source, reason
  ) VALUES (
    p_tenant_id, v_order_id, NULL, 'accepted', p_actor_id, 'store', 'Pedido lançado no PDV de balcão'
  );

  INSERT INTO public.payment_records (
    tenant_id, order_id, method, status, amount_cents
  ) VALUES (
    p_tenant_id, v_order_id, v_payment_method, v_payment_status, v_total
  );

  IF v_confirm_payment THEN
    INSERT INTO public.payment_events (
      tenant_id, store_id, order_id, cash_session_id,
      action, method, amount_cents, change_cents,
      performed_by_user_id, proof_reference, idempotency_key, created_at
    ) VALUES (
      p_tenant_id, p_store_id, v_order_id, v_cash_session_id,
      'confirm', v_payment_method, v_total, v_change_cents,
      p_actor_id, v_proof_reference, p_idempotency_key, now()
    );
  END IF;

  RETURN (
    SELECT jsonb_build_object(
      'id', id,
      'publicToken', public_token,
      'orderNumber', order_number,
      'source', source,
      'fulfillmentType', fulfillment_type,
      'customerId', customer_id,
      'customerName', customer_name,
      'subtotalCents', subtotal_cents,
      'totalCents', total_cents,
      'operationalStatus', operational_status,
      'paymentMethod', payment_method,
      'paymentStatus', payment_status,
      'changeForCents', change_for_cents,
      'changeCents', v_change_cents,
      'cashSessionId', v_cash_session_id,
      'replayed', false
    )
    FROM public.orders
    WHERE id = v_order_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_pos_order(uuid, uuid, uuid, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_pos_order(uuid, uuid, uuid, uuid, text, jsonb) TO service_role;

COMMIT;

