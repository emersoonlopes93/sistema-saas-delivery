-- ============================================================================
-- MVP-15B.3-C: consented catalog edit sessions and durable before/after audit.
-- Strictly separate from MVP-15B.2 read-only sessions and tokens.
-- No tenant Auth impersonation, no tenant_memberships for platform users.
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
  v_now timestamptz := clock_timestamp();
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
  WHERE pu.id = p_actor_platform_user_id AND pu.status = 'active' AND pu.role = 'platform_owner';
  IF NOT FOUND OR v_actor.user_id = v_req.approved_by_tenant_user_id THEN
    RAISE EXCEPTION 'assisted_edit_actor_denied' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.tenants t WHERE t.id = v_req.tenant_id AND t.status = 'active')
     OR NOT EXISTS (
       SELECT 1 FROM public.stores st
       WHERE st.tenant_id = v_req.tenant_id AND st.id = v_req.store_id AND st.status = 'active'
     )
     OR NOT EXISTS (
       SELECT 1 FROM public.tenant_memberships tm
       JOIN public.roles rl ON rl.id = tm.role_id
       WHERE tm.tenant_id = v_req.tenant_id AND tm.user_id = v_req.approved_by_tenant_user_id
         AND tm.status = 'active' AND rl.code IN ('owner', 'admin')
     )
  THEN
    RAISE EXCEPTION 'assisted_edit_target_or_approver_invalid' USING ERRCODE = '42501';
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
  v_sess public.support_assistance_edit_sessions%ROWTYPE;
  v_req public.support_assistance_edit_requests%ROWTYPE;
  v_actor public.platform_users%ROWTYPE;
  v_now timestamptz := clock_timestamp();
BEGIN
  IF p_handoff_hash IS NULL OR p_handoff_hash !~ '^[0-9a-f]{64}$'
     OR p_session_token_hash IS NULL OR p_session_token_hash !~ '^[0-9a-f]{64}$'
     OR p_correlation_id IS NULL OR char_length(btrim(p_correlation_id)) NOT BETWEEN 1 AND 120
  THEN
    RAISE EXCEPTION 'invalid_edit_handoff_exchange_input' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_sess
  FROM public.support_assistance_edit_sessions s
  WHERE s.handoff_hash = p_handoff_hash
  FOR UPDATE;
  IF NOT FOUND OR v_sess.status <> 'pending' OR v_sess.handoff_consumed_at IS NOT NULL
     OR v_sess.handoff_expires_at <= v_now OR v_sess.session_expires_at <= v_now
  THEN
    RAISE EXCEPTION 'assisted_edit_handoff_invalid_or_consumed' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_req FROM public.support_assistance_edit_requests r WHERE r.id = v_sess.request_id FOR SHARE;
  SELECT * INTO v_actor FROM public.platform_users pu
  WHERE pu.id = v_sess.actor_platform_user_id AND pu.status = 'active' AND pu.role = 'platform_owner'
    AND (pu.session_revoked_after IS NULL OR pu.session_revoked_after <= v_sess.created_at);

  IF v_req.id IS NULL OR v_req.status <> 'approved' OR v_req.expires_at IS NULL
     OR v_req.expires_at <= v_now OR v_req.revoked_at IS NOT NULL
     OR v_actor.id IS NULL OR v_actor.user_id = v_sess.approved_by_tenant_user_id
     OR NOT EXISTS (SELECT 1 FROM public.tenants t WHERE t.id = v_sess.tenant_id AND t.status = 'active')
     OR NOT EXISTS (
       SELECT 1 FROM public.stores st
       WHERE st.tenant_id = v_sess.tenant_id AND st.id = v_sess.store_id AND st.status = 'active'
     )
     OR NOT EXISTS (
       SELECT 1 FROM public.tenant_memberships tm
       JOIN public.roles rl ON rl.id = tm.role_id
       WHERE tm.tenant_id = v_sess.tenant_id AND tm.user_id = v_sess.approved_by_tenant_user_id
         AND tm.status = 'active' AND rl.code IN ('owner', 'admin')
     )
  THEN
    RAISE EXCEPTION 'assisted_edit_session_not_authorized' USING ERRCODE = '42501';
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

-- 3. Authorize active catalog_edit session (context read when p_required_action IS NULL,
--    or specific action check before every catalog mutation).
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
  v_sess public.support_assistance_edit_sessions%ROWTYPE;
  v_req public.support_assistance_edit_requests%ROWTYPE;
  v_actor public.platform_users%ROWTYPE;
  v_tenant public.tenants%ROWTYPE;
  v_now timestamptz := clock_timestamp();
BEGIN
  IF p_session_token_hash IS NULL OR p_session_token_hash !~ '^[0-9a-f]{64}$'
     OR p_correlation_id IS NULL OR char_length(btrim(p_correlation_id)) NOT BETWEEN 1 AND 120
  THEN
    RAISE EXCEPTION 'invalid_edit_authorize_input' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_sess
  FROM public.support_assistance_edit_sessions s
  WHERE s.session_token_hash = p_session_token_hash
  FOR SHARE;
  IF NOT FOUND OR v_sess.status <> 'active' OR v_sess.revoked_at IS NOT NULL
     OR v_sess.session_expires_at <= v_now
  THEN
    RAISE EXCEPTION 'assisted_edit_session_invalid_or_expired' USING ERRCODE = '42501';
  END IF;

  IF p_required_action IS NOT NULL AND NOT (p_required_action = ANY(v_sess.granted_actions)) THEN
    RAISE EXCEPTION 'assisted_edit_action_not_consented' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_req FROM public.support_assistance_edit_requests r WHERE r.id = v_sess.request_id FOR SHARE;
  SELECT * INTO v_actor FROM public.platform_users pu
  WHERE pu.id = v_sess.actor_platform_user_id AND pu.status = 'active' AND pu.role = 'platform_owner'
    AND (pu.session_revoked_after IS NULL OR pu.session_revoked_after <= v_sess.created_at);
  SELECT * INTO v_tenant FROM public.tenants t WHERE t.id = v_sess.tenant_id AND t.status = 'active';

  IF v_req.id IS NULL OR v_req.status <> 'approved' OR v_req.expires_at IS NULL
     OR v_req.expires_at <= v_now OR v_req.revoked_at IS NOT NULL
     OR v_actor.id IS NULL OR v_actor.user_id = v_sess.approved_by_tenant_user_id
     OR v_tenant.id IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM public.stores st
       WHERE st.tenant_id = v_sess.tenant_id AND st.id = v_sess.store_id AND st.status = 'active'
     )
     OR NOT EXISTS (
       SELECT 1 FROM public.tenant_memberships tm
       JOIN public.roles rl ON rl.id = tm.role_id
       WHERE tm.tenant_id = v_sess.tenant_id AND tm.user_id = v_sess.approved_by_tenant_user_id
         AND tm.status = 'active' AND rl.code IN ('owner', 'admin')
     )
  THEN
    RAISE EXCEPTION 'assisted_edit_session_not_authorized' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY SELECT v_sess.id, v_sess.request_id, v_sess.tenant_id, v_tenant.name, v_tenant.slug,
                      v_sess.store_id, v_sess.actor_platform_user_id, v_sess.approved_by_tenant_user_id,
                      v_sess.granted_actions, v_sess.session_expires_at;
END;
$$;

-- 4. Durable before/after audit record in both edit audit and platform_audit_logs.
CREATE FUNCTION public.record_assisted_catalog_edit_audit_atomic(
  p_session_id uuid,
  p_action_code text,
  p_resource_type text,
  p_resource_id text,
  p_before_state jsonb,
  p_after_state jsonb,
  p_correlation_id text
)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_sess public.support_assistance_edit_sessions%ROWTYPE;
  v_actor public.platform_users%ROWTYPE;
  v_audit_id uuid;
BEGIN
  IF p_session_id IS NULL OR p_action_code IS NULL OR p_resource_type IS NULL
     OR p_resource_id IS NULL OR p_correlation_id IS NULL
     OR char_length(btrim(p_correlation_id)) NOT BETWEEN 1 AND 120
  THEN
    RAISE EXCEPTION 'invalid_edit_audit_input' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_sess FROM public.support_assistance_edit_sessions s WHERE s.id = p_session_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'assisted_edit_session_not_found' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_actor FROM public.platform_users pu WHERE pu.id = v_sess.actor_platform_user_id;

  INSERT INTO public.support_assistance_edit_audit(
    session_id, request_id, tenant_id, store_id, actor_platform_user_id,
    approved_by_tenant_user_id, action_code, resource_type, resource_id,
    before_state, after_state, correlation_id
  ) VALUES (
    v_sess.id, v_sess.request_id, v_sess.tenant_id, v_sess.store_id, v_sess.actor_platform_user_id,
    v_sess.approved_by_tenant_user_id, p_action_code, p_resource_type, p_resource_id,
    p_before_state, p_after_state, p_correlation_id
  )
  RETURNING id INTO v_audit_id;

  INSERT INTO public.platform_audit_logs(
    actor_platform_user_id, actor_user_id, actor_role, action, entity_type,
    entity_id, tenant_id, store_id, correlation_id, reason, before_state, after_state
  ) VALUES (
    v_actor.id, v_actor.user_id, v_actor.role, 'ASSISTED_CATALOG_EDIT_MUTATION',
    p_resource_type, p_resource_id, v_sess.tenant_id, v_sess.store_id, p_correlation_id,
    p_action_code, p_before_state,
    pg_catalog.jsonb_build_object(
      'auditId', v_audit_id, 'sessionId', v_sess.id, 'requestId', v_sess.request_id,
      'approvedByTenantUserId', v_sess.approved_by_tenant_user_id, 'state', p_after_state
    )
  );

  RETURN v_audit_id;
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
  v_sess public.support_assistance_edit_sessions%ROWTYPE;
  v_actor public.platform_users%ROWTYPE;
  v_now timestamptz := clock_timestamp();
BEGIN
  IF p_correlation_id IS NULL OR char_length(btrim(p_correlation_id)) NOT BETWEEN 1 AND 120
     OR (p_session_token_hash IS NULL AND (p_session_id IS NULL OR p_actor_platform_user_id IS NULL))
     OR (p_session_token_hash IS NOT NULL AND p_session_token_hash !~ '^[0-9a-f]{64}$')
  THEN
    RAISE EXCEPTION 'invalid_edit_session_revoke_input' USING ERRCODE = '22023';
  END IF;

  IF p_session_token_hash IS NOT NULL THEN
    SELECT * INTO v_sess FROM public.support_assistance_edit_sessions s
    WHERE s.session_token_hash = p_session_token_hash FOR UPDATE;
  ELSE
    SELECT * INTO v_sess FROM public.support_assistance_edit_sessions s
    WHERE s.id = p_session_id AND s.actor_platform_user_id = p_actor_platform_user_id FOR UPDATE;
  END IF;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'assisted_edit_session_not_found' USING ERRCODE = '42501';
  END IF;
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

REVOKE ALL ON FUNCTION public.open_assisted_catalog_edit_session_atomic(uuid,uuid,text,text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.exchange_assisted_catalog_edit_handoff_atomic(text,text,text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.authorize_assisted_catalog_edit_atomic(text,text,text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_assisted_catalog_edit_audit_atomic(uuid,text,text,text,jsonb,jsonb,text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.revoke_assisted_catalog_edit_session_atomic(uuid,text,uuid,text,text)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.open_assisted_catalog_edit_session_atomic(uuid,uuid,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.exchange_assisted_catalog_edit_handoff_atomic(text,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.authorize_assisted_catalog_edit_atomic(text,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.record_assisted_catalog_edit_audit_atomic(uuid,text,text,text,jsonb,jsonb,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.revoke_assisted_catalog_edit_session_atomic(uuid,text,uuid,text,text) TO service_role;

COMMIT;
