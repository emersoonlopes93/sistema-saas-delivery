-- MVP-16B Hardening (Migration #53):
-- 1. Bind Web Push subscriptions to server-validated Supabase Auth session_id (no tokens stored).
-- 2. Durable enqueue completion state + deterministic keyset cursor recovery RPC.
-- Strict service_role only (zero privileges for anon or authenticated).

ALTER TABLE public.web_push_subscriptions
  ADD COLUMN IF NOT EXISTS auth_session_id uuid NULL,
  ADD COLUMN IF NOT EXISTS session_bound_at timestamptz NULL;

CREATE INDEX IF NOT EXISTS web_push_subscriptions_session_idx
  ON public.web_push_subscriptions (user_id, auth_session_id)
  WHERE status = 'active' AND auth_session_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.web_push_enqueue_state (
  notification_id uuid PRIMARY KEY REFERENCES public.operational_notifications(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('completed', 'partial', 'failed')),
  eligible_count integer NOT NULL DEFAULT 0 CHECK (eligible_count >= 0),
  enqueued_count integer NOT NULL DEFAULT 0 CHECK (enqueued_count >= 0),
  last_error_code text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT web_push_enqueue_state_store_tenant_fk
    FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS web_push_enqueue_state_incomplete_idx
  ON public.web_push_enqueue_state (status, updated_at)
  WHERE status IN ('partial', 'failed');

ALTER TABLE public.web_push_enqueue_state ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.web_push_enqueue_state FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.web_push_enqueue_state TO service_role;

CREATE OR REPLACE FUNCTION public.is_web_push_session_active(
  p_user_id uuid,
  p_auth_session_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_json jsonb;
  v_banned_until text;
  v_session_ok boolean := false;
BEGIN
  IF p_user_id IS NULL OR p_auth_session_id IS NULL THEN
    RETURN false;
  END IF;

  SELECT pg_catalog.to_jsonb(u)
    INTO v_user_json
  FROM auth.users u
  WHERE u.id = p_user_id;

  IF v_user_json IS NULL THEN
    RETURN false;
  END IF;

  IF v_user_json ->> 'deleted_at' IS NOT NULL THEN
    RETURN false;
  END IF;

  v_banned_until := v_user_json ->> 'banned_until';
  IF v_banned_until IS NOT NULL AND v_banned_until::timestamptz > pg_catalog.now() THEN
    RETURN false;
  END IF;

  -- Fail-closed if auth.sessions is unavailable
  IF pg_catalog.to_regclass('auth.sessions') IS NULL THEN
    RETURN false;
  END IF;

  EXECUTE
    'SELECT EXISTS (
       SELECT 1
         FROM auth.sessions s
        WHERE s.id = $1
          AND s.user_id = $2
          AND (s.not_after IS NULL OR s.not_after > pg_catalog.now())
     )'
    INTO v_session_ok
    USING p_auth_session_id, p_user_id;

  RETURN COALESCE(v_session_ok, false);
END;
$$;

REVOKE ALL ON FUNCTION public.is_web_push_session_active(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_web_push_session_active(uuid, uuid) TO service_role;

DROP FUNCTION IF EXISTS public.register_web_push_subscription_atomic(uuid, uuid, uuid, text, text, text, text, text, text[]);

CREATE OR REPLACE FUNCTION public.register_web_push_subscription_atomic(
  p_user_id uuid,
  p_tenant_id uuid,
  p_store_id uuid,
  p_endpoint text,
  p_endpoint_sha256 text,
  p_p256dh text,
  p_auth text,
  p_user_agent_label text,
  p_categories text[],
  p_auth_session_id uuid
)
RETURNS TABLE (
  id uuid,
  endpoint_sha256 text,
  user_agent_label text,
  categories text[],
  status text,
  generation bigint,
  auth_session_id uuid,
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
  IF p_auth_session_id IS NULL THEN
    RAISE EXCEPTION 'auth_session_id is required to register a Web Push subscription';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(p_endpoint_sha256));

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
    auth_session_id,
    session_bound_at,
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
    p_auth_session_id,
    v_now,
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
    auth_session_id = EXCLUDED.auth_session_id,
    session_bound_at = v_now,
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
    s.auth_session_id,
    s.last_seen_at,
    s.last_delivered_at,
    s.created_at;
END;
$$;

REVOKE ALL ON FUNCTION public.register_web_push_subscription_atomic(uuid, uuid, uuid, text, text, text, text, text, text[], uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_web_push_subscription_atomic(uuid, uuid, uuid, text, text, text, text, text, text[], uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.list_unrecovered_push_notifications(
  p_since timestamptz,
  p_after_created_at timestamptz DEFAULT NULL,
  p_after_id uuid DEFAULT NULL,
  p_limit integer DEFAULT 50
)
RETURNS SETOF public.operational_notifications
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT n.*
    FROM public.operational_notifications n
   WHERE n.operational_state = 'active'
     AND n.created_at >= p_since
     AND (n.expires_at IS NULL OR n.expires_at > pg_catalog.now())
     AND NOT EXISTS (
       SELECT 1
         FROM public.web_push_enqueue_state e
        WHERE e.notification_id = n.id
          AND e.status = 'completed'
     )
     AND (
       p_after_created_at IS NULL
       OR (n.created_at, n.id) > (p_after_created_at, p_after_id)
     )
   ORDER BY n.created_at ASC, n.id ASC
   LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100);
$$;

REVOKE ALL ON FUNCTION public.list_unrecovered_push_notifications(timestamptz, timestamptz, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_unrecovered_push_notifications(timestamptz, timestamptz, uuid, integer) TO service_role;
