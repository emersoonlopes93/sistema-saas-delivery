-- ==============================================================================
-- MVP-20.23 — Rastreamento contínuo do entregador pós-entrega (Radar da Frota)
-- ==============================================================================
-- Permite que o entregador continue rastreável no Radar interno do gestor mesmo
-- após finalizar a entrega (enquanto a sessão operacional estiver 'online' e com
-- consentimento de GPS ativo), preservando a privacidade do consumidor final:
-- `delivery_public_position(p_order_id)` continua restrita ao pedido em status
-- 'dispatched' e corrida 'en_route'.

-- 1. Tornar order_id e assignment_version opcionais em public.driver_last_locations
ALTER TABLE public.driver_last_locations
  ALTER COLUMN order_id DROP NOT NULL,
  ALTER COLUMN assignment_version DROP NOT NULL;

DO $$
DECLARE
  v_conname text;
BEGIN
  FOR v_conname IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'public.driver_last_locations'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%assignment_version%'
  LOOP
    EXECUTE format('ALTER TABLE public.driver_last_locations DROP CONSTRAINT IF EXISTS %I', v_conname);
  END LOOP;
END;
$$;

ALTER TABLE public.driver_last_locations
  ADD CONSTRAINT driver_last_locations_order_pair_check CHECK (
    (order_id IS NULL AND assignment_version IS NULL)
    OR (order_id IS NOT NULL AND assignment_version IS NOT NULL AND assignment_version > 0)
  );

-- 2. Trigger de sincronização com status do pedido: preservar última posição
--    do entregador (apenas desvinculando o pedido concluído/cancelado).
CREATE OR REPLACE FUNCTION public.sync_delivery_run_with_order_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.operational_status IS NOT DISTINCT FROM OLD.operational_status THEN
    RETURN NEW;
  END IF;

  IF NEW.operational_status = 'canceled' THEN
    UPDATE public.order_delivery_runs
    SET state = 'invalidated', closed_reason = 'order_canceled', updated_at = now()
    WHERE tenant_id = NEW.tenant_id AND order_id = NEW.id
      AND state NOT IN ('delivered', 'rejected', 'invalidated');
    IF FOUND THEN
      INSERT INTO public.delivery_run_events (tenant_id, store_id, order_id, assignment_version, driver_id, event_type, reason)
      VALUES (NEW.tenant_id, NEW.store_id, NEW.id, NEW.assignment_version, NEW.assigned_driver_id, 'invalidated', 'order_canceled');
    END IF;
    UPDATE public.driver_last_locations
    SET order_id = NULL, assignment_version = NULL
    WHERE tenant_id = NEW.tenant_id AND order_id = NEW.id;
  ELSIF NEW.operational_status = 'delivered' THEN
    UPDATE public.order_delivery_runs
    SET state = 'delivered', completed_at = now(), updated_at = now()
    WHERE tenant_id = NEW.tenant_id AND order_id = NEW.id
      AND state NOT IN ('delivered', 'rejected', 'invalidated');
    IF FOUND THEN
      INSERT INTO public.delivery_run_events (tenant_id, store_id, order_id, assignment_version, driver_id, event_type)
      VALUES (NEW.tenant_id, NEW.store_id, NEW.id, NEW.assignment_version, NEW.assigned_driver_id, 'delivered')
      ON CONFLICT DO NOTHING;
    END IF;
    UPDATE public.driver_last_locations
    SET order_id = NULL, assignment_version = NULL
    WHERE tenant_id = NEW.tenant_id AND order_id = NEW.id;
  ELSIF NEW.operational_status = 'dispatched' THEN
    UPDATE public.order_delivery_runs
    SET state = 'en_route', departed_at = coalesce(departed_at, now()), updated_at = now()
    WHERE tenant_id = NEW.tenant_id AND order_id = NEW.id
      AND state IN ('offered', 'accepted', 'picked_up');
  END IF;
  RETURN NEW;
END;
$$;

-- 3. driver_run_command: em arrive_destination e exception, desvincular pedido
--    sem apagar a posição operacional do entregador.
CREATE OR REPLACE FUNCTION public.driver_run_command(
  p_tenant_id uuid,
  p_store_id uuid,
  p_driver_id uuid,
  p_session_id uuid,
  p_generation bigint,
  p_order_id uuid,
  p_expected_version integer,
  p_command text,
  p_reason text DEFAULT NULL,
  p_exception_kind text DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL,
  p_auth_session_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_run public.order_delivery_runs%ROWTYPE;
  v_now timestamptz := now();
  v_reason text := left(NULLIF(trim(p_reason), ''), 500);
  v_tr jsonb;
  v_prev_event public.delivery_run_events%ROWTYPE;
BEGIN
  IF p_command NOT IN ('accept', 'reject', 'pickup', 'depart', 'arrive_destination', 'exception', 'resume', 'complete') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_command');
  END IF;
  IF p_idempotency_key IS NULL OR length(p_idempotency_key) < 8 OR length(p_idempotency_key) > 128 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'idempotency_key_required');
  END IF;

  SELECT * INTO v_prev_event FROM public.delivery_run_events
  WHERE tenant_id = p_tenant_id AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_prev_event.driver_id IS DISTINCT FROM p_driver_id OR v_prev_event.order_id IS DISTINCT FROM p_order_id THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'idempotency_conflict');
    END IF;
    SELECT * INTO v_run FROM public.order_delivery_runs WHERE tenant_id = p_tenant_id AND order_id = p_order_id;
    RETURN jsonb_build_object('ok', true, 'replayed', true, 'runState', v_run.state);
  END IF;

  SELECT * INTO v_order FROM public.orders
  WHERE id = p_order_id AND tenant_id = p_tenant_id AND store_id = p_store_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'order_not_found');
  END IF;

  IF NOT public.driver_session_valid(p_tenant_id, p_store_id, p_driver_id, p_session_id, p_generation, p_auth_session_id) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'session_invalid');
  END IF;
  IF NOT public.order_delivery_is_merchant_owned(
    v_order.fulfillment_type, v_order.source, v_order.external_provider,
    v_order.delivery_ownership, v_order.delivery_zone_name
  ) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_own_delivery');
  END IF;
  IF v_order.assigned_driver_id IS DISTINCT FROM p_driver_id
     OR p_expected_version IS NULL
     OR v_order.assignment_version <> p_expected_version THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'version_conflict', 'currentVersion', v_order.assignment_version);
  END IF;
  IF v_order.operational_status IN ('canceled', 'delivered') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'order_closed', 'currentStatus', v_order.operational_status);
  END IF;

  SELECT * INTO v_run FROM public.order_delivery_runs
  WHERE tenant_id = p_tenant_id AND order_id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO public.order_delivery_runs (
      tenant_id, order_id, store_id, driver_id, assignment_version, state, stop_sequence, accepted_at,
      departed_at
    ) VALUES (
      p_tenant_id, p_order_id, p_store_id, p_driver_id, v_order.assignment_version,
      CASE WHEN v_order.operational_status = 'dispatched' THEN 'en_route' ELSE 'accepted' END,
      public.driver_next_stop_sequence(p_tenant_id, p_store_id, p_driver_id), v_now,
      CASE WHEN v_order.operational_status = 'dispatched' THEN v_now END
    ) RETURNING * INTO v_run;
  END IF;
  IF v_run.driver_id <> p_driver_id OR v_run.assignment_version <> v_order.assignment_version THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'version_conflict', 'currentVersion', v_order.assignment_version);
  END IF;
  IF v_run.state IN ('rejected', 'invalidated', 'delivered') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'run_closed', 'runState', v_run.state);
  END IF;

  IF p_command = 'accept' THEN
    IF v_run.state <> 'offered' THEN
      RETURN jsonb_build_object('ok', true, 'replayed', true, 'runState', v_run.state);
    END IF;
    UPDATE public.order_delivery_runs SET state = 'accepted', accepted_at = v_now, updated_at = v_now
    WHERE tenant_id = p_tenant_id AND order_id = p_order_id;
    INSERT INTO public.delivery_run_events (tenant_id, store_id, order_id, assignment_version, driver_id, session_id, actor_user_id, event_type, idempotency_key)
    VALUES (p_tenant_id, p_store_id, p_order_id, v_run.assignment_version, p_driver_id, p_session_id, p_driver_id, 'accepted', p_idempotency_key)
    ON CONFLICT DO NOTHING;
    RETURN jsonb_build_object('ok', true, 'runState', 'accepted', 'orderStatus', v_order.operational_status);

  ELSIF p_command = 'reject' THEN
    IF v_run.state NOT IN ('offered', 'accepted') OR v_order.operational_status = 'dispatched' THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'invalid_state', 'runState', v_run.state);
    END IF;
    IF v_reason IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'reason_required');
    END IF;
    UPDATE public.order_delivery_runs
    SET state = 'rejected', rejected_at = v_now, closed_reason = v_reason, updated_at = v_now
    WHERE tenant_id = p_tenant_id AND order_id = p_order_id;
    UPDATE public.orders
    SET assigned_driver_id = NULL, assignment_version = assignment_version + 1, updated_at = v_now
    WHERE id = v_order.id;
    INSERT INTO public.delivery_run_events (tenant_id, store_id, order_id, assignment_version, driver_id, session_id, actor_user_id, event_type, reason, idempotency_key)
    VALUES (p_tenant_id, p_store_id, p_order_id, v_run.assignment_version, p_driver_id, p_session_id, p_driver_id, 'rejected', v_reason, p_idempotency_key);
    RETURN jsonb_build_object('ok', true, 'runState', 'rejected', 'orderStatus', v_order.operational_status);

  ELSIF p_command = 'pickup' THEN
    IF v_run.state = 'picked_up' THEN
      RETURN jsonb_build_object('ok', true, 'replayed', true, 'runState', v_run.state);
    END IF;
    IF v_run.state <> 'accepted' THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'invalid_state', 'runState', v_run.state);
    END IF;
    IF v_order.operational_status <> 'ready' THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'order_not_ready', 'currentStatus', v_order.operational_status);
    END IF;
    UPDATE public.order_delivery_runs SET state = 'picked_up', picked_up_at = v_now, updated_at = v_now
    WHERE tenant_id = p_tenant_id AND order_id = p_order_id;
    INSERT INTO public.delivery_run_events (tenant_id, store_id, order_id, assignment_version, driver_id, session_id, actor_user_id, event_type, idempotency_key)
    VALUES (p_tenant_id, p_store_id, p_order_id, v_run.assignment_version, p_driver_id, p_session_id, p_driver_id, 'picked_up', p_idempotency_key)
    ON CONFLICT DO NOTHING;
    RETURN jsonb_build_object('ok', true, 'runState', 'picked_up', 'orderStatus', v_order.operational_status);

  ELSIF p_command = 'depart' THEN
    IF v_run.state IN ('en_route', 'at_destination') THEN
      RETURN jsonb_build_object('ok', true, 'replayed', true, 'runState', v_run.state);
    END IF;
    IF v_run.state NOT IN ('accepted', 'picked_up') THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'invalid_state', 'runState', v_run.state);
    END IF;
    IF v_order.operational_status = 'ready' THEN
      v_tr := public.transition_delivery_order_status(
        p_tenant_id, p_store_id, p_order_id, 'ready', 'dispatched', p_driver_id, true, NULL
      );
      IF NOT coalesce((v_tr->>'transitioned')::boolean, false) THEN
        RETURN jsonb_build_object('ok', false, 'reason', coalesce(v_tr->>'reason', 'transition_failed'));
      END IF;
      UPDATE public.order_delivery_runs
      SET picked_up_at = coalesce(picked_up_at, v_now), updated_at = v_now
      WHERE tenant_id = p_tenant_id AND order_id = p_order_id;
    ELSIF v_order.operational_status = 'dispatched' THEN
      UPDATE public.order_delivery_runs
      SET state = 'en_route', departed_at = coalesce(departed_at, v_now), updated_at = v_now
      WHERE tenant_id = p_tenant_id AND order_id = p_order_id;
    ELSE
      RETURN jsonb_build_object('ok', false, 'reason', 'order_not_ready', 'currentStatus', v_order.operational_status);
    END IF;
    INSERT INTO public.delivery_run_events (tenant_id, store_id, order_id, assignment_version, driver_id, session_id, actor_user_id, event_type, idempotency_key)
    VALUES (p_tenant_id, p_store_id, p_order_id, v_run.assignment_version, p_driver_id, p_session_id, p_driver_id, 'departed', p_idempotency_key)
    ON CONFLICT DO NOTHING;
    RETURN jsonb_build_object('ok', true, 'runState', 'en_route', 'orderStatus', 'dispatched', 'transitioned', v_order.operational_status = 'ready');

  ELSIF p_command = 'arrive_destination' THEN
    IF v_run.state = 'at_destination' THEN
      RETURN jsonb_build_object('ok', true, 'replayed', true, 'runState', v_run.state);
    END IF;
    IF v_run.state <> 'en_route' OR v_order.operational_status <> 'dispatched' THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'invalid_state', 'runState', v_run.state);
    END IF;
    UPDATE public.order_delivery_runs SET state = 'at_destination', arrived_destination_at = v_now, updated_at = v_now
    WHERE tenant_id = p_tenant_id AND order_id = p_order_id;
    UPDATE public.driver_last_locations
    SET order_id = NULL, assignment_version = NULL
    WHERE tenant_id = p_tenant_id AND order_id = p_order_id;
    INSERT INTO public.delivery_run_events (tenant_id, store_id, order_id, assignment_version, driver_id, session_id, actor_user_id, event_type, idempotency_key)
    VALUES (p_tenant_id, p_store_id, p_order_id, v_run.assignment_version, p_driver_id, p_session_id, p_driver_id, 'arrived_destination', p_idempotency_key)
    ON CONFLICT DO NOTHING;
    RETURN jsonb_build_object('ok', true, 'runState', 'at_destination', 'orderStatus', v_order.operational_status);

  ELSIF p_command = 'exception' THEN
    IF p_exception_kind IS NULL OR p_exception_kind NOT IN ('customer_absent', 'wrong_address', 'delivery_problem', 'other') THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'invalid_exception_kind');
    END IF;
    IF p_exception_kind IN ('delivery_problem', 'other') AND v_reason IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'reason_required');
    END IF;
    IF v_run.state = 'exception' THEN
      RETURN jsonb_build_object('ok', true, 'replayed', true, 'runState', v_run.state);
    END IF;
    IF v_run.state NOT IN ('en_route', 'at_destination', 'picked_up', 'accepted') THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'invalid_state', 'runState', v_run.state);
    END IF;
    UPDATE public.order_delivery_runs
    SET state = 'exception', exception_kind = p_exception_kind, exception_reason = v_reason,
        exception_at = v_now, updated_at = v_now
    WHERE tenant_id = p_tenant_id AND order_id = p_order_id;
    UPDATE public.driver_last_locations
    SET order_id = NULL, assignment_version = NULL
    WHERE tenant_id = p_tenant_id AND order_id = p_order_id;
    INSERT INTO public.delivery_run_events (tenant_id, store_id, order_id, assignment_version, driver_id, session_id, actor_user_id, event_type, reason, exception_kind, idempotency_key)
    VALUES (p_tenant_id, p_store_id, p_order_id, v_run.assignment_version, p_driver_id, p_session_id, p_driver_id, 'exception', v_reason, p_exception_kind, p_idempotency_key);
    RETURN jsonb_build_object('ok', true, 'runState', 'exception', 'orderStatus', v_order.operational_status);

  ELSIF p_command = 'resume' THEN
    IF v_run.state <> 'exception' THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'invalid_state', 'runState', v_run.state);
    END IF;
    UPDATE public.order_delivery_runs
    SET state = CASE WHEN v_order.operational_status = 'dispatched' THEN 'en_route' ELSE 'accepted' END,
        exception_kind = NULL, exception_reason = NULL, exception_at = NULL, updated_at = v_now
    WHERE tenant_id = p_tenant_id AND order_id = p_order_id;
    INSERT INTO public.delivery_run_events (tenant_id, store_id, order_id, assignment_version, driver_id, session_id, actor_user_id, event_type, idempotency_key)
    VALUES (p_tenant_id, p_store_id, p_order_id, v_run.assignment_version, p_driver_id, p_session_id, p_driver_id, 'exception_resolved', p_idempotency_key);
    RETURN jsonb_build_object('ok', true, 'runState', CASE WHEN v_order.operational_status = 'dispatched' THEN 'en_route' ELSE 'accepted' END);

  ELSE -- complete
    IF v_run.state NOT IN ('en_route', 'at_destination') OR v_order.operational_status <> 'dispatched' THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'invalid_state', 'runState', v_run.state, 'currentStatus', v_order.operational_status);
    END IF;
    v_tr := public.transition_delivery_order_status(
      p_tenant_id, p_store_id, p_order_id, 'dispatched', 'delivered', p_driver_id, true, NULL
    );
    IF NOT coalesce((v_tr->>'transitioned')::boolean, false) THEN
      RETURN jsonb_build_object('ok', false, 'reason', coalesce(v_tr->>'reason', 'transition_failed'));
    END IF;
    UPDATE public.delivery_run_events SET idempotency_key = p_idempotency_key
    WHERE tenant_id = p_tenant_id AND order_id = p_order_id AND assignment_version = v_run.assignment_version
      AND event_type = 'delivered' AND idempotency_key IS NULL;
    RETURN jsonb_build_object('ok', true, 'runState', 'delivered', 'orderStatus', 'delivered', 'transitioned', true);
  END IF;
END;
$$;

-- 4. delivery_run_resolve_exception: preservar posição do entregador ao devolver à fila
CREATE OR REPLACE FUNCTION public.delivery_run_resolve_exception(
  p_tenant_id uuid,
  p_store_id uuid,
  p_order_id uuid,
  p_actor_id uuid,
  p_expected_version integer,
  p_resolution text,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_run public.order_delivery_runs%ROWTYPE;
  v_now timestamptz := now();
  v_reason text := left(NULLIF(trim(p_reason), ''), 500);
BEGIN
  IF p_resolution NOT IN ('resume', 'unassign') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_resolution');
  END IF;
  SELECT * INTO v_order FROM public.orders
  WHERE id = p_order_id AND tenant_id = p_tenant_id AND store_id = p_store_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'order_not_found');
  END IF;
  IF v_order.assignment_version <> p_expected_version THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'version_conflict', 'currentVersion', v_order.assignment_version);
  END IF;
  SELECT * INTO v_run FROM public.order_delivery_runs
  WHERE tenant_id = p_tenant_id AND order_id = p_order_id FOR UPDATE;
  IF NOT FOUND OR v_run.state <> 'exception' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'no_open_exception');
  END IF;
  IF v_order.operational_status IN ('canceled', 'delivered') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'order_closed');
  END IF;

  IF p_resolution = 'resume' THEN
    UPDATE public.order_delivery_runs
    SET state = CASE WHEN v_order.operational_status = 'dispatched' THEN 'en_route' ELSE 'accepted' END,
        exception_kind = NULL, exception_reason = NULL, exception_at = NULL, updated_at = v_now
    WHERE tenant_id = p_tenant_id AND order_id = p_order_id;
  ELSE
    UPDATE public.order_delivery_runs
    SET state = 'invalidated', closed_reason = coalesce(v_reason, 'resolved_by_operator'), updated_at = v_now
    WHERE tenant_id = p_tenant_id AND order_id = p_order_id;
    UPDATE public.orders
    SET assigned_driver_id = NULL, assignment_version = assignment_version + 1, updated_at = v_now
    WHERE id = v_order.id;
    UPDATE public.driver_last_locations
    SET order_id = NULL, assignment_version = NULL
    WHERE tenant_id = p_tenant_id AND order_id = p_order_id;
  END IF;
  INSERT INTO public.delivery_run_events (
    tenant_id, store_id, order_id, assignment_version, driver_id, actor_user_id, event_type, reason
  ) VALUES (
    p_tenant_id, p_store_id, p_order_id, v_run.assignment_version, v_run.driver_id, p_actor_id,
    'exception_resolved', coalesce(v_reason, p_resolution)
  );
  RETURN jsonb_build_object('ok', true, 'resolution', p_resolution);
END;
$$;

-- 5. driver_location_report: aceita p_order_id/p_assignment_version nulos para
--    rastreamento contínuo enquanto online (pós-entrega / aguardando despacho).
CREATE OR REPLACE FUNCTION public.driver_location_report(
  p_tenant_id uuid,
  p_store_id uuid,
  p_driver_id uuid,
  p_session_id uuid,
  p_generation bigint,
  p_order_id uuid,
  p_assignment_version integer,
  p_latitude double precision,
  p_longitude double precision,
  p_accuracy_m real,
  p_captured_at timestamptz,
  p_auth_session_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_run public.order_delivery_runs%ROWTYPE;
  v_current uuid;
  v_prev public.driver_last_locations%ROWTYPE;
  v_consent_at timestamptz;
  v_now timestamptz := now();
  v_ttl integer := public.driver_location_ttl_seconds();
  v_order_id uuid := p_order_id;
  v_assignment_version integer := p_assignment_version;
BEGIN
  IF p_latitude IS NULL OR p_longitude IS NULL OR p_accuracy_m IS NULL OR p_captured_at IS NULL
     OR p_latitude NOT BETWEEN -90 AND 90 OR p_longitude NOT BETWEEN -180 AND 180
     OR p_accuracy_m < 0 OR p_accuracy_m > 500 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_coordinates');
  END IF;
  IF (v_order_id IS NULL) <> (v_assignment_version IS NULL) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_order_context');
  END IF;
  IF p_captured_at > v_now + interval '30 seconds' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'timestamp_future');
  END IF;
  IF p_captured_at < v_now - make_interval(secs => v_ttl) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'timestamp_stale');
  END IF;

  IF NOT public.driver_session_valid(p_tenant_id, p_store_id, p_driver_id, p_session_id, p_generation, p_auth_session_id) THEN
    DELETE FROM public.driver_last_locations WHERE driver_id = p_driver_id AND tenant_id = p_tenant_id AND session_id = p_session_id;
    RETURN jsonb_build_object('ok', false, 'reason', 'session_invalid');
  END IF;

  SELECT ds.gps_consent_at INTO v_consent_at
  FROM public.driver_operational_sessions ds
  WHERE ds.id = p_session_id AND ds.status = 'online'
  FOR UPDATE;
  IF NOT FOUND OR v_consent_at IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'consent_required');
  END IF;
  IF p_captured_at < v_consent_at THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'timestamp_stale');
  END IF;

  IF v_order_id IS NOT NULL THEN
    SELECT * INTO v_order FROM public.orders
    WHERE id = v_order_id AND tenant_id = p_tenant_id AND store_id = p_store_id
    FOR SHARE;
    IF NOT FOUND OR v_order.assigned_driver_id IS DISTINCT FROM p_driver_id
       OR v_order.assignment_version <> v_assignment_version THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'assignment_stale');
    END IF;
    IF v_order.operational_status <> 'dispatched' THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'not_dispatched');
    END IF;

    SELECT * INTO v_run FROM public.order_delivery_runs WHERE tenant_id = p_tenant_id AND order_id = v_order_id;
    IF NOT FOUND OR v_run.state <> 'en_route' OR v_run.assignment_version <> v_assignment_version THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'run_not_en_route');
    END IF;
    SELECT r.order_id INTO v_current
    FROM public.order_delivery_runs r
    WHERE r.tenant_id = p_tenant_id AND r.store_id = p_store_id AND r.driver_id = p_driver_id
      AND r.state IN ('en_route', 'at_destination')
    ORDER BY r.stop_sequence, r.offered_at
    LIMIT 1;
    IF v_current IS DISTINCT FROM v_order_id THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'not_current_stop');
    END IF;
  END IF;

  SELECT * INTO v_prev FROM public.driver_last_locations
  WHERE tenant_id = p_tenant_id AND driver_id = p_driver_id FOR UPDATE;
  IF FOUND THEN
    IF v_prev.session_id = p_session_id
       AND v_prev.order_id IS NOT DISTINCT FROM v_order_id
       AND v_prev.assignment_version IS NOT DISTINCT FROM v_assignment_version THEN
      IF p_captured_at <= v_prev.captured_at THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'out_of_order');
      END IF;
      IF v_now - v_prev.received_at < interval '5 seconds' THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'rate_limited');
      END IF;
    END IF;
  END IF;

  INSERT INTO public.driver_last_locations (
    tenant_id, driver_id, store_id, session_id, session_generation, order_id, assignment_version,
    latitude, longitude, accuracy_m, captured_at, received_at, expires_at
  ) VALUES (
    p_tenant_id, p_driver_id, p_store_id, p_session_id, p_generation, v_order_id, v_assignment_version,
    p_latitude, p_longitude, p_accuracy_m, p_captured_at, v_now, v_now + make_interval(secs => v_ttl)
  )
  ON CONFLICT (tenant_id, driver_id) DO UPDATE SET
    store_id = EXCLUDED.store_id, session_id = EXCLUDED.session_id,
    session_generation = EXCLUDED.session_generation, order_id = EXCLUDED.order_id,
    assignment_version = EXCLUDED.assignment_version, latitude = EXCLUDED.latitude,
    longitude = EXCLUDED.longitude, accuracy_m = EXCLUDED.accuracy_m,
    captured_at = EXCLUDED.captured_at, received_at = EXCLUDED.received_at,
    expires_at = EXCLUDED.expires_at;

  UPDATE public.driver_operational_sessions SET last_heartbeat_at = v_now WHERE id = p_session_id;
  RETURN jsonb_build_object('ok', true, 'leaseExpiresAt', v_now + make_interval(secs => v_ttl), 'nextIntervalSeconds', 20);
END;
$$;

-- 6. delivery_public_position: usar IS DISTINCT FROM para segurança com order_id NULL
CREATE OR REPLACE FUNCTION public.delivery_public_position(p_order_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_run public.order_delivery_runs%ROWTYPE;
  v_loc public.driver_last_locations%ROWTYPE;
  v_current uuid;
BEGIN
  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id;
  IF NOT FOUND OR v_order.operational_status <> 'dispatched' OR v_order.assigned_driver_id IS NULL
     OR NOT public.order_delivery_is_merchant_owned(
       v_order.fulfillment_type, v_order.source, v_order.external_provider,
       v_order.delivery_ownership, v_order.delivery_zone_name) THEN
    RETURN jsonb_build_object('available', false);
  END IF;
  SELECT * INTO v_run FROM public.order_delivery_runs WHERE tenant_id = v_order.tenant_id AND order_id = p_order_id;
  IF NOT FOUND OR v_run.state <> 'en_route' OR v_run.assignment_version <> v_order.assignment_version
     OR v_run.driver_id <> v_order.assigned_driver_id THEN
    RETURN jsonb_build_object('available', false);
  END IF;
  SELECT r.order_id INTO v_current
  FROM public.order_delivery_runs r
  WHERE r.tenant_id = v_order.tenant_id AND r.store_id = v_order.store_id AND r.driver_id = v_order.assigned_driver_id
    AND r.state IN ('en_route', 'at_destination')
  ORDER BY r.stop_sequence, r.offered_at LIMIT 1;
  IF v_current IS DISTINCT FROM p_order_id THEN
    RETURN jsonb_build_object('available', false);
  END IF;
  SELECT * INTO v_loc FROM public.driver_last_locations
  WHERE tenant_id = v_order.tenant_id AND driver_id = v_order.assigned_driver_id;
  IF NOT FOUND
     OR v_loc.order_id IS DISTINCT FROM p_order_id
     OR v_loc.assignment_version IS DISTINCT FROM v_order.assignment_version
     OR v_loc.expires_at <= now() THEN
    RETURN jsonb_build_object('available', false);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.driver_operational_sessions ds
    WHERE ds.id = v_loc.session_id AND ds.generation = v_loc.session_generation
      AND ds.auth_session_id IS NOT NULL
      AND public.is_web_push_session_active(v_order.assigned_driver_id, ds.auth_session_id)
      AND ds.status = 'online' AND ds.gps_consent_at IS NOT NULL
      AND ds.last_heartbeat_at > now() - make_interval(secs => public.driver_presence_ttl_seconds())
  ) OR NOT public.driver_membership_active(v_order.tenant_id, v_order.store_id, v_order.assigned_driver_id) THEN
    RETURN jsonb_build_object('available', false);
  END IF;
  RETURN jsonb_build_object(
    'available', true,
    'latitude', round(v_loc.latitude::numeric, 3),
    'longitude', round(v_loc.longitude::numeric, 3),
    'capturedAt', v_loc.captured_at,
    'ageSeconds', greatest(0, extract(epoch FROM (now() - v_loc.captured_at))::integer)
  );
END;
$$;

-- 7. cleanup_driver_last_locations: preservar posições online sem pedido ativo
CREATE OR REPLACE FUNCTION public.cleanup_driver_last_locations()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE v_n integer;
BEGIN
  -- Desvincula pedidos que deixaram de estar en_route, mantendo o entregador visível no radar interno
  UPDATE public.driver_last_locations l
  SET order_id = NULL, assignment_version = NULL
  WHERE l.order_id IS NOT NULL
    AND l.expires_at > now()
    AND EXISTS (
      SELECT 1 FROM public.driver_operational_sessions ds
      WHERE ds.id = l.session_id AND ds.status = 'online' AND ds.gps_consent_at IS NOT NULL
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.order_delivery_runs r
      WHERE r.tenant_id = l.tenant_id AND r.order_id = l.order_id AND r.state = 'en_route'
        AND r.assignment_version = l.assignment_version
    );

  DELETE FROM public.driver_last_locations l
  WHERE l.expires_at <= now()
     OR NOT EXISTS (
       SELECT 1 FROM public.driver_operational_sessions ds
       WHERE ds.id = l.session_id AND ds.status = 'online' AND ds.gps_consent_at IS NOT NULL
     );
  GET DIAGNOSTICS v_n = ROW_COUNT;

  UPDATE public.driver_operational_sessions
  SET status = 'ended', ended_at = now(), end_reason = 'shift_end'
  WHERE status <> 'ended' AND last_heartbeat_at < now() - interval '1 hour';
  RETURN v_n;
END;
$$;

-- 8. ACL: manter funções restritas a service_role
REVOKE ALL ON FUNCTION public.sync_delivery_run_with_order_status() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.driver_run_command(uuid, uuid, uuid, uuid, bigint, uuid, integer, text, text, text, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.delivery_run_resolve_exception(uuid, uuid, uuid, uuid, integer, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.driver_location_report(uuid, uuid, uuid, uuid, bigint, uuid, integer, double precision, double precision, real, timestamptz, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.delivery_public_position(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cleanup_driver_last_locations() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.driver_run_command(uuid, uuid, uuid, uuid, bigint, uuid, integer, text, text, text, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.delivery_run_resolve_exception(uuid, uuid, uuid, uuid, integer, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.driver_location_report(uuid, uuid, uuid, uuid, bigint, uuid, integer, double precision, double precision, real, timestamptz, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.delivery_public_position(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.cleanup_driver_last_locations() TO service_role;
