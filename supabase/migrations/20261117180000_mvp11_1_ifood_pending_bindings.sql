-- #34 PROPOSED ONLY. Do not apply in any environment without separate authorization.
-- No ownership proof is established by a centralized application's merchant access.
-- This migration persists pending selections/lifecycle only; activation is prohibited.
BEGIN;

ALTER TABLE public.integration_connections
  ADD COLUMN ifood_authorization_version integer NOT NULL DEFAULT 0 CHECK (ifood_authorization_version >= 0),
  ADD COLUMN ifood_access_verified_at timestamptz,
  ADD COLUMN ifood_verification_expires_at timestamptz,
  ADD COLUMN ifood_revoked_at timestamptz;

-- Validate, never silently disable/rewrite pre-existing connections or credentials.
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM public.integration_connections WHERE provider='ifood' AND (
    enabled OR status='connected' OR polling_enabled OR auto_accept_orders OR sync_menu_availability
    OR client_id IS NOT NULL OR client_secret_enc IS NOT NULL OR webhook_secret_enc IS NOT NULL
    OR oauth_access_token_enc IS NOT NULL OR oauth_refresh_token_enc IS NOT NULL OR oauth_token_expires_at IS NOT NULL
    OR (external_store_id IS NOT NULL AND external_store_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
  )) THEN RAISE EXCEPTION 'ifood_existing_connection_requires_review'; END IF;
END $$;
ALTER TABLE public.integration_connections ADD CONSTRAINT ifood_pending_only CHECK (
  provider <> 'ifood' OR (
    NOT enabled AND status <> 'connected' AND NOT polling_enabled AND NOT auto_accept_orders AND NOT sync_menu_availability
    AND client_id IS NULL AND client_secret_enc IS NULL AND webhook_secret_enc IS NULL
    AND oauth_access_token_enc IS NULL AND oauth_refresh_token_enc IS NULL AND oauth_token_expires_at IS NULL
    AND (external_store_id IS NULL OR external_store_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
  )
);

-- Defense for a future, separately reviewed ownership-proof implementation.
-- Unverified pending selections do NOT reserve a merchant globally (anti-squatting).
CREATE UNIQUE INDEX integration_ifood_active_merchant_unique
  ON public.integration_connections (lower(external_store_id))
  WHERE provider='ifood' AND external_store_id IS NOT NULL AND (enabled OR status='connected');

CREATE UNIQUE INDEX integration_ifood_operation_unique
  ON public.integration_audit_logs (tenant_id,store_id,(details->>'idempotencyKey'))
  WHERE provider='ifood' AND details->>'schema'='mvp11.1';

CREATE FUNCTION private.assert_ifood_connection_actor(p_tenant uuid,p_store uuid,p_actor uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_role text; v_id uuid; v_module text;
BEGIN
  -- Shared locks fence membership/store/entitlement revocation during this command.
  SELECT r.code INTO v_role FROM public.tenant_memberships tm
    JOIN public.roles r ON r.id=tm.role_id JOIN public.tenants t ON t.id=tm.tenant_id
    JOIN public.stores s ON s.tenant_id=tm.tenant_id AND s.id=p_store
    WHERE tm.tenant_id=p_tenant AND tm.user_id=p_actor AND tm.status='active'
      AND t.status='active' AND s.status='active' FOR SHARE OF tm,r,t,s;
  IF v_role IS NULL OR v_role NOT IN ('owner','admin','manager') THEN RAISE EXCEPTION 'ifood_forbidden'; END IF;
  IF v_role='manager' THEN
    SELECT sm.id INTO v_id FROM public.store_memberships sm
      WHERE sm.store_id=p_store AND sm.user_id=p_actor AND sm.status='active' FOR SHARE;
    IF v_id IS NULL THEN RAISE EXCEPTION 'ifood_forbidden'; END IF;
  END IF;
  -- Same module and dependency as EntitlementsGuard; no user_metadata authority.
  FOREACH v_module IN ARRAY ARRAY['integrations','orders'] LOOP
    SELECT sub.id INTO v_id FROM public.subscriptions sub
      JOIN public.plan_entitlements pe ON pe.plan_id=sub.plan_id JOIN public.modules m ON m.id=pe.module_id
      WHERE sub.tenant_id=p_tenant AND sub.status='active' AND m.key=v_module
      ORDER BY sub.id LIMIT 1 FOR SHARE OF sub,pe,m;
    IF NOT FOUND THEN RAISE EXCEPTION 'ifood_forbidden'; END IF;
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION private.assert_ifood_connection_actor(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.ifood_connection_state(c public.integration_connections)
RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT jsonb_build_object('connectionId',(c).id,'provider','ifood','status',coalesce((c).status,'not_configured'),
    'version',coalesce((c).ifood_authorization_version,0),'merchantId',(c).external_store_id,'merchantName',(c).external_store_name,
    'accessVerifiedAt',(c).ifood_access_verified_at,'verificationExpiresAt',(c).ifood_verification_expires_at,
    'revokedAt',(c).ifood_revoked_at,'enabled',false,'ownershipVerified',false,'remoteRevocationConfirmed',false,
    'activationBlockedReason','IFOOD_OWNERSHIP_NOT_VERIFIED');
$$;
REVOKE ALL ON FUNCTION private.ifood_connection_state(public.integration_connections) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.ifood_connection_command(
  p_tenant_id uuid,p_store_id uuid,p_actor_user_id uuid,p_action text,p_expected_version integer,
  p_idempotency_key uuid,p_merchant_id uuid,p_merchant_name text,p_verified_at timestamptz
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE c public.integration_connections; receipt public.integration_audit_logs;
  v_hash text; v_outcome text; v_changed boolean := false; v_now timestamptz := clock_timestamp();
BEGIN
  IF p_tenant_id IS NULL OR p_store_id IS NULL OR p_actor_user_id IS NULL OR p_action IS NULL
    OR p_action NOT IN ('inspect','request','disconnect','revoke','expire','deny')
    OR p_expected_version IS NULL OR p_expected_version<0 OR p_expected_version>2147483646
    OR (p_action<>'inspect' AND p_idempotency_key IS NULL)
    OR (p_action IN ('request','deny') AND p_merchant_id IS NULL)
    OR (p_action NOT IN ('request','deny') AND p_merchant_id IS NOT NULL)
  THEN RAISE EXCEPTION 'ifood_invalid_input'; END IF;
  PERFORM private.assert_ifood_connection_actor(p_tenant_id,p_store_id,p_actor_user_id);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('ifood:store:'||p_tenant_id::text||':'||p_store_id::text,0));
  SELECT * INTO c FROM public.integration_connections
    WHERE tenant_id=p_tenant_id AND store_id=p_store_id AND provider='ifood' FOR UPDATE;
  IF p_action='inspect' THEN
    RETURN jsonb_build_object('state',private.ifood_connection_state(c),'replayed',false,'appliedVersion',NULL,'outcome','none');
  END IF;
  v_hash := encode(pg_catalog.sha256(convert_to(jsonb_build_array(p_tenant_id,p_store_id,p_actor_user_id,
    CASE WHEN p_action='deny' THEN 'request' ELSE p_action END,p_expected_version,p_merchant_id)::text,'UTF8')),'hex');
  SELECT * INTO receipt FROM public.integration_audit_logs
    WHERE tenant_id=p_tenant_id AND store_id=p_store_id AND provider='ifood'
      AND details->>'schema'='mvp11.1' AND details->>'idempotencyKey'=p_idempotency_key::text;
  IF FOUND THEN
    IF receipt.details->>'intentHash' IS DISTINCT FROM v_hash THEN RAISE EXCEPTION 'ifood_idempotency_conflict'; END IF;
    -- Original operation version/outcome, CURRENT state: replay never resurrects stale state.
    RETURN jsonb_build_object('state',private.ifood_connection_state(c),'replayed',true,
      'appliedVersion',(receipt.details->>'appliedVersion')::integer,'outcome',receipt.details->>'outcome');
  END IF;
  -- A provider denial belongs to the attempted merchant/generation, not merely to the
  -- store. Record a durable receipt for a stale or different selection, but never let
  -- it overwrite the current selection or manufacture a connection row.
  IF p_action='deny' AND (c.id IS NULL OR c.external_store_id IS DISTINCT FROM p_merchant_id::text
    OR coalesce(c.ifood_authorization_version,0)<>p_expected_version) THEN
    v_outcome := 'denied';
    INSERT INTO public.integration_audit_logs(tenant_id,store_id,provider,actor_user_id,action,details)
    VALUES(p_tenant_id,p_store_id,'ifood',p_actor_user_id,'ifood.connection.deny',
      jsonb_build_object('schema','mvp11.1','idempotencyKey',p_idempotency_key,'intentHash',v_hash,
        'appliedVersion',CASE WHEN c.id IS NULL THEN NULL ELSE c.ifood_authorization_version END,
        'outcome',v_outcome,'connectionId',c.id));
    RETURN jsonb_build_object('state',private.ifood_connection_state(c),'replayed',false,
      'appliedVersion',CASE WHEN c.id IS NULL THEN NULL ELSE c.ifood_authorization_version END,'outcome',v_outcome);
  END IF;
  IF coalesce(c.ifood_authorization_version,0)<>p_expected_version THEN RAISE EXCEPTION 'ifood_stale_version'; END IF;
  v_now := clock_timestamp();
  IF p_action='request' THEN
    -- Probe above is read-only: no receipt or connection is created until iFood access is checked.
    IF p_verified_at IS NULL THEN RAISE EXCEPTION 'ifood_verification_required'; END IF;
    IF p_merchant_name IS NULL OR length(btrim(p_merchant_name))<1 OR length(p_merchant_name)>255
      OR p_verified_at < v_now-interval '60 seconds' OR p_verified_at > v_now+interval '5 seconds'
    THEN RAISE EXCEPTION 'ifood_invalid_input'; END IF;
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('ifood:merchant:'||p_merchant_id::text,0));
    IF EXISTS(SELECT 1 FROM public.integration_connections other WHERE other.provider='ifood'
      AND lower(other.external_store_id)=p_merchant_id::text AND (other.enabled OR other.status='connected')
      AND (other.tenant_id<>p_tenant_id OR other.store_id<>p_store_id))
    THEN RAISE EXCEPTION 'ifood_merchant_conflict'; END IF;
  END IF;
  IF c.id IS NULL THEN
    INSERT INTO public.integration_connections(tenant_id,store_id,provider,status,environment,mode,enabled,
      auto_accept_orders,polling_enabled,sync_menu_availability,provider_fee_rate_bps,created_by_user_id)
    VALUES(p_tenant_id,p_store_id,'ifood','not_configured','sandbox','live_api',false,false,false,false,0,p_actor_user_id)
    RETURNING * INTO c;
  END IF;
  CASE p_action
    WHEN 'request' THEN
      -- A successful recheck of the same merchant refreshes timestamps and therefore
      -- consumes a generation, fencing older in-flight verification results.
      v_changed := true;
      c.status := 'awaiting_authorization'; c.external_store_id := p_merchant_id::text; c.external_store_name := p_merchant_name;
      c.ifood_access_verified_at := p_verified_at; c.ifood_verification_expires_at := v_now+interval '15 minutes';
      c.ifood_revoked_at := NULL; v_outcome := 'pending_ownership';
    WHEN 'disconnect' THEN
      -- A distinct disconnect command fences even an already-disconnected selection.
      v_changed := true; c.status := 'disconnected'; v_outcome := 'disconnected';
    WHEN 'revoke' THEN
      v_changed := true;
      c.status := 'disconnected'; c.ifood_revoked_at := coalesce(c.ifood_revoked_at,v_now); v_outcome := 'revoked';
    WHEN 'deny' THEN
      -- The guard above ensures this is the exact merchant/generation.
      v_changed := true;
      c.status := 'error'; c.ifood_revoked_at := coalesce(c.ifood_revoked_at,v_now); v_outcome := 'denied';
    WHEN 'expire' THEN
      IF c.status='awaiting_authorization' THEN
        IF c.ifood_verification_expires_at IS NULL OR c.ifood_verification_expires_at>v_now THEN RAISE EXCEPTION 'ifood_not_expired'; END IF;
        v_changed := true; c.status := 'error';
      END IF;
      v_outcome := 'expired';
    ELSE RAISE EXCEPTION 'ifood_invalid_input';
  END CASE;
  IF v_changed THEN c.ifood_authorization_version := c.ifood_authorization_version+1; END IF;
  UPDATE public.integration_connections SET status=c.status,enabled=false,external_store_id=c.external_store_id,
    external_store_name=c.external_store_name,ifood_authorization_version=c.ifood_authorization_version,
    ifood_access_verified_at=c.ifood_access_verified_at,ifood_verification_expires_at=c.ifood_verification_expires_at,
    ifood_revoked_at=c.ifood_revoked_at
    WHERE id=c.id AND tenant_id=p_tenant_id AND store_id=p_store_id AND provider='ifood' RETURNING * INTO c;
  IF NOT FOUND THEN RAISE EXCEPTION 'ifood_persistence_failed'; END IF;
  INSERT INTO public.integration_audit_logs(tenant_id,store_id,provider,actor_user_id,action,details)
  VALUES(p_tenant_id,p_store_id,'ifood',p_actor_user_id,'ifood.connection.'||p_action,
    jsonb_build_object('schema','mvp11.1','idempotencyKey',p_idempotency_key,'intentHash',v_hash,
      'appliedVersion',c.ifood_authorization_version,'outcome',v_outcome,'connectionId',c.id));
  RETURN jsonb_build_object('state',private.ifood_connection_state(c),'replayed',false,
    'appliedVersion',c.ifood_authorization_version,'outcome',v_outcome);
END $$;
REVOKE ALL ON FUNCTION public.ifood_connection_command(uuid,uuid,uuid,text,integer,uuid,uuid,text,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ifood_connection_command(uuid,uuid,uuid,text,integer,uuid,uuid,text,timestamptz) TO service_role;

CREATE FUNCTION private.protect_ifood_connection_audit() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF OLD.provider='ifood' AND OLD.details->>'schema'='mvp11.1' THEN RAISE EXCEPTION 'ifood_audit_immutable'; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.protect_ifood_connection_audit() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER protect_ifood_connection_audit BEFORE UPDATE OR DELETE ON public.integration_audit_logs
FOR EACH ROW EXECUTE FUNCTION private.protect_ifood_connection_audit();
REVOKE TRUNCATE ON public.integration_audit_logs FROM service_role;

-- Existing RLS and revokes on connections/audit remain in force. No public table grants,
-- financial writes, backfill, jobs or token persistence. Rollback procedure: docs/MVP11_1_IFOOD.md.
COMMIT;
