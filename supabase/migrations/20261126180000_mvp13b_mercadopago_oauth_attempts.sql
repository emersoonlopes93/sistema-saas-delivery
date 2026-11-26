-- ============================================================================
-- PEDEHUB — HOTFIX OAUTH MERCADO PAGO (H1) — Migration #48 (Aditiva)
-- Tabela durável de tentativas OAuth vinculando tenant, loja, usuário,
-- ambiente (production/sandbox), state_hash, PKCE, expiração, fencing e
-- persistência transacional via RPC SECURITY DEFINER.
-- ============================================================================

BEGIN;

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
  ON public.payment_oauth_attempts (tenant_id, store_id, provider_code, environment, created_at DESC);

ALTER TABLE public.payment_oauth_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.payment_oauth_attempts FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.payment_oauth_attempts TO service_role;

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
  WHERE id = p_attempt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'oauth_attempt_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF v_attempt.status <> 'processing' THEN
    RAISE EXCEPTION 'oauth_attempt_not_processing:%', v_attempt.status USING ERRCODE = 'P0001';
  END IF;

  -- Fencing: nenhuma tentativa mais recente no mesmo escopo pode ser sobrescrita
  SELECT id INTO v_newer_id
  FROM public.payment_oauth_attempts
  WHERE tenant_id = v_attempt.tenant_id
    AND store_id = v_attempt.store_id
    AND provider_code = v_attempt.provider_code
    AND environment = v_attempt.environment
    AND id <> v_attempt.id
    AND created_at > v_attempt.created_at
  ORDER BY created_at DESC
  LIMIT 1;

  IF v_newer_id IS NOT NULL THEN
    UPDATE public.payment_oauth_attempts
    SET status = 'superseded',
        code_verifier_enc = NULL,
        error_category = 'superseded',
        error_code = 'oauth_attempt_superseded',
        error_message = 'Tentativa OAuth substituída por uma autorização mais recente.',
        completed_at = v_now,
        updated_at = v_now
    WHERE id = v_attempt.id;

    RETURN jsonb_build_object('ok', false, 'reason', 'superseded');
  END IF;

  -- Lock na conta do provedor no escopo exato (loja ou tenant)
  SELECT * INTO v_account
  FROM public.payment_provider_accounts
  WHERE tenant_id = v_attempt.tenant_id
    AND store_id = v_attempt.store_id
    AND provider_code = v_attempt.provider_code
    AND environment = v_attempt.environment
  FOR UPDATE;

  IF FOUND THEN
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

REVOKE ALL ON FUNCTION public.complete_mercado_pago_oauth_attempt(
  uuid, text, boolean, text, text, text, text, timestamptz, timestamptz, text[]
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_mercado_pago_oauth_attempt(
  uuid, text, boolean, text, text, text, text, timestamptz, timestamptz, text[]
) TO service_role;

COMMIT;
