-- MVP-16B Hardening (Migration #53):
-- 1. Bind Web Push subscriptions to server-validated Supabase Auth session_id (no tokens stored).
-- 2. Authoritative session, platform-user and membership checks inside register_web_push_subscription_atomic.
-- 3. Durable enqueue state with backoff, monotonic transitions, fairness across stores and keyset recovery.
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
  status text NOT NULL CHECK (status IN ('completed', 'partial', 'failed', 'expired')),
  eligible_count integer NOT NULL DEFAULT 0 CHECK (eligible_count >= 0),
  enqueued_count integer NOT NULL DEFAULT 0 CHECK (enqueued_count >= 0),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  state_version bigint NOT NULL DEFAULT 1 CHECK (state_version >= 1),
  last_error_code text,
  completed_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT web_push_enqueue_state_store_tenant_fk
    FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS web_push_enqueue_state_retry_idx
  ON public.web_push_enqueue_state (next_attempt_at, notification_id)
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
  v_tokens_ok boolean := true;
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

  IF NOT COALESCE(v_session_ok, false) THEN
    RETURN false;
  END IF;

  IF pg_catalog.to_regclass('auth.refresh_tokens') IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'auth' AND table_name = 'refresh_tokens' AND column_name = 'session_id'
     ) THEN
    EXECUTE
      'SELECT (
         NOT EXISTS (SELECT 1 FROM auth.refresh_tokens rt WHERE rt.session_id = $1)
         OR EXISTS (SELECT 1 FROM auth.refresh_tokens rt WHERE rt.session_id = $1 AND COALESCE(rt.revoked, false) = false)
       )'
      INTO v_tokens_ok
      USING p_auth_session_id;
  END IF;

  RETURN COALESCE(v_tokens_ok, false);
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
  v_is_platform boolean := false;
  v_member_ok boolean := false;
BEGIN
  IF p_auth_session_id IS NULL THEN
    RAISE EXCEPTION 'invalid_or_revoked_auth_session';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(p_endpoint_sha256));

  IF NOT public.is_web_push_session_active(p_user_id, p_auth_session_id) THEN
    RAISE EXCEPTION 'invalid_or_revoked_auth_session';
  END IF;

  SELECT EXISTS (
    SELECT 1
      FROM public.platform_users pu
     WHERE pu.user_id = p_user_id
       AND pu.status = 'active'
  ) INTO v_is_platform;

  IF v_is_platform THEN
    RAISE EXCEPTION 'platform_user_forbidden';
  END IF;

  SELECT EXISTS (
    SELECT 1
      FROM public.tenant_memberships tm
      JOIN public.roles r ON r.id = tm.role_id
      JOIN public.tenants t ON t.id = tm.tenant_id
      JOIN public.stores st ON st.tenant_id = t.id AND st.id = p_store_id
     WHERE tm.tenant_id = p_tenant_id
       AND tm.user_id = p_user_id
       AND tm.status = 'active'
       AND t.status = 'active'
       AND st.status = 'active'
       AND r.code IN ('super_admin', 'owner', 'admin', 'manager', 'cashier', 'attendant', 'kitchen', 'driver')
       AND (
         r.code IN ('owner', 'admin')
         OR EXISTS (
           SELECT 1
             FROM public.store_memberships sm
            WHERE sm.store_id = st.id
              AND sm.user_id = p_user_id
              AND sm.status = 'active'
         )
       )
  ) INTO v_member_ok;

  IF NOT v_member_ok THEN
    RAISE EXCEPTION 'unauthorized_tenant_or_store';
  END IF;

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

CREATE OR REPLACE FUNCTION public.record_web_push_enqueue_state_atomic(
  p_notification_id uuid,
  p_tenant_id uuid,
  p_store_id uuid,
  p_status text,
  p_eligible_count integer,
  p_enqueued_count integer,
  p_last_error_code text DEFAULT NULL,
  p_backoff_seconds integer DEFAULT 15
)
RETURNS TABLE (
  status text,
  attempts integer,
  next_attempt_at timestamptz,
  state_version bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := pg_catalog.now();
  v_base_backoff integer := GREATEST(5, COALESCE(p_backoff_seconds, 15));
  v_terminal boolean := p_status IN ('completed', 'expired');
BEGIN
  RETURN QUERY
  INSERT INTO public.web_push_enqueue_state AS e (
    notification_id,
    tenant_id,
    store_id,
    status,
    eligible_count,
    enqueued_count,
    attempts,
    next_attempt_at,
    state_version,
    last_error_code,
    completed_at,
    created_at,
    updated_at
  )
  VALUES (
    p_notification_id,
    p_tenant_id,
    p_store_id,
    p_status,
    GREATEST(0, COALESCE(p_eligible_count, 0)),
    GREATEST(0, COALESCE(p_enqueued_count, 0)),
    CASE WHEN v_terminal THEN 0 ELSE 1 END,
    CASE WHEN v_terminal THEN v_now ELSE v_now + pg_catalog.make_interval(secs => LEAST(300, v_base_backoff)) END,
    1,
    CASE WHEN v_terminal THEN NULL ELSE p_last_error_code END,
    CASE WHEN v_terminal THEN v_now ELSE NULL END,
    v_now,
    v_now
  )
  ON CONFLICT (notification_id)
  DO UPDATE SET
    status = EXCLUDED.status,
    eligible_count = GREATEST(e.eligible_count, EXCLUDED.eligible_count),
    enqueued_count = e.enqueued_count + EXCLUDED.enqueued_count,
    attempts = CASE WHEN v_terminal THEN e.attempts ELSE e.attempts + 1 END,
    next_attempt_at = CASE
      WHEN v_terminal THEN v_now
      ELSE v_now + pg_catalog.make_interval(secs => LEAST(300, v_base_backoff * power(2, LEAST(e.attempts, 5))::integer))
    END,
    state_version = e.state_version + 1,
    last_error_code = CASE WHEN v_terminal THEN NULL ELSE EXCLUDED.last_error_code END,
    completed_at = CASE WHEN v_terminal THEN v_now ELSE e.completed_at END,
    updated_at = v_now
  WHERE e.status NOT IN ('completed', 'expired')
  RETURNING e.status, e.attempts, e.next_attempt_at, e.state_version;

  IF NOT FOUND THEN
    RETURN QUERY
    SELECT e.status, e.attempts, e.next_attempt_at, e.state_version
      FROM public.web_push_enqueue_state e
     WHERE e.notification_id = p_notification_id;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.record_web_push_enqueue_state_atomic(uuid, uuid, uuid, text, integer, integer, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_web_push_enqueue_state_atomic(uuid, uuid, uuid, text, integer, integer, text, integer) TO service_role;

DROP FUNCTION IF EXISTS public.list_unrecovered_push_notifications(timestamptz, timestamptz, uuid, integer);

CREATE OR REPLACE FUNCTION public.list_unrecovered_push_notifications(
  p_since timestamptz,
  p_limit integer DEFAULT 50,
  p_max_attempts integer DEFAULT 8
)
RETURNS SETOF public.operational_notifications
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH eligible AS (
    SELECT n.id,
           n.created_at,
           (e.notification_id IS NOT NULL) AS is_retry,
           COALESCE(e.attempts, 0) AS retry_attempts,
           COALESCE(e.next_attempt_at, n.created_at) AS due_at,
           ROW_NUMBER() OVER (
             PARTITION BY n.tenant_id, n.store_id
             ORDER BY
               (e.notification_id IS NOT NULL) ASC,
               COALESCE(e.attempts, 0) ASC,
               COALESCE(e.next_attempt_at, n.created_at) ASC,
               n.created_at ASC,
               n.id ASC
           ) AS store_rank
      FROM public.operational_notifications n
      LEFT JOIN public.web_push_enqueue_state e ON e.notification_id = n.id
     WHERE n.operational_state = 'active'
       AND n.created_at >= p_since
       AND (n.expires_at IS NULL OR n.expires_at > pg_catalog.now())
       AND (
         e.notification_id IS NULL
         OR (
           e.status IN ('partial', 'failed')
           AND e.attempts < GREATEST(1, LEAST(COALESCE(p_max_attempts, 8), 20))
           AND e.next_attempt_at <= pg_catalog.now()
         )
       )
  )
  SELECT n.*
    FROM eligible el
    JOIN public.operational_notifications n ON n.id = el.id
   ORDER BY
     el.is_retry ASC,
     el.store_rank ASC,
     el.retry_attempts ASC,
     el.due_at ASC,
     n.created_at ASC,
     n.id ASC
   LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100);
$$;

REVOKE ALL ON FUNCTION public.list_unrecovered_push_notifications(timestamptz, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_unrecovered_push_notifications(timestamptz, integer, integer) TO service_role;
