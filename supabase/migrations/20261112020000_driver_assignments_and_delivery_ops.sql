-- ==============================================================================
-- MIGRATION P3B: GESTÃO DE ENTREGADORES E ATRIBUIÇÃO DE PEDIDOS POR LOJA
-- ==============================================================================

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS assigned_driver_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS assigned_at timestamptz,
  ADD COLUMN IF NOT EXISTS assigned_by_user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS assignment_version integer NOT NULL DEFAULT 0 CHECK (assignment_version >= 0);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'orders_pickup_no_driver_chk'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_pickup_no_driver_chk
      CHECK (fulfillment_type = 'delivery' OR assigned_driver_id IS NULL);
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS orders_store_driver_status_idx
  ON public.orders (tenant_id, store_id, assigned_driver_id, operational_status);

CREATE TABLE IF NOT EXISTS public.order_driver_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  order_id uuid NOT NULL,
  previous_driver_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  driver_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  assigned_by_user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  order_status text NOT NULL CHECK (order_status IN ('accepted', 'preparing', 'ready', 'dispatched')),
  assignment_version integer NOT NULL CHECK (assignment_version > 0),
  reason text CHECK (reason IS NULL OR length(trim(reason)) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, order_id, assignment_version),
  FOREIGN KEY (tenant_id, order_id) REFERENCES public.orders(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS order_driver_assignments_store_created_idx
  ON public.order_driver_assignments (tenant_id, store_id, created_at DESC);

CREATE INDEX IF NOT EXISTS order_driver_assignments_order_idx
  ON public.order_driver_assignments (tenant_id, order_id, assignment_version DESC);

ALTER TABLE public.order_driver_assignments ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.order_driver_assignments FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.order_driver_assignments TO service_role;

-- ------------------------------------------------------------------------------
-- RPC 1: Atribuição e reatribuição atômica de entregador com controle de versão
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.assign_order_driver(
  p_tenant_id uuid,
  p_store_id uuid,
  p_order_id uuid,
  p_driver_id uuid,
  p_actor_id uuid,
  p_expected_version integer,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_driver_name text;
  v_driver_email text;
  v_next_version integer;
  v_assignment_id uuid;
  v_now timestamptz := now();
  v_reason text := NULLIF(trim(p_reason), '');
  v_is_reassignment boolean;
BEGIN
  SELECT *
  INTO v_order
  FROM public.orders
  WHERE id = p_order_id
    AND tenant_id = p_tenant_id
    AND store_id = p_store_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('assigned', false, 'reason', 'order_not_found');
  END IF;

  IF v_order.fulfillment_type <> 'delivery' THEN
    RETURN jsonb_build_object('assigned', false, 'reason', 'pickup_not_allowed');
  END IF;

  IF v_order.operational_status NOT IN ('accepted', 'preparing', 'ready', 'dispatched') THEN
    RETURN jsonb_build_object(
      'assigned', false,
      'reason', 'invalid_order_status',
      'currentStatus', v_order.operational_status
    );
  END IF;

  SELECT COALESCE(p.full_name, ''), COALESCE(p.email, '')
  INTO v_driver_name, v_driver_email
  FROM public.tenant_memberships tm
  JOIN public.roles r ON r.id = tm.role_id
  JOIN public.store_memberships sm ON sm.user_id = tm.user_id AND sm.store_id = p_store_id
  JOIN public.stores s ON s.id = sm.store_id AND s.tenant_id = p_tenant_id
  LEFT JOIN public.profiles p ON p.id = tm.user_id
  WHERE tm.tenant_id = p_tenant_id
    AND tm.user_id = p_driver_id
    AND tm.status = 'active'
    AND r.code = 'driver'
    AND sm.status = 'active'
    AND s.status = 'active'
  FOR SHARE OF tm, sm;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('assigned', false, 'reason', 'driver_not_authorized');
  END IF;

  IF p_expected_version IS NULL OR v_order.assignment_version <> p_expected_version THEN
    RETURN jsonb_build_object(
      'assigned', false,
      'reason', 'version_conflict',
      'currentVersion', v_order.assignment_version
    );
  END IF;

  IF v_order.assigned_driver_id IS NOT NULL AND v_order.assigned_driver_id = p_driver_id THEN
    RETURN jsonb_build_object(
      'assigned', false,
      'reason', 'same_driver',
      'currentVersion', v_order.assignment_version
    );
  END IF;

  INSERT INTO public.profiles (id, email, full_name)
  SELECT u.id, COALESCE(u.email, ''), COALESCE(u.raw_user_meta_data->>'full_name', '')
  FROM auth.users u
  WHERE u.id IN (p_actor_id, p_driver_id)
  ON CONFLICT (id) DO NOTHING;

  v_is_reassignment := (v_order.assigned_driver_id IS NOT NULL);
  v_next_version := v_order.assignment_version + 1;

  UPDATE public.orders
  SET assigned_driver_id = p_driver_id,
      assigned_at = v_now,
      assigned_by_user_id = p_actor_id,
      assignment_version = v_next_version,
      updated_at = v_now
  WHERE id = v_order.id;

  INSERT INTO public.order_driver_assignments (
    tenant_id,
    store_id,
    order_id,
    previous_driver_id,
    driver_id,
    assigned_by_user_id,
    order_status,
    assignment_version,
    reason,
    created_at
  ) VALUES (
    p_tenant_id,
    p_store_id,
    v_order.id,
    v_order.assigned_driver_id,
    p_driver_id,
    p_actor_id,
    v_order.operational_status,
    v_next_version,
    v_reason,
    v_now
  )
  RETURNING id INTO v_assignment_id;

  RETURN jsonb_build_object(
    'assigned', true,
    'assignmentId', v_assignment_id,
    'orderId', v_order.id,
    'orderNumber', v_order.order_number,
    'previousDriverId', v_order.assigned_driver_id,
    'driverId', p_driver_id,
    'driverName', v_driver_name,
    'driverEmail', v_driver_email,
    'assignmentVersion', v_next_version,
    'assignedAt', v_now,
    'isReassignment', v_is_reassignment,
    'operationalStatus', v_order.operational_status
  );
END;
$$;

REVOKE ALL ON FUNCTION public.assign_order_driver(uuid, uuid, uuid, uuid, uuid, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assign_order_driver(uuid, uuid, uuid, uuid, uuid, integer, text) TO service_role;

-- ------------------------------------------------------------------------------
-- RPC 2: Transição segura de entrega (ready -> dispatched -> delivered)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.transition_delivery_order_status(
  p_tenant_id uuid,
  p_store_id uuid,
  p_order_id uuid,
  p_expected_status text,
  p_next_status text,
  p_actor_id uuid,
  p_require_assigned_driver boolean,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_now timestamptz := now();
  v_reason text := NULLIF(trim(p_reason), '');
BEGIN
  SELECT *
  INTO v_order
  FROM public.orders
  WHERE id = p_order_id
    AND tenant_id = p_tenant_id
    AND store_id = p_store_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('transitioned', false, 'reason', 'order_not_found');
  END IF;

  IF v_order.fulfillment_type <> 'delivery' THEN
    RETURN jsonb_build_object('transitioned', false, 'reason', 'pickup_not_allowed');
  END IF;

  IF v_order.assigned_driver_id IS NULL THEN
    RETURN jsonb_build_object('transitioned', false, 'reason', 'driver_not_assigned');
  END IF;

  IF p_require_assigned_driver AND v_order.assigned_driver_id <> p_actor_id THEN
    RETURN jsonb_build_object('transitioned', false, 'reason', 'not_assigned_driver');
  END IF;

  PERFORM 1
  FROM public.tenant_memberships tm
  JOIN public.roles r ON r.id = tm.role_id
  JOIN public.store_memberships sm ON sm.user_id = tm.user_id AND sm.store_id = p_store_id
  JOIN public.stores s ON s.id = sm.store_id AND s.tenant_id = p_tenant_id
  WHERE tm.tenant_id = p_tenant_id
    AND tm.user_id = v_order.assigned_driver_id
    AND tm.status = 'active'
    AND r.code = 'driver'
    AND sm.status = 'active'
    AND s.status = 'active';

  IF NOT FOUND THEN
    RETURN jsonb_build_object('transitioned', false, 'reason', 'driver_revoked');
  END IF;

  IF v_order.operational_status <> p_expected_status THEN
    RETURN jsonb_build_object(
      'transitioned', false,
      'reason', 'stale_order_status',
      'currentStatus', v_order.operational_status
    );
  END IF;

  IF NOT (
    (v_order.operational_status = 'ready' AND p_next_status = 'dispatched')
    OR (v_order.operational_status = 'dispatched' AND p_next_status = 'delivered')
  ) THEN
    RETURN jsonb_build_object('transitioned', false, 'reason', 'invalid_delivery_transition');
  END IF;

  UPDATE public.orders
  SET operational_status = p_next_status,
      updated_at = v_now
  WHERE id = v_order.id
    AND operational_status = p_expected_status;

  INSERT INTO public.order_status_history (
    tenant_id,
    order_id,
    previous_status,
    new_status,
    changed_by_user_id,
    source,
    reason,
    created_at
  ) VALUES (
    p_tenant_id,
    v_order.id,
    v_order.operational_status,
    p_next_status,
    p_actor_id,
    'store',
    COALESCE(
      v_reason,
      CASE WHEN p_next_status = 'dispatched' THEN 'Saiu para entrega' ELSE 'Entrega confirmada' END
    ),
    v_now
  );

  RETURN jsonb_build_object(
    'transitioned', true,
    'id', v_order.id,
    'orderNumber', v_order.order_number,
    'previousStatus', v_order.operational_status,
    'operationalStatus', p_next_status,
    'assignedDriverId', v_order.assigned_driver_id,
    'updatedAt', v_now
  );
END;
$$;

REVOKE ALL ON FUNCTION public.transition_delivery_order_status(uuid, uuid, uuid, text, text, uuid, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.transition_delivery_order_status(uuid, uuid, uuid, text, text, uuid, boolean, text) TO service_role;

