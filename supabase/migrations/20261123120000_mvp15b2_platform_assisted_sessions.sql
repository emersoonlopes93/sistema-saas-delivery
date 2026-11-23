-- ============================================================================
-- MVP-15B.2 (foundation only): operator-identified, read-only assisted sessions.
-- NO tenant Auth impersonation, no tenant membership and NO tenant-data writes.
-- All exchange, validation and revocation are single DB transactions with audit.
-- ============================================================================
BEGIN;

CREATE TABLE public.platform_assisted_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  store_id uuid NULL,
  actor_platform_user_id uuid NOT NULL REFERENCES public.platform_users(id) ON DELETE RESTRICT,
  scope text NOT NULL DEFAULT 'read_only' CHECK (scope = 'read_only'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'revoked')),
  reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 10 AND 500),
  handoff_hash text NOT NULL UNIQUE CHECK (char_length(handoff_hash) = 64),
  session_token_hash text UNIQUE CHECK (session_token_hash IS NULL OR char_length(session_token_hash) = 64),
  handoff_expires_at timestamptz NOT NULL,
  handoff_consumed_at timestamptz NULL,
  session_expires_at timestamptz NOT NULL,
  activated_at timestamptz NULL,
  revoked_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (session_expires_at > created_at),
  CHECK (handoff_expires_at > created_at),
  CHECK (handoff_expires_at <= created_at + interval '60 seconds'),
  CHECK (session_expires_at <= created_at + interval '15 minutes'),
  CHECK (status <> 'active' OR (session_token_hash IS NOT NULL AND activated_at IS NOT NULL)),
  CHECK (status <> 'revoked' OR revoked_at IS NOT NULL),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_platform_assisted_sessions_actor
  ON public.platform_assisted_sessions (actor_platform_user_id, status, session_expires_at DESC);

CREATE INDEX idx_platform_assisted_sessions_tenant
  ON public.platform_assisted_sessions (tenant_id, created_at DESC);

ALTER TABLE public.platform_assisted_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.platform_assisted_sessions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.platform_assisted_sessions TO service_role;

-- Creation is atomic with the durable audit record. The caller must ALSO enforce
-- the verified Supabase platform JWT, platform_owner permission and MFA AAL2.
CREATE FUNCTION public.start_platform_assisted_session_atomic(
  p_actor_platform_user_id uuid,
  p_tenant_id uuid,
  p_store_id uuid,
  p_reason text,
  p_handoff_hash text,
  p_correlation_id text
)
RETURNS TABLE(session_id uuid, handoff_expires_at timestamptz, session_expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor public.platform_users%ROWTYPE;
  v_session public.platform_assisted_sessions%ROWTYPE;
BEGIN
  IF p_reason IS NULL OR char_length(btrim(p_reason)) NOT BETWEEN 10 AND 500
     OR p_handoff_hash IS NULL OR p_handoff_hash !~ '^[0-9a-f]{64}$'
     OR p_correlation_id IS NULL OR char_length(btrim(p_correlation_id)) NOT BETWEEN 1 AND 120
  THEN
    RAISE EXCEPTION 'invalid_assistance_input' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_actor FROM public.platform_users
  WHERE id = p_actor_platform_user_id AND status = 'active' AND role = 'platform_owner';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'platform_owner_inactive' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.tenants WHERE id = p_tenant_id AND status = 'active') THEN
    RAISE EXCEPTION 'target_tenant_not_active' USING ERRCODE = '42501';
  END IF;
  IF p_store_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.stores
    WHERE tenant_id = p_tenant_id AND id = p_store_id AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'target_store_not_active_or_foreign' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.platform_assisted_sessions(
    tenant_id, store_id, actor_platform_user_id, reason, handoff_hash,
    handoff_expires_at, session_expires_at
  )
  VALUES(
    p_tenant_id, p_store_id, p_actor_platform_user_id, btrim(p_reason), p_handoff_hash,
    now() + interval '60 seconds', now() + interval '15 minutes'
  )
  RETURNING * INTO v_session;

  INSERT INTO public.platform_audit_logs(
    actor_platform_user_id, actor_user_id, actor_role, action, entity_type,
    entity_id, tenant_id, store_id, correlation_id, reason, after_state
  ) VALUES (
    v_actor.id, v_actor.user_id, v_actor.role,
    'PLATFORM_ASSISTANCE_SESSION_STARTED', 'platform_assisted_sessions',
    v_session.id::text, p_tenant_id, p_store_id, p_correlation_id, btrim(p_reason),
    pg_catalog.jsonb_build_object(
      'scope', 'read_only', 'handoffExpiresAt', v_session.handoff_expires_at,
      'sessionExpiresAt', v_session.session_expires_at
    )
  );

  RETURN QUERY SELECT v_session.id, v_session.handoff_expires_at, v_session.session_expires_at;
END;
$$;

-- Atomic single-use exchange of a 256-bit handoff secret into an independent,
-- short-lived session secret. Secrets are never stored as plaintext.
CREATE FUNCTION public.exchange_platform_assisted_handoff_atomic(
  p_handoff_hash text,
  p_session_token_hash text,
  p_correlation_id text
)
RETURNS TABLE(session_id uuid, tenant_id uuid, store_id uuid, expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_session public.platform_assisted_sessions%ROWTYPE;
  v_actor public.platform_users%ROWTYPE;
BEGIN
  IF p_handoff_hash IS NULL OR p_handoff_hash !~ '^[0-9a-f]{64}$'
     OR p_session_token_hash IS NULL OR p_session_token_hash !~ '^[0-9a-f]{64}$'
     OR p_correlation_id IS NULL OR char_length(btrim(p_correlation_id)) NOT BETWEEN 1 AND 120
  THEN
    RAISE EXCEPTION 'invalid_assistance_exchange_input' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_session
  FROM public.platform_assisted_sessions s
  WHERE s.handoff_hash = p_handoff_hash
  FOR UPDATE;
  IF NOT FOUND OR v_session.status <> 'pending'
     OR v_session.handoff_consumed_at IS NOT NULL
     OR v_session.handoff_expires_at <= clock_timestamp()
     OR v_session.session_expires_at <= clock_timestamp()
  THEN
    RAISE EXCEPTION 'assistance_handoff_invalid_or_consumed' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_actor
  FROM public.platform_users pu
  WHERE pu.id = v_session.actor_platform_user_id
    AND pu.status = 'active' AND pu.role = 'platform_owner'
    AND (pu.session_revoked_after IS NULL OR pu.session_revoked_after <= v_session.created_at);
  IF NOT FOUND OR NOT EXISTS(
    SELECT 1 FROM public.tenants t WHERE t.id = v_session.tenant_id AND t.status = 'active'
  ) OR (v_session.store_id IS NOT NULL AND NOT EXISTS(
    SELECT 1 FROM public.stores st
    WHERE st.tenant_id = v_session.tenant_id AND st.id = v_session.store_id AND st.status = 'active'
  )) THEN
    RAISE EXCEPTION 'assistance_session_not_authorized' USING ERRCODE = '42501';
  END IF;

  UPDATE public.platform_assisted_sessions s
  SET status = 'active', session_token_hash = p_session_token_hash,
      handoff_consumed_at = clock_timestamp(), activated_at = clock_timestamp()
  WHERE s.id = v_session.id;

  INSERT INTO public.platform_audit_logs(
    actor_platform_user_id, actor_user_id, actor_role, action, entity_type,
    entity_id, tenant_id, store_id, correlation_id, reason, after_state
  ) VALUES (
    v_actor.id, v_actor.user_id, v_actor.role,
    'PLATFORM_ASSISTANCE_HANDOFF_EXCHANGED', 'platform_assisted_sessions',
    v_session.id::text, v_session.tenant_id, v_session.store_id,
    p_correlation_id, v_session.reason,
    pg_catalog.jsonb_build_object('scope', 'read_only', 'expiresAt', v_session.session_expires_at)
  );

  RETURN QUERY SELECT v_session.id, v_session.tenant_id, v_session.store_id,
                      v_session.session_expires_at;
END;
$$;

-- This is only an authenticated session-context read, NOT a blanket bypass
-- to existing tenant guards. The future allowlisted merchant gateway MUST
-- authorize each resource/operation independently, including its own audit.
CREATE FUNCTION public.validate_platform_assisted_session_atomic(
  p_session_token_hash text,
  p_correlation_id text
)
RETURNS TABLE(
  session_id uuid, tenant_id uuid, tenant_name text, tenant_slug text,
  store_id uuid, actor_platform_user_id uuid, scope text, expires_at timestamptz
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_session public.platform_assisted_sessions%ROWTYPE;
  v_actor public.platform_users%ROWTYPE;
  v_tenant public.tenants%ROWTYPE;
BEGIN
  IF p_session_token_hash IS NULL OR p_session_token_hash !~ '^[0-9a-f]{64}$'
     OR p_correlation_id IS NULL OR char_length(btrim(p_correlation_id)) NOT BETWEEN 1 AND 120
  THEN
    RAISE EXCEPTION 'invalid_assistance_session_input' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_session
  FROM public.platform_assisted_sessions s
  WHERE s.session_token_hash = p_session_token_hash
  FOR SHARE;
  IF NOT FOUND OR v_session.status <> 'active' OR v_session.revoked_at IS NOT NULL
     OR v_session.session_expires_at <= clock_timestamp()
  THEN
    RAISE EXCEPTION 'assistance_session_invalid_or_expired' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_actor
  FROM public.platform_users pu
  WHERE pu.id = v_session.actor_platform_user_id
    AND pu.status = 'active' AND pu.role = 'platform_owner'
    AND (pu.session_revoked_after IS NULL OR pu.session_revoked_after <= v_session.created_at);
  SELECT * INTO v_tenant FROM public.tenants t
  WHERE t.id = v_session.tenant_id AND t.status = 'active';

  IF v_actor.id IS NULL OR v_tenant.id IS NULL OR (
    v_session.store_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.stores st
      WHERE st.tenant_id = v_session.tenant_id AND st.id = v_session.store_id AND st.status = 'active'
    )
  ) THEN
    RAISE EXCEPTION 'assistance_session_not_authorized' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.platform_audit_logs(
    actor_platform_user_id, actor_user_id, actor_role, action, entity_type,
    entity_id, tenant_id, store_id, correlation_id, reason, after_state
  ) VALUES (
    v_actor.id, v_actor.user_id, v_actor.role, 'PLATFORM_ASSISTANCE_SESSION_CONTEXT_READ',
    'platform_assisted_sessions', v_session.id::text, v_session.tenant_id,
    v_session.store_id, p_correlation_id, v_session.reason,
    pg_catalog.jsonb_build_object('scope', 'read_only')
  );

  RETURN QUERY SELECT v_session.id, v_session.tenant_id, v_tenant.name, v_tenant.slug,
                      v_session.store_id, v_session.actor_platform_user_id, v_session.scope,
                      v_session.session_expires_at;
END;
$$;

-- Session owner can revoke from the control plane. Read-only sessions cannot be
-- extended by this operation; revocation and audit are in the same transaction.
CREATE FUNCTION public.revoke_platform_assisted_session_by_owner_atomic(
  p_session_id uuid,
  p_actor_platform_user_id uuid,
  p_reason text,
  p_correlation_id text
)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_session public.platform_assisted_sessions%ROWTYPE;
  v_actor public.platform_users%ROWTYPE;
BEGIN
  IF p_reason IS NULL OR char_length(btrim(p_reason)) NOT BETWEEN 5 AND 500
     OR p_correlation_id IS NULL OR char_length(btrim(p_correlation_id)) NOT BETWEEN 1 AND 120
  THEN
    RAISE EXCEPTION 'invalid_assistance_revoke_input' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_session FROM public.platform_assisted_sessions s
  WHERE s.id = p_session_id AND s.actor_platform_user_id = p_actor_platform_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'assistance_session_not_found' USING ERRCODE = '42501';
  END IF;
  IF v_session.status = 'revoked' THEN
    RETURN true;
  END IF;

  SELECT * INTO v_actor FROM public.platform_users
  WHERE id = p_actor_platform_user_id AND status = 'active' AND role = 'platform_owner';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'assistance_actor_not_authorized' USING ERRCODE = '42501';
  END IF;

  UPDATE public.platform_assisted_sessions
  SET status = 'revoked', revoked_at = clock_timestamp()
  WHERE id = v_session.id;

  INSERT INTO public.platform_audit_logs(
    actor_platform_user_id, actor_user_id, actor_role, action, entity_type,
    entity_id, tenant_id, store_id, correlation_id, reason
  ) VALUES (
    v_actor.id, v_actor.user_id, v_actor.role,
    'PLATFORM_ASSISTANCE_SESSION_REVOKED', 'platform_assisted_sessions',
    v_session.id::text, v_session.tenant_id, v_session.store_id,
    p_correlation_id, btrim(p_reason)
  );
  RETURN true;
END;
$$;

-- The merchant browser can terminate its own session via the future server
-- proxy using the opaque session credential (not a tenant access token).
CREATE FUNCTION public.revoke_platform_assisted_session_by_token_atomic(
  p_session_token_hash text,
  p_correlation_id text
)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_session public.platform_assisted_sessions%ROWTYPE;
  v_actor public.platform_users%ROWTYPE;
BEGIN
  IF p_session_token_hash IS NULL OR p_session_token_hash !~ '^[0-9a-f]{64}$'
     OR p_correlation_id IS NULL OR char_length(btrim(p_correlation_id)) NOT BETWEEN 1 AND 120
  THEN
    RAISE EXCEPTION 'invalid_assistance_token_input' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_session FROM public.platform_assisted_sessions s
  WHERE s.session_token_hash = p_session_token_hash FOR UPDATE;
  IF NOT FOUND OR v_session.status <> 'active' OR v_session.session_expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'assistance_session_invalid_or_expired' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_actor FROM public.platform_users WHERE id = v_session.actor_platform_user_id;

  UPDATE public.platform_assisted_sessions
  SET status = 'revoked', revoked_at = clock_timestamp()
  WHERE id = v_session.id;

  INSERT INTO public.platform_audit_logs(
    actor_platform_user_id, actor_user_id, actor_role, action, entity_type,
    entity_id, tenant_id, store_id, correlation_id, reason
  ) VALUES (
    v_actor.id, v_actor.user_id, v_actor.role,
    'PLATFORM_ASSISTANCE_SESSION_EXITED', 'platform_assisted_sessions',
    v_session.id::text, v_session.tenant_id, v_session.store_id,
    p_correlation_id, v_session.reason
  );
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.start_platform_assisted_session_atomic(uuid,uuid,uuid,text,text,text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.exchange_platform_assisted_handoff_atomic(text,text,text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.validate_platform_assisted_session_atomic(text,text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.revoke_platform_assisted_session_by_owner_atomic(uuid,uuid,text,text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.revoke_platform_assisted_session_by_token_atomic(text,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.start_platform_assisted_session_atomic(uuid,uuid,uuid,text,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.exchange_platform_assisted_handoff_atomic(text,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.validate_platform_assisted_session_atomic(text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.revoke_platform_assisted_session_by_owner_atomic(uuid,uuid,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.revoke_platform_assisted_session_by_token_atomic(text,text) TO service_role;
COMMIT;
