-- ============================================================================
-- Direct Platform-Owner Assisted Catalog Edit (no tenant pre-approval wait).
-- Preserves full audit trail (`support_assistance_edit_audit`, `platform_audit_logs`),
-- before/after state snapshots, optimistic concurrency, idempotency, MFA AAL2,
-- short-lived sessions (5-30 min), and backward compatibility with consented requests.
-- ============================================================================
BEGIN;

ALTER TABLE public.support_assistance_edit_requests
  ADD COLUMN IF NOT EXISTS authorization_mode text NOT NULL DEFAULT 'tenant_consent'
  CHECK (authorization_mode IN ('tenant_consent', 'platform_owner_direct'));

-- Replace the original unnamed approval CHECK constraint so direct platform-owner
-- sessions can be approved with approved_by_tenant_user_id = NULL.
DO $$
DECLARE
  v_conname text;
BEGIN
  FOR v_conname IN
    SELECT c.conname
    FROM pg_catalog.pg_constraint c
    WHERE c.conrelid = 'public.support_assistance_edit_requests'::regclass
      AND c.contype = 'c'
      AND pg_catalog.pg_get_constraintdef(c.oid) LIKE '%approved_by_tenant_user_id IS NOT NULL%'
  LOOP
    EXECUTE pg_catalog.format(
      'ALTER TABLE public.support_assistance_edit_requests DROP CONSTRAINT %I',
      v_conname
    );
  END LOOP;
END;
$$;

ALTER TABLE public.support_assistance_edit_requests
  ADD CONSTRAINT assisted_edit_requests_approved_chk CHECK (
    status <> 'approved' OR (
      approved_at IS NOT NULL
      AND (authorization_mode = 'platform_owner_direct' OR approved_by_tenant_user_id IS NOT NULL)
      AND approved_actions IS NOT NULL
      AND approved_duration_minutes IS NOT NULL
      AND tenant_shared_catalog_impact_acknowledged
      AND expires_at IS NOT NULL
      AND expires_at <= approved_at + interval '30 minutes'
      AND expires_at > approved_at
    )
  );

ALTER TABLE public.support_assistance_edit_sessions
  ALTER COLUMN approved_by_tenant_user_id DROP NOT NULL;

ALTER TABLE public.support_assistance_edit_audit
  ALTER COLUMN approved_by_tenant_user_id DROP NOT NULL;

-- Atomic direct start: creates an immediately approved direct catalog edit record
-- and a single-use handoff edit session in one transaction with durable audit.
CREATE FUNCTION public.start_direct_assisted_catalog_edit_atomic(
  p_actor_platform_user_id uuid,
  p_tenant_id uuid,
  p_store_id uuid,
  p_ticket_id uuid,
  p_reason text,
  p_actions text[],
  p_duration_minutes integer,
  p_client_request_id uuid,
  p_handoff_hash text,
  p_correlation_id text
)
RETURNS TABLE(
  request_id uuid,
  session_id uuid,
  handoff_expires_at timestamptz,
  session_expires_at timestamptz,
  granted_actions text[]
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor public.platform_users%ROWTYPE;
  v_req public.support_assistance_edit_requests%ROWTYPE;
  v_sess public.support_assistance_edit_sessions%ROWTYPE;
  v_now timestamptz;
  v_entitlement_deadline timestamptz;
  v_sess_exp timestamptz;
  v_allowed constant text[] := ARRAY[
    'catalog.category.create','catalog.category.update','catalog.product.create',
    'catalog.product.update','catalog.variant.create','catalog.variant.update',
    'catalog.modifier_group.create','catalog.modifier_group.update',
    'catalog.modifier_option.create','catalog.modifier_option.update',
    'catalog.image.upload','catalog.image.remove'
  ]::text[];
BEGIN
  IF p_actor_platform_user_id IS NULL OR p_tenant_id IS NULL OR p_store_id IS NULL
     OR p_client_request_id IS NULL OR p_reason IS NULL
     OR char_length(btrim(p_reason)) NOT BETWEEN 10 AND 500
     OR p_duration_minutes NOT BETWEEN 5 AND 30
     OR p_actions IS NULL OR cardinality(p_actions) NOT BETWEEN 1 AND 12
     OR NOT p_actions <@ v_allowed
     OR (SELECT count(DISTINCT v) FROM unnest(p_actions) v) <> cardinality(p_actions)
     OR p_handoff_hash IS NULL OR p_handoff_hash !~ '^[0-9a-f]{64}$'
     OR p_correlation_id IS NULL OR char_length(btrim(p_correlation_id)) NOT BETWEEN 1 AND 120
  THEN
    RAISE EXCEPTION 'assisted_catalog_request_invalid' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_actor
  FROM public.platform_users pu
  WHERE pu.id = p_actor_platform_user_id AND pu.status = 'active' AND pu.role = 'platform_owner'
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'platform_actor_denied' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.tenants t WHERE t.id = p_tenant_id AND t.status = 'active')
     OR NOT EXISTS (
       SELECT 1 FROM public.stores st
       WHERE st.tenant_id = p_tenant_id AND st.id = p_store_id AND st.status = 'active'
     )
  THEN
    RAISE EXCEPTION 'assisted_catalog_target_invalid' USING ERRCODE = '42501';
  END IF;

  IF p_ticket_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.support_tickets st
    WHERE st.id = p_ticket_id AND st.tenant_id = p_tenant_id
      AND (st.store_id IS NULL OR st.store_id = p_store_id)
  ) THEN
    RAISE EXCEPTION 'ticket_not_in_scope' USING ERRCODE = '42501';
  END IF;

  v_entitlement_deadline := public._assert_assisted_catalog_entitlement_locked(p_tenant_id);

  v_now := clock_timestamp();
  IF v_entitlement_deadline IS NOT NULL AND v_now > v_entitlement_deadline THEN
    RAISE EXCEPTION 'assisted_edit_entitlement_denied' USING ERRCODE = '42501';
  END IF;

  v_sess_exp := v_now + pg_catalog.make_interval(mins => p_duration_minutes);

  INSERT INTO public.support_assistance_edit_requests(
    tenant_id, store_id, requested_by_platform_user_id, client_request_id, ticket_id,
    authorization_mode, requested_actions, requested_duration_minutes, reason,
    status, approved_actions, approved_duration_minutes, approved_by_tenant_user_id,
    tenant_shared_catalog_impact_acknowledged, decision_reason,
    approved_at, decision_at, expires_at, created_at, updated_at
  ) VALUES (
    p_tenant_id, p_store_id, v_actor.id, p_client_request_id, p_ticket_id,
    'platform_owner_direct', p_actions, p_duration_minutes, btrim(p_reason),
    'approved', p_actions, p_duration_minutes, NULL,
    true, 'Abertura direta auditada pelo proprietário da plataforma',
    v_now, v_now, v_sess_exp, v_now, v_now
  )
  RETURNING * INTO v_req;

  INSERT INTO public.support_assistance_edit_sessions(
    request_id, tenant_id, store_id, actor_platform_user_id, approved_by_tenant_user_id,
    granted_actions, handoff_hash, handoff_expires_at, session_expires_at, created_at
  ) VALUES (
    v_req.id, p_tenant_id, p_store_id, v_actor.id, NULL,
    p_actions, p_handoff_hash, LEAST(v_now + interval '60 seconds', v_sess_exp),
    v_sess_exp, v_now
  )
  RETURNING * INTO v_sess;

  INSERT INTO public.platform_audit_logs(
    actor_platform_user_id, actor_user_id, actor_role, action, entity_type,
    entity_id, tenant_id, store_id, correlation_id, reason, after_state
  ) VALUES (
    v_actor.id, v_actor.user_id, v_actor.role,
    'ASSISTED_CATALOG_EDIT_DIRECT_STARTED', 'support_assistance_edit_sessions',
    v_sess.id::text, p_tenant_id, p_store_id, p_correlation_id, v_req.reason,
    pg_catalog.jsonb_build_object(
      'requestId', v_req.id,
      'authorizationMode', 'platform_owner_direct',
      'scope', 'catalog_edit',
      'grantedActions', p_actions,
      'durationMinutes', p_duration_minutes,
      'expiresAt', v_sess.session_expires_at
    )
  );

  RETURN QUERY SELECT v_req.id, v_sess.id, v_sess.handoff_expires_at, v_sess.session_expires_at, v_sess.granted_actions;
END;
$$;

-- Update existing RPCs so both 'tenant_consent' and 'platform_owner_direct' modes work cleanly.
CREATE OR REPLACE FUNCTION public.open_assisted_catalog_edit_session_atomic(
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
  IF NOT FOUND OR (
    v_req.authorization_mode = 'tenant_consent' AND v_actor.user_id = v_req.approved_by_tenant_user_id
  ) THEN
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

  IF v_req.authorization_mode = 'tenant_consent' THEN
    PERFORM 1 FROM public.tenant_memberships tm
    JOIN public.roles rl ON rl.id = tm.role_id
    WHERE tm.tenant_id = v_req.tenant_id AND tm.user_id = v_req.approved_by_tenant_user_id
      AND tm.status = 'active' AND rl.code IN ('owner', 'admin')
    FOR SHARE OF tm;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'assisted_edit_target_or_approver_invalid' USING ERRCODE = '42501';
    END IF;
  END IF;

  v_entitlement_deadline := public._assert_assisted_catalog_entitlement_locked(v_req.tenant_id);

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
      'requestId', v_req.id, 'authorizationMode', v_req.authorization_mode,
      'scope', 'catalog_edit', 'grantedActions', v_req.approved_actions,
      'expiresAt', v_sess.session_expires_at
    )
  );

  RETURN QUERY SELECT v_sess.id, v_sess.handoff_expires_at, v_sess.session_expires_at, v_sess.granted_actions;
END;
$$;

CREATE OR REPLACE FUNCTION public.exchange_assisted_catalog_edit_handoff_atomic(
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
     OR v_actor.id IS NULL
     OR (v_req.authorization_mode = 'tenant_consent' AND v_actor.user_id = v_sess.approved_by_tenant_user_id)
     OR NOT EXISTS (SELECT 1 FROM public.tenants t WHERE t.id = v_sess.tenant_id AND t.status = 'active')
     OR NOT EXISTS (
       SELECT 1 FROM public.stores st
       WHERE st.tenant_id = v_sess.tenant_id AND st.id = v_sess.store_id AND st.status = 'active'
     )
  THEN
    RAISE EXCEPTION 'assisted_edit_session_not_authorized' USING ERRCODE = '42501';
  END IF;

  IF v_req.authorization_mode = 'tenant_consent' THEN
    PERFORM 1 FROM public.tenant_memberships tm
    JOIN public.roles rl ON rl.id = tm.role_id
    WHERE tm.tenant_id = v_sess.tenant_id AND tm.user_id = v_sess.approved_by_tenant_user_id
      AND tm.status = 'active' AND rl.code IN ('owner', 'admin')
    FOR SHARE OF tm;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'assisted_edit_session_not_authorized' USING ERRCODE = '42501';
    END IF;
  END IF;

  v_entitlement_deadline := public._assert_assisted_catalog_entitlement_locked(v_sess.tenant_id);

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
    pg_catalog.jsonb_build_object(
      'requestId', v_sess.request_id, 'authorizationMode', v_req.authorization_mode,
      'scope', 'catalog_edit', 'expiresAt', v_sess.session_expires_at
    )
  );

  RETURN QUERY SELECT v_sess.id, v_sess.request_id, v_sess.tenant_id, v_sess.store_id,
                      v_sess.granted_actions, v_sess.session_expires_at;
END;
$$;

CREATE OR REPLACE FUNCTION public.authorize_assisted_catalog_edit_atomic(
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
     OR v_actor.id IS NULL
     OR (v_req.authorization_mode = 'tenant_consent' AND v_actor.user_id = v_sess.approved_by_tenant_user_id)
     OR v_tenant.id IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM public.stores st
       WHERE st.tenant_id = v_sess.tenant_id AND st.id = v_sess.store_id AND st.status = 'active'
     )
  THEN
    RAISE EXCEPTION 'assisted_edit_session_not_authorized' USING ERRCODE = '42501';
  END IF;

  IF v_req.authorization_mode = 'tenant_consent' THEN
    PERFORM 1 FROM public.tenant_memberships tm
    JOIN public.roles rl ON rl.id = tm.role_id
    WHERE tm.tenant_id = v_sess.tenant_id AND tm.user_id = v_sess.approved_by_tenant_user_id
      AND tm.status = 'active' AND rl.code IN ('owner', 'admin')
    FOR SHARE OF tm;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'assisted_edit_session_not_authorized' USING ERRCODE = '42501';
    END IF;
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

CREATE OR REPLACE FUNCTION public.execute_assisted_catalog_edit_atomic(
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
     OR v_actor.id IS NULL
     OR (v_req.authorization_mode = 'tenant_consent' AND v_actor.user_id = v_sess.approved_by_tenant_user_id)
     OR NOT EXISTS (SELECT 1 FROM public.tenants t WHERE t.id = v_sess.tenant_id AND t.status = 'active')
     OR NOT EXISTS (
       SELECT 1 FROM public.stores st
       WHERE st.tenant_id = v_sess.tenant_id AND st.id = v_sess.store_id AND st.status = 'active'
     )
  THEN
    RAISE EXCEPTION 'assisted_edit_session_not_authorized' USING ERRCODE = '42501';
  END IF;

  IF v_req.authorization_mode = 'tenant_consent' THEN
    PERFORM 1 FROM public.tenant_memberships tm
    JOIN public.roles rl ON rl.id = tm.role_id
    WHERE tm.tenant_id = v_sess.tenant_id AND tm.user_id = v_sess.approved_by_tenant_user_id
      AND tm.status = 'active' AND rl.code IN ('owner', 'admin')
    FOR SHARE OF tm;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'assisted_edit_session_not_authorized' USING ERRCODE = '42501';
    END IF;
  END IF;

  v_entitlement_deadline := public._assert_assisted_catalog_entitlement_locked(v_sess.tenant_id);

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
      'authorizationMode', v_req.authorization_mode,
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

REVOKE ALL ON FUNCTION public.start_direct_assisted_catalog_edit_atomic(
  uuid,uuid,uuid,uuid,text,text[],integer,uuid,text,text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.start_direct_assisted_catalog_edit_atomic(
  uuid,uuid,uuid,uuid,text,text[],integer,uuid,text,text
) TO service_role;

REVOKE ALL ON FUNCTION public.open_assisted_catalog_edit_session_atomic(uuid,uuid,text,text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.exchange_assisted_catalog_edit_handoff_atomic(text,text,text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.authorize_assisted_catalog_edit_atomic(text,text,text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.execute_assisted_catalog_edit_atomic(text,text,text,text,uuid,jsonb,text)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.open_assisted_catalog_edit_session_atomic(uuid,uuid,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.exchange_assisted_catalog_edit_handoff_atomic(text,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.authorize_assisted_catalog_edit_atomic(text,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.execute_assisted_catalog_edit_atomic(text,text,text,text,uuid,jsonb,text) TO service_role;

COMMIT;
