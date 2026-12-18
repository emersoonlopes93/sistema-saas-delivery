-- ==============================================================================
-- MVP-20 + MVP-22: logística própria, jornada do entregador, corridas por versão,
-- despacho em lote, sequência de paradas e última posição operacional (TTL).
--
-- Migration aditiva (nº 72). NÃO altera migrations anteriores aplicadas.
-- Reaproveita: orders.assigned_driver_id / assignment_version, order_driver_assignments,
-- assign_order_driver e transition_delivery_order_status (estas duas são recriadas com
-- a MESMA assinatura e ACL, apenas endurecidas).
-- Todas as tabelas: RLS ativa, sem acesso por anon/authenticated (apenas service_role/API).
-- Todas as funções: SECURITY DEFINER, search_path vazio, EXECUTE somente service_role.
-- Sem PII nas novas tabelas; coordenadas existem apenas em driver_last_locations (TTL curto).
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 0. Helpers
-- ------------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS public.driver_session_generation_seq AS bigint;
REVOKE ALL ON SEQUENCE public.driver_session_generation_seq FROM PUBLIC, anon, authenticated;
GRANT USAGE, SELECT ON SEQUENCE public.driver_session_generation_seq TO service_role;

-- Espelha resolveOrderDeliveryOwnership(...) === 'merchant' (packages/contracts/src/deliveries.ts).
CREATE OR REPLACE FUNCTION public.order_delivery_is_merchant_owned(
  p_fulfillment_type text,
  p_source text,
  p_external_provider text,
  p_delivery_ownership text,
  p_delivery_zone_name text
)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_fulfillment_type IS NOT NULL AND p_fulfillment_type <> 'delivery' THEN false
    WHEN lower(trim(coalesce(p_delivery_ownership, ''))) = 'merchant' THEN true
    WHEN lower(trim(coalesce(p_delivery_ownership, ''))) IN ('marketplace', 'platform', 'unknown') THEN false
    WHEN coalesce(p_source, p_external_provider) IS NULL
      OR coalesce(p_source, p_external_provider) IN ('storefront', 'pos') THEN true
    WHEN trim(coalesce(p_delivery_zone_name, '')) LIKE 'Entrega própria%' THEN true
    ELSE false
  END
$$;

REVOKE ALL ON FUNCTION public.order_delivery_is_merchant_owned(text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.order_delivery_is_merchant_owned(text, text, text, text, text) TO service_role;

-- TTLs operacionais (segundos). Valores calibráveis por nova migration.
CREATE OR REPLACE FUNCTION public.driver_presence_ttl_seconds() RETURNS integer
LANGUAGE sql IMMUTABLE SECURITY DEFINER SET search_path = '' AS $$ SELECT 90 $$;
CREATE OR REPLACE FUNCTION public.driver_location_ttl_seconds() RETURNS integer
LANGUAGE sql IMMUTABLE SECURITY DEFINER SET search_path = '' AS $$ SELECT 120 $$;
REVOKE ALL ON FUNCTION public.driver_presence_ttl_seconds() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.driver_location_ttl_seconds() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.driver_presence_ttl_seconds() TO service_role;
GRANT EXECUTE ON FUNCTION public.driver_location_ttl_seconds() TO service_role;

-- ------------------------------------------------------------------------------
-- 1. Sessões operacionais (jornada/presença) — uma ativa por entregador
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.driver_operational_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  driver_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  auth_session_id uuid,
  installation_id text NOT NULL CHECK (length(installation_id) BETWEEN 8 AND 128),
  generation bigint NOT NULL,
  status text NOT NULL CHECK (status IN ('online', 'paused', 'ended')),
  started_at timestamptz NOT NULL DEFAULT now(),
  last_heartbeat_at timestamptz NOT NULL DEFAULT now(),
  gps_consent_at timestamptz,
  returned_to_store_at timestamptz,
  ended_at timestamptz,
  end_reason text CHECK (
    end_reason IS NULL OR end_reason IN (
      'shift_end', 'superseded', 'logout', 'membership_revoked', 'operator', 'context_switch'
    )
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  UNIQUE (id, tenant_id, driver_id),
  CHECK ((status = 'ended') = (ended_at IS NOT NULL))
);

-- No máximo uma sessão não encerrada por entregador (qualquer tenant/loja/dispositivo).
CREATE UNIQUE INDEX IF NOT EXISTS driver_operational_sessions_one_active_idx
  ON public.driver_operational_sessions (driver_id)
  WHERE status <> 'ended';
CREATE INDEX IF NOT EXISTS driver_operational_sessions_store_active_idx
  ON public.driver_operational_sessions (tenant_id, store_id, status, last_heartbeat_at DESC)
  WHERE status <> 'ended';
CREATE INDEX IF NOT EXISTS driver_operational_sessions_store_history_idx
  ON public.driver_operational_sessions (tenant_id, store_id, started_at DESC);

-- ------------------------------------------------------------------------------
-- 2. Corrida (estado operacional de logística associado à atribuição/versão atual)
--    NÃO é segunda máquina de estados do pedido: orders.operational_status continua canônico.
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.order_delivery_runs (
  tenant_id uuid NOT NULL,
  order_id uuid NOT NULL,
  store_id uuid NOT NULL,
  driver_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  assignment_version integer NOT NULL CHECK (assignment_version > 0),
  state text NOT NULL CHECK (
    state IN ('offered', 'accepted', 'picked_up', 'en_route', 'at_destination',
              'exception', 'delivered', 'rejected', 'invalidated')
  ),
  stop_sequence integer NOT NULL DEFAULT 1 CHECK (stop_sequence >= 1),
  offered_at timestamptz NOT NULL DEFAULT now(),
  accepted_at timestamptz,
  rejected_at timestamptz,
  picked_up_at timestamptz,
  departed_at timestamptz,
  arrived_destination_at timestamptz,
  exception_kind text CHECK (
    exception_kind IS NULL OR exception_kind IN ('customer_absent', 'wrong_address', 'delivery_problem', 'other')
  ),
  exception_reason text CHECK (exception_reason IS NULL OR length(exception_reason) <= 500),
  exception_at timestamptz,
  completed_at timestamptz,
  closed_reason text CHECK (closed_reason IS NULL OR length(closed_reason) <= 500),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, order_id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES public.orders(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS order_delivery_runs_driver_active_idx
  ON public.order_delivery_runs (tenant_id, store_id, driver_id, stop_sequence)
  WHERE state NOT IN ('delivered', 'rejected', 'invalidated');
CREATE INDEX IF NOT EXISTS order_delivery_runs_store_state_idx
  ON public.order_delivery_runs (tenant_id, store_id, state, updated_at DESC);

-- ------------------------------------------------------------------------------
-- 3. Eventos auditáveis (sessão + corrida). Sem PII, sem coordenadas.
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.delivery_run_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  order_id uuid,
  assignment_version integer,
  driver_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  session_id uuid,
  actor_user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  event_type text NOT NULL CHECK (
    event_type IN (
      'session_started', 'session_paused', 'session_resumed', 'session_ended', 'returned_to_store',
      'offered', 'accepted', 'rejected', 'picked_up', 'departed', 'arrived_destination',
      'exception', 'exception_resolved', 'delivered', 'invalidated', 'reassigned',
      'stops_resequenced', 'offline_override'
    )
  ),
  reason text CHECK (reason IS NULL OR length(reason) <= 500),
  exception_kind text,
  idempotency_key text CHECK (idempotency_key IS NULL OR length(idempotency_key) BETWEEN 8 AND 128),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS delivery_run_events_idempotency_idx
  ON public.delivery_run_events (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
-- Eventos de ciclo de vida acontecem uma única vez por pedido/versão.
CREATE UNIQUE INDEX IF NOT EXISTS delivery_run_events_once_per_version_idx
  ON public.delivery_run_events (tenant_id, order_id, assignment_version, event_type)
  WHERE event_type IN ('offered', 'accepted', 'rejected', 'picked_up', 'departed',
                       'arrived_destination', 'delivered');
CREATE INDEX IF NOT EXISTS delivery_run_events_store_created_idx
  ON public.delivery_run_events (tenant_id, store_id, created_at DESC);
CREATE INDEX IF NOT EXISTS delivery_run_events_order_idx
  ON public.delivery_run_events (tenant_id, order_id, created_at DESC)
  WHERE order_id IS NOT NULL;

-- ------------------------------------------------------------------------------
-- 4. Última posição operacional (somente a mais recente; TTL curto)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.driver_last_locations (
  tenant_id uuid NOT NULL,
  driver_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  store_id uuid NOT NULL,
  session_id uuid NOT NULL REFERENCES public.driver_operational_sessions(id) ON DELETE CASCADE,
  session_generation bigint NOT NULL,
  order_id uuid NOT NULL,
  assignment_version integer NOT NULL CHECK (assignment_version > 0),
  latitude double precision NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  accuracy_m real NOT NULL CHECK (accuracy_m >= 0 AND accuracy_m <= 500),
  captured_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, driver_id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES public.orders(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS driver_last_locations_store_idx
  ON public.driver_last_locations (tenant_id, store_id, expires_at DESC);
CREATE INDEX IF NOT EXISTS driver_last_locations_order_idx
  ON public.driver_last_locations (tenant_id, order_id);
CREATE INDEX IF NOT EXISTS driver_last_locations_expires_idx
  ON public.driver_last_locations (expires_at);

ALTER TABLE public.driver_operational_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_delivery_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.delivery_run_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.driver_last_locations ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.driver_operational_sessions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.order_delivery_runs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.delivery_run_events FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.driver_last_locations FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.driver_operational_sessions TO service_role;
GRANT ALL ON TABLE public.order_delivery_runs TO service_role;
GRANT ALL ON TABLE public.delivery_run_events TO service_role;
GRANT ALL ON TABLE public.driver_last_locations TO service_role;

-- ------------------------------------------------------------------------------
-- 5. Utilitários internos
-- ------------------------------------------------------------------------------
-- Membership efetivo (tenant + loja + loja ativa + papel driver).
CREATE OR REPLACE FUNCTION public.driver_membership_active(
  p_tenant_id uuid, p_store_id uuid, p_driver_id uuid
) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.tenant_memberships tm
    JOIN public.roles r ON r.id = tm.role_id
    JOIN public.store_memberships sm ON sm.user_id = tm.user_id AND sm.store_id = p_store_id
    JOIN public.stores s ON s.id = sm.store_id AND s.tenant_id = p_tenant_id
    WHERE tm.tenant_id = p_tenant_id
      AND tm.user_id = p_driver_id
      AND tm.status = 'active'
      AND r.code = 'driver'
      AND sm.status = 'active'
      AND s.status = 'active'
  )
$$;
REVOKE ALL ON FUNCTION public.driver_membership_active(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.driver_membership_active(uuid, uuid, uuid) TO service_role;

-- Presença efetiva: online somente com heartbeat dentro do TTL.
CREATE OR REPLACE FUNCTION public.driver_is_online(
  p_tenant_id uuid, p_store_id uuid, p_driver_id uuid
) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.driver_operational_sessions ds
    WHERE ds.driver_id = p_driver_id
      AND ds.tenant_id = p_tenant_id
      AND ds.store_id = p_store_id
      AND ds.status = 'online'
      AND ds.last_heartbeat_at > now() - make_interval(secs => public.driver_presence_ttl_seconds())
  )
$$;
REVOKE ALL ON FUNCTION public.driver_is_online(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.driver_is_online(uuid, uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.driver_next_stop_sequence(
  p_tenant_id uuid, p_store_id uuid, p_driver_id uuid
) RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT coalesce(max(r.stop_sequence), 0) + 1
  FROM public.order_delivery_runs r
  WHERE r.tenant_id = p_tenant_id AND r.store_id = p_store_id AND r.driver_id = p_driver_id
    AND r.state NOT IN ('delivered', 'rejected', 'invalidated')
$$;
REVOKE ALL ON FUNCTION public.driver_next_stop_sequence(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.driver_next_stop_sequence(uuid, uuid, uuid) TO service_role;

-- Valida sessão (fencing por generation + vínculo estrito com auth_session_id ativo).
CREATE OR REPLACE FUNCTION public.driver_session_valid(
  p_tenant_id uuid, p_store_id uuid, p_driver_id uuid, p_session_id uuid, p_generation bigint, p_auth_session_id uuid
) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT p_auth_session_id IS NOT NULL
  AND public.is_web_push_session_active(p_driver_id, p_auth_session_id)
  AND EXISTS (
    SELECT 1 FROM public.driver_operational_sessions ds
    WHERE ds.id = p_session_id
      AND ds.tenant_id = p_tenant_id
      AND ds.store_id = p_store_id
      AND ds.driver_id = p_driver_id
      AND ds.auth_session_id = p_auth_session_id
      AND ds.generation = p_generation
      AND ds.status <> 'ended'
  ) AND public.driver_membership_active(p_tenant_id, p_store_id, p_driver_id)
$$;
REVOKE ALL ON FUNCTION public.driver_session_valid(uuid, uuid, uuid, uuid, bigint, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.driver_session_valid(uuid, uuid, uuid, uuid, bigint, uuid) TO service_role;

-- ------------------------------------------------------------------------------
-- 6. Jornada: iniciar / heartbeat / alterar estado
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.driver_session_start(
  p_tenant_id uuid,
  p_store_id uuid,
  p_driver_id uuid,
  p_installation_id text,
  p_auth_session_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
  v_gen bigint;
  v_prev record;
BEGIN
  IF p_auth_session_id IS NULL OR NOT public.is_web_push_session_active(p_driver_id, p_auth_session_id) THEN
    RETURN jsonb_build_object('started', false, 'reason', 'session_invalid');
  END IF;
  IF p_installation_id IS NULL OR length(p_installation_id) < 8 OR length(p_installation_id) > 128 THEN
    RETURN jsonb_build_object('started', false, 'reason', 'invalid_installation');
  END IF;
  IF NOT public.driver_membership_active(p_tenant_id, p_store_id, p_driver_id) THEN
    RETURN jsonb_build_object('started', false, 'reason', 'driver_not_authorized');
  END IF;

  -- serializa jornadas do mesmo entregador
  PERFORM pg_advisory_xact_lock(hashtextextended('driver_session:' || p_driver_id::text, 0));

  FOR v_prev IN
    SELECT id, tenant_id, store_id FROM public.driver_operational_sessions
    WHERE driver_id = p_driver_id AND status <> 'ended'
    FOR UPDATE
  LOOP
    UPDATE public.driver_operational_sessions
    SET status = 'ended', ended_at = now(), end_reason = 'superseded'
    WHERE id = v_prev.id;
    INSERT INTO public.delivery_run_events (tenant_id, store_id, driver_id, session_id, actor_user_id, event_type, reason)
    VALUES (v_prev.tenant_id, v_prev.store_id, p_driver_id, v_prev.id, p_driver_id, 'session_ended', 'superseded');
  END LOOP;
  DELETE FROM public.driver_last_locations WHERE driver_id = p_driver_id;

  v_gen := nextval('public.driver_session_generation_seq');
  INSERT INTO public.driver_operational_sessions (tenant_id, store_id, driver_id, auth_session_id, installation_id, generation, status)
  VALUES (p_tenant_id, p_store_id, p_driver_id, p_auth_session_id, p_installation_id, v_gen, 'online')
  RETURNING id INTO v_id;
  INSERT INTO public.delivery_run_events (tenant_id, store_id, driver_id, session_id, actor_user_id, event_type)
  VALUES (p_tenant_id, p_store_id, p_driver_id, v_id, p_driver_id, 'session_started');

  RETURN jsonb_build_object(
    'started', true, 'sessionId', v_id, 'generation', v_gen,
    'presenceTtlSeconds', public.driver_presence_ttl_seconds()
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.driver_session_heartbeat(
  p_tenant_id uuid, p_store_id uuid, p_driver_id uuid, p_session_id uuid, p_generation bigint, p_auth_session_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_status text;
BEGIN
  IF NOT public.driver_session_valid(p_tenant_id, p_store_id, p_driver_id, p_session_id, p_generation, p_auth_session_id) THEN
    -- Vínculo revogado: encerra a sessão e remove coordenadas imediatamente.
    IF NOT public.driver_membership_active(p_tenant_id, p_store_id, p_driver_id) THEN
      UPDATE public.driver_operational_sessions
      SET status = 'ended', ended_at = now(), end_reason = 'membership_revoked'
      WHERE id = p_session_id AND driver_id = p_driver_id AND status <> 'ended';
      DELETE FROM public.driver_last_locations WHERE driver_id = p_driver_id AND tenant_id = p_tenant_id;
      RETURN jsonb_build_object('ok', false, 'reason', 'membership_revoked');
    END IF;
    RETURN jsonb_build_object('ok', false, 'reason', 'session_invalid');
  END IF;
  UPDATE public.driver_operational_sessions
  SET last_heartbeat_at = now()
  WHERE id = p_session_id
  RETURNING status INTO v_status;
  RETURN jsonb_build_object(
    'ok', true, 'status', v_status, 'presenceTtlSeconds', public.driver_presence_ttl_seconds()
  );
END;
$$;

-- p_next: 'online' | 'paused' | 'ended'; p_event_only 'returned' registra retorno à loja.
CREATE OR REPLACE FUNCTION public.driver_session_set_state(
  p_tenant_id uuid, p_store_id uuid, p_driver_id uuid, p_session_id uuid, p_generation bigint,
  p_next text, p_reason text DEFAULT NULL, p_auth_session_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_active integer;
  v_end_reason text;
BEGIN
  IF p_next NOT IN ('online', 'paused', 'ended', 'returned') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_state');
  END IF;
  IF NOT public.driver_session_valid(p_tenant_id, p_store_id, p_driver_id, p_session_id, p_generation, p_auth_session_id) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'session_invalid');
  END IF;

  PERFORM 1 FROM public.driver_operational_sessions
  WHERE id = p_session_id AND status <> 'ended'
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'session_invalid');
  END IF;

  SELECT count(*) INTO v_active
  FROM public.order_delivery_runs r
  WHERE r.tenant_id = p_tenant_id AND r.store_id = p_store_id AND r.driver_id = p_driver_id
    AND r.state NOT IN ('delivered', 'rejected', 'invalidated');

  IF p_next = 'returned' THEN
    UPDATE public.driver_operational_sessions SET returned_to_store_at = now(), last_heartbeat_at = now()
    WHERE id = p_session_id;
    INSERT INTO public.delivery_run_events (tenant_id, store_id, driver_id, session_id, actor_user_id, event_type)
    VALUES (p_tenant_id, p_store_id, p_driver_id, p_session_id, p_driver_id, 'returned_to_store');
    RETURN jsonb_build_object('ok', true, 'status', 'online', 'activeRunCount', v_active);
  END IF;

  IF p_next = 'online' THEN
    UPDATE public.driver_operational_sessions SET status = 'online', last_heartbeat_at = now()
    WHERE id = p_session_id;
    INSERT INTO public.delivery_run_events (tenant_id, store_id, driver_id, session_id, actor_user_id, event_type)
    VALUES (p_tenant_id, p_store_id, p_driver_id, p_session_id, p_driver_id, 'session_resumed');
  ELSE
    -- pausa/encerramento: atualiza sessão sob lock antes de limpar coordenadas para serializar contra location_report.
    IF p_next = 'paused' THEN
      UPDATE public.driver_operational_sessions SET status = 'paused', last_heartbeat_at = now(), gps_consent_at = NULL
      WHERE id = p_session_id;
      INSERT INTO public.delivery_run_events (tenant_id, store_id, driver_id, session_id, actor_user_id, event_type, reason)
      VALUES (p_tenant_id, p_store_id, p_driver_id, p_session_id, p_driver_id, 'session_paused', left(NULLIF(trim(p_reason), ''), 500));
    ELSE
      v_end_reason := CASE WHEN p_reason IN ('logout', 'context_switch') THEN p_reason ELSE 'shift_end' END;
      UPDATE public.driver_operational_sessions
      SET status = 'ended', ended_at = now(), end_reason = v_end_reason, gps_consent_at = NULL
      WHERE id = p_session_id;
      INSERT INTO public.delivery_run_events (tenant_id, store_id, driver_id, session_id, actor_user_id, event_type, reason)
      VALUES (p_tenant_id, p_store_id, p_driver_id, p_session_id, p_driver_id, 'session_ended', v_end_reason);
    END IF;
    DELETE FROM public.driver_last_locations WHERE driver_id = p_driver_id AND tenant_id = p_tenant_id;
  END IF;

  RETURN jsonb_build_object('ok', true, 'status', p_next, 'activeRunCount', v_active);
END;
$$;

-- Consentimento informado de GPS (ação explícita do entregador); revogável.
CREATE OR REPLACE FUNCTION public.driver_session_set_gps_consent(
  p_tenant_id uuid, p_store_id uuid, p_driver_id uuid, p_session_id uuid, p_generation bigint, p_granted boolean, p_auth_session_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT public.driver_session_valid(p_tenant_id, p_store_id, p_driver_id, p_session_id, p_generation, p_auth_session_id) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'session_invalid');
  END IF;
  PERFORM 1 FROM public.driver_operational_sessions
  WHERE id = p_session_id AND status = 'online'
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'session_not_online');
  END IF;
  UPDATE public.driver_operational_sessions
  SET gps_consent_at = CASE WHEN p_granted THEN now() ELSE NULL END
  WHERE id = p_session_id;
  IF NOT p_granted THEN
    DELETE FROM public.driver_last_locations WHERE driver_id = p_driver_id AND tenant_id = p_tenant_id;
  END IF;
  RETURN jsonb_build_object('ok', true, 'granted', p_granted);
END;
$$;

-- ------------------------------------------------------------------------------
-- 7. Atribuição endurecida (mesma assinatura de assign_order_driver)
--    + cria/renova a corrida da versão atual, invalida a anterior, preserva histórico.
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
  v_seq integer;
BEGIN
  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id AND tenant_id = p_tenant_id AND store_id = p_store_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('assigned', false, 'reason', 'order_not_found');
  END IF;
  IF v_order.fulfillment_type <> 'delivery' THEN
    RETURN jsonb_build_object('assigned', false, 'reason', 'pickup_not_allowed');
  END IF;
  IF NOT public.order_delivery_is_merchant_owned(
    v_order.fulfillment_type, v_order.source, v_order.external_provider,
    v_order.delivery_ownership, v_order.delivery_zone_name
  ) THEN
    RETURN jsonb_build_object('assigned', false, 'reason', 'not_own_delivery');
  END IF;
  IF v_order.operational_status NOT IN ('accepted', 'preparing', 'ready', 'dispatched') THEN
    RETURN jsonb_build_object('assigned', false, 'reason', 'invalid_order_status', 'currentStatus', v_order.operational_status);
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
    RETURN jsonb_build_object('assigned', false, 'reason', 'version_conflict', 'currentVersion', v_order.assignment_version);
  END IF;

  IF v_order.assigned_driver_id IS NOT NULL AND v_order.assigned_driver_id = p_driver_id THEN
    RETURN jsonb_build_object('assigned', false, 'reason', 'same_driver', 'currentVersion', v_order.assignment_version);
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
    tenant_id, store_id, order_id, previous_driver_id, driver_id, assigned_by_user_id,
    order_status, assignment_version, reason, created_at
  ) VALUES (
    p_tenant_id, p_store_id, v_order.id, v_order.assigned_driver_id, p_driver_id, p_actor_id,
    v_order.operational_status, v_next_version, v_reason, v_now
  )
  RETURNING id INTO v_assignment_id;

  -- Corrida da nova versão (oferta). A anterior é invalidada sem transferir aceite/retirada.
  IF v_order.assigned_driver_id IS NOT NULL THEN
    DELETE FROM public.driver_last_locations
    WHERE tenant_id = p_tenant_id AND order_id = v_order.id;
    INSERT INTO public.delivery_run_events (
      tenant_id, store_id, order_id, assignment_version, driver_id, actor_user_id, event_type, reason
    ) VALUES (
      p_tenant_id, p_store_id, v_order.id, v_order.assignment_version, v_order.assigned_driver_id,
      p_actor_id, 'reassigned', v_reason
    );
  END IF;

  v_seq := public.driver_next_stop_sequence(p_tenant_id, p_store_id, p_driver_id);
  INSERT INTO public.order_delivery_runs (
    tenant_id, order_id, store_id, driver_id, assignment_version, state, stop_sequence, offered_at, updated_at
  ) VALUES (
    p_tenant_id, v_order.id, p_store_id, p_driver_id, v_next_version, 'offered', v_seq, v_now, v_now
  )
  ON CONFLICT (tenant_id, order_id) DO UPDATE SET
    store_id = EXCLUDED.store_id,
    driver_id = EXCLUDED.driver_id,
    assignment_version = EXCLUDED.assignment_version,
    state = 'offered',
    stop_sequence = EXCLUDED.stop_sequence,
    offered_at = EXCLUDED.offered_at,
    accepted_at = NULL, rejected_at = NULL, picked_up_at = NULL, departed_at = NULL,
    arrived_destination_at = NULL, exception_kind = NULL, exception_reason = NULL,
    exception_at = NULL, completed_at = NULL, closed_reason = NULL,
    updated_at = EXCLUDED.updated_at;

  INSERT INTO public.delivery_run_events (
    tenant_id, store_id, order_id, assignment_version, driver_id, actor_user_id, event_type, reason
  ) VALUES (
    p_tenant_id, p_store_id, v_order.id, v_next_version, p_driver_id, p_actor_id, 'offered', v_reason
  )
  ON CONFLICT DO NOTHING;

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
-- 8. Transição endurecida (mesma assinatura): exige logística própria sob lock.
--    A corrida acompanha o pedido por trigger (seção 9); status canônico não muda de regra.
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
  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id AND tenant_id = p_tenant_id AND store_id = p_store_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('transitioned', false, 'reason', 'order_not_found');
  END IF;
  IF v_order.fulfillment_type <> 'delivery' THEN
    RETURN jsonb_build_object('transitioned', false, 'reason', 'pickup_not_allowed');
  END IF;
  IF NOT public.order_delivery_is_merchant_owned(
    v_order.fulfillment_type, v_order.source, v_order.external_provider,
    v_order.delivery_ownership, v_order.delivery_zone_name
  ) THEN
    RETURN jsonb_build_object('transitioned', false, 'reason', 'not_own_delivery');
  END IF;
  IF v_order.assigned_driver_id IS NULL THEN
    RETURN jsonb_build_object('transitioned', false, 'reason', 'driver_not_assigned');
  END IF;
  IF p_require_assigned_driver AND v_order.assigned_driver_id <> p_actor_id THEN
    RETURN jsonb_build_object('transitioned', false, 'reason', 'not_assigned_driver');
  END IF;
  IF NOT public.driver_membership_active(p_tenant_id, p_store_id, v_order.assigned_driver_id) THEN
    RETURN jsonb_build_object('transitioned', false, 'reason', 'driver_revoked');
  END IF;
  IF v_order.operational_status <> p_expected_status THEN
    RETURN jsonb_build_object('transitioned', false, 'reason', 'stale_order_status', 'currentStatus', v_order.operational_status);
  END IF;
  IF NOT (
    (v_order.operational_status = 'ready' AND p_next_status = 'dispatched')
    OR (v_order.operational_status = 'dispatched' AND p_next_status = 'delivered')
  ) THEN
    RETURN jsonb_build_object('transitioned', false, 'reason', 'invalid_delivery_transition');
  END IF;
  -- Oferta recusada/ invalidada não permite avanço pelo entregador.
  IF p_require_assigned_driver AND EXISTS (
    SELECT 1 FROM public.order_delivery_runs r
    WHERE r.tenant_id = p_tenant_id AND r.order_id = v_order.id
      AND r.assignment_version <> v_order.assignment_version
  ) THEN
    RETURN jsonb_build_object('transitioned', false, 'reason', 'stale_order_status');
  END IF;

  UPDATE public.orders
  SET operational_status = p_next_status, updated_at = v_now
  WHERE id = v_order.id AND operational_status = p_expected_status;

  INSERT INTO public.order_status_history (
    tenant_id, order_id, previous_status, new_status, changed_by_user_id, source, reason, created_at
  ) VALUES (
    p_tenant_id, v_order.id, v_order.operational_status, p_next_status, p_actor_id, 'store',
    COALESCE(v_reason, CASE WHEN p_next_status = 'dispatched' THEN 'Saiu para entrega' ELSE 'Entrega confirmada' END),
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

-- ------------------------------------------------------------------------------
-- 9. Trigger: qualquer origem (fluxo normal, PDV, integração) invalida/encerra a corrida
-- ------------------------------------------------------------------------------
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
    DELETE FROM public.driver_last_locations WHERE tenant_id = NEW.tenant_id AND order_id = NEW.id;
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
    DELETE FROM public.driver_last_locations WHERE tenant_id = NEW.tenant_id AND order_id = NEW.id;
  ELSIF NEW.operational_status = 'dispatched' THEN
    UPDATE public.order_delivery_runs
    SET state = 'en_route', departed_at = coalesce(departed_at, now()), updated_at = now()
    WHERE tenant_id = NEW.tenant_id AND order_id = NEW.id
      AND state IN ('offered', 'accepted', 'picked_up');
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_delivery_run_with_order_status() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trigger_orders_sync_delivery_run ON public.orders;
CREATE TRIGGER trigger_orders_sync_delivery_run
  AFTER UPDATE OF operational_status ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_delivery_run_with_order_status();

-- ------------------------------------------------------------------------------
-- 10. Atribuição em lote (tudo-ou-nada, limite 10, erros por pedido)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.assign_order_drivers_batch(
  p_tenant_id uuid,
  p_store_id uuid,
  p_actor_id uuid,
  p_driver_id uuid,
  p_items jsonb,
  p_allow_offline boolean DEFAULT false,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_item jsonb;
  v_res jsonb;
  v_results jsonb := '[]'::jsonb;
  v_failures jsonb := '[]'::jsonb;
  v_count integer;
  v_reason text := NULLIF(trim(p_reason), '');
  v_online boolean;
  v_order_ids uuid[];
BEGIN
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RETURN jsonb_build_object('assigned', false, 'reason', 'invalid_items');
  END IF;
  v_count := jsonb_array_length(p_items);
  IF v_count < 1 OR v_count > 10 THEN
    RETURN jsonb_build_object('assigned', false, 'reason', 'invalid_batch_size', 'limit', 10);
  END IF;
  SELECT array_agg((i->>'orderId')::uuid) INTO v_order_ids FROM jsonb_array_elements(p_items) i;
  IF (SELECT count(DISTINCT x) FROM unnest(v_order_ids) x) <> v_count THEN
    RETURN jsonb_build_object('assigned', false, 'reason', 'duplicate_orders');
  END IF;

  v_online := public.driver_is_online(p_tenant_id, p_store_id, p_driver_id);
  IF NOT v_online AND NOT coalesce(p_allow_offline, false) THEN
    RETURN jsonb_build_object('assigned', false, 'reason', 'driver_offline');
  END IF;
  IF NOT v_online AND v_reason IS NULL THEN
    RETURN jsonb_build_object('assigned', false, 'reason', 'override_reason_required');
  END IF;

  BEGIN
    FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
      v_res := public.assign_order_driver(
        p_tenant_id, p_store_id, (v_item->>'orderId')::uuid, p_driver_id, p_actor_id,
        (v_item->>'expectedVersion')::integer, v_reason
      );
      IF coalesce((v_res->>'assigned')::boolean, false) THEN
        v_results := v_results || jsonb_build_array(v_res);
      ELSE
        v_failures := v_failures || jsonb_build_array(jsonb_build_object(
          'orderId', v_item->>'orderId', 'reason', v_res->>'reason'
        ));
      END IF;
    END LOOP;
    IF jsonb_array_length(v_failures) > 0 THEN
      RAISE EXCEPTION 'batch_rejected' USING ERRCODE = 'P0001';
    END IF;
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    -- subtransação desfeita: nenhuma atribuição parcial permanece
    RETURN jsonb_build_object('assigned', false, 'reason', 'batch_rejected', 'failures', v_failures);
  END;

  IF NOT v_online THEN
    INSERT INTO public.delivery_run_events (tenant_id, store_id, driver_id, actor_user_id, event_type, reason)
    VALUES (p_tenant_id, p_store_id, p_driver_id, p_actor_id, 'offline_override', v_reason);
  END IF;
  RETURN jsonb_build_object('assigned', true, 'results', v_results, 'driverOnline', v_online);
END;
$$;

-- ------------------------------------------------------------------------------
-- 11. Sequência de paradas (persistida/auditável). Parada em execução permanece primeira.
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.delivery_runs_resequence(
  p_tenant_id uuid,
  p_store_id uuid,
  p_actor_id uuid,
  p_driver_id uuid,
  p_order_ids uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_current uuid[];
  v_serving uuid;
  i integer;
BEGIN
  PERFORM 1 FROM public.order_delivery_runs r
  WHERE r.tenant_id = p_tenant_id AND r.store_id = p_store_id AND r.driver_id = p_driver_id
    AND r.state NOT IN ('delivered', 'rejected', 'invalidated')
  FOR UPDATE;

  SELECT array_agg(r.order_id ORDER BY r.order_id) INTO v_current
  FROM public.order_delivery_runs r
  WHERE r.tenant_id = p_tenant_id AND r.store_id = p_store_id AND r.driver_id = p_driver_id
    AND r.state NOT IN ('delivered', 'rejected', 'invalidated');

  IF p_order_ids IS NULL OR coalesce(array_length(p_order_ids, 1), 0) = 0
     OR v_current IS NULL
     OR (SELECT array_agg(x ORDER BY x) FROM unnest(p_order_ids) x) IS DISTINCT FROM v_current THEN
    RETURN jsonb_build_object('resequenced', false, 'reason', 'order_set_mismatch');
  END IF;

  SELECT r.order_id INTO v_serving
  FROM public.order_delivery_runs r
  WHERE r.tenant_id = p_tenant_id AND r.store_id = p_store_id AND r.driver_id = p_driver_id
    AND r.state IN ('en_route', 'at_destination')
  ORDER BY r.stop_sequence
  LIMIT 1;
  IF v_serving IS NOT NULL AND p_order_ids[1] <> v_serving THEN
    RETURN jsonb_build_object('resequenced', false, 'reason', 'current_stop_locked', 'currentOrderId', v_serving);
  END IF;

  FOR i IN 1 .. array_length(p_order_ids, 1) LOOP
    UPDATE public.order_delivery_runs
    SET stop_sequence = i, updated_at = now()
    WHERE tenant_id = p_tenant_id AND order_id = p_order_ids[i] AND stop_sequence <> i;
  END LOOP;

  INSERT INTO public.delivery_run_events (tenant_id, store_id, driver_id, actor_user_id, event_type, reason)
  VALUES (p_tenant_id, p_store_id, p_driver_id, p_actor_id, 'stops_resequenced',
          left(array_length(p_order_ids, 1)::text || ' paradas', 500));
  RETURN jsonb_build_object('resequenced', true, 'orderIds', to_jsonb(p_order_ids));
END;
$$;

-- ------------------------------------------------------------------------------
-- 12. Comandos do entregador (idempotentes, fenced por sessão + versão de atribuição)
-- ------------------------------------------------------------------------------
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

  -- repetição de requisição: mesma chave => mesmo resultado, sem novo efeito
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
    -- atribuição legada (anterior à migration): corrida implícita já aceita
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
    -- libera a fila: pedido volta a "aguardando atribuição"; versão avança e invalida comandos antigos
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
      -- o trigger já moveu a corrida para en_route; completa os carimbos do entregador
      UPDATE public.order_delivery_runs
      SET picked_up_at = coalesce(picked_up_at, v_now), updated_at = v_now
      WHERE tenant_id = p_tenant_id AND order_id = p_order_id;
    ELSIF v_order.operational_status = 'dispatched' THEN
      -- despachado manualmente pelo operador / reatribuição pós-saída: assume o trecho sem herdar retirada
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
    DELETE FROM public.driver_last_locations WHERE tenant_id = p_tenant_id AND order_id = p_order_id;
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
    DELETE FROM public.driver_last_locations WHERE tenant_id = p_tenant_id AND order_id = p_order_id;
    INSERT INTO public.delivery_run_events (tenant_id, store_id, order_id, assignment_version, driver_id, session_id, actor_user_id, event_type, reason, exception_kind, idempotency_key)
    VALUES (p_tenant_id, p_store_id, p_order_id, v_run.assignment_version, p_driver_id, p_session_id, p_driver_id, 'exception', v_reason, p_exception_kind, p_idempotency_key);
    RETURN jsonb_build_object('ok', true, 'runState', 'exception', 'orderStatus', v_order.operational_status);

  ELSIF p_command = 'resume' THEN
    -- o entregador pode retomar a tentativa após uma ocorrência (nova tentativa de entrega)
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
    -- idempotência explícita do comando (o trigger já marcou a corrida como entregue)
    UPDATE public.delivery_run_events SET idempotency_key = p_idempotency_key
    WHERE tenant_id = p_tenant_id AND order_id = p_order_id AND assignment_version = v_run.assignment_version
      AND event_type = 'delivered' AND idempotency_key IS NULL;
    RETURN jsonb_build_object('ok', true, 'runState', 'delivered', 'orderStatus', 'delivered', 'transitioned', true);
  END IF;
END;
$$;

-- Resolução pelo operador: retomar tentativa ou devolver à fila (nova versão, invalida o entregador atual).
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
    DELETE FROM public.driver_last_locations WHERE tenant_id = p_tenant_id AND order_id = p_order_id;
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

-- ------------------------------------------------------------------------------
-- 13. Localização operacional (última posição) + leitura pública mínima + limpeza
-- ------------------------------------------------------------------------------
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
BEGIN
  IF p_latitude IS NULL OR p_longitude IS NULL OR p_accuracy_m IS NULL OR p_captured_at IS NULL
     OR p_latitude NOT BETWEEN -90 AND 90 OR p_longitude NOT BETWEEN -180 AND 180
     OR p_accuracy_m < 0 OR p_accuracy_m > 500 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_coordinates');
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
  -- Serializa contra driver_location_stop / driver_session_set_gps_consent / driver_session_set_state.
  SELECT ds.gps_consent_at INTO v_consent_at
  FROM public.driver_operational_sessions ds
  WHERE ds.id = p_session_id AND ds.status = 'online'
  FOR UPDATE;
  IF NOT FOUND OR v_consent_at IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'consent_required');
  END IF;
  -- Impede que requisição GPS atrasada (capturada antes da revogação/reconsentimento) restabeleça posição.
  IF p_captured_at < v_consent_at THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'timestamp_stale');
  END IF;

  SELECT * INTO v_order FROM public.orders
  WHERE id = p_order_id AND tenant_id = p_tenant_id AND store_id = p_store_id
  FOR SHARE;
  IF NOT FOUND OR v_order.assigned_driver_id IS DISTINCT FROM p_driver_id
     OR v_order.assignment_version <> p_assignment_version THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'assignment_stale');
  END IF;
  IF v_order.operational_status <> 'dispatched' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_dispatched');
  END IF;

  SELECT * INTO v_run FROM public.order_delivery_runs WHERE tenant_id = p_tenant_id AND order_id = p_order_id;
  IF NOT FOUND OR v_run.state <> 'en_route' OR v_run.assignment_version <> p_assignment_version THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'run_not_en_route');
  END IF;
  SELECT r.order_id INTO v_current
  FROM public.order_delivery_runs r
  WHERE r.tenant_id = p_tenant_id AND r.store_id = p_store_id AND r.driver_id = p_driver_id
    AND r.state IN ('en_route', 'at_destination')
  ORDER BY r.stop_sequence, r.offered_at
  LIMIT 1;
  IF v_current IS DISTINCT FROM p_order_id THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_current_stop');
  END IF;

  SELECT * INTO v_prev FROM public.driver_last_locations
  WHERE tenant_id = p_tenant_id AND driver_id = p_driver_id FOR UPDATE;
  IF FOUND THEN
    IF v_prev.session_id = p_session_id AND v_prev.order_id = p_order_id
       AND v_prev.assignment_version = p_assignment_version THEN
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
    p_tenant_id, p_driver_id, p_store_id, p_session_id, p_generation, p_order_id, p_assignment_version,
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

CREATE OR REPLACE FUNCTION public.driver_location_stop(
  p_tenant_id uuid, p_driver_id uuid, p_session_id uuid, p_auth_session_id uuid DEFAULT NULL, p_revoke_consent boolean DEFAULT false
) RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_n integer;
  v_sid uuid;
BEGIN
  IF p_auth_session_id IS NULL THEN
    RETURN 0;
  END IF;
  SELECT ds.id INTO v_sid
  FROM public.driver_operational_sessions ds
  WHERE ds.id = p_session_id
    AND ds.driver_id = p_driver_id
    AND ds.auth_session_id = p_auth_session_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 0;
  END IF;
  IF p_revoke_consent THEN
    UPDATE public.driver_operational_sessions
    SET gps_consent_at = NULL
    WHERE id = v_sid;
  END IF;
  DELETE FROM public.driver_last_locations l
  WHERE l.tenant_id = p_tenant_id
    AND l.driver_id = p_driver_id
    AND l.session_id = v_sid;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;

-- Leitura pública mínima: somente o trecho do próprio pedido; coordenadas aproximadas (~100 m).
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
  IF NOT FOUND OR v_loc.order_id <> p_order_id OR v_loc.assignment_version <> v_order.assignment_version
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

CREATE OR REPLACE FUNCTION public.cleanup_driver_last_locations()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE v_n integer;
BEGIN
  DELETE FROM public.driver_last_locations l
  WHERE l.expires_at <= now()
     OR NOT EXISTS (
       SELECT 1 FROM public.order_delivery_runs r
       WHERE r.tenant_id = l.tenant_id AND r.order_id = l.order_id AND r.state = 'en_route'
         AND r.assignment_version = l.assignment_version
     )
     OR NOT EXISTS (
       SELECT 1 FROM public.driver_operational_sessions ds
       WHERE ds.id = l.session_id AND ds.status = 'online'
     );
  GET DIAGNOSTICS v_n = ROW_COUNT;
  -- marca como encerradas sessões sem heartbeat há mais de 1h (sem concluir/cancelar pedidos)
  UPDATE public.driver_operational_sessions
  SET status = 'ended', ended_at = now(), end_reason = 'shift_end'
  WHERE status <> 'ended' AND last_heartbeat_at < now() - interval '1 hour';
  RETURN v_n;
END;
$$;

-- ------------------------------------------------------------------------------
-- 14. ACL: todas as funções novas somente service_role
-- ------------------------------------------------------------------------------
DO $$
DECLARE
  v_sig text;
BEGIN
  FOREACH v_sig IN ARRAY ARRAY[
    'public.driver_session_start(uuid, uuid, uuid, text, uuid)',
    'public.driver_session_heartbeat(uuid, uuid, uuid, uuid, bigint, uuid)',
    'public.driver_session_set_state(uuid, uuid, uuid, uuid, bigint, text, text, uuid)',
    'public.driver_session_set_gps_consent(uuid, uuid, uuid, uuid, bigint, boolean, uuid)',
    'public.assign_order_drivers_batch(uuid, uuid, uuid, uuid, jsonb, boolean, text)',
    'public.delivery_runs_resequence(uuid, uuid, uuid, uuid, uuid[])',
    'public.driver_run_command(uuid, uuid, uuid, uuid, bigint, uuid, integer, text, text, text, text, uuid)',
    'public.delivery_run_resolve_exception(uuid, uuid, uuid, uuid, integer, text, text)',
    'public.driver_location_report(uuid, uuid, uuid, uuid, bigint, uuid, integer, double precision, double precision, real, timestamptz, uuid)',
    'public.driver_location_stop(uuid, uuid, uuid, uuid, boolean)',
    'public.delivery_public_position(uuid)',
    'public.cleanup_driver_last_locations()'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', v_sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', v_sig);
  END LOOP;
END;
$$;


-- ------------------------------------------------------------------------------
-- 15. FCM / Push Nativo (MVP-22): segregação por app_kind + eventos de corrida
--     Preserva integralmente o Gestor Android R3 (merchant_mobile como default).
-- ------------------------------------------------------------------------------
ALTER TABLE public.native_push_devices
  ADD COLUMN IF NOT EXISTS app_kind text NOT NULL DEFAULT 'merchant_mobile';

DO $$
DECLARE
  v_con record;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'native_push_devices_app_kind_check'
      AND conrelid = 'public.native_push_devices'::regclass
  ) THEN
    ALTER TABLE public.native_push_devices
      ADD CONSTRAINT native_push_devices_app_kind_check
      CHECK (app_kind IN ('merchant_mobile', 'driver_mobile'));
  END IF;

  FOR v_con IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'public.native_push_devices'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) LIKE '%categories%'
  LOOP
    EXECUTE format('ALTER TABLE public.native_push_devices DROP CONSTRAINT %I', v_con.conname);
  END LOOP;

  ALTER TABLE public.native_push_devices
    ADD CONSTRAINT native_push_devices_categories_check
    CHECK (
      cardinality(categories) BETWEEN 1 AND 8
      AND categories <@ ARRAY[
        'order.created',
        'order.canceled',
        'order.ready',
        'courier.arrived_at_store',
        'integration.degraded',
        'integration.recovered',
        'delivery.assigned',
        'delivery.unassigned'
      ]::text[]
    );

  ALTER TABLE public.operational_notifications
    DROP CONSTRAINT IF EXISTS operational_notifications_event_type_check;
  ALTER TABLE public.operational_notifications
    ADD CONSTRAINT operational_notifications_event_type_check CHECK (
      event_type IN (
        'order.created',
        'order.ready',
        'order.canceled',
        'order.acceptance_delayed',
        'order.preparation_delayed',
        'courier.arrived_at_store',
        'courier.waiting_pickup_delayed',
        'integration.degraded',
        'integration.recovered',
        'printing.job_failed',
        'inventory.low_stock',
        'inventory.out_of_stock',
        'inventory.negative_stock',
        'inventory.production_needed',
        'pricing.margin_below_target',
        'pricing.negative_contribution',
        'delivery.assigned',
        'delivery.unassigned'
      )
    );
END;
$$;

-- Versão estendida que aceita p_app_kind mantendo a assinatura original (12 args) intacta.
CREATE OR REPLACE FUNCTION public.register_native_push_device_v2(
  p_installation uuid,
  p_secret_hash text,
  p_expected bigint,
  p_user uuid,
  p_session uuid,
  p_tenant uuid,
  p_store uuid,
  p_ciphertext text,
  p_token_hash text,
  p_categories text[],
  p_sound boolean,
  p_vibration boolean,
  p_app_kind text DEFAULT 'merchant_mobile'
)
RETURNS TABLE(id uuid, installation_id uuid, generation bigint, active boolean, sound boolean, vibration boolean, updated_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  d public.native_push_devices;
  v_kind text := COALESCE(NULLIF(trim(p_app_kind), ''), 'merchant_mobile');
BEGIN
  IF v_kind NOT IN ('merchant_mobile', 'driver_mobile') THEN
    RAISE EXCEPTION 'native_invalid_app_kind';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(210021);
  IF p_expected IS NULL OR p_expected < 0 OR public.native_push_context_authorized(p_user, p_session, p_tenant, p_store) IS NOT TRUE THEN
    RAISE EXCEPTION 'native_context_forbidden';
  END IF;
  IF v_kind = 'driver_mobile' AND NOT public.driver_membership_active(p_tenant, p_store, p_user) THEN
    RAISE EXCEPTION 'native_context_forbidden';
  END IF;
  SELECT * INTO d FROM public.native_push_devices n WHERE n.installation_id = p_installation FOR UPDATE;
  IF FOUND THEN
    IF d.active AND d.installation_secret_hash = p_secret_hash AND d.generation IN (p_expected, p_expected + 1)
       AND d.user_id = p_user AND d.auth_session_id = p_session AND d.tenant_id = p_tenant AND d.store_id = p_store
       AND d.token_hash = p_token_hash AND d.categories = p_categories AND d.sound = p_sound AND d.vibration = p_vibration
       AND d.app_kind = v_kind THEN
      RETURN QUERY SELECT d.id, d.installation_id, d.generation, d.active, d.sound, d.vibration, d.updated_at;
      RETURN;
    END IF;
    IF d.installation_secret_hash <> p_secret_hash OR d.generation <> p_expected THEN
      RAISE EXCEPTION 'native_generation_conflict';
    END IF;
  ELSE
    IF p_expected <> 0 THEN
      RAISE EXCEPTION 'native_generation_conflict';
    END IF;
  END IF;

  UPDATE public.native_push_devices n
  SET active = false, generation = n.generation + 1, updated_at = now()
  WHERE n.token_hash = p_token_hash AND n.installation_id <> p_installation AND n.active;

  RETURN QUERY
  INSERT INTO public.native_push_devices AS n (
    installation_id, installation_secret_hash, user_id, auth_session_id,
    tenant_id, store_id, token_ciphertext, token_hash, categories, sound, vibration, app_kind
  ) VALUES (
    p_installation, p_secret_hash, p_user, p_session,
    p_tenant, p_store, p_ciphertext, p_token_hash, p_categories, p_sound, p_vibration, v_kind
  )
  ON CONFLICT ON CONSTRAINT native_push_devices_installation_id_key DO UPDATE SET
    user_id = EXCLUDED.user_id,
    auth_session_id = EXCLUDED.auth_session_id,
    tenant_id = EXCLUDED.tenant_id,
    store_id = EXCLUDED.store_id,
    token_ciphertext = EXCLUDED.token_ciphertext,
    token_hash = EXCLUDED.token_hash,
    categories = EXCLUDED.categories,
    sound = EXCLUDED.sound,
    vibration = EXCLUDED.vibration,
    app_kind = EXCLUDED.app_kind,
    active = true,
    generation = n.generation + 1,
    bound_at = now(),
    updated_at = now()
  RETURNING n.id, n.installation_id, n.generation, n.active, n.sound, n.vibration, n.updated_at;
END;
$$;

-- Segregação de audiência na fila de push nativo:
-- - driver_mobile recebe somente order.ready / delivery.assigned / delivery.unassigned destinadas a ele;
-- - merchant_mobile nunca recebe eventos exclusivos do entregador (delivery.assigned / delivery.unassigned).
CREATE OR REPLACE FUNCTION public.enqueue_native_push_batch()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  n record;
  total integer := 0;
BEGIN
  IF NOT pg_catalog.pg_try_advisory_xact_lock(210022) THEN RETURN 0; END IF;
  FOR n IN
    SELECT o.* FROM public.operational_notifications o
    LEFT JOIN public.native_push_enqueue_state e ON e.notification_id = o.id
    WHERE e.notification_id IS NULL AND o.created_at > now() - interval '15 minutes'
    ORDER BY o.created_at, o.id
    LIMIT 200
  LOOP
    INSERT INTO public.native_push_deliveries(notification_id, device_id, generation, expires_at)
    SELECT
      n.id,
      d.id,
      d.generation,
      LEAST(n.created_at + interval '15 minutes', COALESCE(n.expires_at, n.created_at + interval '15 minutes'))
    FROM public.native_push_devices d
    WHERE d.active
      AND d.tenant_id = n.tenant_id
      AND d.store_id = n.store_id
      AND d.bound_at <= n.created_at
      AND n.event_type = ANY(d.categories)
      AND (
        (d.app_kind = 'merchant_mobile' AND n.event_type NOT IN ('delivery.assigned', 'delivery.unassigned'))
        OR (
          d.app_kind = 'driver_mobile'
          AND n.event_type IN ('order.ready', 'delivery.assigned', 'delivery.unassigned')
          AND n.metadata_sanitized->>'assignedDriverId' = d.user_id::text
        )
      )
    ON CONFLICT DO NOTHING;
    INSERT INTO public.native_push_enqueue_state(notification_id) VALUES(n.id) ON CONFLICT DO NOTHING;
    total := total + 1;
  END LOOP;
  RETURN total;
END;
$$;

-- Final gate: driver_mobile exige jornada online ativa no TTL e vínculo driver ativo.
CREATE OR REPLACE FUNCTION public.native_push_ready(p_id uuid, p_lease uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS(
    SELECT 1
    FROM public.native_push_deliveries q
    JOIN public.native_push_devices d ON d.id = q.device_id AND d.generation = q.generation AND d.active
    JOIN public.operational_notifications n ON n.id = q.notification_id AND n.tenant_id = d.tenant_id AND n.store_id = d.store_id
    WHERE q.id = p_id
      AND q.lease_token = p_lease
      AND q.status = 'processing'
      AND q.lease_until > now() + interval '7 seconds'
      AND q.expires_at > now()
      AND (n.expires_at IS NULL OR n.expires_at > now())
      AND public.native_push_context_authorized(d.user_id, d.auth_session_id, d.tenant_id, d.store_id)
      AND (
        d.app_kind <> 'driver_mobile'
        OR public.driver_is_online(d.tenant_id, d.store_id, d.user_id)
      )
  );
$$;

REVOKE ALL ON FUNCTION public.register_native_push_device_v2(uuid,text,bigint,uuid,uuid,uuid,uuid,text,text,text[],boolean,boolean,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_native_push_device_v2(uuid,text,bigint,uuid,uuid,uuid,uuid,text,text,text[],boolean,boolean,text) TO service_role;
