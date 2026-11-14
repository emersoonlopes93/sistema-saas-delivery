-- MVP-10.2: Reconciliação segura de transições externas de status de pedidos multi-marketplace
BEGIN;

CREATE OR REPLACE FUNCTION public.reconcile_external_marketplace_order_status(
  p_tenant_id uuid,
  p_store_id uuid,
  p_order_id uuid,
  p_next_status text,
  p_reason text DEFAULT NULL,
  p_external_event_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_ext_id text := NULLIF(btrim(COALESCE(p_external_event_id, '')), '');
  v_curr_rank integer;
  v_next_rank integer;
  v_history_reason text;
  v_now timestamptz := now();
BEGIN
  IF p_next_status NOT IN ('accepted', 'preparing', 'ready', 'dispatched', 'delivered', 'canceled') THEN
    RAISE EXCEPTION 'invalid_external_order_status' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
    AND tenant_id = p_tenant_id
    AND store_id = p_store_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'order_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF v_order.operational_status = p_next_status THEN
    RETURN jsonb_build_object(
      'id', v_order.id,
      'previousStatus', v_order.operational_status,
      'operationalStatus', v_order.operational_status,
      'updatedAt', v_order.updated_at,
      'noOp', true
    );
  END IF;

  IF v_order.operational_status IN ('delivered', 'canceled') THEN
    RAISE EXCEPTION 'terminal_order_state' USING ERRCODE = 'P0001';
  END IF;

  IF p_next_status = 'dispatched' AND v_order.fulfillment_type <> 'delivery' THEN
    RAISE EXCEPTION 'invalid_external_order_transition' USING ERRCODE = 'P0001';
  END IF;

  v_curr_rank := CASE v_order.operational_status
    WHEN 'pending' THEN 0
    WHEN 'accepted' THEN 1
    WHEN 'preparing' THEN 2
    WHEN 'ready' THEN 3
    WHEN 'dispatched' THEN 4
    WHEN 'delivered' THEN 5
    ELSE -1
  END;

  v_next_rank := CASE p_next_status
    WHEN 'accepted' THEN 1
    WHEN 'preparing' THEN 2
    WHEN 'ready' THEN 3
    WHEN 'dispatched' THEN 4
    WHEN 'delivered' THEN 5
    WHEN 'canceled' THEN 99
    ELSE -1
  END;

  IF v_curr_rank < 0 OR v_next_rank < 0 THEN
    RAISE EXCEPTION 'invalid_external_order_transition' USING ERRCODE = 'P0001';
  END IF;

  IF p_next_status <> 'canceled' AND v_next_rank <= v_curr_rank THEN
    RAISE EXCEPTION 'regressive_external_order_transition' USING ERRCODE = 'P0001';
  END IF;

  IF v_order.operational_status = 'pending'
     AND p_next_status IN ('accepted', 'preparing', 'ready', 'dispatched', 'delivered') THEN
    PERFORM public.apply_order_inventory_consumption(p_tenant_id, p_store_id, v_order.id, NULL);
  END IF;

  IF p_next_status = 'canceled' THEN
    IF v_order.operational_status <> 'pending' THEN
      PERFORM public.reverse_order_inventory_consumption(
        p_tenant_id,
        p_store_id,
        v_order.id,
        NULL,
        COALESCE(v_reason, 'Cancelamento externo marketplace')
      );
    END IF;

    IF v_order.payment_status = 'pending' THEN
      UPDATE public.orders
      SET operational_status = 'canceled',
          payment_status = 'canceled',
          updated_at = v_now
      WHERE id = v_order.id
        AND operational_status = v_order.operational_status;

      INSERT INTO public.payment_records (
        tenant_id, order_id, method, status, amount_cents, created_at, updated_at
      ) VALUES (
        p_tenant_id, v_order.id, v_order.payment_method, 'canceled', v_order.total_cents, v_now, v_now
      )
      ON CONFLICT (tenant_id, order_id)
      DO UPDATE SET status = 'canceled', updated_at = v_now
      WHERE public.payment_records.status = 'pending';

      INSERT INTO public.payment_events (
        tenant_id, store_id, order_id, action, method, amount_cents, performed_by_user_id, reason, created_at
      ) VALUES (
        p_tenant_id,
        p_store_id,
        v_order.id,
        'cancel',
        v_order.payment_method,
        v_order.total_cents,
        NULL,
        COALESCE(v_reason, 'Cancelamento externo marketplace'),
        v_now
      );
    ELSE
      UPDATE public.orders
      SET operational_status = 'canceled',
          updated_at = v_now
      WHERE id = v_order.id
        AND operational_status = v_order.operational_status;
    END IF;
  ELSE
    UPDATE public.orders
    SET operational_status = p_next_status,
        updated_at = v_now
    WHERE id = v_order.id
      AND operational_status = v_order.operational_status;
  END IF;

  v_history_reason := CASE
    WHEN v_reason IS NOT NULL AND v_ext_id IS NOT NULL THEN v_reason || ' [' || v_ext_id || ']'
    WHEN v_reason IS NOT NULL THEN v_reason
    WHEN v_ext_id IS NOT NULL THEN 'Reconciliação externa [' || v_ext_id || ']'
    ELSE 'Reconciliação externa marketplace'
  END;

  INSERT INTO public.order_status_history (
    tenant_id, order_id, previous_status, new_status, changed_by_user_id, source, reason
  ) VALUES (
    p_tenant_id, v_order.id, v_order.operational_status, p_next_status, NULL, 'system', v_history_reason
  );

  RETURN jsonb_build_object(
    'id', v_order.id,
    'previousStatus', v_order.operational_status,
    'operationalStatus', p_next_status,
    'updatedAt', v_now,
    'noOp', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.reconcile_external_marketplace_order_status(uuid, uuid, uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_external_marketplace_order_status(uuid, uuid, uuid, text, text, text) TO service_role;

COMMIT;
