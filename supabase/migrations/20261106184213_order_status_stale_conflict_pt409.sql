-- Keep the transition function's public signature and security properties intact.
-- PT409 is a PostgREST custom HTTP status, unlike serialization SQLSTATE 40001.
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

  UPDATE public.orders SET operational_status = p_next_status, updated_at = now()
  WHERE id = v_order.id AND operational_status = p_expected_status;
  INSERT INTO public.order_status_history (tenant_id, order_id, previous_status, new_status, changed_by_user_id, source, reason)
  VALUES (p_tenant_id, v_order.id, v_order.operational_status, p_next_status, p_actor_id, 'store', v_reason);
  RETURN jsonb_build_object('id', v_order.id, 'operationalStatus', p_next_status, 'previousStatus', v_order.operational_status, 'updatedAt', now());
END;
$$;

REVOKE ALL ON FUNCTION public.transition_order_status(uuid, uuid, uuid, text, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.transition_order_status(uuid, uuid, uuid, text, text, uuid, text) TO service_role;
