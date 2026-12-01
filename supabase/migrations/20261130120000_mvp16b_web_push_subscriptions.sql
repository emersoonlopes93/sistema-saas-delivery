-- MVP-16B: Web Push subscriptions and idempotent delivery outbox
-- Preserves all 51 historical migrations; additive only.

CREATE TABLE IF NOT EXISTS public.web_push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  app_code text NOT NULL DEFAULT 'merchant-web' CHECK (app_code IN ('merchant-web')),
  endpoint text NOT NULL,
  endpoint_sha256 text NOT NULL,
  p256dh text NOT NULL,
  auth text NOT NULL,
  user_agent_label text,
  categories text[] NOT NULL DEFAULT ARRAY[
    'order.created',
    'order.canceled',
    'order.ready',
    'courier.arrived_at_store',
    'integration.degraded',
    'integration.recovered'
  ]::text[],
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked', 'expired')),
  revoked_reason text,
  revoked_at timestamptz,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  last_delivered_at timestamptz,
  failure_count integer NOT NULL DEFAULT 0 CHECK (failure_count >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT web_push_subscriptions_ctx_endpoint_uidx UNIQUE (user_id, tenant_id, store_id, endpoint_sha256),
  CONSTRAINT web_push_subscriptions_endpoint_https_chk CHECK (endpoint ~ '^https://')
);

CREATE INDEX IF NOT EXISTS web_push_subscriptions_tenant_store_status_idx
  ON public.web_push_subscriptions (tenant_id, store_id, status);

CREATE INDEX IF NOT EXISTS web_push_subscriptions_user_status_idx
  ON public.web_push_subscriptions (user_id, status);

CREATE INDEX IF NOT EXISTS web_push_subscriptions_endpoint_hash_idx
  ON public.web_push_subscriptions (endpoint_sha256);

ALTER TABLE public.web_push_subscriptions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.web_push_subscriptions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.web_push_subscriptions TO authenticated;
GRANT ALL ON TABLE public.web_push_subscriptions TO service_role;

DROP POLICY IF EXISTS web_push_subscriptions_own_select ON public.web_push_subscriptions;
CREATE POLICY web_push_subscriptions_own_select
  ON public.web_push_subscriptions
  FOR SELECT
  TO authenticated
  USING (
    auth.uid() = user_id
    AND private.is_tenant_member(tenant_id)
  );

CREATE TABLE IF NOT EXISTS public.web_push_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_id uuid NOT NULL REFERENCES public.operational_notifications(id) ON DELETE CASCADE,
  subscription_id uuid NOT NULL REFERENCES public.web_push_subscriptions(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  event_type text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'sent', 'failed', 'skipped', 'revoked')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_token uuid,
  lease_until timestamptz,
  http_status integer,
  last_error_code text,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT web_push_deliveries_notif_sub_uidx UNIQUE (notification_id, subscription_id)
);

CREATE INDEX IF NOT EXISTS web_push_deliveries_pending_idx
  ON public.web_push_deliveries (status, next_attempt_at)
  WHERE status IN ('pending', 'processing');

CREATE INDEX IF NOT EXISTS web_push_deliveries_tenant_store_idx
  ON public.web_push_deliveries (tenant_id, store_id, created_at DESC);

ALTER TABLE public.web_push_deliveries ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.web_push_deliveries FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.web_push_deliveries TO service_role;

CREATE OR REPLACE FUNCTION public.claim_web_push_deliveries(
  p_limit integer DEFAULT 25,
  p_lease_seconds integer DEFAULT 30
)
RETURNS TABLE (
  id uuid,
  notification_id uuid,
  subscription_id uuid,
  tenant_id uuid,
  store_id uuid,
  event_type text,
  attempts integer,
  lease_token uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now timestamptz := now();
  v_lease_until timestamptz := v_now + make_interval(secs => GREATEST(5, LEAST(coalesce(p_lease_seconds, 30), 300)));
  v_limit integer := GREATEST(1, LEAST(coalesce(p_limit, 25), 100));
BEGIN
  RETURN QUERY
  WITH candidate AS (
    SELECT d.id
    FROM public.web_push_deliveries d
    WHERE (
      (d.status = 'pending' AND d.next_attempt_at <= v_now)
      OR (d.status = 'processing' AND d.lease_until IS NOT NULL AND d.lease_until < v_now)
    )
    ORDER BY d.next_attempt_at ASC, d.created_at ASC
    LIMIT v_limit
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.web_push_deliveries d
  SET
    status = 'processing',
    attempts = d.attempts + 1,
    lease_token = gen_random_uuid(),
    lease_until = v_lease_until,
    updated_at = v_now
  FROM candidate
  WHERE d.id = candidate.id
  RETURNING
    d.id,
    d.notification_id,
    d.subscription_id,
    d.tenant_id,
    d.store_id,
    d.event_type,
    d.attempts,
    d.lease_token;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_web_push_deliveries(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_web_push_deliveries(integer, integer) TO service_role;
