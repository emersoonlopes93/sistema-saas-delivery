-- ============================================================================
-- MVP-15B.3-C: consented catalog edit sessions, atomic catalog execution,
-- idempotency persistence and durable before/after audit in ONE transaction.
-- Strictly separate from MVP-15B.2 read-only sessions and tokens.
-- No tenant Auth impersonation, no tenant_memberships for platform users.
-- Consistent lock order: requests -> sessions -> memberships/sub -> catalog.
-- ============================================================================
BEGIN;

CREATE TABLE public.support_assistance_edit_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES public.support_assistance_edit_requests(id) ON DELETE RESTRICT,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  store_id uuid NOT NULL,
  actor_platform_user_id uuid NOT NULL REFERENCES public.platform_users(id) ON DELETE RESTRICT,
  approved_by_tenant_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  scope text NOT NULL DEFAULT 'catalog_edit' CHECK (scope = 'catalog_edit'),
  granted_actions text[] NOT NULL CHECK (cardinality(granted_actions) BETWEEN 1 AND 12),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'revoked')),
  handoff_hash text NOT NULL UNIQUE CHECK (char_length(handoff_hash) = 64),
  session_token_hash text UNIQUE CHECK (session_token_hash IS NULL OR char_length(session_token_hash) = 64),
  handoff_expires_at timestamptz NOT NULL,
  handoff_consumed_at timestamptz NULL,
  session_expires_at timestamptz NOT NULL,
  activated_at timestamptz NULL,
  revoked_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT assisted_edit_session_store_fk FOREIGN KEY (tenant_id, store_id)
    REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT,
  CHECK (handoff_expires_at > created_at),
  CHECK (handoff_expires_at <= created_at + interval '60 seconds'),
  CHECK (session_expires_at > created_at),
  CHECK (session_expires_at <= created_at + interval '30 minutes'),
  CHECK (status <> 'active' OR (session_token_hash IS NOT NULL AND activated_at IS NOT NULL)),
  CHECK (status <> 'revoked' OR revoked_at IS NOT NULL)
);

CREATE INDEX idx_assisted_edit_sessions_request
  ON public.support_assistance_edit_sessions (request_id, created_at DESC);

CREATE INDEX idx_assisted_edit_sessions_actor
  ON public.support_assistance_edit_sessions (actor_platform_user_id, status, session_expires_at DESC);

ALTER TABLE public.support_assistance_edit_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.support_assistance_edit_sessions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.support_assistance_edit_sessions TO service_role;

CREATE TABLE public.support_assistance_edit_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES public.support_assistance_edit_sessions(id) ON DELETE RESTRICT,
  request_id uuid NOT NULL REFERENCES public.support_assistance_edit_requests(id) ON DELETE RESTRICT,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  store_id uuid NOT NULL,
  actor_platform_user_id uuid NOT NULL REFERENCES public.platform_users(id) ON DELETE RESTRICT,
  approved_by_tenant_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  action_code text NOT NULL CHECK (char_length(btrim(action_code)) BETWEEN 3 AND 80),
  resource_type text NOT NULL CHECK (char_length(btrim(resource_type)) BETWEEN 2 AND 80),
  resource_id text NOT NULL CHECK (char_length(btrim(resource_id)) BETWEEN 1 AND 120),
  before_state jsonb NULL,
  after_state jsonb NULL,
  correlation_id text NOT NULL CHECK (char_length(btrim(correlation_id)) BETWEEN 1 AND 120),
  idempotency_key text NULL CHECK (idempotency_key IS NULL OR char_length(btrim(idempotency_key)) BETWEEN 8 AND 128),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT assisted_edit_audit_store_fk FOREIGN KEY (tenant_id, store_id)
    REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_assisted_edit_audit_request
  ON public.support_assistance_edit_audit (request_id, created_at DESC);

CREATE INDEX idx_assisted_edit_audit_tenant
  ON public.support_assistance_edit_audit (tenant_id, created_at DESC);

ALTER TABLE public.support_assistance_edit_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.support_assistance_edit_audit FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.support_assistance_edit_audit TO service_role;

CREATE TABLE public.support_assistance_edit_idempotency (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES public.support_assistance_edit_requests(id) ON DELETE RESTRICT,
  session_id uuid NOT NULL REFERENCES public.support_assistance_edit_sessions(id) ON DELETE RESTRICT,
  idempotency_key text NOT NULL CHECK (char_length(btrim(idempotency_key)) BETWEEN 8 AND 128),
  action_code text NOT NULL CHECK (char_length(btrim(action_code)) BETWEEN 3 AND 80),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  resource_id text NOT NULL CHECK (char_length(btrim(resource_id)) BETWEEN 1 AND 120),
  response_status integer NOT NULL DEFAULT 200,
  response_body jsonb NOT NULL,
  audit_id uuid NOT NULL REFERENCES public.support_assistance_edit_audit(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT assisted_edit_idempotency_unique UNIQUE (request_id, idempotency_key)
);

CREATE INDEX idx_assisted_edit_idempotency_session
  ON public.support_assistance_edit_idempotency (session_id, created_at DESC);

ALTER TABLE public.support_assistance_edit_idempotency ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.support_assistance_edit_idempotency FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.support_assistance_edit_idempotency TO service_role;

ALTER TABLE public.catalog_image_cleanup
  ADD COLUMN IF NOT EXISTS claim_token uuid NULL,
  ADD COLUMN IF NOT EXISTS claimed_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS claim_expires_at timestamptz NULL;

CREATE INDEX IF NOT EXISTS idx_catalog_image_cleanup_active_claim
  ON public.catalog_image_cleanup (tenant_id, object_path, claim_token, claim_expires_at);

-- Internal entitlement verification matching EntitlementsService & resolveSubscriptionAccess.
-- Returns the entitlement expiration deadline (NULL when plan is 'active') so callers can
-- re-check wall-clock expiry after acquiring downstream catalog locks without lock-order inversion.
CREATE FUNCTION public._assert_assisted_catalog_entitlement_locked(
  p_tenant_id uuid
)
RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_sub public.subscriptions%ROWTYPE;
  v_now timestamptz;
  v_access text;
  v_deadline timestamptz;
  v_modules text[];
  v_has_catalog boolean := false;
BEGIN
  SELECT s.* INTO v_sub
  FROM public.subscriptions s
  WHERE s.tenant_id = p_tenant_id AND s.status <> 'canceled'
  ORDER BY s.created_at DESC
  LIMIT 1
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'assisted_edit_entitlement_denied' USING ERRCODE = '42501';
  END IF;

  -- Capture clock AFTER acquiring row lock so blocked waiters cannot use stale timestamps.
  v_now := clock_timestamp();

  v_access := CASE v_sub.status
    WHEN 'active' THEN 'full'
    WHEN 'trialing' THEN
      CASE WHEN v_sub.trial_ends_at IS NOT NULL AND v_now > v_sub.trial_ends_at THEN 'restricted' ELSE 'full' END
    WHEN 'past_due' THEN
      CASE WHEN v_sub.grace_ends_at IS NOT NULL AND v_now <= v_sub.grace_ends_at THEN 'grace' ELSE 'restricted' END
    WHEN 'grace' THEN
      CASE WHEN v_sub.grace_ends_at IS NOT NULL AND v_now <= v_sub.grace_ends_at THEN 'grace' ELSE 'restricted' END
    ELSE 'blocked'
  END;

  IF v_access NOT IN ('full', 'grace') THEN
    RAISE EXCEPTION 'assisted_edit_entitlement_denied' USING ERRCODE = '42501';
  END IF;

  v_deadline := CASE v_sub.status
    WHEN 'trialing' THEN v_sub.trial_ends_at
    WHEN 'past_due' THEN v_sub.grace_ends_at
    WHEN 'grace' THEN v_sub.grace_ends_at
    ELSE NULL
  END;

  IF v_sub.plan_version_id IS NOT NULL THEN
    SELECT pv.module_keys INTO v_modules
    FROM public.plan_versions pv
    WHERE pv.id = v_sub.plan_version_id;
  END IF;

  IF v_modules IS NULL OR pg_catalog.cardinality(v_modules) = 0 THEN
    SELECT pg_catalog.array_agg(m.key) INTO v_modules
    FROM public.plan_entitlements pe
    JOIN public.modules m ON m.id = pe.module_id
    WHERE pe.plan_id = v_sub.plan_id AND m.is_active = true;
  END IF;

  v_has_catalog := ('catalog' = ANY(COALESCE(v_modules, ARRAY[]::text[])))
    OR EXISTS (
      SELECT 1 FROM public.subscription_addons sa
      WHERE sa.subscription_id = v_sub.id AND sa.status = 'active' AND sa.module_key = 'catalog'
    );

  IF NOT v_has_catalog THEN
    RAISE EXCEPTION 'assisted_edit_entitlement_denied' USING ERRCODE = '42501';
  END IF;

  RETURN v_deadline;
END;
$$;

-- 1. Open edit session from an approved, unexpired consent request (no auto-renewal).
CREATE FUNCTION public.open_assisted_catalog_edit_session_atomic(
  p_request_id uuid,
  p_actor_platform_user_id uuid,
  p_handoff_hash text,
  p_correlation_id text
)
RETURNS TABLE(
  session_id uuid,
  handoff_expires_at timestamptz,
  session_expires_at timestamptz,
  granted_actions text[]
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_req public.support_assistance_edit_requests%ROWTYPE;
  v_actor public.platform_users%ROWTYPE;
  v_sess public.support_assistance_edit_sessions%ROWTYPE;
  v_now timestamptz;
  v_entitlement_deadline timestamptz;
  v_sess_exp timestamptz;
BEGIN
  IF p_request_id IS NULL OR p_actor_platform_user_id IS NULL
     OR p_handoff_hash IS NULL OR p_handoff_hash !~ '^[0-9a-f]{64}$'
     OR p_correlation_id IS NULL OR char_length(btrim(p_correlation_id)) NOT BETWEEN 1 AND 120
  THEN
    RAISE EXCEPTION 'invalid_edit_session_open_input' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_req
  FROM public.support_assistance_edit_requests r
  WHERE r.id = p_request_id
  FOR UPDATE;
  v_now := clock_timestamp();
  IF NOT FOUND OR v_req.status <> 'approved' OR v_req.expires_at IS NULL
     OR v_req.expires_at <= v_now OR v_req.revoked_at IS NOT NULL
     OR v_req.tenant_shared_catalog_impact_acknowledged IS DISTINCT FROM true
     OR v_req.approved_actions IS NULL OR cardinality(v_req.approved_actions) < 1
     OR v_req.requested_by_platform_user_id <> p_actor_platform_user_id
  THEN
    RAISE EXCEPTION 'assisted_edit_consent_unavailable' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_actor
  FROM public.platform_users pu
  WHERE pu.id = p_actor_platform_user_id AND pu.status = 'active' AND pu.role = 'platform_owner'
  FOR SHARE;
  IF NOT FOUND OR v_actor.user_id = v_req.approved_by_tenant_user_id THEN
    RAISE EXCEPTION 'assisted_edit_actor_denied' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.tenants t WHERE t.id = v_req.tenant_id AND t.status = 'active')
     OR NOT EXISTS (
       SELECT 1 FROM public.stores st
       WHERE st.tenant_id = v_req.tenant_id AND st.id = v_req.store_id AND st.status = 'active'
     )
  THEN
    RAISE EXCEPTION 'assisted_edit_target_or_approver_invalid' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.tenant_memberships tm
  JOIN public.roles rl ON rl.id = tm.role_id
  WHERE tm.tenant_id = v_req.tenant_id AND tm.user_id = v_req.approved_by_tenant_user_id
    AND tm.status = 'active' AND rl.code IN ('owner', 'admin')
  FOR SHARE OF tm;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'assisted_edit_target_or_approver_invalid' USING ERRCODE = '42501';
  END IF;

  v_entitlement_deadline := public._assert_assisted_catalog_entitlement_locked(v_req.tenant_id);

  -- Revalidate timestamps after all lock waits right before session insert.
  v_now := clock_timestamp();
  IF v_req.expires_at <= v_now THEN
    RAISE EXCEPTION 'assisted_edit_consent_expired' USING ERRCODE = '42501';
  END IF;
  IF v_entitlement_deadline IS NOT NULL AND v_now > v_entitlement_deadline THEN
    RAISE EXCEPTION 'assisted_edit_entitlement_denied' USING ERRCODE = '42501';
  END IF;

  v_sess_exp := LEAST(v_now + interval '30 minutes', v_req.expires_at);
  IF v_sess_exp <= v_now THEN
    RAISE EXCEPTION 'assisted_edit_consent_expired' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.support_assistance_edit_sessions(
    request_id, tenant_id, store_id, actor_platform_user_id, approved_by_tenant_user_id,
    granted_actions, handoff_hash, handoff_expires_at, session_expires_at, created_at
  ) VALUES (
    v_req.id, v_req.tenant_id, v_req.store_id, v_actor.id, v_req.approved_by_tenant_user_id,
    v_req.approved_actions, p_handoff_hash, LEAST(v_now + interval '60 seconds', v_sess_exp),
    v_sess_exp, v_now
  )
  RETURNING * INTO v_sess;

  INSERT INTO public.platform_audit_logs(
    actor_platform_user_id, actor_user_id, actor_role, action, entity_type,
    entity_id, tenant_id, store_id, correlation_id, reason, after_state
  ) VALUES (
    v_actor.id, v_actor.user_id, v_actor.role,
    'ASSISTED_CATALOG_EDIT_SESSION_OPENED', 'support_assistance_edit_sessions',
    v_sess.id::text, v_req.tenant_id, v_req.store_id, p_correlation_id, v_req.reason,
    pg_catalog.jsonb_build_object(
      'requestId', v_req.id, 'scope', 'catalog_edit',
      'grantedActions', v_req.approved_actions, 'expiresAt', v_sess.session_expires_at
    )
  );

  RETURN QUERY SELECT v_sess.id, v_sess.handoff_expires_at, v_sess.session_expires_at, v_sess.granted_actions;
END;
$$;

-- 2. Single-use exchange of handoff code into opaque catalog_edit session token hash.
CREATE FUNCTION public.exchange_assisted_catalog_edit_handoff_atomic(
  p_handoff_hash text,
  p_session_token_hash text,
  p_correlation_id text
)
RETURNS TABLE(
  session_id uuid,
  request_id uuid,
  tenant_id uuid,
  store_id uuid,
  granted_actions text[],
  expires_at timestamptz
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_sess_id uuid;
  v_req_id uuid;
  v_sess public.support_assistance_edit_sessions%ROWTYPE;
  v_req public.support_assistance_edit_requests%ROWTYPE;
  v_actor public.platform_users%ROWTYPE;
  v_now timestamptz;
  v_entitlement_deadline timestamptz;
BEGIN
  IF p_handoff_hash IS NULL OR p_handoff_hash !~ '^[0-9a-f]{64}$'
     OR p_session_token_hash IS NULL OR p_session_token_hash !~ '^[0-9a-f]{64}$'
     OR p_correlation_id IS NULL OR char_length(btrim(p_correlation_id)) NOT BETWEEN 1 AND 120
  THEN
    RAISE EXCEPTION 'invalid_edit_handoff_exchange_input' USING ERRCODE = '22023';
  END IF;

  -- Lookup IDs without lock, then enforce consistent lock order: requests -> sessions.
  SELECT s.id, s.request_id INTO v_sess_id, v_req_id
  FROM public.support_assistance_edit_sessions s
  WHERE s.handoff_hash = p_handoff_hash;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'assisted_edit_handoff_invalid_or_consumed' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_req FROM public.support_assistance_edit_requests r WHERE r.id = v_req_id FOR SHARE;
  SELECT * INTO v_sess FROM public.support_assistance_edit_sessions s WHERE s.id = v_sess_id FOR UPDATE;
  v_now := clock_timestamp();
  IF NOT FOUND OR v_sess.status <> 'pending' OR v_sess.handoff_consumed_at IS NOT NULL
     OR v_sess.handoff_expires_at <= v_now OR v_sess.session_expires_at <= v_now
  THEN
    RAISE EXCEPTION 'assisted_edit_handoff_invalid_or_consumed' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_actor FROM public.platform_users pu
  WHERE pu.id = v_sess.actor_platform_user_id AND pu.status = 'active' AND pu.role = 'platform_owner'
    AND (pu.session_revoked_after IS NULL OR pu.session_revoked_after <= v_sess.created_at)
  FOR SHARE;

  IF v_req.id IS NULL OR v_req.status <> 'approved' OR v_req.expires_at IS NULL
     OR v_req.expires_at <= v_now OR v_req.revoked_at IS NOT NULL
     OR v_actor.id IS NULL OR v_actor.user_id = v_sess.approved_by_tenant_user_id
     OR NOT EXISTS (SELECT 1 FROM public.tenants t WHERE t.id = v_sess.tenant_id AND t.status = 'active')
     OR NOT EXISTS (
       SELECT 1 FROM public.stores st
       WHERE st.tenant_id = v_sess.tenant_id AND st.id = v_sess.store_id AND st.status = 'active'
     )
  THEN
    RAISE EXCEPTION 'assisted_edit_session_not_authorized' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.tenant_memberships tm
  JOIN public.roles rl ON rl.id = tm.role_id
  WHERE tm.tenant_id = v_sess.tenant_id AND tm.user_id = v_sess.approved_by_tenant_user_id
    AND tm.status = 'active' AND rl.code IN ('owner', 'admin')
  FOR SHARE OF tm;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'assisted_edit_session_not_authorized' USING ERRCODE = '42501';
  END IF;

  v_entitlement_deadline := public._assert_assisted_catalog_entitlement_locked(v_sess.tenant_id);

  -- Revalidate expirations after all lock waits right before activating session.
  v_now := clock_timestamp();
  IF v_sess.handoff_expires_at <= v_now OR v_sess.session_expires_at <= v_now THEN
    RAISE EXCEPTION 'assisted_edit_handoff_invalid_or_consumed' USING ERRCODE = '42501';
  END IF;
  IF v_req.expires_at <= v_now THEN
    RAISE EXCEPTION 'assisted_edit_session_not_authorized' USING ERRCODE = '42501';
  END IF;
  IF v_entitlement_deadline IS NOT NULL AND v_now > v_entitlement_deadline THEN
    RAISE EXCEPTION 'assisted_edit_entitlement_denied' USING ERRCODE = '42501';
  END IF;

  UPDATE public.support_assistance_edit_sessions s
  SET status = 'active', session_token_hash = p_session_token_hash,
      handoff_consumed_at = v_now, activated_at = v_now
  WHERE s.id = v_sess.id;

  INSERT INTO public.platform_audit_logs(
    actor_platform_user_id, actor_user_id, actor_role, action, entity_type,
    entity_id, tenant_id, store_id, correlation_id, reason, after_state
  ) VALUES (
    v_actor.id, v_actor.user_id, v_actor.role,
    'ASSISTED_CATALOG_EDIT_HANDOFF_EXCHANGED', 'support_assistance_edit_sessions',
    v_sess.id::text, v_sess.tenant_id, v_sess.store_id, p_correlation_id, v_req.reason,
    pg_catalog.jsonb_build_object('requestId', v_sess.request_id, 'scope', 'catalog_edit', 'expiresAt', v_sess.session_expires_at)
  );

  RETURN QUERY SELECT v_sess.id, v_sess.request_id, v_sess.tenant_id, v_sess.store_id,
                      v_sess.granted_actions, v_sess.session_expires_at;
END;
$$;

-- 3. Authorize active catalog_edit session (context read & read-gateway checks).
CREATE FUNCTION public.authorize_assisted_catalog_edit_atomic(
  p_session_token_hash text,
  p_required_action text,
  p_correlation_id text
)
RETURNS TABLE(
  session_id uuid,
  request_id uuid,
  tenant_id uuid,
  tenant_name text,
  tenant_slug text,
  store_id uuid,
  actor_platform_user_id uuid,
  approved_by_tenant_user_id uuid,
  granted_actions text[],
  expires_at timestamptz
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_sess_id uuid;
  v_req_id uuid;
  v_sess public.support_assistance_edit_sessions%ROWTYPE;
  v_req public.support_assistance_edit_requests%ROWTYPE;
  v_actor public.platform_users%ROWTYPE;
  v_tenant public.tenants%ROWTYPE;
  v_now timestamptz;
  v_entitlement_deadline timestamptz;
BEGIN
  IF p_session_token_hash IS NULL OR p_session_token_hash !~ '^[0-9a-f]{64}$'
     OR p_correlation_id IS NULL OR char_length(btrim(p_correlation_id)) NOT BETWEEN 1 AND 120
  THEN
    RAISE EXCEPTION 'invalid_edit_authorize_input' USING ERRCODE = '22023';
  END IF;

  SELECT s.id, s.request_id INTO v_sess_id, v_req_id
  FROM public.support_assistance_edit_sessions s
  WHERE s.session_token_hash = p_session_token_hash;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'assisted_edit_session_invalid_or_expired' USING ERRCODE = '42501';
  END IF;

  -- Consistent lock order: requests -> sessions
  SELECT * INTO v_req FROM public.support_assistance_edit_requests r WHERE r.id = v_req_id FOR SHARE;
  SELECT * INTO v_sess FROM public.support_assistance_edit_sessions s WHERE s.id = v_sess_id FOR SHARE;
  v_now := clock_timestamp();
  IF NOT FOUND OR v_sess.status <> 'active' OR v_sess.revoked_at IS NOT NULL
     OR v_sess.session_expires_at <= v_now
  THEN
    RAISE EXCEPTION 'assisted_edit_session_invalid_or_expired' USING ERRCODE = '42501';
  END IF;

  IF p_required_action IS NOT NULL AND NOT (p_required_action = ANY(v_sess.granted_actions)) THEN
    RAISE EXCEPTION 'assisted_edit_action_not_consented' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_actor FROM public.platform_users pu
  WHERE pu.id = v_sess.actor_platform_user_id AND pu.status = 'active' AND pu.role = 'platform_owner'
    AND (pu.session_revoked_after IS NULL OR pu.session_revoked_after <= v_sess.created_at)
  FOR SHARE;
  SELECT * INTO v_tenant FROM public.tenants t WHERE t.id = v_sess.tenant_id AND t.status = 'active';

  IF v_req.id IS NULL OR v_req.status <> 'approved' OR v_req.expires_at IS NULL
     OR v_req.expires_at <= v_now OR v_req.revoked_at IS NOT NULL
     OR v_actor.id IS NULL OR v_actor.user_id = v_sess.approved_by_tenant_user_id
     OR v_tenant.id IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM public.stores st
       WHERE st.tenant_id = v_sess.tenant_id AND st.id = v_sess.store_id AND st.status = 'active'
     )
  THEN
    RAISE EXCEPTION 'assisted_edit_session_not_authorized' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.tenant_memberships tm
  JOIN public.roles rl ON rl.id = tm.role_id
  WHERE tm.tenant_id = v_sess.tenant_id AND tm.user_id = v_sess.approved_by_tenant_user_id
    AND tm.status = 'active' AND rl.code IN ('owner', 'admin')
  FOR SHARE OF tm;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'assisted_edit_session_not_authorized' USING ERRCODE = '42501';
  END IF;

  v_entitlement_deadline := public._assert_assisted_catalog_entitlement_locked(v_sess.tenant_id);

  v_now := clock_timestamp();
  IF v_sess.session_expires_at <= v_now THEN
    RAISE EXCEPTION 'assisted_edit_session_invalid_or_expired' USING ERRCODE = '42501';
  END IF;
  IF v_req.expires_at <= v_now THEN
    RAISE EXCEPTION 'assisted_edit_session_not_authorized' USING ERRCODE = '42501';
  END IF;
  IF v_entitlement_deadline IS NOT NULL AND v_now > v_entitlement_deadline THEN
    RAISE EXCEPTION 'assisted_edit_entitlement_denied' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY SELECT v_sess.id, v_sess.request_id, v_sess.tenant_id, v_tenant.name, v_tenant.slug,
                      v_sess.store_id, v_sess.actor_platform_user_id, v_sess.approved_by_tenant_user_id,
                      v_sess.granted_actions, v_sess.session_expires_at;
END;
$$;

-- 4. Single ACID transaction: lock & revalidate consent, actor, approver, tenant,
--    store, entitlement, idempotency key, target catalog row(s), mutate catalog
--    preserving invariants & protected fields, and record before/after audit.
CREATE FUNCTION public.execute_assisted_catalog_edit_atomic(
  p_session_token_hash text,
  p_idempotency_key text,
  p_request_hash text,
  p_action_code text,
  p_target_id uuid,
  p_payload jsonb,
  p_correlation_id text
)
RETURNS TABLE(
  audit_id uuid,
  resource_id text,
  response_body jsonb,
  idempotent_replay boolean
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_sess_id uuid;
  v_req_id uuid;
  v_sess public.support_assistance_edit_sessions%ROWTYPE;
  v_req public.support_assistance_edit_requests%ROWTYPE;
  v_actor public.platform_users%ROWTYPE;
  v_idem public.support_assistance_edit_idempotency%ROWTYPE;
  v_cleanup public.catalog_image_cleanup%ROWTYPE;
  v_now timestamptz;
  v_entitlement_deadline timestamptz;
  v_allowed constant text[] := ARRAY[
    'catalog.category.create','catalog.category.update','catalog.product.create',
    'catalog.product.update','catalog.variant.create','catalog.variant.update',
    'catalog.modifier_group.create','catalog.modifier_group.update',
    'catalog.modifier_option.create','catalog.modifier_option.update',
    'catalog.image.upload','catalog.image.remove'
  ]::text[];
  v_payload jsonb := COALESCE(p_payload, '{}'::jsonb);
  v_expected_ts timestamptz;
  v_cat public.catalog_categories%ROWTYPE;
  v_cat_after public.catalog_categories%ROWTYPE;
  v_prod public.catalog_products%ROWTYPE;
  v_prod_after public.catalog_products%ROWTYPE;
  v_var public.catalog_variants%ROWTYPE;
  v_var_after public.catalog_variants%ROWTYPE;
  v_grp public.catalog_modifier_groups%ROWTYPE;
  v_grp_after public.catalog_modifier_groups%ROWTYPE;
  v_opt public.catalog_modifier_options%ROWTYPE;
  v_opt_after public.catalog_modifier_options%ROWTYPE;
  v_code text;
  v_cat_id uuid;
  v_prod_id uuid;
  v_staged_path text;
  v_resource_type text;
  v_resource_id text;
  v_before jsonb := NULL;
  v_after jsonb := NULL;
  v_resp jsonb := NULL;
  v_audit_id uuid;
BEGIN
  IF p_session_token_hash IS NULL OR p_session_token_hash !~ '^[0-9a-f]{64}$'
     OR p_idempotency_key IS NULL OR char_length(btrim(p_idempotency_key)) NOT BETWEEN 8 AND 128
     OR p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$'
     OR p_action_code IS NULL OR NOT (p_action_code = ANY(v_allowed))
     OR p_correlation_id IS NULL OR char_length(btrim(p_correlation_id)) NOT BETWEEN 1 AND 120
     OR pg_catalog.jsonb_typeof(v_payload) <> 'object'
  THEN
    RAISE EXCEPTION 'invalid_assisted_edit_execution_input' USING ERRCODE = '22023';
  END IF;

  -- Lookup IDs without lock, then enforce strict lock order:
  -- requests -> sessions -> memberships/sub -> advisory idempotency -> catalog tables.
  SELECT s.id, s.request_id INTO v_sess_id, v_req_id
  FROM public.support_assistance_edit_sessions s
  WHERE s.session_token_hash = p_session_token_hash;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'assisted_edit_session_invalid_or_expired' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_req FROM public.support_assistance_edit_requests r WHERE r.id = v_req_id FOR SHARE;
  SELECT * INTO v_sess FROM public.support_assistance_edit_sessions s WHERE s.id = v_sess_id FOR SHARE;
  v_now := clock_timestamp();
  IF NOT FOUND OR v_sess.status <> 'active' OR v_sess.revoked_at IS NOT NULL
     OR v_sess.session_expires_at <= v_now
  THEN
    RAISE EXCEPTION 'assisted_edit_session_invalid_or_expired' USING ERRCODE = '42501';
  END IF;

  IF NOT (p_action_code = ANY(v_sess.granted_actions))
     OR v_req.id IS NULL OR NOT (p_action_code = ANY(v_req.approved_actions))
  THEN
    RAISE EXCEPTION 'assisted_edit_action_not_consented' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_actor FROM public.platform_users pu
  WHERE pu.id = v_sess.actor_platform_user_id AND pu.status = 'active' AND pu.role = 'platform_owner'
    AND (pu.session_revoked_after IS NULL OR pu.session_revoked_after <= v_sess.created_at)
  FOR SHARE;

  IF v_req.status <> 'approved' OR v_req.expires_at IS NULL OR v_req.expires_at <= v_now
     OR v_req.revoked_at IS NOT NULL
     OR v_req.tenant_shared_catalog_impact_acknowledged IS DISTINCT FROM true
     OR v_actor.id IS NULL OR v_actor.user_id = v_sess.approved_by_tenant_user_id
     OR NOT EXISTS (SELECT 1 FROM public.tenants t WHERE t.id = v_sess.tenant_id AND t.status = 'active')
     OR NOT EXISTS (
       SELECT 1 FROM public.stores st
       WHERE st.tenant_id = v_sess.tenant_id AND st.id = v_sess.store_id AND st.status = 'active'
     )
  THEN
    RAISE EXCEPTION 'assisted_edit_session_not_authorized' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.tenant_memberships tm
  JOIN public.roles rl ON rl.id = tm.role_id
  WHERE tm.tenant_id = v_sess.tenant_id AND tm.user_id = v_sess.approved_by_tenant_user_id
    AND tm.status = 'active' AND rl.code IN ('owner', 'admin')
  FOR SHARE OF tm;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'assisted_edit_session_not_authorized' USING ERRCODE = '42501';
  END IF;

  v_entitlement_deadline := public._assert_assisted_catalog_entitlement_locked(v_sess.tenant_id);

  -- Serialize concurrent identical idempotency retries on the same consent request.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext(v_req.id::text),
    pg_catalog.hashtext(btrim(p_idempotency_key))
  );

  SELECT * INTO v_idem
  FROM public.support_assistance_edit_idempotency i
  WHERE i.request_id = v_req.id AND i.idempotency_key = btrim(p_idempotency_key);
  IF FOUND THEN
    IF v_idem.request_hash <> p_request_hash OR v_idem.action_code <> p_action_code THEN
      RAISE EXCEPTION 'idempotency_key_reused' USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT v_idem.audit_id, v_idem.resource_id, v_idem.response_body, true;
    RETURN;
  END IF;

  -- Revalidate after advisory wait before mutating catalog rows.
  v_now := clock_timestamp();
  IF v_sess.session_expires_at <= v_now THEN
    RAISE EXCEPTION 'assisted_edit_session_invalid_or_expired' USING ERRCODE = '42501';
  END IF;
  IF v_req.expires_at <= v_now THEN
    RAISE EXCEPTION 'assisted_edit_session_not_authorized' USING ERRCODE = '42501';
  END IF;
  IF v_entitlement_deadline IS NOT NULL AND v_now > v_entitlement_deadline THEN
    RAISE EXCEPTION 'assisted_edit_entitlement_denied' USING ERRCODE = '42501';
  END IF;

  -- Execute strictly allowlisted catalog mutation inside this same transaction.
  IF p_action_code = 'catalog.category.create' THEN
    v_resource_type := 'catalog_categories';
    INSERT INTO public.catalog_categories(tenant_id, name, slug, description, position, active)
    VALUES (
      v_sess.tenant_id,
      btrim(v_payload->>'name'),
      v_payload->>'slug',
      CASE WHEN v_payload ? 'description' THEN NULLIF(v_payload->>'description', '') ELSE NULL END,
      COALESCE((v_payload->>'position')::integer, 0),
      COALESCE((v_payload->>'active')::boolean, true)
    )
    RETURNING * INTO v_cat_after;
    v_resource_id := v_cat_after.id::text;
    v_after := pg_catalog.to_jsonb(v_cat_after);
    v_resp := v_after;

  ELSIF p_action_code = 'catalog.category.update' THEN
    IF p_target_id IS NULL THEN
      RAISE EXCEPTION 'invalid_target_id' USING ERRCODE = '22023';
    END IF;
    v_resource_type := 'catalog_categories';
    SELECT * INTO v_cat FROM public.catalog_categories c
    WHERE c.tenant_id = v_sess.tenant_id AND c.id = p_target_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'catalog_resource_not_found' USING ERRCODE = 'P0002';
    END IF;

    IF NULLIF(btrim(COALESCE(v_payload->>'expectedUpdatedAt', '')), '') IS NULL THEN
      RAISE EXCEPTION 'expected_updated_at_required' USING ERRCODE = '22023';
    END IF;
    BEGIN
      v_expected_ts := (v_payload->>'expectedUpdatedAt')::timestamptz;
    EXCEPTION WHEN invalid_text_representation OR datetime_field_overflow THEN
      RAISE EXCEPTION 'invalid_expected_updated_at' USING ERRCODE = '22023';
    END;
    IF v_cat.updated_at IS DISTINCT FROM v_expected_ts THEN
      RAISE EXCEPTION 'optimistic_concurrency_conflict' USING ERRCODE = 'P0409';
    END IF;

    IF v_payload ? 'active' AND v_payload->'active' IS DISTINCT FROM 'null'::jsonb
       AND (v_payload->>'active')::boolean IS DISTINCT FROM v_cat.active THEN
      RAISE EXCEPTION 'assisted_edit_protected_field_active' USING ERRCODE = '42501';
    END IF;

    v_before := pg_catalog.to_jsonb(v_cat);
    UPDATE public.catalog_categories c
    SET name = btrim(v_payload->>'name'),
        slug = v_payload->>'slug',
        description = CASE WHEN v_payload ? 'description' THEN v_payload->>'description' ELSE c.description END,
        position = COALESCE((v_payload->>'position')::integer, c.position)
    WHERE c.tenant_id = v_sess.tenant_id AND c.id = p_target_id
    RETURNING * INTO v_cat_after;
    v_resource_id := v_cat_after.id::text;
    v_after := pg_catalog.to_jsonb(v_cat_after);
    v_resp := v_after;

  ELSIF p_action_code = 'catalog.product.create' THEN
    v_resource_type := 'catalog_products';
    IF v_payload ? 'status' AND v_payload->'status' IS DISTINCT FROM 'null'::jsonb
       AND v_payload->>'status' <> 'draft' THEN
      RAISE EXCEPTION 'product_create_must_be_draft' USING ERRCODE = '22023';
    END IF;
    IF v_payload ? 'image_path' AND v_payload->'image_path' IS DISTINCT FROM 'null'::jsonb THEN
      RAISE EXCEPTION 'assisted_edit_protected_field_image' USING ERRCODE = '42501';
    END IF;
    BEGIN
      v_cat_id := (v_payload->>'category_id')::uuid;
      v_prod_id := NULLIF(btrim(COALESCE(v_payload->>'id', '')), '')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'invalid_catalog_uuid' USING ERRCODE = '22023';
    END;
    IF v_cat_id IS NULL THEN
      RAISE EXCEPTION 'invalid_catalog_uuid' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_cat FROM public.catalog_categories c
    WHERE c.tenant_id = v_sess.tenant_id AND c.id = v_cat_id FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'catalog_category_not_found' USING ERRCODE = 'P0002';
    END IF;

    IF v_prod_id IS NOT NULL THEN
      SELECT * INTO v_prod FROM public.catalog_products p WHERE p.id = v_prod_id FOR UPDATE;
      IF FOUND THEN
        IF v_prod.tenant_id IS DISTINCT FROM v_sess.tenant_id THEN
          RAISE EXCEPTION 'product_id_unavailable' USING ERRCODE = '23505';
        END IF;
        IF btrim(v_prod.name) = btrim(v_payload->>'name') AND v_prod.category_id = v_cat_id THEN
          v_prod_after := v_prod;
          v_before := pg_catalog.to_jsonb(v_prod);
        ELSE
          RAISE EXCEPTION 'product_id_conflict' USING ERRCODE = '23505';
        END IF;
      END IF;
    END IF;

    IF v_prod_after.id IS NULL THEN
      v_code := NULLIF(btrim(COALESCE(v_payload->>'internal_code', '')), '');
      IF v_code IS NOT NULL THEN
        IF EXISTS (
          SELECT 1 FROM public.catalog_products p
          WHERE p.tenant_id = v_sess.tenant_id
            AND pg_catalog.lower(btrim(p.internal_code)) = pg_catalog.lower(v_code)
            AND p.id IS DISTINCT FROM v_prod_id
        ) OR EXISTS (
          SELECT 1 FROM public.catalog_variants v
          WHERE v.tenant_id = v_sess.tenant_id
            AND pg_catalog.lower(btrim(v.sku)) = pg_catalog.lower(v_code)
            AND v.product_id IS DISTINCT FROM v_prod_id
        ) THEN
          RAISE EXCEPTION 'duplicate_catalog_code' USING ERRCODE = '23505';
        END IF;
      END IF;

      INSERT INTO public.catalog_products(
        id, tenant_id, category_id, name, description, internal_code, status, position
      ) VALUES (
        COALESCE(v_prod_id, gen_random_uuid()),
        v_sess.tenant_id,
        v_cat_id,
        btrim(v_payload->>'name'),
        CASE WHEN v_payload ? 'description' THEN v_payload->>'description' ELSE NULL END,
        v_code,
        'draft',
        COALESCE((v_payload->>'position')::integer, 0)
      )
      RETURNING * INTO v_prod_after;
    END IF;

    v_resource_id := v_prod_after.id::text;
    v_after := pg_catalog.to_jsonb(v_prod_after);
    v_resp := v_after;

  ELSIF p_action_code = 'catalog.product.update' THEN
    IF p_target_id IS NULL THEN
      RAISE EXCEPTION 'invalid_target_id' USING ERRCODE = '22023';
    END IF;
    IF v_payload ? 'image_path' AND v_payload->'image_path' IS DISTINCT FROM 'null'::jsonb THEN
      RAISE EXCEPTION 'assisted_edit_protected_field_image' USING ERRCODE = '42501';
    END IF;
    v_resource_type := 'catalog_products';
    BEGIN
      v_cat_id := (v_payload->>'category_id')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'invalid_catalog_uuid' USING ERRCODE = '22023';
    END;

    -- Deterministic lock order: catalog_categories (FOR SHARE) before catalog_products (FOR UPDATE)
    SELECT * INTO v_cat FROM public.catalog_categories c
    WHERE c.tenant_id = v_sess.tenant_id AND c.id = v_cat_id FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'catalog_category_not_found' USING ERRCODE = 'P0002';
    END IF;

    SELECT * INTO v_prod FROM public.catalog_products p
    WHERE p.tenant_id = v_sess.tenant_id AND p.id = p_target_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'catalog_resource_not_found' USING ERRCODE = 'P0002';
    END IF;
    IF v_prod.status = 'archived' THEN
      RAISE EXCEPTION 'archived_product_immutable' USING ERRCODE = '22023';
    END IF;

    IF NULLIF(btrim(COALESCE(v_payload->>'expectedUpdatedAt', '')), '') IS NULL THEN
      RAISE EXCEPTION 'expected_updated_at_required' USING ERRCODE = '22023';
    END IF;
    BEGIN
      v_expected_ts := (v_payload->>'expectedUpdatedAt')::timestamptz;
    EXCEPTION WHEN invalid_text_representation OR datetime_field_overflow THEN
      RAISE EXCEPTION 'invalid_expected_updated_at' USING ERRCODE = '22023';
    END;
    IF v_prod.updated_at IS DISTINCT FROM v_expected_ts THEN
      RAISE EXCEPTION 'optimistic_concurrency_conflict' USING ERRCODE = 'P0409';
    END IF;

    IF v_payload ? 'status' AND v_payload->'status' IS DISTINCT FROM 'null'::jsonb
       AND v_payload->>'status' IS DISTINCT FROM v_prod.status THEN
      RAISE EXCEPTION 'assisted_edit_status_change_forbidden' USING ERRCODE = '42501';
    END IF;

    IF v_prod.status = 'active' AND v_cat_id IS DISTINCT FROM v_prod.category_id AND NOT v_cat.active THEN
      RAISE EXCEPTION 'inactive_category_for_active_product' USING ERRCODE = '22023';
    END IF;

    IF v_payload ? 'internal_code' THEN
      v_code := NULLIF(btrim(COALESCE(v_payload->>'internal_code', '')), '');
      IF v_code IS NOT NULL THEN
        IF EXISTS (
          SELECT 1 FROM public.catalog_products p
          WHERE p.tenant_id = v_sess.tenant_id
            AND pg_catalog.lower(btrim(p.internal_code)) = pg_catalog.lower(v_code)
            AND p.id <> p_target_id
        ) OR EXISTS (
          SELECT 1 FROM public.catalog_variants v
          WHERE v.tenant_id = v_sess.tenant_id
            AND pg_catalog.lower(btrim(v.sku)) = pg_catalog.lower(v_code)
            AND v.product_id <> p_target_id
        ) THEN
          RAISE EXCEPTION 'duplicate_catalog_code' USING ERRCODE = '23505';
        END IF;
      END IF;
    ELSE
      v_code := v_prod.internal_code;
    END IF;

    v_before := pg_catalog.to_jsonb(v_prod);
    UPDATE public.catalog_products p
    SET name = btrim(v_payload->>'name'),
        category_id = v_cat_id,
        description = CASE WHEN v_payload ? 'description' THEN v_payload->>'description' ELSE p.description END,
        internal_code = v_code,
        position = COALESCE((v_payload->>'position')::integer, p.position)
    WHERE p.tenant_id = v_sess.tenant_id AND p.id = p_target_id
    RETURNING * INTO v_prod_after;
    v_resource_id := v_prod_after.id::text;
    v_after := pg_catalog.to_jsonb(v_prod_after);
    v_resp := v_after;

  ELSIF p_action_code = 'catalog.variant.create' THEN
    IF p_target_id IS NULL THEN
      RAISE EXCEPTION 'invalid_target_id' USING ERRCODE = '22023';
    END IF;
    v_resource_type := 'catalog_variants';
    SELECT * INTO v_prod FROM public.catalog_products p
    WHERE p.tenant_id = v_sess.tenant_id AND p.id = p_target_id FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'catalog_product_not_found' USING ERRCODE = 'P0002';
    END IF;

    v_code := NULLIF(btrim(COALESCE(v_payload->>'sku', '')), '');
    IF v_code IS NOT NULL THEN
      IF EXISTS (
        SELECT 1 FROM public.catalog_variants v
        WHERE v.tenant_id = v_sess.tenant_id
          AND pg_catalog.lower(btrim(v.sku)) = pg_catalog.lower(v_code)
      ) OR EXISTS (
        SELECT 1 FROM public.catalog_products p
        WHERE p.tenant_id = v_sess.tenant_id
          AND pg_catalog.lower(btrim(p.internal_code)) = pg_catalog.lower(v_code)
          AND p.id <> p_target_id
      ) THEN
        RAISE EXCEPTION 'duplicate_catalog_code' USING ERRCODE = '23505';
      END IF;
    END IF;

    INSERT INTO public.catalog_variants(tenant_id, product_id, name, sku, price_cents, active, position)
    VALUES (
      v_sess.tenant_id,
      p_target_id,
      btrim(v_payload->>'name'),
      v_code,
      (v_payload->>'price_cents')::integer,
      COALESCE((v_payload->>'active')::boolean, true),
      COALESCE((v_payload->>'position')::integer, 0)
    )
    RETURNING * INTO v_var_after;
    v_resource_id := v_var_after.id::text;
    v_after := pg_catalog.to_jsonb(v_var_after);
    v_resp := v_after;

  ELSIF p_action_code = 'catalog.variant.update' THEN
    IF p_target_id IS NULL THEN
      RAISE EXCEPTION 'invalid_target_id' USING ERRCODE = '22023';
    END IF;
    v_resource_type := 'catalog_variants';
    SELECT * INTO v_var FROM public.catalog_variants v
    WHERE v.tenant_id = v_sess.tenant_id AND v.id = p_target_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'catalog_resource_not_found' USING ERRCODE = 'P0002';
    END IF;

    IF NULLIF(btrim(COALESCE(v_payload->>'expectedUpdatedAt', '')), '') IS NULL THEN
      RAISE EXCEPTION 'expected_updated_at_required' USING ERRCODE = '22023';
    END IF;
    BEGIN
      v_expected_ts := (v_payload->>'expectedUpdatedAt')::timestamptz;
    EXCEPTION WHEN invalid_text_representation OR datetime_field_overflow THEN
      RAISE EXCEPTION 'invalid_expected_updated_at' USING ERRCODE = '22023';
    END;
    IF v_var.updated_at IS DISTINCT FROM v_expected_ts THEN
      RAISE EXCEPTION 'optimistic_concurrency_conflict' USING ERRCODE = 'P0409';
    END IF;

    IF v_payload ? 'active' AND v_payload->'active' IS DISTINCT FROM 'null'::jsonb
       AND (v_payload->>'active')::boolean IS DISTINCT FROM v_var.active THEN
      RAISE EXCEPTION 'assisted_edit_protected_field_active' USING ERRCODE = '42501';
    END IF;

    IF v_payload ? 'sku' THEN
      v_code := NULLIF(btrim(COALESCE(v_payload->>'sku', '')), '');
      IF v_code IS NOT NULL THEN
        IF EXISTS (
          SELECT 1 FROM public.catalog_variants v
          WHERE v.tenant_id = v_sess.tenant_id
            AND pg_catalog.lower(btrim(v.sku)) = pg_catalog.lower(v_code)
            AND v.id <> p_target_id
        ) OR EXISTS (
          SELECT 1 FROM public.catalog_products p
          WHERE p.tenant_id = v_sess.tenant_id
            AND pg_catalog.lower(btrim(p.internal_code)) = pg_catalog.lower(v_code)
            AND p.id <> v_var.product_id
        ) THEN
          RAISE EXCEPTION 'duplicate_catalog_code' USING ERRCODE = '23505';
        END IF;
      END IF;
    ELSE
      v_code := v_var.sku;
    END IF;

    v_before := pg_catalog.to_jsonb(v_var);
    UPDATE public.catalog_variants v
    SET name = btrim(v_payload->>'name'),
        sku = v_code,
        price_cents = (v_payload->>'price_cents')::integer,
        position = COALESCE((v_payload->>'position')::integer, v.position)
    WHERE v.tenant_id = v_sess.tenant_id AND v.id = p_target_id
    RETURNING * INTO v_var_after;
    v_resource_id := v_var_after.id::text;
    v_after := pg_catalog.to_jsonb(v_var_after);
    v_resp := v_after;

  ELSIF p_action_code = 'catalog.modifier_group.create' THEN
    v_resource_type := 'catalog_modifier_groups';
    INSERT INTO public.catalog_modifier_groups(
      tenant_id, name, description, min_quantity, max_quantity, free_quantity, max_per_option, active, position
    ) VALUES (
      v_sess.tenant_id,
      btrim(v_payload->>'name'),
      CASE WHEN v_payload ? 'description' THEN v_payload->>'description' ELSE NULL END,
      (v_payload->>'min_quantity')::integer,
      (v_payload->>'max_quantity')::integer,
      (v_payload->>'free_quantity')::integer,
      (v_payload->>'max_per_option')::integer,
      COALESCE((v_payload->>'active')::boolean, true),
      COALESCE((v_payload->>'position')::integer, 0)
    )
    RETURNING * INTO v_grp_after;
    v_resource_id := v_grp_after.id::text;
    v_after := pg_catalog.to_jsonb(v_grp_after);
    v_resp := v_after;

  ELSIF p_action_code = 'catalog.modifier_group.update' THEN
    IF p_target_id IS NULL THEN
      RAISE EXCEPTION 'invalid_target_id' USING ERRCODE = '22023';
    END IF;
    v_resource_type := 'catalog_modifier_groups';
    SELECT * INTO v_grp FROM public.catalog_modifier_groups g
    WHERE g.tenant_id = v_sess.tenant_id AND g.id = p_target_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'catalog_resource_not_found' USING ERRCODE = 'P0002';
    END IF;

    IF NULLIF(btrim(COALESCE(v_payload->>'expectedUpdatedAt', '')), '') IS NULL THEN
      RAISE EXCEPTION 'expected_updated_at_required' USING ERRCODE = '22023';
    END IF;
    BEGIN
      v_expected_ts := (v_payload->>'expectedUpdatedAt')::timestamptz;
    EXCEPTION WHEN invalid_text_representation OR datetime_field_overflow THEN
      RAISE EXCEPTION 'invalid_expected_updated_at' USING ERRCODE = '22023';
    END;
    IF v_grp.updated_at IS DISTINCT FROM v_expected_ts THEN
      RAISE EXCEPTION 'optimistic_concurrency_conflict' USING ERRCODE = 'P0409';
    END IF;

    IF v_payload ? 'active' AND v_payload->'active' IS DISTINCT FROM 'null'::jsonb
       AND (v_payload->>'active')::boolean IS DISTINCT FROM v_grp.active THEN
      RAISE EXCEPTION 'assisted_edit_protected_field_active' USING ERRCODE = '42501';
    END IF;

    v_before := pg_catalog.to_jsonb(v_grp);
    UPDATE public.catalog_modifier_groups g
    SET name = btrim(v_payload->>'name'),
        description = CASE WHEN v_payload ? 'description' THEN v_payload->>'description' ELSE g.description END,
        min_quantity = (v_payload->>'min_quantity')::integer,
        max_quantity = (v_payload->>'max_quantity')::integer,
        free_quantity = (v_payload->>'free_quantity')::integer,
        max_per_option = (v_payload->>'max_per_option')::integer,
        position = COALESCE((v_payload->>'position')::integer, g.position)
    WHERE g.tenant_id = v_sess.tenant_id AND g.id = p_target_id
    RETURNING * INTO v_grp_after;
    v_resource_id := v_grp_after.id::text;
    v_after := pg_catalog.to_jsonb(v_grp_after);
    v_resp := v_after;

  ELSIF p_action_code = 'catalog.modifier_option.create' THEN
    IF p_target_id IS NULL THEN
      RAISE EXCEPTION 'invalid_target_id' USING ERRCODE = '22023';
    END IF;
    v_resource_type := 'catalog_modifier_options';
    SELECT * INTO v_grp FROM public.catalog_modifier_groups g
    WHERE g.tenant_id = v_sess.tenant_id AND g.id = p_target_id FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'catalog_modifier_group_not_found' USING ERRCODE = 'P0002';
    END IF;

    INSERT INTO public.catalog_modifier_options(
      tenant_id, group_id, name, description, price_cents, max_quantity, active, position
    ) VALUES (
      v_sess.tenant_id,
      p_target_id,
      btrim(v_payload->>'name'),
      CASE WHEN v_payload ? 'description' THEN v_payload->>'description' ELSE NULL END,
      (v_payload->>'price_cents')::integer,
      CASE WHEN v_payload ? 'max_quantity' AND v_payload->'max_quantity' IS DISTINCT FROM 'null'::jsonb
        THEN (v_payload->>'max_quantity')::integer ELSE NULL END,
      COALESCE((v_payload->>'active')::boolean, true),
      COALESCE((v_payload->>'position')::integer, 0)
    )
    RETURNING * INTO v_opt_after;
    v_resource_id := v_opt_after.id::text;
    v_after := pg_catalog.to_jsonb(v_opt_after);
    v_resp := v_after;

  ELSIF p_action_code = 'catalog.modifier_option.update' THEN
    IF p_target_id IS NULL THEN
      RAISE EXCEPTION 'invalid_target_id' USING ERRCODE = '22023';
    END IF;
    v_resource_type := 'catalog_modifier_options';
    SELECT * INTO v_opt FROM public.catalog_modifier_options o
    WHERE o.tenant_id = v_sess.tenant_id AND o.id = p_target_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'catalog_resource_not_found' USING ERRCODE = 'P0002';
    END IF;

    IF NULLIF(btrim(COALESCE(v_payload->>'expectedUpdatedAt', '')), '') IS NULL THEN
      RAISE EXCEPTION 'expected_updated_at_required' USING ERRCODE = '22023';
    END IF;
    BEGIN
      v_expected_ts := (v_payload->>'expectedUpdatedAt')::timestamptz;
    EXCEPTION WHEN invalid_text_representation OR datetime_field_overflow THEN
      RAISE EXCEPTION 'invalid_expected_updated_at' USING ERRCODE = '22023';
    END;
    IF v_opt.updated_at IS DISTINCT FROM v_expected_ts THEN
      RAISE EXCEPTION 'optimistic_concurrency_conflict' USING ERRCODE = 'P0409';
    END IF;

    IF v_payload ? 'active' AND v_payload->'active' IS DISTINCT FROM 'null'::jsonb
       AND (v_payload->>'active')::boolean IS DISTINCT FROM v_opt.active THEN
      RAISE EXCEPTION 'assisted_edit_protected_field_active' USING ERRCODE = '42501';
    END IF;

    v_before := pg_catalog.to_jsonb(v_opt);
    UPDATE public.catalog_modifier_options o
    SET name = btrim(v_payload->>'name'),
        description = CASE WHEN v_payload ? 'description' THEN v_payload->>'description' ELSE o.description END,
        price_cents = (v_payload->>'price_cents')::integer,
        max_quantity = CASE
          WHEN v_payload ? 'max_quantity' AND v_payload->'max_quantity' IS DISTINCT FROM 'null'::jsonb
            THEN (v_payload->>'max_quantity')::integer
          WHEN v_payload ? 'max_quantity' THEN NULL
          ELSE o.max_quantity
        END,
        position = COALESCE((v_payload->>'position')::integer, o.position)
    WHERE o.tenant_id = v_sess.tenant_id AND o.id = p_target_id
    RETURNING * INTO v_opt_after;
    v_resource_id := v_opt_after.id::text;
    v_after := pg_catalog.to_jsonb(v_opt_after);
    v_resp := v_after;

  ELSIF p_action_code = 'catalog.image.upload' THEN
    IF p_target_id IS NULL THEN
      RAISE EXCEPTION 'invalid_target_id' USING ERRCODE = '22023';
    END IF;
    v_resource_type := 'catalog_products';
    v_staged_path := NULLIF(btrim(COALESCE(v_payload->>'stagedPath', '')), '');
    IF v_staged_path IS NULL
       OR v_staged_path !~ ('^' || v_sess.tenant_id::text || '/' || p_target_id::text || '/[0-9a-f-]{36}\.(png|jpg|webp)$')
    THEN
      RAISE EXCEPTION 'invalid_staged_image_path' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_prod FROM public.catalog_products p
    WHERE p.tenant_id = v_sess.tenant_id AND p.id = p_target_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'catalog_resource_not_found' USING ERRCODE = 'P0002';
    END IF;
    IF v_prod.status = 'archived' THEN
      RAISE EXCEPTION 'archived_product_immutable' USING ERRCODE = '22023';
    END IF;

    IF NULLIF(btrim(COALESCE(v_payload->>'expectedUpdatedAt', '')), '') IS NULL THEN
      RAISE EXCEPTION 'expected_updated_at_required' USING ERRCODE = '22023';
    END IF;
    BEGIN
      v_expected_ts := (v_payload->>'expectedUpdatedAt')::timestamptz;
    EXCEPTION WHEN invalid_text_representation OR datetime_field_overflow THEN
      RAISE EXCEPTION 'invalid_expected_updated_at' USING ERRCODE = '22023';
    END;
    IF v_prod.updated_at IS DISTINCT FROM v_expected_ts THEN
      RAISE EXCEPTION 'optimistic_concurrency_conflict' USING ERRCODE = 'P0409';
    END IF;

    -- Lock staged cleanup entry FOR UPDATE so concurrent cleanup worker cannot delete
    -- an image that is being bound, and permanently reject any object whose deletion was
    -- ever initiated (even if an earlier cleanup lease expired or failed and retried).
    SELECT * INTO v_cleanup
    FROM public.catalog_image_cleanup ic
    WHERE ic.tenant_id = v_sess.tenant_id AND ic.object_path = v_staged_path
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'staged_image_not_registered' USING ERRCODE = '22023';
    END IF;
    IF v_cleanup.state <> 'pending'
       OR v_cleanup.claim_token IS NOT NULL
       OR v_cleanup.claimed_at IS NOT NULL
       OR v_cleanup.attempts > 0
    THEN
      RAISE EXCEPTION 'staged_image_claimed_or_unavailable' USING ERRCODE = 'P0409';
    END IF;

    v_before := pg_catalog.jsonb_build_object('image_path', v_prod.image_path);
    -- Note: AFTER UPDATE trigger catalog_image_cleanup_enqueue atomically queues v_prod.image_path.
    UPDATE public.catalog_products p
    SET image_path = v_staged_path
    WHERE p.tenant_id = v_sess.tenant_id AND p.id = p_target_id
    RETURNING * INTO v_prod_after;

    UPDATE public.catalog_image_cleanup ic
    SET state = 'completed',
        claim_token = NULL,
        claim_expires_at = NULL,
        updated_at = clock_timestamp()
    WHERE ic.id = v_cleanup.id;

    v_resource_id := v_prod_after.id::text;
    v_after := pg_catalog.jsonb_build_object('image_path', v_staged_path);
    v_resp := pg_catalog.jsonb_build_object(
      'uploaded', true,
      'imagePath', v_staged_path,
      'previousImagePath', v_prod.image_path,
      'updated_at', v_prod_after.updated_at
    );

  ELSIF p_action_code = 'catalog.image.remove' THEN
    IF p_target_id IS NULL THEN
      RAISE EXCEPTION 'invalid_target_id' USING ERRCODE = '22023';
    END IF;
    v_resource_type := 'catalog_products';
    SELECT * INTO v_prod FROM public.catalog_products p
    WHERE p.tenant_id = v_sess.tenant_id AND p.id = p_target_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'catalog_resource_not_found' USING ERRCODE = 'P0002';
    END IF;
    IF v_prod.status = 'archived' THEN
      RAISE EXCEPTION 'archived_product_immutable' USING ERRCODE = '22023';
    END IF;

    IF NULLIF(btrim(COALESCE(v_payload->>'expectedUpdatedAt', '')), '') IS NULL THEN
      RAISE EXCEPTION 'expected_updated_at_required' USING ERRCODE = '22023';
    END IF;
    BEGIN
      v_expected_ts := (v_payload->>'expectedUpdatedAt')::timestamptz;
    EXCEPTION WHEN invalid_text_representation OR datetime_field_overflow THEN
      RAISE EXCEPTION 'invalid_expected_updated_at' USING ERRCODE = '22023';
    END;
    IF v_prod.updated_at IS DISTINCT FROM v_expected_ts THEN
      RAISE EXCEPTION 'optimistic_concurrency_conflict' USING ERRCODE = 'P0409';
    END IF;

    v_before := pg_catalog.jsonb_build_object('image_path', v_prod.image_path);
    IF v_prod.image_path IS NOT NULL THEN
      UPDATE public.catalog_products p
      SET image_path = NULL
      WHERE p.tenant_id = v_sess.tenant_id AND p.id = p_target_id
      RETURNING * INTO v_prod_after;
    ELSE
      v_prod_after := v_prod;
    END IF;

    v_resource_id := v_prod_after.id::text;
    v_after := pg_catalog.jsonb_build_object('image_path', NULL);
    v_resp := pg_catalog.jsonb_build_object(
      'removed', true,
      'previousImagePath', v_prod.image_path,
      'updated_at', v_prod_after.updated_at
    );
  END IF;

  -- Final wall-clock revalidation AFTER all catalog lock waits and right before audit/commit.
  -- Because requests, sessions, and subscriptions are held FOR SHARE, expired operations
  -- fail closed here and roll back every catalog change in this transaction.
  v_now := clock_timestamp();
  IF v_sess.session_expires_at <= v_now THEN
    RAISE EXCEPTION 'assisted_edit_session_invalid_or_expired' USING ERRCODE = '42501';
  END IF;
  IF v_req.expires_at <= v_now THEN
    RAISE EXCEPTION 'assisted_edit_session_not_authorized' USING ERRCODE = '42501';
  END IF;
  IF v_entitlement_deadline IS NOT NULL AND v_now > v_entitlement_deadline THEN
    RAISE EXCEPTION 'assisted_edit_entitlement_denied' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.support_assistance_edit_audit(
    session_id, request_id, tenant_id, store_id, actor_platform_user_id,
    approved_by_tenant_user_id, action_code, resource_type, resource_id,
    before_state, after_state, correlation_id, idempotency_key
  ) VALUES (
    v_sess.id, v_sess.request_id, v_sess.tenant_id, v_sess.store_id, v_sess.actor_platform_user_id,
    v_sess.approved_by_tenant_user_id, p_action_code, v_resource_type, v_resource_id,
    v_before, v_after, p_correlation_id, btrim(p_idempotency_key)
  )
  RETURNING id INTO v_audit_id;

  INSERT INTO public.platform_audit_logs(
    actor_platform_user_id, actor_user_id, actor_role, action, entity_type,
    entity_id, tenant_id, store_id, correlation_id, reason, before_state, after_state
  ) VALUES (
    v_actor.id, v_actor.user_id, v_actor.role, 'ASSISTED_CATALOG_EDIT_MUTATION',
    v_resource_type, v_resource_id, v_sess.tenant_id, v_sess.store_id, p_correlation_id,
    p_action_code, v_before,
    pg_catalog.jsonb_build_object(
      'auditId', v_audit_id, 'sessionId', v_sess.id, 'requestId', v_sess.request_id,
      'approvedByTenantUserId', v_sess.approved_by_tenant_user_id,
      'idempotencyKey', btrim(p_idempotency_key), 'state', v_after
    )
  );

  INSERT INTO public.support_assistance_edit_idempotency(
    request_id, session_id, idempotency_key, action_code, request_hash,
    resource_id, response_status, response_body, audit_id
  ) VALUES (
    v_req.id, v_sess.id, btrim(p_idempotency_key), p_action_code, p_request_hash,
    v_resource_id, 200, v_resp, v_audit_id
  );

  RETURN QUERY SELECT v_audit_id, v_resource_id, v_resp, false;
END;
$$;

-- 5. Immediate revocation by session token (merchant-web exit) or by platform owner.
CREATE FUNCTION public.revoke_assisted_catalog_edit_session_atomic(
  p_session_id uuid,
  p_session_token_hash text,
  p_actor_platform_user_id uuid,
  p_reason text,
  p_correlation_id text
)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_sess_id uuid;
  v_req_id uuid;
  v_sess public.support_assistance_edit_sessions%ROWTYPE;
  v_req public.support_assistance_edit_requests%ROWTYPE;
  v_actor public.platform_users%ROWTYPE;
  v_now timestamptz;
BEGIN
  IF p_correlation_id IS NULL OR char_length(btrim(p_correlation_id)) NOT BETWEEN 1 AND 120
     OR (p_session_token_hash IS NULL AND (p_session_id IS NULL OR p_actor_platform_user_id IS NULL))
     OR (p_session_token_hash IS NOT NULL AND p_session_token_hash !~ '^[0-9a-f]{64}$')
  THEN
    RAISE EXCEPTION 'invalid_edit_session_revoke_input' USING ERRCODE = '22023';
  END IF;

  IF p_session_token_hash IS NOT NULL THEN
    SELECT s.id, s.request_id INTO v_sess_id, v_req_id
    FROM public.support_assistance_edit_sessions s
    WHERE s.session_token_hash = p_session_token_hash;
  ELSE
    SELECT s.id, s.request_id INTO v_sess_id, v_req_id
    FROM public.support_assistance_edit_sessions s
    WHERE s.id = p_session_id AND s.actor_platform_user_id = p_actor_platform_user_id;
  END IF;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'assisted_edit_session_not_found' USING ERRCODE = '42501';
  END IF;

  -- Consistent lock order: requests -> sessions
  SELECT * INTO v_req FROM public.support_assistance_edit_requests r WHERE r.id = v_req_id FOR SHARE;
  SELECT * INTO v_sess FROM public.support_assistance_edit_sessions s WHERE s.id = v_sess_id FOR UPDATE;
  v_now := clock_timestamp();
  IF v_sess.status = 'revoked' THEN
    RETURN true;
  END IF;

  SELECT * INTO v_actor FROM public.platform_users pu WHERE pu.id = v_sess.actor_platform_user_id;

  UPDATE public.support_assistance_edit_sessions s
  SET status = 'revoked', revoked_at = v_now
  WHERE s.id = v_sess.id;

  INSERT INTO public.platform_audit_logs(
    actor_platform_user_id, actor_user_id, actor_role, action, entity_type,
    entity_id, tenant_id, store_id, correlation_id, reason
  ) VALUES (
    v_actor.id, v_actor.user_id, v_actor.role,
    'ASSISTED_CATALOG_EDIT_SESSION_REVOKED', 'support_assistance_edit_sessions',
    v_sess.id::text, v_sess.tenant_id, v_sess.store_id, p_correlation_id,
    COALESCE(NULLIF(btrim(p_reason), ''), 'Sessão de edição assistida encerrada')
  );

  RETURN true;
END;
$$;

-- 6. Atomic claim & fencing lease for catalog image storage cleanup workers.
CREATE FUNCTION public.claim_catalog_image_cleanup_atomic(
  p_tenant_id uuid,
  p_id uuid,
  p_claim_token uuid,
  p_ignore_schedule boolean DEFAULT false
)
RETURNS TABLE(
  result_state text,
  object_path text,
  attempts integer
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_row public.catalog_image_cleanup%ROWTYPE;
  v_now timestamptz;
BEGIN
  IF p_tenant_id IS NULL OR p_id IS NULL OR p_claim_token IS NULL THEN
    RAISE EXCEPTION 'invalid_cleanup_claim_input' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_row
  FROM public.catalog_image_cleanup ic
  WHERE ic.tenant_id = p_tenant_id AND ic.id = p_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'cleanup_not_found' USING ERRCODE = 'P0002';
  END IF;

  v_now := clock_timestamp();
  IF v_row.state <> 'pending' OR v_row.attempts >= 5 THEN
    RETURN QUERY SELECT v_row.state, v_row.object_path, v_row.attempts;
    RETURN;
  END IF;

  IF NOT COALESCE(p_ignore_schedule, false) AND v_row.next_attempt_at > v_now THEN
    RAISE EXCEPTION 'cleanup_not_due_yet' USING ERRCODE = 'P0409';
  END IF;

  IF v_row.claim_token IS NOT NULL AND v_row.claim_expires_at > v_now THEN
    RAISE EXCEPTION 'cleanup_already_claimed' USING ERRCODE = 'P0409';
  END IF;

  IF NOT pg_catalog.starts_with(v_row.object_path, p_tenant_id::text || '/')
     OR v_row.object_path !~* '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}\.(png|jpg|webp)$'
  THEN
    RAISE EXCEPTION 'cleanup_invalid_object_path' USING ERRCODE = '22023';
  END IF;

  -- Because assisted upload locks catalog_image_cleanup FOR UPDATE when binding,
  -- if an upload committed before we obtained this lock, we immediately observe it here.
  PERFORM 1 FROM public.catalog_products p
  WHERE p.image_path = v_row.object_path
  LIMIT 1;
  IF FOUND THEN
    UPDATE public.catalog_image_cleanup ic
    SET state = 'completed',
        claim_token = NULL,
        claimed_at = NULL,
        claim_expires_at = NULL,
        updated_at = v_now
    WHERE ic.id = v_row.id;
    RETURN QUERY SELECT 'referenced'::text, v_row.object_path, v_row.attempts;
    RETURN;
  END IF;

  UPDATE public.catalog_image_cleanup ic
  SET claim_token = p_claim_token,
      claimed_at = v_now,
      claim_expires_at = v_now + interval '2 minutes',
      updated_at = v_now
  WHERE ic.id = v_row.id;

  RETURN QUERY SELECT 'claimed'::text, v_row.object_path, v_row.attempts;
END;
$$;

CREATE FUNCTION public.complete_catalog_image_cleanup_atomic(
  p_tenant_id uuid,
  p_id uuid,
  p_claim_token uuid,
  p_delete_failed boolean
)
RETURNS TABLE(result_state text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_row public.catalog_image_cleanup%ROWTYPE;
  v_now timestamptz;
  v_attempts integer;
  v_state text;
  v_err text;
  v_backoff_minutes integer;
BEGIN
  IF p_tenant_id IS NULL OR p_id IS NULL OR p_claim_token IS NULL THEN
    RAISE EXCEPTION 'invalid_cleanup_complete_input' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_row
  FROM public.catalog_image_cleanup ic
  WHERE ic.tenant_id = p_tenant_id AND ic.id = p_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'cleanup_not_found' USING ERRCODE = 'P0002';
  END IF;

  v_now := clock_timestamp();
  -- Fencing check: reject stale worker completion if row was completed or re-claimed.
  IF v_row.state <> 'pending' OR v_row.claim_token IS DISTINCT FROM p_claim_token THEN
    RETURN QUERY SELECT v_row.state;
    RETURN;
  END IF;

  v_attempts := v_row.attempts + 1;
  IF COALESCE(p_delete_failed, false) THEN
    v_state := CASE WHEN v_attempts >= 5 THEN 'failed' ELSE 'pending' END;
    v_err := 'Falha ao excluir objeto no Storage';
  ELSE
    v_state := 'completed';
    v_err := NULL;
  END IF;
  v_backoff_minutes := LEAST(60, pg_catalog.power(2, v_attempts)::integer);

  UPDATE public.catalog_image_cleanup ic
  SET state = v_state,
      attempts = v_attempts,
      last_error = v_err,
      next_attempt_at = v_now + pg_catalog.make_interval(mins => v_backoff_minutes),
      claim_token = NULL,
      claimed_at = COALESCE(v_row.claimed_at, v_now),
      claim_expires_at = NULL,
      updated_at = v_now
  WHERE ic.id = v_row.id;

  RETURN QUERY SELECT v_state;
END;
$$;

-- 7. Database guard blocking reuse/binding of any image path whose deletion was initiated
--    (including expired cleanup leases or retried cleanup rows), across all update paths.
CREATE FUNCTION public.guard_catalog_image_path_not_claimed()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ic public.catalog_image_cleanup%ROWTYPE;
BEGIN
  IF NEW.image_path IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.image_path IS DISTINCT FROM OLD.image_path)
  THEN
    SELECT * INTO v_ic
    FROM public.catalog_image_cleanup ic
    WHERE ic.object_path = NEW.image_path
    FOR UPDATE;
    IF FOUND AND (
      v_ic.claim_token IS NOT NULL
      OR v_ic.claimed_at IS NOT NULL
      OR v_ic.attempts > 0
      OR v_ic.state <> 'pending'
    ) THEN
      RAISE EXCEPTION 'staged_image_claimed_or_unavailable' USING ERRCODE = 'P0409';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS catalog_image_path_claim_guard ON public.catalog_products;
CREATE TRIGGER catalog_image_path_claim_guard
  BEFORE INSERT OR UPDATE OF image_path ON public.catalog_products
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_catalog_image_path_not_claimed();

REVOKE ALL ON FUNCTION public._assert_assisted_catalog_entitlement_locked(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.guard_catalog_image_path_not_claimed()
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.open_assisted_catalog_edit_session_atomic(uuid,uuid,text,text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.exchange_assisted_catalog_edit_handoff_atomic(text,text,text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.authorize_assisted_catalog_edit_atomic(text,text,text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.execute_assisted_catalog_edit_atomic(text,text,text,text,uuid,jsonb,text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.revoke_assisted_catalog_edit_session_atomic(uuid,text,uuid,text,text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_catalog_image_cleanup_atomic(uuid,uuid,uuid,boolean)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_catalog_image_cleanup_atomic(uuid,uuid,uuid,boolean)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.open_assisted_catalog_edit_session_atomic(uuid,uuid,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.exchange_assisted_catalog_edit_handoff_atomic(text,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.authorize_assisted_catalog_edit_atomic(text,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.execute_assisted_catalog_edit_atomic(text,text,text,text,uuid,jsonb,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.revoke_assisted_catalog_edit_session_atomic(uuid,text,uuid,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_catalog_image_cleanup_atomic(uuid,uuid,uuid,boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_catalog_image_cleanup_atomic(uuid,uuid,uuid,boolean) TO service_role;

COMMIT;
