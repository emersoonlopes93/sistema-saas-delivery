-- MVP-10.5 Hotfix: Vinculação explícita e validação do app_shop_id efetivo (acceptor_code)
-- na autorização e execução da Financial API v3 da 99Food.
-- Preserva external_store_id como shop_id oficial da 99Food.

ALTER TABLE public.integration_connections
  ADD COLUMN IF NOT EXISTS financial_authorized_app_shop_id text;

ALTER TABLE public.marketplace_financial_sync_runs
  ADD COLUMN IF NOT EXISTS authorized_app_shop_id text;

ALTER TABLE public.marketplace_financial_authorizations
  ADD COLUMN IF NOT EXISTS authorized_app_shop_id text;

CREATE OR REPLACE FUNCTION public.resolve_99food_effective_app_shop_id(
  p_conn public.integration_connections
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_external_store_id text;
  v_audit_app_shop_id text;
BEGIN
  IF p_conn.id IS NULL OR p_conn.provider <> '99food' THEN
    RETURN NULL;
  END IF;

  v_external_store_id := NULLIF(btrim(p_conn.external_store_id), '');
  IF v_external_store_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT NULLIF(btrim(l.details->>'appShopId'), '')
  INTO v_audit_app_shop_id
  FROM public.integration_audit_logs l
  WHERE l.tenant_id = p_conn.tenant_id
    AND l.store_id = p_conn.store_id
    AND l.provider = '99food'
    AND l.action = 'self_service_shop_bound'
    AND NULLIF(btrim(l.details->>'externalStoreId'), '') = v_external_store_id
  ORDER BY l.created_at DESC, l.id DESC
  LIMIT 1;

  IF v_audit_app_shop_id IS NOT NULL THEN
    IF v_audit_app_shop_id = p_conn.store_id::text OR v_audit_app_shop_id = p_conn.id::text THEN
      RETURN v_audit_app_shop_id;
    END IF;
    -- Identidade de terceiros ou incompatível com store_id/connection_id é rejeitada.
    RETURN NULL;
  END IF;

  -- Identidade canônica operacional por loja (stores.id), sem fallback arbitrário para connection_id/shop_id.
  RETURN p_conn.store_id::text;
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_99food_effective_app_shop_id(public.integration_connections)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.assert_99food_financial_runtime_ready(
  p_tenant_id uuid,
  p_store_id uuid,
  p_conn public.integration_connections,
  p_now timestamptz
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_effective_app_shop_id text;
BEGIN
  IF p_conn.id IS NULL OR p_conn.tenant_id <> p_tenant_id OR p_conn.store_id <> p_store_id OR p_conn.provider <> '99food' THEN
    RAISE EXCEPTION 'integration_connection_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF p_conn.status <> 'connected' OR p_conn.enabled IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'authorization_not_ready' USING ERRCODE = 'P0001';
  END IF;

  IF NULLIF(btrim(p_conn.external_store_id), '') IS NULL THEN
    RAISE EXCEPTION 'app_shop_id_required' USING ERRCODE = 'P0001';
  END IF;

  IF p_conn.financial_api_enabled IS DISTINCT FROM true OR p_conn.financial_api_authorized IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'financial_authorization_revoked' USING ERRCODE = 'P0001';
  END IF;

  IF NULLIF(btrim(p_conn.financial_contract_version), '') IS NULL
     OR NULLIF(btrim(p_conn.financial_authorized_app_id), '') IS NULL
     OR p_conn.financial_authorized_environment IS DISTINCT FROM p_conn.environment
     OR p_conn.financial_authorized_external_store_id IS DISTINCT FROM p_conn.external_store_id THEN
    RAISE EXCEPTION 'financial_authorization_revoked' USING ERRCODE = 'P0001';
  END IF;

  v_effective_app_shop_id := public.resolve_99food_effective_app_shop_id(p_conn);
  IF v_effective_app_shop_id IS NULL THEN
    RAISE EXCEPTION 'financial_app_shop_id_mismatch' USING ERRCODE = 'P0001';
  END IF;

  IF NULLIF(btrim(p_conn.financial_authorized_app_shop_id), '') IS NULL
     OR p_conn.financial_authorized_app_shop_id IS DISTINCT FROM v_effective_app_shop_id THEN
    RAISE EXCEPTION 'financial_authorization_revoked' USING ERRCODE = 'P0001';
  END IF;

  PERFORM public.assert_99food_financial_entitlements(p_tenant_id, p_store_id, p_now);
END;
$$;

REVOKE ALL ON FUNCTION public.assert_99food_financial_runtime_ready(uuid, uuid, public.integration_connections, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.invalidate_99food_financial_auth_on_identity_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_effective_app_shop_id text;
BEGIN
  IF OLD.provider = '99food' AND OLD.financial_api_authorized = true AND NEW.financial_api_authorized = true THEN
    v_effective_app_shop_id := public.resolve_99food_effective_app_shop_id(NEW);
    IF NEW.environment IS DISTINCT FROM OLD.environment
       OR NEW.store_id IS DISTINCT FROM OLD.store_id
       OR NEW.external_store_id IS DISTINCT FROM OLD.external_store_id
       OR (OLD.client_id IS NOT NULL AND NEW.client_id IS DISTINCT FROM OLD.client_id)
       OR (OLD.financial_authorized_app_shop_id IS NOT NULL AND v_effective_app_shop_id IS DISTINCT FROM OLD.financial_authorized_app_shop_id)
       OR NEW.enabled IS DISTINCT FROM true
       OR NEW.status <> 'connected' THEN
      NEW.financial_api_authorized := false;
      NEW.financial_api_revoked_at := v_now;
      NEW.financial_api_revocation_reason := 'auto_invalidated_identity_or_environment_change';
      NEW.updated_at := v_now;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.invalidate_99food_financial_auth_on_identity_change()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.invalidate_99food_financial_auth_on_audit_bind()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz;
  v_conn public.integration_connections%ROWTYPE;
  v_effective_app_shop_id text;
BEGIN
  IF NEW.provider = '99food' AND NEW.action = 'self_service_shop_bound' THEN
    SELECT * INTO v_conn
    FROM public.integration_connections
    WHERE tenant_id = NEW.tenant_id
      AND store_id = NEW.store_id
      AND provider = '99food'
      AND financial_api_authorized = true
    FOR UPDATE;

    IF FOUND THEN
      v_now := clock_timestamp();
      v_effective_app_shop_id := public.resolve_99food_effective_app_shop_id(v_conn);
      IF v_conn.financial_authorized_app_shop_id IS NOT NULL
         AND v_effective_app_shop_id IS DISTINCT FROM v_conn.financial_authorized_app_shop_id THEN
        UPDATE public.integration_connections
        SET financial_api_authorized = false,
            financial_api_revoked_at = v_now,
            financial_api_revocation_reason = 'auto_invalidated_app_shop_id_changed',
            updated_at = v_now
        WHERE id = v_conn.id;
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.invalidate_99food_financial_auth_on_audit_bind()
  FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trigger_invalidate_99food_fin_auth_audit_bind ON public.integration_audit_logs;
CREATE TRIGGER trigger_invalidate_99food_fin_auth_audit_bind
  AFTER INSERT ON public.integration_audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.invalidate_99food_financial_auth_on_audit_bind();

CREATE OR REPLACE FUNCTION public.admin_authorize_99food_financial_connection(
  p_connection_id uuid,
  p_contract_version text,
  p_external_evidence_ref text,
  p_reason text,
  p_actor_platform_user_id uuid,
  p_actor_auth_user_id uuid,
  p_correlation_id text DEFAULT NULL,
  p_provider_shop_id text DEFAULT NULL,
  p_app_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_platform_user public.platform_users%ROWTYPE;
  v_conn public.integration_connections%ROWTYPE;
  v_now timestamptz;
  v_contract text := NULLIF(btrim(p_contract_version), '');
  v_evidence text := NULLIF(btrim(p_external_evidence_ref), '');
  v_reason text := NULLIF(btrim(p_reason), '');
  v_shop_id text := NULLIF(btrim(p_provider_shop_id), '');
  v_app_id text;
  v_app_shop_id text;
  v_before jsonb;
  v_after jsonb;
BEGIN
  IF v_contract IS NULL OR char_length(v_contract) > 40 THEN
    RAISE EXCEPTION 'financial_contract_version_required' USING ERRCODE = '22023';
  END IF;
  IF v_evidence IS NULL OR char_length(v_evidence) < 3 OR char_length(v_evidence) > 200 THEN
    RAISE EXCEPTION 'financial_evidence_ref_required' USING ERRCODE = '22023';
  END IF;
  IF v_reason IS NULL OR char_length(v_reason) < 5 OR char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'financial_authorization_reason_required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_platform_user
  FROM public.platform_users
  WHERE id = p_actor_platform_user_id
    AND user_id = p_actor_auth_user_id
    AND status = 'active'
  FOR SHARE;

  IF NOT FOUND OR v_platform_user.role NOT IN ('platform_owner', 'saas_admin', 'finance') THEN
    RAISE EXCEPTION 'platform_financial_authorization_forbidden' USING ERRCODE = '42501';
  END IF;

  -- Lock em integration_connections ANTES de qualquer operação em sync_runs
  SELECT * INTO v_conn
  FROM public.integration_connections
  WHERE id = p_connection_id
  FOR UPDATE;

  v_now := clock_timestamp();

  IF NOT FOUND THEN
    RAISE EXCEPTION 'integration_connection_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF v_conn.provider <> '99food' THEN
    RAISE EXCEPTION 'invalid_integration_provider' USING ERRCODE = '22023';
  END IF;
  IF v_conn.status <> 'connected' OR v_conn.enabled IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'authorization_not_ready' USING ERRCODE = 'P0001';
  END IF;
  IF NULLIF(btrim(v_conn.external_store_id), '') IS NULL THEN
    RAISE EXCEPTION 'app_shop_id_required' USING ERRCODE = 'P0001';
  END IF;

  v_app_id := COALESCE(NULLIF(btrim(p_app_id), ''), NULLIF(btrim(v_conn.client_id), ''));
  IF v_app_id IS NULL THEN
    RAISE EXCEPTION 'financial_app_identity_required' USING ERRCODE = '22023';
  END IF;

  v_app_shop_id := public.resolve_99food_effective_app_shop_id(v_conn);
  IF v_app_shop_id IS NULL THEN
    RAISE EXCEPTION 'financial_app_shop_id_mismatch' USING ERRCODE = 'P0001';
  END IF;

  PERFORM public.assert_99food_financial_entitlements(v_conn.tenant_id, v_conn.store_id, v_now);

  v_before := jsonb_build_object(
    'financialApiAuthorized', v_conn.financial_api_authorized,
    'financialApiEnabled', v_conn.financial_api_enabled,
    'financialContractVersion', v_conn.financial_contract_version,
    'financialProviderShopId', v_conn.financial_provider_shop_id,
    'authorizedEnvironment', v_conn.financial_authorized_environment,
    'authorizedExternalStoreId', v_conn.financial_authorized_external_store_id,
    'authorizedAppId', v_conn.financial_authorized_app_id,
    'authorizedAppShopId', v_conn.financial_authorized_app_shop_id,
    'authorizedAt', v_conn.financial_api_authorized_at,
    'revokedAt', v_conn.financial_api_revoked_at
  );

  UPDATE public.integration_connections
  SET financial_api_authorized = true,
      financial_contract_version = v_contract,
      financial_provider_shop_id = COALESCE(v_shop_id, financial_provider_shop_id),
      financial_authorized_environment = v_conn.environment,
      financial_authorized_external_store_id = v_conn.external_store_id,
      financial_authorized_app_id = v_app_id,
      financial_authorized_app_shop_id = v_app_shop_id,
      financial_api_authorized_at = v_now,
      financial_api_authorized_by_platform_user_id = v_platform_user.id,
      financial_api_authorization_evidence_ref = v_evidence,
      financial_api_revoked_at = NULL,
      financial_api_revoked_by_platform_user_id = NULL,
      financial_api_revocation_reason = NULL,
      updated_at = v_now
  WHERE id = v_conn.id;

  v_after := jsonb_build_object(
    'financialApiAuthorized', true,
    'financialApiEnabled', v_conn.financial_api_enabled,
    'financialContractVersion', v_contract,
    'financialProviderShopId', COALESCE(v_shop_id, v_conn.financial_provider_shop_id),
    'authorizedEnvironment', v_conn.environment,
    'authorizedExternalStoreId', v_conn.external_store_id,
    'authorizedAppId', v_app_id,
    'authorizedAppShopId', v_app_shop_id,
    'authorizedAt', v_now,
    'externalEvidenceRef', v_evidence
  );

  INSERT INTO public.marketplace_financial_authorizations (
    tenant_id, store_id, connection_id, provider, action, contract_version,
    authorized_environment, authorized_external_store_id, authorized_app_id, authorized_app_shop_id,
    external_evidence_ref, reason, actor_platform_user_id, actor_auth_user_id,
    correlation_id, previous_state, new_state, created_at
  ) VALUES (
    v_conn.tenant_id, v_conn.store_id, v_conn.id, '99food', 'authorized', v_contract,
    v_conn.environment, v_conn.external_store_id, v_app_id, v_app_shop_id,
    v_evidence, v_reason, v_platform_user.id, p_actor_auth_user_id,
    NULLIF(btrim(p_correlation_id), ''), v_before, v_after, v_now
  );

  INSERT INTO public.platform_audit_logs (
    actor_platform_user_id, actor_user_id, actor_role,
    action, entity_type, entity_id, tenant_id, store_id,
    correlation_id, reason, before_state, after_state
  ) VALUES (
    v_platform_user.id, p_actor_auth_user_id, v_platform_user.role,
    '99food_financial.authorize', 'integration_connection', v_conn.id, v_conn.tenant_id, v_conn.store_id,
    COALESCE(NULLIF(btrim(p_correlation_id), ''), gen_random_uuid()::text),
    v_reason, v_before, v_after
  );

  RETURN jsonb_build_object(
    'connectionId', v_conn.id,
    'tenantId', v_conn.tenant_id,
    'storeId', v_conn.store_id,
    'financialApiAuthorized', true,
    'financialApiEnabled', v_conn.financial_api_enabled,
    'contractVersion', v_contract,
    'authorizedEnvironment', v_conn.environment,
    'authorizedExternalStoreId', v_conn.external_store_id,
    'authorizedAppId', v_app_id,
    'authorizedAppShopId', v_app_shop_id,
    'authorizedAt', v_now
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_authorize_99food_financial_connection(uuid, text, text, text, uuid, uuid, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_authorize_99food_financial_connection(uuid, text, text, text, uuid, uuid, text, text, text)
  TO service_role;

CREATE OR REPLACE FUNCTION public.enqueue_99food_financial_sync(
  p_tenant_id uuid,
  p_store_id uuid,
  p_connection_id uuid,
  p_trigger_source text,
  p_coalescing_key text,
  p_start_date date,
  p_end_date date,
  p_actor_user_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz;
  v_conn public.integration_connections%ROWTYPE;
  v_existing public.marketplace_financial_sync_runs%ROWTYPE;
  v_inserted public.marketplace_financial_sync_runs%ROWTYPE;
BEGIN
  IF p_trigger_source NOT IN ('manual', 'order_activity', 'scheduled') THEN
    RAISE EXCEPTION 'invalid_trigger_source' USING ERRCODE = '22023';
  END IF;
  IF p_end_date < p_start_date OR (p_end_date - p_start_date) > 31 THEN
    RAISE EXCEPTION 'invalid_sync_date_window' USING ERRCODE = '22023';
  END IF;

  -- Lock em integration_connections PRIMEIRO (FOR UPDATE evita race entre enqueue e revoke)
  SELECT * INTO v_conn
  FROM public.integration_connections
  WHERE id = p_connection_id
    AND tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND provider = '99food'
  FOR UPDATE;

  v_now := clock_timestamp();

  IF NOT FOUND THEN
    RAISE EXCEPTION 'integration_connection_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF v_conn.status <> 'connected' OR v_conn.enabled IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'authorization_not_ready' USING ERRCODE = 'P0001';
  END IF;
  IF NULLIF(btrim(v_conn.external_store_id), '') IS NULL THEN
    RAISE EXCEPTION 'app_shop_id_required' USING ERRCODE = 'P0001';
  END IF;
  IF v_conn.financial_api_enabled IS DISTINCT FROM true OR v_conn.financial_api_authorized IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'financial_authorization_required' USING ERRCODE = 'P0001';
  END IF;

  PERFORM public.assert_99food_financial_runtime_ready(p_tenant_id, p_store_id, v_conn, v_now);

  SELECT * INTO v_existing
  FROM public.marketplace_financial_sync_runs
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND connection_id = p_connection_id
    AND coalescing_key = p_coalescing_key
    AND status IN ('pending', 'processing')
  LIMIT 1
  FOR SHARE;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'coalesced', true,
      'runId', v_existing.id,
      'status', v_existing.status
    );
  END IF;

  IF p_trigger_source = 'manual' AND EXISTS (
    SELECT 1
    FROM public.marketplace_financial_sync_runs
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND connection_id = p_connection_id
      AND status = 'processing'
  ) THEN
    RAISE EXCEPTION 'financial_sync_in_progress' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.marketplace_financial_sync_runs (
    tenant_id, store_id, connection_id, provider, external_store_id,
    trigger_source, coalescing_key, start_date, end_date,
    authorized_contract_version, authorized_environment, authorized_app_id, authorized_app_shop_id,
    status, requested_by_user_id, created_at, updated_at
  ) VALUES (
    p_tenant_id, p_store_id, p_connection_id, '99food', v_conn.external_store_id,
    p_trigger_source, p_coalescing_key, p_start_date, p_end_date,
    v_conn.financial_contract_version, v_conn.environment, v_conn.financial_authorized_app_id, v_conn.financial_authorized_app_shop_id,
    'pending', p_actor_user_id, v_now, v_now
  )
  RETURNING * INTO v_inserted;

  RETURN jsonb_build_object(
    'coalesced', false,
    'runId', v_inserted.id,
    'status', v_inserted.status
  );
END;
$$;

REVOKE ALL ON FUNCTION public.enqueue_99food_financial_sync(uuid, uuid, uuid, text, text, date, date, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_99food_financial_sync(uuid, uuid, uuid, text, text, date, date, uuid)
  TO service_role;

CREATE OR REPLACE FUNCTION public.claim_99food_financial_sync_run(
  p_worker_id text,
  p_lease_seconds integer DEFAULT 120,
  p_run_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_lease_secs integer := GREATEST(30, LEAST(COALESCE(p_lease_seconds, 120), 600));
  v_cand record;
  v_conn public.integration_connections%ROWTYPE;
  v_run public.marketplace_financial_sync_runs%ROWTYPE;
  v_new_token text;
  v_dlq record;
BEGIN
  -- 1. Move leases expirados que esgotaram max_attempts para dead_letter em ordem segura de locks
  FOR v_dlq IN
    SELECT id, connection_id
    FROM public.marketplace_financial_sync_runs
    WHERE status = 'processing'
      AND lease_expires_at IS NOT NULL
      AND lease_expires_at < v_now
      AND attempt_count >= max_attempts
    ORDER BY connection_id, created_at ASC
  LOOP
    SELECT * INTO v_conn FROM public.integration_connections WHERE id = v_dlq.connection_id FOR SHARE SKIP LOCKED;
    IF NOT FOUND THEN CONTINUE; END IF;
    SELECT * INTO v_run FROM public.marketplace_financial_sync_runs WHERE id = v_dlq.id FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN CONTINUE; END IF;
    v_now := clock_timestamp();
    IF v_run.status = 'processing' AND v_run.lease_expires_at IS NOT NULL AND v_run.lease_expires_at < v_now AND v_run.attempt_count >= v_run.max_attempts THEN
      UPDATE public.marketplace_financial_sync_runs
      SET status = 'dead_letter',
          lease_token = NULL,
          lease_expires_at = NULL,
          last_error_code = COALESCE(last_error_code, 'LEASE_EXPIRED_MAX_ATTEMPTS'),
          last_error_message = COALESCE(last_error_message, 'Execução interrompida após atingir o limite máximo de tentativas.'),
          updated_at = v_now
      WHERE id = v_run.id;
    END IF;
  END LOOP;

  -- 2. Reivindica próximo job respeitando ordem estrita: connection -> sync_run
  FOR v_cand IN
    SELECT r.id, r.connection_id
    FROM public.marketplace_financial_sync_runs r
    JOIN public.integration_connections c
      ON c.id = r.connection_id
     AND c.tenant_id = r.tenant_id
     AND c.store_id = r.store_id
    WHERE c.provider = '99food'
      AND c.status = 'connected'
      AND c.enabled = true
      AND c.financial_api_enabled = true
      AND c.financial_api_authorized = true
      AND NULLIF(btrim(c.external_store_id), '') IS NOT NULL
      AND (p_run_id IS NULL OR r.id = p_run_id)
      AND (
        (r.status IN ('pending', 'failed') AND (r.next_retry_at IS NULL OR r.next_retry_at <= v_now) AND r.attempt_count < r.max_attempts)
        OR (r.status = 'processing' AND r.lease_expires_at IS NOT NULL AND r.lease_expires_at < v_now AND r.attempt_count < r.max_attempts)
      )
    ORDER BY
      CASE r.trigger_source WHEN 'manual' THEN 0 WHEN 'order_activity' THEN 1 ELSE 2 END ASC,
      r.created_at ASC
    LIMIT 20
  LOOP
    -- Lock em integration_connections ANTES de lock em marketplace_financial_sync_runs
    IF p_run_id IS NOT NULL THEN
      SELECT * INTO v_conn FROM public.integration_connections WHERE id = v_cand.connection_id FOR SHARE;
    ELSE
      SELECT * INTO v_conn FROM public.integration_connections WHERE id = v_cand.connection_id FOR SHARE SKIP LOCKED;
    END IF;
    IF NOT FOUND THEN CONTINUE; END IF;

    SELECT * INTO v_run
    FROM public.marketplace_financial_sync_runs
    WHERE id = v_cand.id
    FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN CONTINUE; END IF;

    v_now := clock_timestamp();

    BEGIN
      PERFORM public.assert_99food_financial_runtime_ready(v_run.tenant_id, v_run.store_id, v_conn, v_now);
    EXCEPTION WHEN OTHERS THEN
      CONTINUE;
    END;

    IF NOT (
      (v_run.status IN ('pending', 'failed') AND (v_run.next_retry_at IS NULL OR v_run.next_retry_at <= v_now) AND v_run.attempt_count < v_run.max_attempts)
      OR (v_run.status = 'processing' AND v_run.lease_expires_at IS NOT NULL AND v_run.lease_expires_at < v_now AND v_run.attempt_count < v_run.max_attempts)
    ) THEN
      CONTINUE;
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.marketplace_financial_sync_runs other
      WHERE other.connection_id = v_run.connection_id
        AND other.id <> v_run.id
        AND other.status = 'processing'
        AND (other.lease_expires_at IS NULL OR other.lease_expires_at >= v_now)
    ) THEN
      CONTINUE;
    END IF;

    v_new_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');

    UPDATE public.marketplace_financial_sync_runs
    SET status = 'processing',
        attempt_count = attempt_count + 1,
        worker_id = left(COALESCE(NULLIF(btrim(p_worker_id), ''), 'worker'), 80),
        lease_token = v_new_token,
        lease_expires_at = v_now + make_interval(secs => v_lease_secs),
        next_retry_at = NULL,
        authorized_contract_version = v_conn.financial_contract_version,
        authorized_environment = v_conn.environment,
        authorized_app_id = v_conn.financial_authorized_app_id,
        authorized_app_shop_id = v_conn.financial_authorized_app_shop_id,
        started_at = COALESCE(started_at, v_now),
        updated_at = v_now
    WHERE id = v_run.id
    RETURNING * INTO v_run;

    RETURN jsonb_build_object(
      'claimed', true,
      'run', jsonb_build_object(
        'id', v_run.id,
        'tenantId', v_run.tenant_id,
        'storeId', v_run.store_id,
        'connectionId', v_run.connection_id,
        'externalStoreId', v_run.external_store_id,
        'triggerSource', v_run.trigger_source,
        'startDate', v_run.start_date,
        'endDate', v_run.end_date,
        'attemptCount', v_run.attempt_count,
        'maxAttempts', v_run.max_attempts,
        'leaseToken', v_run.lease_token,
        'currentWindowIndex', v_run.current_window_index,
        'currentEndpoint', v_run.current_endpoint,
        'currentPageNo', v_run.current_page_no,
        'authorizedContractVersion', v_run.authorized_contract_version,
        'authorizedEnvironment', v_run.authorized_environment,
        'authorizedAppId', v_run.authorized_app_id,
        'authorizedAppShopId', v_run.authorized_app_shop_id,
        'billEntriesReceived', v_run.bill_entries_received,
        'billEntriesUpserted', v_run.bill_entries_upserted,
        'settlementsReceived', v_run.settlements_received,
        'settlementsUpserted', v_run.settlements_upserted
      )
    );
  END LOOP;

  RETURN jsonb_build_object('claimed', false);
END;
$$;

REVOKE ALL ON FUNCTION public.claim_99food_financial_sync_run(text, integer, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_99food_financial_sync_run(text, integer, uuid)
  TO service_role;

DROP FUNCTION IF EXISTS public.assert_99food_financial_run_active(uuid, text, text, text, text, text);
CREATE OR REPLACE FUNCTION public.assert_99food_financial_run_active(
  p_run_id uuid,
  p_lease_token text,
  p_expected_environment text DEFAULT NULL,
  p_expected_external_store_id text DEFAULT NULL,
  p_expected_app_id text DEFAULT NULL,
  p_expected_contract_version text DEFAULT NULL,
  p_expected_app_shop_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx record;
  v_conn public.integration_connections%ROWTYPE;
  v_run public.marketplace_financial_sync_runs%ROWTYPE;
BEGIN
  SELECT * INTO v_ctx FROM public._lock_99food_run_context(p_run_id, p_lease_token, false, false);
  v_conn := v_ctx.o_conn;
  v_run := v_ctx.o_run;

  IF p_expected_environment IS NOT NULL AND v_conn.environment IS DISTINCT FROM p_expected_environment THEN
    RAISE EXCEPTION 'financial_authorization_revoked' USING ERRCODE = 'P0001';
  END IF;
  IF p_expected_external_store_id IS NOT NULL AND v_conn.external_store_id IS DISTINCT FROM p_expected_external_store_id THEN
    RAISE EXCEPTION 'financial_authorization_revoked' USING ERRCODE = 'P0001';
  END IF;
  IF p_expected_app_id IS NOT NULL AND v_conn.financial_authorized_app_id IS DISTINCT FROM p_expected_app_id THEN
    RAISE EXCEPTION 'financial_authorization_revoked' USING ERRCODE = 'P0001';
  END IF;
  IF p_expected_contract_version IS NOT NULL AND v_conn.financial_contract_version IS DISTINCT FROM p_expected_contract_version THEN
    RAISE EXCEPTION 'financial_authorization_revoked' USING ERRCODE = 'P0001';
  END IF;
  IF p_expected_app_shop_id IS NOT NULL AND (
       v_conn.financial_authorized_app_shop_id IS DISTINCT FROM p_expected_app_shop_id
       OR v_run.authorized_app_shop_id IS DISTINCT FROM p_expected_app_shop_id
     ) THEN
    RAISE EXCEPTION 'financial_authorization_revoked' USING ERRCODE = 'P0001';
  END IF;

  RETURN jsonb_build_object(
    'active', true,
    'runId', v_run.id,
    'leaseExpiresAt', v_run.lease_expires_at,
    'checkedAt', v_ctx.o_now
  );
END;
$$;

REVOKE ALL ON FUNCTION public.assert_99food_financial_run_active(uuid, text, text, text, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assert_99food_financial_run_active(uuid, text, text, text, text, text, text)
  TO service_role;

-- Backfill seguro para conexões já autorizadas (ex.: Kigula Delivery em DEV)
UPDATE public.integration_connections c
SET financial_authorized_app_shop_id = public.resolve_99food_effective_app_shop_id(c)
WHERE c.provider = '99food'
  AND c.financial_api_authorized = true
  AND c.financial_authorized_app_shop_id IS NULL
  AND public.resolve_99food_effective_app_shop_id(c) IS NOT NULL;
