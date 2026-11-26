-- ============================================================================
-- PEDEHUB — HOTFIX OAUTH MERCADO PAGO (H1) — Migration #48 (Aditiva)
-- Tabela durável de tentativas OAuth vinculando tenant, loja, usuário,
-- ambiente (production/sandbox), state_hash, PKCE, expiração, geração
-- monotônica, serialização por pg_advisory_xact_lock e RPCs SECURITY DEFINER.
-- ============================================================================

BEGIN;

ALTER TABLE public.payment_provider_accounts
  ADD COLUMN IF NOT EXISTS oauth_generation bigint NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS public.payment_oauth_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  store_id uuid NOT NULL,
  actor_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  provider_code text NOT NULL DEFAULT 'mercado_pago' CHECK (
    char_length(provider_code) BETWEEN 2 AND 40
    AND provider_code ~ '^[a-z][a-z0-9_]*$'
  ),
  environment text NOT NULL CHECK (environment IN ('sandbox', 'production')),
  attempt_generation bigint NOT NULL DEFAULT 1,
  state_hash text NOT NULL UNIQUE,
  code_verifier_enc text NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'processing', 'succeeded', 'failed', 'expired', 'superseded')
  ),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz NULL,
  completed_at timestamptz NULL,
  error_category text NULL CHECK (
    error_category IS NULL OR error_category IN (
      'credentials',
      'pkce',
      'redirect_uri',
      'token_exchange',
      'identity',
      'environment',
      'persistence',
      'replay',
      'expired',
      'blocked',
      'revoked',
      'superseded'
    )
  ),
  error_code text NULL,
  error_message text NULL,
  external_account_id text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_payment_oauth_attempts_scope
  ON public.payment_oauth_attempts (tenant_id, store_id, provider_code, environment, attempt_generation DESC, created_at DESC);

ALTER TABLE public.payment_oauth_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.payment_oauth_attempts FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.payment_oauth_attempts TO service_role;

CREATE OR REPLACE FUNCTION public.start_mercado_pago_oauth_attempt(
  p_tenant_id uuid,
  p_store_id uuid,
  p_actor_user_id uuid,
  p_provider_code text,
  p_environment text,
  p_state_hash text,
  p_code_verifier_enc text,
  p_encryption_key_id text,
  p_expires_at timestamptz
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_account public.payment_provider_accounts%ROWTYPE;
  v_gen bigint;
  v_attempt_id uuid;
  v_now timestamptz := now();
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtextextended(p_tenant_id::text || ':' || p_store_id::text || ':' || p_provider_code || ':' || p_environment, 0)
  );

  SELECT * INTO v_account
  FROM public.payment_provider_accounts
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND provider_code = p_provider_code
    AND environment = p_environment
  FOR UPDATE;

  IF FOUND THEN
    IF COALESCE(v_account.emergency_blocked, false) = true THEN
      RAISE EXCEPTION 'emergency_blocked' USING ERRCODE = 'P0001';
    END IF;
    v_gen := GREATEST(COALESCE(v_account.oauth_generation, 0), 0) + 1;

    UPDATE public.payment_provider_accounts
    SET auth_status = CASE WHEN auth_status = 'authorized' THEN 'authorized' ELSE 'pending' END,
        oauth_state_hash = p_state_hash,
        oauth_code_verifier_enc = p_code_verifier_enc,
        oauth_state_expires_at = p_expires_at,
        encryption_key_id = p_encryption_key_id,
        oauth_generation = v_gen,
        updated_at = v_now
    WHERE id = v_account.id;
  ELSE
    SELECT COALESCE(MAX(attempt_generation), 0) + 1 INTO v_gen
    FROM public.payment_oauth_attempts
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND provider_code = p_provider_code
      AND environment = p_environment;

    INSERT INTO public.payment_provider_accounts (
      tenant_id, store_id, provider_code, environment,
      auth_status, oauth_state_hash, oauth_code_verifier_enc,
      oauth_state_expires_at, encryption_key_id, oauth_generation,
      created_at, updated_at
    ) VALUES (
      p_tenant_id, p_store_id, p_provider_code, p_environment,
      'pending', p_state_hash, p_code_verifier_enc,
      p_expires_at, p_encryption_key_id, v_gen,
      v_now, v_now
    );
  END IF;

  UPDATE public.payment_oauth_attempts
  SET status = 'superseded',
      code_verifier_enc = NULL,
      error_category = 'superseded',
      error_code = 'oauth_attempt_superseded',
      error_message = 'Tentativa OAuth substituída por uma nova autorização.',
      completed_at = v_now,
      updated_at = v_now
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND provider_code = p_provider_code
    AND environment = p_environment
    AND status = 'pending';

  INSERT INTO public.payment_oauth_attempts (
    tenant_id, store_id, actor_user_id, provider_code, environment,
    attempt_generation, state_hash, code_verifier_enc, status, expires_at,
    created_at, updated_at
  ) VALUES (
    p_tenant_id, p_store_id, p_actor_user_id, p_provider_code, p_environment,
    v_gen, p_state_hash, p_code_verifier_enc, 'pending', p_expires_at,
    v_now, v_now
  )
  RETURNING id INTO v_attempt_id;

  RETURN jsonb_build_object(
    'attemptId', v_attempt_id,
    'generation', v_gen
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.fail_mercado_pago_oauth_attempt(
  p_attempt_id uuid,
  p_error_category text,
  p_error_code text,
  p_error_message text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_attempt public.payment_oauth_attempts%ROWTYPE;
  v_account public.payment_provider_accounts%ROWTYPE;
  v_newer_exists boolean := false;
  v_now timestamptz := now();
BEGIN
  SELECT * INTO v_attempt
  FROM public.payment_oauth_attempts
  WHERE id = p_attempt_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'oauth_attempt_not_found' USING ERRCODE = 'P0002';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(v_attempt.tenant_id::text || ':' || v_attempt.store_id::text || ':' || v_attempt.provider_code || ':' || v_attempt.environment, 0)
  );

  SELECT * INTO v_attempt
  FROM public.payment_oauth_attempts
  WHERE id = p_attempt_id
  FOR UPDATE;

  -- Nunca sobrescreve estado terminal (succeeded, failed, expired, superseded)
  IF v_attempt.status IN ('succeeded', 'failed', 'expired', 'superseded') THEN
    IF v_attempt.code_verifier_enc IS NOT NULL THEN
      UPDATE public.payment_oauth_attempts
      SET code_verifier_enc = NULL, updated_at = v_now
      WHERE id = v_attempt.id;
    END IF;
    RETURN jsonb_build_object('updated', false, 'status', v_attempt.status);
  END IF;

  UPDATE public.payment_oauth_attempts
  SET status = 'failed',
      code_verifier_enc = NULL,
      error_category = p_error_category,
      error_code = p_error_code,
      error_message = p_error_message,
      completed_at = v_now,
      updated_at = v_now
  WHERE id = v_attempt.id;

  SELECT EXISTS (
    SELECT 1
    FROM public.payment_oauth_attempts
    WHERE tenant_id = v_attempt.tenant_id
      AND store_id = v_attempt.store_id
      AND provider_code = v_attempt.provider_code
      AND environment = v_attempt.environment
      AND id <> v_attempt.id
      AND attempt_generation > v_attempt.attempt_generation
  ) INTO v_newer_exists;

  SELECT * INTO v_account
  FROM public.payment_provider_accounts
  WHERE tenant_id = v_attempt.tenant_id
    AND store_id = v_attempt.store_id
    AND provider_code = v_attempt.provider_code
    AND environment = v_attempt.environment
  FOR UPDATE;

  IF FOUND THEN
    -- Limpa campos legados SOMENTE se ainda pertencerem a esta tentativa
    IF v_account.oauth_state_hash = v_attempt.state_hash THEN
      UPDATE public.payment_provider_accounts
      SET oauth_state_hash = NULL,
          oauth_code_verifier_enc = NULL,
          oauth_state_expires_at = NULL,
          updated_at = v_now
      WHERE id = v_account.id;
    END IF;

    -- Só registra diagnóstico na conta se não houver geração mais nova e a conta não estiver revogada
    IF NOT v_newer_exists
       AND COALESCE(v_account.oauth_generation, 0) <= v_attempt.attempt_generation
       AND v_account.auth_status <> 'revoked'
       AND (v_account.revoked_at IS NULL OR v_account.revoked_at < v_attempt.created_at) THEN
      UPDATE public.payment_provider_accounts
      SET auth_status = CASE WHEN auth_status = 'authorized' THEN 'authorized' ELSE 'error' END,
          last_error_code = p_error_code,
          last_error_message = p_error_message,
          updated_at = v_now
      WHERE id = v_account.id;
    END IF;
  END IF;

  RETURN jsonb_build_object('updated', true, 'status', 'failed');
END;
$$;

CREATE OR REPLACE FUNCTION public.expire_mercado_pago_oauth_attempt(
  p_attempt_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_attempt public.payment_oauth_attempts%ROWTYPE;
  v_now timestamptz := now();
BEGIN
  SELECT * INTO v_attempt
  FROM public.payment_oauth_attempts
  WHERE id = p_attempt_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'oauth_attempt_not_found' USING ERRCODE = 'P0002';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(v_attempt.tenant_id::text || ':' || v_attempt.store_id::text || ':' || v_attempt.provider_code || ':' || v_attempt.environment, 0)
  );

  SELECT * INTO v_attempt
  FROM public.payment_oauth_attempts
  WHERE id = p_attempt_id
  FOR UPDATE;

  IF v_attempt.status <> 'pending' THEN
    RETURN jsonb_build_object('expired', false, 'status', v_attempt.status);
  END IF;

  UPDATE public.payment_oauth_attempts
  SET status = 'expired',
      code_verifier_enc = NULL,
      error_category = 'expired',
      error_code = 'oauth_state_expired',
      error_message = 'Estado OAuth expirado. Inicie a autorização novamente.',
      completed_at = v_now,
      updated_at = v_now
  WHERE id = v_attempt.id;

  UPDATE public.payment_provider_accounts
  SET oauth_state_hash = NULL,
      oauth_code_verifier_enc = NULL,
      oauth_state_expires_at = NULL,
      updated_at = v_now
  WHERE tenant_id = v_attempt.tenant_id
    AND store_id = v_attempt.store_id
    AND provider_code = v_attempt.provider_code
    AND environment = v_attempt.environment
    AND oauth_state_hash = v_attempt.state_hash;

  RETURN jsonb_build_object('expired', true, 'status', 'expired');
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_mercado_pago_oauth_attempt(
  p_attempt_id uuid,
  p_external_account_id text,
  p_verified_live_mode boolean,
  p_external_public_key text,
  p_oauth_access_token_enc text,
  p_oauth_refresh_token_enc text,
  p_encryption_key_id text,
  p_token_expires_at timestamptz,
  p_refresh_token_expires_at timestamptz,
  p_oauth_scopes text[]
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_attempt public.payment_oauth_attempts%ROWTYPE;
  v_account public.payment_provider_accounts%ROWTYPE;
  v_newer_id uuid;
  v_now timestamptz := now();
BEGIN
  SELECT * INTO v_attempt
  FROM public.payment_oauth_attempts
  WHERE id = p_attempt_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'oauth_attempt_not_found' USING ERRCODE = 'P0002';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(v_attempt.tenant_id::text || ':' || v_attempt.store_id::text || ':' || v_attempt.provider_code || ':' || v_attempt.environment, 0)
  );

  SELECT * INTO v_attempt
  FROM public.payment_oauth_attempts
  WHERE id = p_attempt_id
  FOR UPDATE;

  IF v_attempt.status <> 'processing' THEN
    RETURN jsonb_build_object('ok', false, 'reason', v_attempt.status);
  END IF;

  SELECT * INTO v_account
  FROM public.payment_provider_accounts
  WHERE tenant_id = v_attempt.tenant_id
    AND store_id = v_attempt.store_id
    AND provider_code = v_attempt.provider_code
    AND environment = v_attempt.environment
  FOR UPDATE;

  -- Fencing: nenhuma tentativa/geração mais recente no mesmo escopo pode ser sobrescrita
  SELECT id INTO v_newer_id
  FROM public.payment_oauth_attempts
  WHERE tenant_id = v_attempt.tenant_id
    AND store_id = v_attempt.store_id
    AND provider_code = v_attempt.provider_code
    AND environment = v_attempt.environment
    AND id <> v_attempt.id
    AND attempt_generation > v_attempt.attempt_generation
  ORDER BY attempt_generation DESC
  LIMIT 1;

  IF v_newer_id IS NOT NULL OR (v_account.id IS NOT NULL AND COALESCE(v_account.oauth_generation, 0) > v_attempt.attempt_generation) THEN
    UPDATE public.payment_oauth_attempts
    SET status = 'superseded',
        code_verifier_enc = NULL,
        error_category = 'superseded',
        error_code = 'oauth_attempt_superseded',
        error_message = 'Tentativa OAuth substituída por uma autorização mais recente.',
        completed_at = v_now,
        updated_at = v_now
    WHERE id = v_attempt.id;

    IF v_account.id IS NOT NULL AND v_account.oauth_state_hash = v_attempt.state_hash THEN
      UPDATE public.payment_provider_accounts
      SET oauth_state_hash = NULL,
          oauth_code_verifier_enc = NULL,
          oauth_state_expires_at = NULL,
          updated_at = v_now
      WHERE id = v_account.id;
    END IF;

    RETURN jsonb_build_object('ok', false, 'reason', 'superseded');
  END IF;

  IF v_account.id IS NOT NULL THEN
    IF COALESCE(v_account.emergency_blocked, false) = true THEN
      UPDATE public.payment_oauth_attempts
      SET status = 'failed',
          code_verifier_enc = NULL,
          error_category = 'blocked',
          error_code = 'emergency_blocked',
          error_message = 'Conta bloqueada emergencialmente pela plataforma.',
          completed_at = v_now,
          updated_at = v_now
      WHERE id = v_attempt.id;

      RETURN jsonb_build_object('ok', false, 'reason', 'blocked');
    END IF;

    IF (v_account.revoked_at IS NOT NULL AND v_account.revoked_at >= v_attempt.created_at)
       OR (v_account.auth_status = 'revoked' AND v_account.updated_at >= v_attempt.created_at) THEN
      UPDATE public.payment_oauth_attempts
      SET status = 'failed',
          code_verifier_enc = NULL,
          error_category = 'revoked',
          error_code = 'account_revoked_during_oauth',
          error_message = 'Conta desconectada/revogada durante o processamento OAuth.',
          completed_at = v_now,
          updated_at = v_now
      WHERE id = v_attempt.id;

      RETURN jsonb_build_object('ok', false, 'reason', 'revoked');
    END IF;

    UPDATE public.payment_provider_accounts
    SET auth_status = 'authorized',
        refresh_state = 'idle',
        refresh_lease_token = NULL,
        refresh_lease_until = NULL,
        external_account_id = p_external_account_id,
        verified_live_mode = p_verified_live_mode,
        external_public_key = p_external_public_key,
        oauth_access_token_enc = p_oauth_access_token_enc,
        oauth_refresh_token_enc = p_oauth_refresh_token_enc,
        encryption_key_id = p_encryption_key_id,
        token_expires_at = p_token_expires_at,
        refresh_token_expires_at = p_refresh_token_expires_at,
        oauth_scopes = COALESCE(p_oauth_scopes, '{}'::text[]),
        oauth_state_hash = NULL,
        oauth_code_verifier_enc = NULL,
        oauth_state_expires_at = NULL,
        authorized_at = v_now,
        revoked_at = NULL,
        last_error_code = NULL,
        last_error_message = NULL,
        updated_at = v_now
    WHERE id = v_account.id;
  ELSE
    INSERT INTO public.payment_provider_accounts (
      tenant_id,
      store_id,
      provider_code,
      environment,
      oauth_generation,
      auth_status,
      refresh_state,
      external_account_id,
      verified_live_mode,
      external_public_key,
      oauth_access_token_enc,
      oauth_refresh_token_enc,
      encryption_key_id,
      token_expires_at,
      refresh_token_expires_at,
      oauth_scopes,
      authorized_at,
      created_at,
      updated_at
    ) VALUES (
      v_attempt.tenant_id,
      v_attempt.store_id,
      v_attempt.provider_code,
      v_attempt.environment,
      v_attempt.attempt_generation,
      'authorized',
      'idle',
      p_external_account_id,
      p_verified_live_mode,
      p_external_public_key,
      p_oauth_access_token_enc,
      p_oauth_refresh_token_enc,
      p_encryption_key_id,
      p_token_expires_at,
      p_refresh_token_expires_at,
      COALESCE(p_oauth_scopes, '{}'::text[]),
      v_now,
      v_now,
      v_now
    );
  END IF;

  UPDATE public.payment_oauth_attempts
  SET status = 'succeeded',
      code_verifier_enc = NULL,
      external_account_id = p_external_account_id,
      completed_at = v_now,
      updated_at = v_now
  WHERE id = v_attempt.id;

  RETURN jsonb_build_object(
    'ok', true,
    'attemptId', v_attempt.id,
    'externalAccountId', p_external_account_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.start_mercado_pago_oauth_attempt(
  uuid, uuid, uuid, text, text, text, text, text, timestamptz
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.start_mercado_pago_oauth_attempt(
  uuid, uuid, uuid, text, text, text, text, text, timestamptz
) TO service_role;

REVOKE ALL ON FUNCTION public.fail_mercado_pago_oauth_attempt(
  uuid, text, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fail_mercado_pago_oauth_attempt(
  uuid, text, text, text
) TO service_role;

REVOKE ALL ON FUNCTION public.expire_mercado_pago_oauth_attempt(
  uuid
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_mercado_pago_oauth_attempt(
  uuid
) TO service_role;

REVOKE ALL ON FUNCTION public.complete_mercado_pago_oauth_attempt(
  uuid, text, boolean, text, text, text, text, timestamptz, timestamptz, text[]
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_mercado_pago_oauth_attempt(
  uuid, text, boolean, text, text, text, text, timestamptz, timestamptz, text[]
) TO service_role;

COMMIT;
