-- MVP-16B: Web Push subscriptions and delivery queue (Merchant Web)
-- Safe, additive migration: Service Role / API only (no direct PostgREST access for anon or authenticated).

CREATE TABLE IF NOT EXISTS public.web_push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  app_code text NOT NULL DEFAULT 'merchant-web' CHECK (app_code IN ('merchant-web')),
  endpoint text NOT NULL CHECK (char_length(endpoint) BETWEEN 16 AND 1024 AND endpoint LIKE 'https://%'),
  endpoint_sha256 text NOT NULL CHECK (endpoint_sha256 ~ '^[0-9a-f]{64}$'),
  p256dh text NOT NULL CHECK (char_length(p256dh) BETWEEN 16 AND 256),
  auth text NOT NULL CHECK (char_length(auth) BETWEEN 8 AND 128),
  user_agent_label text,
  categories text[] NOT NULL DEFAULT ARRAY[
    'order.created',
    'order.canceled',
    'order.ready',
    'courier.arrived_at_store',
    'integration.degraded',
    'integration.recovered'
  ]::text[] CHECK (
    cardinality(categories) >= 1
    AND cardinality(categories) <= 6
    AND categories <@ ARRAY[
      'order.created',
      'order.canceled',
      'order.ready',
      'courier.arrived_at_store',
      'integration.degraded',
      'integration.recovered'
    ]::text[]
  ),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked', 'expired')),
  generation bigint NOT NULL DEFAULT 1 CHECK (generation >= 1),
  revoked_reason text,
  revoked_at timestamptz,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  last_delivered_at timestamptz,
  failure_count integer NOT NULL DEFAULT 0 CHECK (failure_count >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT web_push_subscriptions_store_tenant_fk
    FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT web_push_subscriptions_user_store_endpoint_uidx
    UNIQUE (user_id, tenant_id, store_id, endpoint_sha256),
  CONSTRAINT web_push_subscriptions_revocation_state_chk
    CHECK (
      (status = 'active' AND revoked_at IS NULL)
      OR (status IN ('revoked', 'expired') AND revoked_at IS NOT NULL)
    )
);

CREATE INDEX IF NOT EXISTS web_push_subscriptions_store_active_idx
  ON public.web_push_subscriptions (tenant_id, store_id, status)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS web_push_subscriptions_user_active_idx
  ON public.web_push_subscriptions (user_id, tenant_id, store_id)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS web_push_subscriptions_endpoint_active_idx
  ON public.web_push_subscriptions (endpoint_sha256)
  WHERE status = 'active';

ALTER TABLE public.web_push_subscriptions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.web_push_subscriptions FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.web_push_subscriptions TO service_role;

CREATE TABLE IF NOT EXISTS public.web_push_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_id uuid NOT NULL REFERENCES public.operational_notifications(id) ON DELETE CASCADE,
  subscription_id uuid NOT NULL REFERENCES public.web_push_subscriptions(id) ON DELETE CASCADE,
  subscription_generation bigint NOT NULL DEFAULT 1 CHECK (subscription_generation >= 1),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  event_type text NOT NULL CHECK (
    event_type IN (
      'order.created',
      'order.canceled',
      'order.ready',
      'courier.arrived_at_store',
      'integration.degraded',
      'integration.recovered'
    )
  ),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'sent', 'failed', 'skipped', 'revoked')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0 AND attempts <= 5),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_token uuid,
  lease_until timestamptz,
  http_status integer,
  last_error_code text,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT web_push_deliveries_store_tenant_fk
    FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT web_push_deliveries_notif_sub_uidx UNIQUE (notification_id, subscription_id),
  CONSTRAINT web_push_deliveries_lease_consistency_chk
    CHECK (
      (status = 'processing' AND lease_token IS NOT NULL AND lease_until IS NOT NULL)
      OR (status <> 'processing' AND lease_token IS NULL AND lease_until IS NULL)
    )
);

CREATE INDEX IF NOT EXISTS web_push_deliveries_pending_idx
  ON public.web_push_deliveries (status, next_attempt_at)
  WHERE status IN ('pending', 'processing');

CREATE INDEX IF NOT EXISTS web_push_deliveries_tenant_store_idx
  ON public.web_push_deliveries (tenant_id, store_id, created_at DESC);

ALTER TABLE public.web_push_deliveries ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.web_push_deliveries FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.web_push_deliveries TO service_role;

CREATE OR REPLACE FUNCTION public.validate_web_push_delivery_context()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_notif_tenant uuid;
  v_notif_store uuid;
  v_notif_event text;
  v_sub_tenant uuid;
  v_sub_store uuid;
BEGIN
  SELECT tenant_id, store_id, event_type
    INTO v_notif_tenant, v_notif_store, v_notif_event
  FROM public.operational_notifications
  WHERE id = NEW.notification_id;

  IF v_notif_tenant IS NULL OR v_notif_tenant <> NEW.tenant_id OR v_notif_store <> NEW.store_id OR v_notif_event <> NEW.event_type THEN
    RAISE EXCEPTION 'web_push_deliveries context mismatch with operational_notifications';
  END IF;

  SELECT tenant_id, store_id
    INTO v_sub_tenant, v_sub_store
  FROM public.web_push_subscriptions
  WHERE id = NEW.subscription_id;

  IF v_sub_tenant IS NULL OR v_sub_tenant <> NEW.tenant_id OR v_sub_store <> NEW.store_id THEN
    RAISE EXCEPTION 'web_push_deliveries context mismatch with web_push_subscriptions';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.validate_web_push_delivery_context() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_web_push_delivery_context() TO service_role;

DROP TRIGGER IF EXISTS trg_validate_web_push_delivery_context ON public.web_push_deliveries;
CREATE TRIGGER trg_validate_web_push_delivery_context
  BEFORE INSERT OR UPDATE OF notification_id, subscription_id, tenant_id, store_id, event_type
  ON public.web_push_deliveries
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_web_push_delivery_context();

CREATE OR REPLACE FUNCTION public.register_web_push_subscription_atomic(
  p_user_id uuid,
  p_tenant_id uuid,
  p_store_id uuid,
  p_endpoint text,
  p_endpoint_sha256 text,
  p_p256dh text,
  p_auth text,
  p_user_agent_label text,
  p_categories text[]
)
RETURNS TABLE (
  id uuid,
  endpoint_sha256 text,
  user_agent_label text,
  categories text[],
  status text,
  generation bigint,
  last_seen_at timestamptz,
  last_delivered_at timestamptz,
  created_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := pg_catalog.now();
BEGIN
  -- Serialize device ownership changes per endpoint_sha256
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(p_endpoint_sha256));

  -- Revoke any active subscription on the same physical device belonging to a different user
  UPDATE public.web_push_subscriptions AS s
     SET status = 'revoked',
         revoked_reason = 'device_account_switched',
         revoked_at = v_now,
         updated_at = v_now
   WHERE s.endpoint_sha256 = p_endpoint_sha256
     AND s.user_id <> p_user_id
     AND s.status = 'active';

  RETURN QUERY
  INSERT INTO public.web_push_subscriptions AS s (
    user_id,
    tenant_id,
    store_id,
    app_code,
    endpoint,
    endpoint_sha256,
    p256dh,
    auth,
    user_agent_label,
    categories,
    status,
    generation,
    revoked_reason,
    revoked_at,
    last_seen_at,
    failure_count,
    updated_at
  )
  VALUES (
    p_user_id,
    p_tenant_id,
    p_store_id,
    'merchant-web',
    p_endpoint,
    p_endpoint_sha256,
    p_p256dh,
    p_auth,
    p_user_agent_label,
    p_categories,
    'active',
    1,
    NULL,
    NULL,
    v_now,
    0,
    v_now
  )
  ON CONFLICT ON CONSTRAINT web_push_subscriptions_user_store_endpoint_uidx
  DO UPDATE SET
    endpoint = EXCLUDED.endpoint,
    p256dh = EXCLUDED.p256dh,
    auth = EXCLUDED.auth,
    user_agent_label = EXCLUDED.user_agent_label,
    categories = EXCLUDED.categories,
    status = 'active',
    generation = s.generation + 1,
    revoked_reason = NULL,
    revoked_at = NULL,
    last_seen_at = v_now,
    failure_count = 0,
    updated_at = v_now
  RETURNING
    s.id,
    s.endpoint_sha256,
    s.user_agent_label,
    s.categories,
    s.status,
    s.generation,
    s.last_seen_at,
    s.last_delivered_at,
    s.created_at;
END;
$$;

REVOKE ALL ON FUNCTION public.register_web_push_subscription_atomic(uuid, uuid, uuid, text, text, text, text, text, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_web_push_subscription_atomic(uuid, uuid, uuid, text, text, text, text, text, text[]) TO service_role;

CREATE OR REPLACE FUNCTION public.claim_web_push_deliveries(
  p_limit integer DEFAULT 5,
  p_lease_seconds integer DEFAULT 30,
  p_max_attempts integer DEFAULT 5
)
RETURNS TABLE (
  id uuid,
  notification_id uuid,
  subscription_id uuid,
  subscription_generation bigint,
  tenant_id uuid,
  store_id uuid,
  event_type text,
  attempts integer,
  lease_token uuid,
  lease_until timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := pg_catalog.now();
  v_limit integer := GREATEST(1, LEAST(COALESCE(p_limit, 5), 25));
  v_lease integer := GREATEST(5, LEAST(COALESCE(p_lease_seconds, 30), 120));
  v_max_attempts integer := GREATEST(1, LEAST(COALESCE(p_max_attempts, 5), 5));
BEGIN
  -- Finalize expired leases that have already reached max attempts
  UPDATE public.web_push_deliveries AS d
     SET status = 'failed',
         lease_token = NULL,
         lease_until = NULL,
         last_error_code = 'lease_exhausted',
         updated_at = v_now
   WHERE d.status = 'processing'
     AND d.lease_until <= v_now
     AND d.attempts >= v_max_attempts;

  RETURN QUERY
  WITH candidate AS (
    SELECT d.id
    FROM public.web_push_deliveries d
    WHERE d.attempts < v_max_attempts
      AND (
        (d.status = 'pending' AND d.next_attempt_at <= v_now)
        OR (d.status = 'processing' AND d.lease_until <= v_now)
      )
    ORDER BY d.next_attempt_at ASC, d.created_at ASC
    LIMIT v_limit
    FOR UPDATE OF d SKIP LOCKED
  )
  UPDATE public.web_push_deliveries AS d
     SET status = 'processing',
         attempts = d.attempts + 1,
         lease_token = pg_catalog.gen_random_uuid(),
         lease_until = v_now + pg_catalog.make_interval(secs => v_lease),
         updated_at = v_now
    FROM candidate c
   WHERE d.id = c.id
  RETURNING
    d.id,
    d.notification_id,
    d.subscription_id,
    d.subscription_generation,
    d.tenant_id,
    d.store_id,
    d.event_type,
    d.attempts,
    d.lease_token,
    d.lease_until;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_web_push_deliveries(integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_web_push_deliveries(integer, integer, integer) TO service_role;
