-- ============================================================================
-- PEDEHUB — HOTFIX OAUTH MERCADO PAGO (H1) — Migration #48 (Aditiva)
-- Tabela durável de tentativas OAuth vinculando tenant, loja, usuário,
-- ambiente (production/sandbox), state_hash, PKCE, expiração e diagnóstico.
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
  code_verifier_enc text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'processing', 'succeeded', 'failed', 'expired')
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
      'blocked'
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

COMMIT;
