-- MVP-16D: Storefront Profissional, White-label por Loja e Portal do Consumidor
-- Migration #54 endurecida (PR #57). Preserva integralmente migrations #1..#53.
-- Todas as tabelas possuem RLS habilitada e acesso direto revogado para anon/authenticated/PUBLIC.

BEGIN;

-- ============================================================================
-- 1. Bucket público exclusivo para assets publicados de branding (white-label)
--    Buckets sensíveis (catalog-images, support-attachments) permanecem privados.
-- ============================================================================
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'store-branding',
  'store-branding',
  true,
  5242880,
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO NOTHING;

DO $$
BEGIN
  IF pg_catalog.to_regclass('storage.objects') IS NOT NULL THEN
    DROP POLICY IF EXISTS "store_branding_public_read_only" ON storage.objects;
    DROP POLICY IF EXISTS "store_branding_public_select" ON storage.objects;
    DROP POLICY IF EXISTS "store_branding_authenticated_insert" ON storage.objects;
    DROP POLICY IF EXISTS "store_branding_authenticated_update" ON storage.objects;
    DROP POLICY IF EXISTS "store_branding_authenticated_delete" ON storage.objects;
    DROP POLICY IF EXISTS "Public read store-branding" ON storage.objects;

    -- Escrita/exclusão exclusivamente via backend (service_role). Apenas leitura pública do bucket público.
    CREATE POLICY "store_branding_public_read_only"
      ON storage.objects
      FOR SELECT
      TO public
      USING (bucket_id = 'store-branding');
  END IF;
END
$$;

-- ============================================================================
-- 2. Identidade visual (white-label) por loja + fila durável de limpeza
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.store_branding (
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  display_name text NULL CHECK (display_name IS NULL OR pg_catalog.char_length(display_name) BETWEEN 2 AND 80),
  description text NULL CHECK (description IS NULL OR pg_catalog.char_length(description) <= 400),
  logo_path text NULL,
  cover_path text NULL,
  app_icon_path text NULL,
  app_icon_mime text NULL CHECK (app_icon_mime IS NULL OR app_icon_mime IN ('image/png', 'image/jpeg', 'image/webp')),
  share_image_path text NULL,
  pwa_icon_192_path text NULL,
  pwa_icon_512_path text NULL,
  pwa_icon_maskable_path text NULL,
  pwa_icon_apple_path text NULL,
  primary_color text NULL CHECK (primary_color IS NULL OR primary_color ~ '^#[0-9a-fA-F]{6}$'),
  accent_color text NULL CHECK (accent_color IS NULL OR accent_color ~ '^#[0-9a-fA-F]{6}$'),
  background_color text NULL CHECK (background_color IS NULL OR background_color ~ '^#[0-9a-fA-F]{6}$'),
  surface_color text NULL CHECK (surface_color IS NULL OR surface_color ~ '^#[0-9a-fA-F]{6}$'),
  text_color text NULL CHECK (text_color IS NULL OR text_color ~ '^#[0-9a-fA-F]{6}$'),
  updated_by_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  PRIMARY KEY (tenant_id, store_id),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE
);

CREATE OR REPLACE TRIGGER trigger_store_branding_updated_at
  BEFORE UPDATE ON public.store_branding
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

ALTER TABLE public.store_branding ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.store_branding FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.store_branding TO service_role;

CREATE TABLE IF NOT EXISTS public.store_branding_cleanup (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  object_path text NOT NULL UNIQUE,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'completed', 'failed')),
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  last_error text NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS store_branding_cleanup_pending_idx
  ON public.store_branding_cleanup (state, next_attempt_at, tenant_id, store_id);

CREATE OR REPLACE TRIGGER trigger_store_branding_cleanup_updated_at
  BEFORE UPDATE ON public.store_branding_cleanup
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

ALTER TABLE public.store_branding_cleanup ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.store_branding_cleanup FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.store_branding_cleanup TO service_role;

-- ============================================================================
-- 3. Identidade autenticada do consumidor (estritamente isolada da operação)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.consumer_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_user_id uuid NULL UNIQUE REFERENCES auth.users(id) ON DELETE SET NULL,
  full_name text NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(full_name)) BETWEEN 2 AND 160),
  email text NOT NULL,
  phone text NULL CHECK (phone IS NULL OR phone ~ '^[0-9]{10,13}$'),
  phone_verified boolean NOT NULL DEFAULT false,
  email_verified boolean NOT NULL DEFAULT false,
  marketing_opt_in boolean NOT NULL DEFAULT false,
  whatsapp_opt_in boolean NOT NULL DEFAULT false,
  push_opt_in boolean NOT NULL DEFAULT false,
  privacy_accepted_at timestamptz NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'deleted')),
  session_revoked_after timestamptz NULL,
  recovery_session_id uuid NULL,
  recovery_authorized_until timestamptz NULL,
  deactivated_at timestamptz NULL,
  anonymized_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS consumer_accounts_status_idx
  ON public.consumer_accounts (status, auth_user_id)
  WHERE auth_user_id IS NOT NULL;

CREATE OR REPLACE TRIGGER trigger_consumer_accounts_updated_at
  BEFORE UPDATE ON public.consumer_accounts
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

ALTER TABLE public.consumer_accounts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.consumer_accounts FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.consumer_accounts TO service_role;

-- Classificação durável de identidades (sobrevive a falhas parciais e à remoção em auth.users)
CREATE TABLE IF NOT EXISTS public.identity_classifications (
  auth_user_id uuid PRIMARY KEY,
  identity_kind text NOT NULL CHECK (identity_kind IN ('consumer', 'operational', 'platform')),
  consumer_account_id uuid NULL REFERENCES public.consumer_accounts(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'pending_deletion', 'deleted')),
  auth_deleted_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS identity_classifications_consumer_idx
  ON public.identity_classifications (consumer_account_id)
  WHERE consumer_account_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS identity_classifications_kind_status_idx
  ON public.identity_classifications (identity_kind, status);

CREATE OR REPLACE TRIGGER trigger_identity_classifications_updated_at
  BEFORE UPDATE ON public.identity_classifications
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

ALTER TABLE public.identity_classifications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.identity_classifications FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.identity_classifications TO service_role;

INSERT INTO public.identity_classifications (auth_user_id, identity_kind, status)
SELECT pu.user_id, 'platform', CASE WHEN pu.status = 'revoked' THEN 'deleted' ELSE 'active' END
FROM public.platform_users pu
ON CONFLICT (auth_user_id) DO NOTHING;

INSERT INTO public.identity_classifications (auth_user_id, identity_kind, status)
SELECT u.user_id, 'operational', 'active'
FROM (
  SELECT user_id FROM public.tenant_memberships
  UNION
  SELECT user_id FROM public.store_memberships
) u
ON CONFLICT (auth_user_id) DO NOTHING;

-- Revogação durável de sessões locais em public.* (independe de permissão UPDATE em auth.*)
CREATE TABLE IF NOT EXISTS public.consumer_revoked_sessions (
  session_id uuid PRIMARY KEY,
  auth_user_id uuid NOT NULL,
  reason text NOT NULL DEFAULT 'logout_local',
  revoked_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS consumer_revoked_sessions_user_idx
  ON public.consumer_revoked_sessions (auth_user_id, revoked_at DESC);

ALTER TABLE public.consumer_revoked_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.consumer_revoked_sessions FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.consumer_revoked_sessions TO service_role;

-- Coordenação stateless de refresh concorrente entre abas/instâncias serverless
CREATE TABLE IF NOT EXISTS public.consumer_refresh_grace (
  token_hash text PRIMARY KEY,
  owner_id text NOT NULL,
  generation bigint NOT NULL DEFAULT 1 CHECK (generation >= 1),
  auth_user_id uuid NULL,
  auth_session_id uuid NULL,
  state text NOT NULL CHECK (state IN ('in_flight', 'completed', 'revoked')),
  lease_until timestamptz NOT NULL,
  encrypted_payload text NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS consumer_refresh_grace_user_idx
  ON public.consumer_refresh_grace (auth_user_id, expires_at)
  WHERE auth_user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS consumer_refresh_grace_expires_idx
  ON public.consumer_refresh_grace (expires_at);

CREATE OR REPLACE TRIGGER trigger_consumer_refresh_grace_updated_at
  BEFORE UPDATE ON public.consumer_refresh_grace
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

ALTER TABLE public.consumer_refresh_grace ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.consumer_refresh_grace FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.consumer_refresh_grace TO service_role;

-- Fencing durável de geração e identidade de sessão do BFF por navegador (serverless-safe, sem localStorage)
CREATE TABLE IF NOT EXISTS public.consumer_bff_jars (
  jar_id uuid PRIMARY KEY,
  generation bigint NOT NULL DEFAULT 1 CHECK (generation >= 1),
  active_consumer_id uuid NULL,
  active_session_id uuid NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS consumer_bff_jars_expires_idx
  ON public.consumer_bff_jars (expires_at);

CREATE OR REPLACE TRIGGER trigger_consumer_bff_jars_updated_at
  BEFORE UPDATE ON public.consumer_bff_jars
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

ALTER TABLE public.consumer_bff_jars ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.consumer_bff_jars FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.consumer_bff_jars TO service_role;

-- Intenção durável de cadastro no portal (comprova consentimento e tentativa explícita para recuperação idempotente)
CREATE TABLE IF NOT EXISTS public.consumer_signup_intents (
  auth_user_id uuid PRIMARY KEY,
  email text NOT NULL,
  full_name text NOT NULL CHECK (length(pg_catalog.btrim(full_name)) BETWEEN 2 AND 160),
  phone text NULL,
  marketing_opt_in boolean NOT NULL DEFAULT false,
  whatsapp_opt_in boolean NOT NULL DEFAULT false,
  push_opt_in boolean NOT NULL DEFAULT false,
  privacy_accepted_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS consumer_signup_intents_expires_idx
  ON public.consumer_signup_intents (expires_at)
  WHERE consumed_at IS NULL;

CREATE OR REPLACE TRIGGER trigger_consumer_signup_intents_updated_at
  BEFORE UPDATE ON public.consumer_signup_intents
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

ALTER TABLE public.consumer_signup_intents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.consumer_signup_intents FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.consumer_signup_intents TO service_role;

-- ============================================================================
-- 4. Endereços salvos do consumidor
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.consumer_addresses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  consumer_account_id uuid NOT NULL REFERENCES public.consumer_accounts(id) ON DELETE CASCADE,
  label text NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(label)) BETWEEN 1 AND 60),
  zip_code text NOT NULL CHECK (zip_code ~ '^[0-9]{8}$'),
  street text NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(street)) BETWEEN 2 AND 160),
  number text NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(number)) BETWEEN 1 AND 30),
  complement text NULL CHECK (complement IS NULL OR pg_catalog.char_length(complement) <= 100),
  neighborhood text NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(neighborhood)) BETWEEN 2 AND 100),
  city text NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(city)) BETWEEN 2 AND 100),
  state text NOT NULL CHECK (state ~ '^[A-Z]{2}$'),
  reference text NULL CHECK (reference IS NULL OR pg_catalog.char_length(reference) <= 250),
  is_default boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS consumer_addresses_account_idx
  ON public.consumer_addresses (consumer_account_id, is_default DESC, updated_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS consumer_addresses_one_default_uniq
  ON public.consumer_addresses (consumer_account_id)
  WHERE is_default = true;

CREATE OR REPLACE TRIGGER trigger_consumer_addresses_updated_at
  BEFORE UPDATE ON public.consumer_addresses
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

ALTER TABLE public.consumer_addresses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.consumer_addresses FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.consumer_addresses TO service_role;

-- ============================================================================
-- 5. Favoritos do consumidor (estritamente isolados por tenant e loja)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.consumer_favorites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  consumer_account_id uuid NOT NULL REFERENCES public.consumer_accounts(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  product_id uuid NOT NULL REFERENCES public.catalog_products(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  UNIQUE (consumer_account_id, tenant_id, store_id, product_id)
);

CREATE INDEX IF NOT EXISTS consumer_favorites_lookup_idx
  ON public.consumer_favorites (consumer_account_id, tenant_id, store_id, created_at DESC);

CREATE INDEX IF NOT EXISTS consumer_favorites_product_idx
  ON public.consumer_favorites (product_id);

ALTER TABLE public.consumer_favorites ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.consumer_favorites FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.consumer_favorites TO service_role;

-- ============================================================================
-- 6. Avaliações de pedidos (1 por pedido entregue pertencente ao consumidor)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.consumer_order_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  order_id uuid NOT NULL UNIQUE,
  consumer_account_id uuid NOT NULL REFERENCES public.consumer_accounts(id) ON DELETE RESTRICT,
  rating integer NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment text NULL CHECK (comment IS NULL OR pg_catalog.char_length(comment) <= 500),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  FOREIGN KEY (tenant_id, store_id, order_id) REFERENCES public.orders(tenant_id, store_id, id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS consumer_order_reviews_store_idx
  ON public.consumer_order_reviews (tenant_id, store_id, created_at DESC);

CREATE INDEX IF NOT EXISTS consumer_order_reviews_consumer_idx
  ON public.consumer_order_reviews (consumer_account_id, created_at DESC);

CREATE OR REPLACE TRIGGER trigger_consumer_order_reviews_updated_at
  BEFORE UPDATE ON public.consumer_order_reviews
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

ALTER TABLE public.consumer_order_reviews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.consumer_order_reviews FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.consumer_order_reviews TO service_role;

-- ============================================================================
-- 7. Solicitações de pós-venda / cancelamento / suporte do consumidor à loja
--    Preservam integridade histórica via ON DELETE RESTRICT em conta e pedido.
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.consumer_after_sales_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  consumer_account_id uuid NOT NULL REFERENCES public.consumer_accounts(id) ON DELETE RESTRICT,
  order_id uuid NULL,
  request_type text NOT NULL CHECK (request_type IN ('cancellation_request', 'support', 'refund_inquiry')),
  subject text NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(subject)) BETWEEN 2 AND 120),
  message text NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(message)) BETWEEN 5 AND 1000),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_review', 'resolved', 'rejected')),
  merchant_response text NULL CHECK (merchant_response IS NULL OR pg_catalog.char_length(merchant_response) <= 1000),
  resolved_by_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  resolved_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, store_id, order_id) REFERENCES public.orders(tenant_id, store_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS consumer_after_sales_open_cancel_uniq
  ON public.consumer_after_sales_requests (order_id)
  WHERE request_type = 'cancellation_request'
    AND status IN ('open', 'in_review')
    AND order_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS consumer_after_sales_store_idx
  ON public.consumer_after_sales_requests (tenant_id, store_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS consumer_after_sales_consumer_idx
  ON public.consumer_after_sales_requests (consumer_account_id, tenant_id, store_id, created_at DESC);

CREATE OR REPLACE TRIGGER trigger_consumer_after_sales_requests_updated_at
  BEFORE UPDATE ON public.consumer_after_sales_requests
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

ALTER TABLE public.consumer_after_sales_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.consumer_after_sales_requests FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.consumer_after_sales_requests TO service_role;

-- ============================================================================
-- 8. Evolução aditiva em public.customers e public.orders
--    ON DELETE RESTRICT preserva propriedade histórica, evita colisão com índice
--    parcial de visitantes e impede pedido já vinculado voltar a ser claimable.
-- ============================================================================
ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS consumer_account_id uuid NULL REFERENCES public.consumer_accounts(id) ON DELETE RESTRICT;

ALTER TABLE public.customers
  DROP CONSTRAINT IF EXISTS customers_tenant_id_phone_key;

CREATE UNIQUE INDEX IF NOT EXISTS customers_guest_tenant_phone_uniq
  ON public.customers (tenant_id, phone)
  WHERE consumer_account_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS customers_consumer_tenant_uniq
  ON public.customers (tenant_id, consumer_account_id)
  WHERE consumer_account_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS customers_consumer_account_idx
  ON public.customers (consumer_account_id)
  WHERE consumer_account_id IS NOT NULL;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS consumer_account_id uuid NULL REFERENCES public.consumer_accounts(id) ON DELETE RESTRICT;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS claimed_at timestamptz NULL;

CREATE INDEX IF NOT EXISTS orders_consumer_store_created_idx
  ON public.orders (tenant_id, store_id, consumer_account_id, created_at DESC)
  WHERE consumer_account_id IS NOT NULL;

-- ============================================================================
-- 9. Separação de identidades e validação de sessão (fail-closed)
--    Não confia em user_metadata/raw_user_meta_data como autoridade de segurança.
-- ============================================================================

-- 9.1 Elegibilidade operacional: bloqueia qualquer identidade classificada ou cadastrada como consumidor
CREATE OR REPLACE FUNCTION public.is_operational_user_eligible(
  p_auth_user_id uuid
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_json jsonb;
  v_banned_until text;
  v_is_consumer boolean := false;
BEGIN
  IF p_auth_user_id IS NULL THEN
    RETURN false;
  END IF;

  SELECT (
    EXISTS (
      SELECT 1
      FROM public.consumer_accounts ca
      WHERE ca.auth_user_id = p_auth_user_id
    )
    OR EXISTS (
      SELECT 1
      FROM public.identity_classifications ic
      WHERE ic.auth_user_id = p_auth_user_id
        AND ic.identity_kind = 'consumer'
    )
  ) INTO v_is_consumer;

  IF v_is_consumer THEN
    RETURN false;
  END IF;

  SELECT pg_catalog.to_jsonb(u)
    INTO v_user_json
  FROM auth.users u
  WHERE u.id = p_auth_user_id;

  IF v_user_json IS NULL THEN
    RETURN false;
  END IF;

  IF v_user_json ->> 'deleted_at' IS NOT NULL THEN
    RETURN false;
  END IF;

  v_banned_until := v_user_json ->> 'banned_until';
  IF v_banned_until IS NOT NULL AND v_banned_until::timestamptz > pg_catalog.clock_timestamp() THEN
    RETURN false;
  END IF;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.is_operational_user_eligible(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_operational_user_eligible(uuid) TO service_role;

-- 9.2 Proteção adicional na RPC histórica complete_onboarding (lock + classificação durável)
CREATE OR REPLACE FUNCTION public.complete_onboarding(payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  requested_slug text := pg_catalog.btrim(payload #>> '{tenant,slug}');
  existing_role text;
  v_is_consumer boolean := false;
  v_is_platform boolean := false;
  v_existing_kind text;
  v_result jsonb;
BEGIN
  IF caller_id IS NULL OR auth.jwt() ->> 'email' IS NULL THEN
    RAISE EXCEPTION 'authenticated user required' USING ERRCODE = '42501';
  END IF;

  IF requested_slug IS NULL OR requested_slug !~ '^[a-z0-9-]{2,}$' THEN
    RAISE EXCEPTION 'invalid onboarding payload' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('identity:' || caller_id::text, 0));

  SELECT ic.identity_kind INTO v_existing_kind
  FROM public.identity_classifications ic
  WHERE ic.auth_user_id = caller_id;

  IF v_existing_kind = 'consumer' THEN
    RAISE EXCEPTION 'consumer_cannot_onboard' USING ERRCODE = '42501';
  END IF;
  IF v_existing_kind = 'platform' THEN
    RAISE EXCEPTION 'platform_user_cannot_onboard' USING ERRCODE = '42501';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.consumer_accounts ca
    WHERE ca.auth_user_id = caller_id
  ) INTO v_is_consumer;
  IF v_is_consumer THEN
    RAISE EXCEPTION 'consumer_cannot_onboard' USING ERRCODE = '42501';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.platform_users pu
    WHERE pu.user_id = caller_id
      AND pu.status <> 'revoked'
  ) INTO v_is_platform;
  IF v_is_platform THEN
    RAISE EXCEPTION 'platform_user_cannot_onboard' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(caller_id::text || ':' || requested_slug, 0));
  SELECT r.code INTO existing_role
  FROM public.tenants AS t
  JOIN public.tenant_memberships AS tm ON tm.tenant_id = t.id
  JOIN public.roles AS r ON r.id = tm.role_id
  WHERE t.slug = requested_slug AND tm.user_id = caller_id AND tm.status = 'active';
  IF existing_role IS NOT NULL AND existing_role <> 'owner' THEN
    RAISE EXCEPTION 'tenant already exists' USING ERRCODE = '23505';
  END IF;

  v_result := public.complete_onboarding_unchecked(payload);

  INSERT INTO public.identity_classifications (auth_user_id, identity_kind, status)
  VALUES (caller_id, 'operational', 'active')
  ON CONFLICT (auth_user_id) DO NOTHING;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.complete_onboarding(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_onboarding(jsonb) TO authenticated, service_role;

-- 9.3 Proteção adicional em accept_team_invitation (serializa por identidade + classificação durável)
CREATE OR REPLACE FUNCTION public.accept_team_invitation(
    p_token_hash TEXT,
    p_user_id UUID,
    p_user_email TEXT,
    p_user_full_name TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_inv public.team_invitations%ROWTYPE;
    v_role public.roles%ROWTYPE;
    v_valid_store_ids UUID[];
    v_store_id UUID;
    v_clean_email TEXT := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_user_email, '')));
    v_fallback_name TEXT := pg_catalog.split_part(v_clean_email, '@', 1);
    v_resolved_name TEXT := COALESCE(NULLIF(pg_catalog.btrim(p_user_full_name), ''), NULLIF(v_fallback_name, ''), 'Colaborador');
    v_existing_kind TEXT;
BEGIN
    IF p_token_hash IS NULL OR pg_catalog.length(p_token_hash) < 32 OR p_user_id IS NULL OR v_clean_email = '' THEN
        RETURN jsonb_build_object('accepted', false, 'reason', 'invalid_input');
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('identity:' || p_user_id::text, 0));

    SELECT ic.identity_kind INTO v_existing_kind
    FROM public.identity_classifications ic
    WHERE ic.auth_user_id = p_user_id;

    IF v_existing_kind = 'consumer' OR EXISTS (SELECT 1 FROM public.consumer_accounts ca WHERE ca.auth_user_id = p_user_id) THEN
        RETURN jsonb_build_object('accepted', false, 'reason', 'consumer_identity_isolated');
    END IF;

    IF v_existing_kind = 'platform' OR EXISTS (SELECT 1 FROM public.platform_users pu WHERE pu.user_id = p_user_id AND pu.status <> 'revoked') THEN
        RETURN jsonb_build_object('accepted', false, 'reason', 'platform_identity_isolated');
    END IF;

    SELECT * INTO v_inv
    FROM public.team_invitations
    WHERE token_hash = p_token_hash
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('accepted', false, 'reason', 'not_found');
    END IF;

    IF v_inv.status = 'revoked' THEN
        RETURN jsonb_build_object('accepted', false, 'reason', 'revoked');
    END IF;

    IF v_inv.status = 'accepted' THEN
        RETURN jsonb_build_object('accepted', false, 'reason', 'already_used');
    END IF;

    IF v_inv.status = 'expired' OR v_inv.expires_at <= pg_catalog.now() THEN
        IF v_inv.status = 'pending' THEN
            UPDATE public.team_invitations
            SET status = 'expired'
            WHERE id = v_inv.id;
        END IF;
        RETURN jsonb_build_object('accepted', false, 'reason', 'expired');
    END IF;

    IF pg_catalog.lower(v_inv.email) <> v_clean_email THEN
        RETURN jsonb_build_object('accepted', false, 'reason', 'email_mismatch');
    END IF;

    SELECT * INTO v_role FROM public.roles WHERE id = v_inv.role_id;
    IF NOT FOUND OR v_role.code = 'super_admin' THEN
        RETURN jsonb_build_object('accepted', false, 'reason', 'invalid_role');
    END IF;

    SELECT COALESCE(pg_catalog.array_agg(s.id), '{}'::uuid[])
    INTO v_valid_store_ids
    FROM public.stores AS s
    WHERE s.tenant_id = v_inv.tenant_id
      AND s.status = 'active'
      AND s.id = ANY(COALESCE(v_inv.store_ids, '{}'::uuid[]));

    IF v_role.code NOT IN ('owner', 'admin') AND pg_catalog.cardinality(v_valid_store_ids) = 0 THEN
        RETURN jsonb_build_object('accepted', false, 'reason', 'stores_required');
    END IF;

    INSERT INTO public.identity_classifications (auth_user_id, identity_kind, status)
    VALUES (p_user_id, 'operational', 'active')
    ON CONFLICT (auth_user_id) DO NOTHING;

    INSERT INTO public.profiles (id, email, full_name)
    VALUES (p_user_id, v_clean_email, v_resolved_name)
    ON CONFLICT (id) DO UPDATE
        SET email = EXCLUDED.email,
            full_name = COALESCE(NULLIF(pg_catalog.btrim(public.profiles.full_name), ''), EXCLUDED.full_name);

    UPDATE public.team_invitations
    SET status = 'accepted',
        accepted_by = p_user_id,
        accepted_at = pg_catalog.now()
    WHERE id = v_inv.id;

    INSERT INTO public.tenant_memberships (tenant_id, user_id, role_id, status)
    VALUES (v_inv.tenant_id, p_user_id, v_inv.role_id, 'active')
    ON CONFLICT (tenant_id, user_id) DO UPDATE
        SET role_id = EXCLUDED.role_id,
            status = 'active';

    UPDATE public.store_memberships AS sm
    SET status = 'revoked'
    FROM public.stores AS s
    WHERE sm.store_id = s.id
      AND s.tenant_id = v_inv.tenant_id
      AND sm.user_id = p_user_id
      AND NOT (sm.store_id = ANY(v_valid_store_ids));

    FOREACH v_store_id IN ARRAY v_valid_store_ids LOOP
        INSERT INTO public.store_memberships (store_id, user_id, role_id, status)
        VALUES (v_store_id, p_user_id, v_inv.role_id, 'active')
        ON CONFLICT (store_id, user_id) DO UPDATE
            SET role_id = EXCLUDED.role_id,
                status = 'active';
    END LOOP;

    RETURN jsonb_build_object(
        'accepted', true,
        'invitationId', v_inv.id,
        'tenantId', v_inv.tenant_id,
        'roleCode', v_role.code,
        'storeIds', pg_catalog.to_jsonb(v_valid_store_ids)
    );
END;
$$;

REVOKE ALL ON FUNCTION public.accept_team_invitation(TEXT, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.accept_team_invitation(TEXT, UUID, TEXT, TEXT) TO service_role;

-- 9.4 Validação fail-closed de sessão do consumidor (exige session_id, GoTrue session e refresh token ativo)
CREATE OR REPLACE FUNCTION public.is_consumer_session_active(
  p_auth_user_id uuid,
  p_auth_session_id uuid
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_consumer public.consumer_accounts%ROWTYPE;
  v_has_operational_conflict boolean := false;
  v_user_json jsonb;
  v_banned_until text;
  v_session_created_at timestamptz;
  v_tokens_ok boolean := false;
BEGIN
  IF p_auth_user_id IS NULL OR p_auth_session_id IS NULL THEN
    RETURN false;
  END IF;

  SELECT *
    INTO v_consumer
  FROM public.consumer_accounts ca
  WHERE ca.auth_user_id = p_auth_user_id
    AND ca.status = 'active'
    AND ca.anonymized_at IS NULL;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.identity_classifications ic
    WHERE ic.auth_user_id = p_auth_user_id
      AND (ic.identity_kind <> 'consumer' OR ic.status <> 'active')
  ) THEN
    RETURN false;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.consumer_revoked_sessions crs
    WHERE crs.session_id = p_auth_session_id
  ) THEN
    RETURN false;
  END IF;

  SELECT (
    EXISTS (
      SELECT 1 FROM public.platform_users pu
      WHERE pu.user_id = p_auth_user_id AND pu.status <> 'revoked'
    )
    OR EXISTS (
      SELECT 1 FROM public.tenant_memberships tm
      WHERE tm.user_id = p_auth_user_id
    )
    OR EXISTS (
      SELECT 1 FROM public.store_memberships sm
      WHERE sm.user_id = p_auth_user_id
    )
  ) INTO v_has_operational_conflict;

  IF v_has_operational_conflict THEN
    RETURN false;
  END IF;

  SELECT pg_catalog.to_jsonb(u)
    INTO v_user_json
  FROM auth.users u
  WHERE u.id = p_auth_user_id;

  IF v_user_json IS NULL THEN
    RETURN false;
  END IF;

  IF v_user_json ->> 'deleted_at' IS NOT NULL THEN
    RETURN false;
  END IF;

  v_banned_until := v_user_json ->> 'banned_until';
  IF v_banned_until IS NOT NULL AND v_banned_until::timestamptz > pg_catalog.clock_timestamp() THEN
    RETURN false;
  END IF;

  IF pg_catalog.to_regclass('auth.sessions') IS NULL
     OR pg_catalog.to_regclass('auth.refresh_tokens') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'auth' AND table_name = 'refresh_tokens' AND column_name = 'session_id'
     ) THEN
    RETURN false;
  END IF;

  EXECUTE
    'SELECT s.created_at
       FROM auth.sessions s
      WHERE s.id = $1
        AND s.user_id = $2
        AND (s.not_after IS NULL OR s.not_after > pg_catalog.clock_timestamp())
      LIMIT 1'
    INTO v_session_created_at
    USING p_auth_session_id, p_auth_user_id;

  IF v_session_created_at IS NULL THEN
    RETURN false;
  END IF;

  IF v_consumer.session_revoked_after IS NOT NULL AND v_session_created_at < v_consumer.session_revoked_after THEN
    RETURN false;
  END IF;

  EXECUTE
    'SELECT EXISTS (
       SELECT 1
         FROM auth.refresh_tokens rt
        WHERE rt.session_id = $1
          AND COALESCE(rt.revoked, false) = false
     )'
    INTO v_tokens_ok
    USING p_auth_session_id;

  RETURN COALESCE(v_tokens_ok, false);
END;
$$;

REVOKE ALL ON FUNCTION public.is_consumer_session_active(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_consumer_session_active(uuid, uuid) TO service_role;

-- 9.5 Desativação / exclusão segura com classificação durável e preservação do histórico
CREATE OR REPLACE FUNCTION public.deactivate_or_delete_consumer_account(
  p_consumer_account_id uuid,
  p_anonymize boolean DEFAULT true
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_consumer public.consumer_accounts%ROWTYPE;
  v_original_auth_user_id uuid;
BEGIN
  IF p_consumer_account_id IS NULL THEN
    RAISE EXCEPTION 'invalid_consumer_account' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_consumer
  FROM public.consumer_accounts
  WHERE id = p_consumer_account_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'consumer_not_found' USING ERRCODE = 'P0001';
  END IF;

  v_original_auth_user_id := v_consumer.auth_user_id;

  IF p_anonymize THEN
    DELETE FROM public.consumer_addresses WHERE consumer_account_id = p_consumer_account_id;
    DELETE FROM public.consumer_favorites WHERE consumer_account_id = p_consumer_account_id;

    IF v_original_auth_user_id IS NOT NULL THEN
      PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('identity:' || v_original_auth_user_id::text, 0));
      INSERT INTO public.identity_classifications (auth_user_id, identity_kind, consumer_account_id, status)
      VALUES (v_original_auth_user_id, 'consumer', p_consumer_account_id, 'pending_deletion')
      ON CONFLICT (auth_user_id) DO UPDATE
        SET identity_kind = 'consumer',
            consumer_account_id = p_consumer_account_id,
            status = CASE WHEN public.identity_classifications.status = 'deleted' THEN 'deleted' ELSE 'pending_deletion' END,
            updated_at = pg_catalog.clock_timestamp();

      UPDATE public.consumer_refresh_grace
      SET state = 'revoked', encrypted_payload = NULL, updated_at = pg_catalog.clock_timestamp()
      WHERE auth_user_id = v_original_auth_user_id;
    END IF;

    UPDATE public.consumer_accounts
    SET
      status = 'deleted',
      auth_user_id = NULL,
      full_name = 'Conta removida',
      email = 'deleted+' || p_consumer_account_id::text || '@redacted.invalid',
      phone = NULL,
      phone_verified = false,
      email_verified = false,
      marketing_opt_in = false,
      whatsapp_opt_in = false,
      push_opt_in = false,
      recovery_session_id = NULL,
      recovery_authorized_until = NULL,
      deactivated_at = COALESCE(deactivated_at, pg_catalog.clock_timestamp()),
      anonymized_at = COALESCE(anonymized_at, pg_catalog.clock_timestamp()),
      session_revoked_after = pg_catalog.clock_timestamp(),
      updated_at = pg_catalog.clock_timestamp()
    WHERE id = p_consumer_account_id;

    UPDATE public.customers
    SET
      name = 'Consumidor removido',
      phone = '00000000000',
      updated_at = pg_catalog.clock_timestamp()
    WHERE consumer_account_id = p_consumer_account_id;
  ELSE
    IF v_original_auth_user_id IS NOT NULL THEN
      UPDATE public.consumer_refresh_grace
      SET state = 'revoked', encrypted_payload = NULL, updated_at = pg_catalog.clock_timestamp()
      WHERE auth_user_id = v_original_auth_user_id;
    END IF;

    UPDATE public.consumer_accounts
    SET
      status = 'suspended',
      recovery_session_id = NULL,
      recovery_authorized_until = NULL,
      deactivated_at = COALESCE(deactivated_at, pg_catalog.clock_timestamp()),
      session_revoked_after = pg_catalog.clock_timestamp(),
      updated_at = pg_catalog.clock_timestamp()
    WHERE id = p_consumer_account_id;
  END IF;

  RETURN jsonb_build_object(
    'consumerAccountId', p_consumer_account_id,
    'authUserId', v_original_auth_user_id,
    'anonymized', p_anonymize,
    'status', CASE WHEN p_anonymize THEN 'deleted' ELSE 'suspended' END
  );
END;
$$;

REVOKE ALL ON FUNCTION public.deactivate_or_delete_consumer_account(uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.deactivate_or_delete_consumer_account(uuid, boolean) TO service_role;

-- 9.6 Upsert atômico de endereço do consumidor garantindo no máximo 1 padrão
CREATE OR REPLACE FUNCTION public.upsert_consumer_address_atomic(
  p_consumer_account_id uuid,
  p_address_id uuid DEFAULT NULL,
  p_label text DEFAULT NULL,
  p_zip_code text DEFAULT NULL,
  p_street text DEFAULT NULL,
  p_number text DEFAULT NULL,
  p_complement text DEFAULT NULL,
  p_neighborhood text DEFAULT NULL,
  p_city text DEFAULT NULL,
  p_state text DEFAULT NULL,
  p_reference text DEFAULT NULL,
  p_is_default boolean DEFAULT false
) RETURNS public.consumer_addresses
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row public.consumer_addresses%ROWTYPE;
  v_has_any boolean := false;
  v_effective_default boolean := COALESCE(p_is_default, false);
BEGIN
  IF p_consumer_account_id IS NULL THEN
    RAISE EXCEPTION 'invalid_consumer_account' USING ERRCODE = 'P0001';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('consumer_addr:' || p_consumer_account_id::text)
  );

  SELECT EXISTS (
    SELECT 1 FROM public.consumer_addresses WHERE consumer_account_id = p_consumer_account_id
  ) INTO v_has_any;

  IF NOT v_has_any THEN
    v_effective_default := true;
  END IF;

  IF v_effective_default THEN
    UPDATE public.consumer_addresses
    SET is_default = false, updated_at = pg_catalog.now()
    WHERE consumer_account_id = p_consumer_account_id
      AND is_default = true
      AND (p_address_id IS NULL OR id <> p_address_id);
  END IF;

  IF p_address_id IS NOT NULL THEN
    UPDATE public.consumer_addresses
    SET
      label = pg_catalog.btrim(p_label),
      zip_code = p_zip_code,
      street = pg_catalog.btrim(p_street),
      number = pg_catalog.btrim(p_number),
      complement = NULLIF(pg_catalog.btrim(COALESCE(p_complement, '')), ''),
      neighborhood = pg_catalog.btrim(p_neighborhood),
      city = pg_catalog.btrim(p_city),
      state = pg_catalog.upper(pg_catalog.btrim(p_state)),
      reference = NULLIF(pg_catalog.btrim(COALESCE(p_reference, '')), ''),
      is_default = v_effective_default,
      updated_at = pg_catalog.now()
    WHERE id = p_address_id
      AND consumer_account_id = p_consumer_account_id
    RETURNING * INTO v_row;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'address_not_found' USING ERRCODE = 'P0001';
    END IF;
  ELSE
    INSERT INTO public.consumer_addresses (
      consumer_account_id, label, zip_code, street, number, complement,
      neighborhood, city, state, reference, is_default
    ) VALUES (
      p_consumer_account_id,
      pg_catalog.btrim(p_label),
      p_zip_code,
      pg_catalog.btrim(p_street),
      pg_catalog.btrim(p_number),
      NULLIF(pg_catalog.btrim(COALESCE(p_complement, '')), ''),
      pg_catalog.btrim(p_neighborhood),
      pg_catalog.btrim(p_city),
      pg_catalog.upper(pg_catalog.btrim(p_state)),
      NULLIF(pg_catalog.btrim(COALESCE(p_reference, '')), ''),
      v_effective_default
    )
    RETURNING * INTO v_row;
  END IF;

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_consumer_address_atomic(uuid, uuid, text, text, text, text, text, text, text, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_consumer_address_atomic(uuid, uuid, text, text, text, text, text, text, text, text, text, boolean) TO service_role;

-- 9.7 Associação explícita de pedido realizado como visitante (erro uniforme anti-enumeração de ownership)
CREATE OR REPLACE FUNCTION public.claim_guest_order_atomic(
  p_consumer_account_id uuid,
  p_tenant_id uuid,
  p_store_id uuid,
  p_public_token uuid,
  p_confirm_phone text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_consumer public.consumer_accounts%ROWTYPE;
  v_order public.orders%ROWTYPE;
  v_phone_digits text;
  v_order_phone_digits text;
BEGIN
  IF p_consumer_account_id IS NULL OR p_tenant_id IS NULL OR p_store_id IS NULL OR p_public_token IS NULL THEN
    RAISE EXCEPTION 'invalid_claim_context' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_consumer
  FROM public.consumer_accounts
  WHERE id = p_consumer_account_id
    AND status = 'active'
    AND anonymized_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'consumer_not_active' USING ERRCODE = 'P0001';
  END IF;

  IF NOT v_consumer.email_verified THEN
    RAISE EXCEPTION 'consumer_email_not_verified' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE public_token = p_public_token
    AND tenant_id = p_tenant_id
    AND store_id = p_store_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'order_claim_rejected' USING ERRCODE = 'P0001';
  END IF;

  IF v_order.consumer_account_id IS NOT NULL THEN
    IF v_order.consumer_account_id = p_consumer_account_id THEN
      RETURN jsonb_build_object('claimed', true, 'alreadyLinked', true, 'orderId', v_order.id, 'orderNumber', v_order.order_number);
    END IF;
    -- Resposta uniforme para terceiros: não divulga se o pedido já pertence a outra conta.
    RAISE EXCEPTION 'order_claim_rejected' USING ERRCODE = 'P0001';
  END IF;

  v_phone_digits := pg_catalog.regexp_replace(COALESCE(p_confirm_phone, ''), '\D', '', 'g');
  v_order_phone_digits := pg_catalog.regexp_replace(COALESCE(v_order.customer_phone, ''), '\D', '', 'g');

  IF v_phone_digits = '' OR v_order_phone_digits = '' OR v_phone_digits <> v_order_phone_digits THEN
    RAISE EXCEPTION 'order_claim_rejected' USING ERRCODE = 'P0001';
  END IF;

  IF v_consumer.phone_verified AND v_consumer.phone IS NOT NULL AND v_consumer.phone <> v_phone_digits THEN
    RAISE EXCEPTION 'order_claim_rejected' USING ERRCODE = 'P0001';
  END IF;

  -- Vincula exclusivamente este pedido ao consumidor sem absorver pedidos antigos nem carteira de visitante.
  UPDATE public.orders
  SET consumer_account_id = p_consumer_account_id,
      claimed_at = pg_catalog.now(),
      updated_at = pg_catalog.now()
  WHERE id = v_order.id;

  RETURN jsonb_build_object(
    'claimed', true,
    'alreadyLinked', false,
    'orderId', v_order.id,
    'orderNumber', v_order.order_number
  );
END;
$$;

REVOKE ALL ON FUNCTION public.claim_guest_order_atomic(uuid, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_guest_order_atomic(uuid, uuid, uuid, uuid, text) TO service_role;

-- 9.8 White-label atômico (CAS por expected_updated_at + gerenciamento seguro de assets/cleanup)
CREATE OR REPLACE FUNCTION public.update_store_branding_atomic(
  p_tenant_id uuid,
  p_store_id uuid,
  p_actor_user_id uuid,
  p_patch jsonb,
  p_expected_updated_at timestamptz DEFAULT NULL,
  p_expect_uncreated boolean DEFAULT false
) RETURNS public.store_branding
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_current public.store_branding%ROWTYPE;
  v_row public.store_branding%ROWTYPE;
  v_has_row boolean := false;
BEGIN
  IF p_tenant_id IS NULL OR p_store_id IS NULL OR jsonb_typeof(p_patch) <> 'object' THEN
    RAISE EXCEPTION 'invalid_branding_payload' USING ERRCODE = 'P0001';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('store_branding:' || p_tenant_id::text || ':' || p_store_id::text, 0)
  );

  SELECT * INTO v_current
  FROM public.store_branding
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id
  FOR UPDATE;
  v_has_row := FOUND;

  IF v_has_row AND p_expect_uncreated THEN
    RAISE EXCEPTION 'branding_version_conflict' USING ERRCODE = 'P0001';
  END IF;

  IF v_has_row AND p_expected_updated_at IS NOT NULL
     AND pg_catalog.date_trunc('milliseconds', v_current.updated_at) <> pg_catalog.date_trunc('milliseconds', p_expected_updated_at) THEN
    RAISE EXCEPTION 'branding_version_conflict' USING ERRCODE = 'P0001';
  END IF;

  IF NOT v_has_row AND p_expected_updated_at IS NOT NULL THEN
    RAISE EXCEPTION 'branding_version_conflict' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.store_branding (
    tenant_id,
    store_id,
    display_name,
    description,
    primary_color,
    accent_color,
    background_color,
    surface_color,
    text_color,
    updated_by_user_id
  ) VALUES (
    p_tenant_id,
    p_store_id,
    CASE WHEN p_patch ? 'display_name' THEN NULLIF(pg_catalog.btrim(COALESCE(p_patch->>'display_name', '')), '') ELSE NULL END,
    CASE WHEN p_patch ? 'description' THEN NULLIF(pg_catalog.btrim(COALESCE(p_patch->>'description', '')), '') ELSE NULL END,
    CASE WHEN p_patch ? 'primary_color' THEN NULLIF(pg_catalog.btrim(COALESCE(p_patch->>'primary_color', '')), '') ELSE NULL END,
    CASE WHEN p_patch ? 'accent_color' THEN NULLIF(pg_catalog.btrim(COALESCE(p_patch->>'accent_color', '')), '') ELSE NULL END,
    CASE WHEN p_patch ? 'background_color' THEN NULLIF(pg_catalog.btrim(COALESCE(p_patch->>'background_color', '')), '') ELSE NULL END,
    CASE WHEN p_patch ? 'surface_color' THEN NULLIF(pg_catalog.btrim(COALESCE(p_patch->>'surface_color', '')), '') ELSE NULL END,
    CASE WHEN p_patch ? 'text_color' THEN NULLIF(pg_catalog.btrim(COALESCE(p_patch->>'text_color', '')), '') ELSE NULL END,
    p_actor_user_id
  )
  ON CONFLICT (tenant_id, store_id) DO UPDATE SET
    display_name = CASE WHEN p_patch ? 'display_name' THEN EXCLUDED.display_name ELSE public.store_branding.display_name END,
    description = CASE WHEN p_patch ? 'description' THEN EXCLUDED.description ELSE public.store_branding.description END,
    primary_color = CASE WHEN p_patch ? 'primary_color' THEN EXCLUDED.primary_color ELSE public.store_branding.primary_color END,
    accent_color = CASE WHEN p_patch ? 'accent_color' THEN EXCLUDED.accent_color ELSE public.store_branding.accent_color END,
    background_color = CASE WHEN p_patch ? 'background_color' THEN EXCLUDED.background_color ELSE public.store_branding.background_color END,
    surface_color = CASE WHEN p_patch ? 'surface_color' THEN EXCLUDED.surface_color ELSE public.store_branding.surface_color END,
    text_color = CASE WHEN p_patch ? 'text_color' THEN EXCLUDED.text_color ELSE public.store_branding.text_color END,
    updated_by_user_id = p_actor_user_id,
    updated_at = pg_catalog.now()
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.update_store_branding_atomic(uuid, uuid, uuid, jsonb, timestamptz, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_store_branding_atomic(uuid, uuid, uuid, jsonb, timestamptz, boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.set_store_branding_asset_atomic(
  p_tenant_id uuid,
  p_store_id uuid,
  p_actor_user_id uuid,
  p_slot text,
  p_object_path text DEFAULT NULL,
  p_app_icon_mime text DEFAULT NULL,
  p_pwa_paths jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_before public.store_branding%ROWTYPE;
  v_after public.store_branding%ROWTYPE;
  v_old_paths text[] := ARRAY[]::text[];
  v_new_refs text[] := ARRAY[]::text[];
  v_obsolete_paths text[] := ARRAY[]::text[];
  v_p text;
BEGIN
  IF p_tenant_id IS NULL OR p_store_id IS NULL OR p_slot NOT IN ('logo', 'cover', 'app_icon', 'share_image') THEN
    RAISE EXCEPTION 'invalid_branding_asset_slot' USING ERRCODE = 'P0001';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('store_branding:' || p_tenant_id::text || ':' || p_store_id::text, 0)
  );

  SELECT * INTO v_before
  FROM public.store_branding
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id
  FOR UPDATE;

  IF FOUND THEN
    v_old_paths := ARRAY[
      v_before.logo_path,
      v_before.cover_path,
      v_before.app_icon_path,
      v_before.share_image_path,
      v_before.pwa_icon_192_path,
      v_before.pwa_icon_512_path,
      v_before.pwa_icon_maskable_path,
      v_before.pwa_icon_apple_path
    ];
  END IF;

  INSERT INTO public.store_branding (
    tenant_id,
    store_id,
    logo_path,
    cover_path,
    app_icon_path,
    app_icon_mime,
    share_image_path,
    pwa_icon_192_path,
    pwa_icon_512_path,
    pwa_icon_maskable_path,
    pwa_icon_apple_path,
    updated_by_user_id
  ) VALUES (
    p_tenant_id,
    p_store_id,
    CASE WHEN p_slot = 'logo' THEN p_object_path ELSE NULL END,
    CASE WHEN p_slot = 'cover' THEN p_object_path ELSE NULL END,
    CASE WHEN p_slot = 'app_icon' THEN p_object_path ELSE NULL END,
    CASE WHEN p_slot = 'app_icon' THEN p_app_icon_mime ELSE NULL END,
    CASE WHEN p_slot = 'share_image' THEN p_object_path ELSE NULL END,
    CASE WHEN p_pwa_paths IS NOT NULL THEN NULLIF(p_pwa_paths->>'192', '') ELSE NULL END,
    CASE WHEN p_pwa_paths IS NOT NULL THEN NULLIF(p_pwa_paths->>'512', '') ELSE NULL END,
    CASE WHEN p_pwa_paths IS NOT NULL THEN NULLIF(p_pwa_paths->>'maskable', '') ELSE NULL END,
    CASE WHEN p_pwa_paths IS NOT NULL THEN NULLIF(p_pwa_paths->>'apple', '') ELSE NULL END,
    p_actor_user_id
  )
  ON CONFLICT (tenant_id, store_id) DO UPDATE SET
    logo_path = CASE WHEN p_slot = 'logo' THEN p_object_path ELSE public.store_branding.logo_path END,
    cover_path = CASE WHEN p_slot = 'cover' THEN p_object_path ELSE public.store_branding.cover_path END,
    app_icon_path = CASE WHEN p_slot = 'app_icon' THEN p_object_path ELSE public.store_branding.app_icon_path END,
    app_icon_mime = CASE WHEN p_slot = 'app_icon' THEN p_app_icon_mime ELSE public.store_branding.app_icon_mime END,
    share_image_path = CASE WHEN p_slot = 'share_image' THEN p_object_path ELSE public.store_branding.share_image_path END,
    pwa_icon_192_path = CASE WHEN p_pwa_paths IS NOT NULL THEN NULLIF(p_pwa_paths->>'192', '') ELSE public.store_branding.pwa_icon_192_path END,
    pwa_icon_512_path = CASE WHEN p_pwa_paths IS NOT NULL THEN NULLIF(p_pwa_paths->>'512', '') ELSE public.store_branding.pwa_icon_512_path END,
    pwa_icon_maskable_path = CASE WHEN p_pwa_paths IS NOT NULL THEN NULLIF(p_pwa_paths->>'maskable', '') ELSE public.store_branding.pwa_icon_maskable_path END,
    pwa_icon_apple_path = CASE WHEN p_pwa_paths IS NOT NULL THEN NULLIF(p_pwa_paths->>'apple', '') ELSE public.store_branding.pwa_icon_apple_path END,
    updated_by_user_id = p_actor_user_id,
    updated_at = pg_catalog.now()
  RETURNING * INTO v_after;

  v_new_refs := pg_catalog.array_remove(ARRAY[
    v_after.logo_path,
    v_after.cover_path,
    v_after.app_icon_path,
    v_after.share_image_path,
    v_after.pwa_icon_192_path,
    v_after.pwa_icon_512_path,
    v_after.pwa_icon_maskable_path,
    v_after.pwa_icon_apple_path
  ], NULL);

  FOREACH v_p IN ARRAY v_new_refs LOOP
    IF v_p IS NOT NULL AND v_p <> '' THEN
      UPDATE public.store_branding_cleanup
      SET state = 'completed', last_error = NULL, updated_at = pg_catalog.now()
      WHERE object_path = v_p;
    END IF;
  END LOOP;

  FOREACH v_p IN ARRAY v_old_paths LOOP
    IF v_p IS NOT NULL AND v_p <> '' AND NOT (v_p = ANY(v_new_refs)) THEN
      v_obsolete_paths := pg_catalog.array_append(v_obsolete_paths, v_p);
      INSERT INTO public.store_branding_cleanup (tenant_id, store_id, object_path, state, attempts, next_attempt_at, last_error)
      VALUES (p_tenant_id, p_store_id, v_p, 'pending', 0, pg_catalog.now(), NULL)
      ON CONFLICT (object_path) DO UPDATE SET
        state = 'pending',
        next_attempt_at = pg_catalog.now(),
        last_error = NULL,
        updated_at = pg_catalog.now();
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'updatedAt', v_after.updated_at,
    'obsoletePaths', pg_catalog.to_jsonb(v_obsolete_paths)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.set_store_branding_asset_atomic(uuid, uuid, uuid, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_store_branding_asset_atomic(uuid, uuid, uuid, text, text, text, jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.claim_store_branding_cleanup_batch(
  p_limit integer DEFAULT 25
) RETURNS TABLE (
  id uuid,
  tenant_id uuid,
  store_id uuid,
  object_path text,
  attempts integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row public.store_branding_cleanup%ROWTYPE;
  v_still_referenced boolean := false;
BEGIN
  FOR v_row IN
    SELECT *
    FROM public.store_branding_cleanup c
    WHERE c.state = 'pending'
      AND c.next_attempt_at <= pg_catalog.now()
      AND c.attempts < 5
    ORDER BY c.next_attempt_at ASC
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 25), 1), 100)
    FOR UPDATE SKIP LOCKED
  LOOP
    SELECT EXISTS (
      SELECT 1
      FROM public.store_branding b
      WHERE v_row.object_path IN (
        b.logo_path,
        b.cover_path,
        b.app_icon_path,
        b.share_image_path,
        b.pwa_icon_192_path,
        b.pwa_icon_512_path,
        b.pwa_icon_maskable_path,
        b.pwa_icon_apple_path
      )
    ) INTO v_still_referenced;

    IF v_still_referenced THEN
      UPDATE public.store_branding_cleanup
      SET state = 'completed', last_error = NULL, updated_at = pg_catalog.now()
      WHERE public.store_branding_cleanup.id = v_row.id;
      CONTINUE;
    END IF;

    UPDATE public.store_branding_cleanup
    SET
      attempts = public.store_branding_cleanup.attempts + 1,
      next_attempt_at = pg_catalog.now() + ((public.store_branding_cleanup.attempts + 1) * interval '5 minutes'),
      updated_at = pg_catalog.now()
    WHERE public.store_branding_cleanup.id = v_row.id;

    id := v_row.id;
    tenant_id := v_row.tenant_id;
    store_id := v_row.store_id;
    object_path := v_row.object_path;
    attempts := v_row.attempts + 1;
    RETURN NEXT;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_store_branding_cleanup_batch(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_store_branding_cleanup_batch(integer) TO service_role;

-- ============================================================================
-- 9.9 Atualização coordenada das RPCs transacionais de pedidos, cupons,
--     cashback e fidelidade (Storefront + PDV + Crédito + Reversão)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.create_public_order(
  p_tenant_id uuid,
  p_store_id uuid,
  p_idempotency_key uuid,
  p_request_hash text,
  p_payload jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_existing public.orders%ROWTYPE;
  v_settings public.store_order_settings%ROWTYPE;
  v_zone public.delivery_zones%ROWTYPE;
  v_quote public.delivery_quotes%ROWTYPE;
  v_coupon public.coupons%ROWTYPE;
  v_cb_settings public.cashback_settings%ROWTYPE;
  v_pts_settings public.loyalty_points_settings%ROWTYPE;
  v_reward public.loyalty_rewards%ROWTYPE;
  v_consumer public.consumer_accounts%ROWTYPE;
  v_cb_row RECORD;
  v_pts_row RECORD;
  v_live_eval jsonb;
  v_mode text;
  v_zone_id uuid := NULL;
  v_zone_name text := NULL;
  v_area_id uuid := NULL;
  v_quote_id uuid := NULL;
  v_coverage_snapshot jsonb := NULL;
  v_consumer_account_id uuid := NULL;
  v_customer_id uuid;
  v_order_id uuid;
  v_item_id uuid;
  v_number integer;
  v_item jsonb;
  v_modifier jsonb;
  v_subtotal integer := 0;
  v_delivery_fee integer := 0;
  v_discount integer := 0;
  v_total integer;
  v_coupon_id uuid := NULL;
  v_coupon_code text := NULL;
  v_phone_hash text := NULL;
  v_phone_digits text := '';
  v_eligible_subtotal integer := 0;
  v_prod_cat_id uuid;
  v_prior_orders integer := 0;
  v_cashback_redeem integer := 0;
  v_points_reward_id uuid := NULL;
  v_points_redeemed integer := 0;
  v_promo_snapshot jsonb := NULL;
  v_total_uses integer := 0;
  v_customer_uses integer := 0;
  v_available_cb integer := 0;
  v_available_pts integer := 0;
  v_to_consume integer := 0;
  v_take integer := 0;
BEGIN
  IF p_request_hash !~ '^[0-9a-f]{64}$' OR jsonb_typeof(p_payload) <> 'object' OR jsonb_typeof(p_payload->'items') <> 'array' OR jsonb_array_length(p_payload->'items') NOT BETWEEN 1 AND 30 THEN
    RAISE EXCEPTION 'invalid_order_payload' USING ERRCODE = 'P0001';
  END IF;

  -- Serializa retries/concorrência por chave de idempotência antes da checagem e inserção.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('order_idem:' || p_tenant_id::text || ':' || p_store_id::text || ':' || p_idempotency_key::text, 0)
  );

  -- Valida identidade do consumidor ANTES de qualquer resposta de replay.
  IF NULLIF(pg_catalog.btrim(COALESCE(p_payload->>'consumerAccountId', '')), '') IS NOT NULL THEN
    v_consumer_account_id := (p_payload->>'consumerAccountId')::uuid;
    SELECT * INTO v_consumer
    FROM public.consumer_accounts
    WHERE id = v_consumer_account_id
      AND status = 'active'
      AND anonymized_at IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'consumer_not_active' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  SELECT * INTO v_existing FROM public.orders WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.consumer_account_id IS DISTINCT FROM v_consumer_account_id THEN
      RAISE EXCEPTION 'idempotency_key_reused' USING ERRCODE = 'P0001';
    END IF;
    IF v_existing.request_hash <> p_request_hash THEN
      RAISE EXCEPTION 'idempotency_key_reused' USING ERRCODE = 'P0001';
    END IF;
    RETURN jsonb_build_object(
      'id', v_existing.id,
      'publicToken', v_existing.public_token,
      'orderNumber', v_existing.order_number,
      'subtotalCents', v_existing.subtotal_cents,
      'discountCents', v_existing.discount_cents,
      'totalCents', v_existing.total_cents,
      'deliveryFeeCents', v_existing.delivery_fee_cents,
      'couponCode', v_existing.coupon_code,
      'cashbackRedeemedCents', v_existing.cashback_redeemed_cents,
      'pointsRedeemed', v_existing.points_redeemed,
      'operationalStatus', v_existing.operational_status,
      'paymentStatus', v_existing.payment_status,
      'replayed', true
    );
  END IF;

  SELECT * INTO v_settings FROM public.store_order_settings WHERE tenant_id = p_tenant_id AND store_id = p_store_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'checkout_not_configured' USING ERRCODE = 'P0001'; END IF;

  SELECT mode INTO v_mode FROM public.delivery_area_modes WHERE tenant_id = p_tenant_id AND store_id = p_store_id;
  v_mode := COALESCE(v_mode, 'LEGACY');

  IF p_payload->>'fulfillmentType' = 'delivery' THEN
    IF NOT v_settings.delivery_enabled OR p_payload->'deliveryAddress' IS NULL THEN
      RAISE EXCEPTION 'delivery_not_available' USING ERRCODE = 'P0001';
    END IF;

    IF p_payload->>'deliveryZoneId' IS NOT NULL THEN
      SELECT * INTO v_zone FROM public.delivery_zones WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND id = (p_payload->>'deliveryZoneId')::uuid AND active;
      IF NOT FOUND THEN RAISE EXCEPTION 'delivery_zone_not_available' USING ERRCODE = 'P0001'; END IF;
      v_delivery_fee := v_zone.fee_cents;
      v_zone_id := v_zone.id;
      v_zone_name := v_zone.name;

      IF p_payload ? 'expectedDeliveryFeeCents' AND p_payload->>'expectedDeliveryFeeCents' IS NOT NULL THEN
        IF (p_payload->>'expectedDeliveryFeeCents')::integer <> v_delivery_fee THEN
          RAISE EXCEPTION 'delivery_fee_mismatch' USING ERRCODE = 'P0001';
        END IF;
      END IF;

      IF v_mode = 'SHADOW' AND p_payload->>'deliveryQuoteId' IS NOT NULL THEN
        SELECT * INTO v_quote
        FROM public.delivery_quotes
        WHERE id = (p_payload->>'deliveryQuoteId')::uuid
          AND tenant_id = p_tenant_id
          AND store_id = p_store_id;
        IF FOUND THEN
          v_quote_id := v_quote.id;
          v_live_eval := public.evaluate_delivery_coverage_point(p_tenant_id, p_store_id, v_quote.geocoded_longitude, v_quote.geocoded_latitude);
          IF (v_live_eval->>'decision') = 'allowed' AND v_live_eval ? 'areaId' THEN
            v_area_id := (v_live_eval->>'areaId')::uuid;
          END IF;
          v_coverage_snapshot := jsonb_build_object(
            'mode', 'SHADOW',
            'priceAuthority', 'LEGACY_ZONE',
            'legacyZoneId', v_zone.id,
            'legacyZoneName', v_zone.name,
            'appliedFeeCents', v_delivery_fee,
            'quoteId', v_quote.id,
            'quotedDecision', v_quote.decision,
            'quotedFeeCents', v_quote.fee_cents,
            'quotedRuleVersion', v_quote.rule_version,
            'shadowLiveEvaluation', v_live_eval,
            'evaluatedAt', pg_catalog.clock_timestamp()
          );
        END IF;
      END IF;
    ELSIF p_payload->>'deliveryQuoteId' IS NOT NULL THEN
      IF v_mode = 'LEGACY' OR COALESCE((p_payload->>'allowGeographicQuoteConfirmation')::boolean, false) IS NOT TRUE THEN
        RAISE EXCEPTION 'geographic_checkout_not_enabled' USING ERRCODE = 'P0001';
      END IF;

      SELECT * INTO v_quote
      FROM public.delivery_quotes
      WHERE id = (p_payload->>'deliveryQuoteId')::uuid
        AND tenant_id = p_tenant_id
        AND store_id = p_store_id;
      IF NOT FOUND THEN RAISE EXCEPTION 'delivery_quote_not_found' USING ERRCODE = 'P0001'; END IF;
      IF v_quote.expires_at < pg_catalog.clock_timestamp() THEN RAISE EXCEPTION 'delivery_quote_expired' USING ERRCODE = 'P0001'; END IF;
      IF p_payload->>'deliveryAddressHash' IS NULL OR v_quote.address_hash <> (p_payload->>'deliveryAddressHash') THEN
        RAISE EXCEPTION 'delivery_quote_address_mismatch' USING ERRCODE = 'P0001';
      END IF;
      IF NOT v_quote.covered OR v_quote.decision <> 'allowed' OR v_quote.area_id IS NULL OR v_quote.fee_cents IS NULL THEN
        RAISE EXCEPTION 'delivery_address_not_covered' USING ERRCODE = 'P0001';
      END IF;

      v_live_eval := public.evaluate_delivery_coverage_point(p_tenant_id, p_store_id, v_quote.geocoded_longitude, v_quote.geocoded_latitude);
      IF (v_live_eval->>'decision') <> 'allowed' THEN RAISE EXCEPTION 'delivery_address_not_covered' USING ERRCODE = 'P0001'; END IF;
      IF (v_live_eval->>'feeCents')::integer <> v_quote.fee_cents OR (v_live_eval->>'ruleVersion')::integer <> v_quote.rule_version THEN
        RAISE EXCEPTION 'delivery_quote_stale' USING ERRCODE = 'P0001';
      END IF;
      IF (p_payload->>'expectedDeliveryFeeCents')::integer <> v_quote.fee_cents THEN
        RAISE EXCEPTION 'delivery_fee_mismatch' USING ERRCODE = 'P0001';
      END IF;

      v_delivery_fee := v_quote.fee_cents;
      v_area_id := v_quote.area_id;
      v_quote_id := v_quote.id;
      v_coverage_snapshot := jsonb_build_object(
        'mode', v_mode,
        'priceAuthority', 'GEOGRAPHIC_AREA',
        'quoteId', v_quote.id,
        'areaId', v_quote.area_id,
        'ruleVersion', v_quote.rule_version,
        'appliedFeeCents', v_delivery_fee,
        'evaluatedAt', pg_catalog.clock_timestamp()
      );
    ELSE
      RAISE EXCEPTION 'delivery_zone_not_available' USING ERRCODE = 'P0001';
    END IF;
  ELSIF p_payload->>'fulfillmentType' = 'pickup' THEN
    IF NOT v_settings.pickup_enabled THEN RAISE EXCEPTION 'pickup_not_available' USING ERRCODE = 'P0001'; END IF;
  ELSE
    RAISE EXCEPTION 'invalid_fulfillment_type' USING ERRCODE = 'P0001';
  END IF;

  IF (p_payload->>'paymentMethod' = 'cash' AND NOT v_settings.cash_enabled)
     OR (p_payload->>'paymentMethod' = 'card' AND NOT v_settings.card_enabled)
     OR (p_payload->>'paymentMethod' = 'pix' AND NOT v_settings.pix_enabled) THEN
    RAISE EXCEPTION 'payment_method_not_available' USING ERRCODE = 'P0001';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_payload->'items') LOOP
    IF COALESCE((v_item->>'quantity')::integer, 0) NOT BETWEEN 1 AND 50
       OR COALESCE((v_item->>'unitPriceCents')::integer, -1) < 0
       OR COALESCE((v_item->>'extrasCents')::integer, -1) < 0
       OR COALESCE((v_item->>'totalCents')::integer, -1) <> (v_item->>'quantity')::integer * ((v_item->>'unitPriceCents')::integer + (v_item->>'extrasCents')::integer) THEN
      RAISE EXCEPTION 'invalid_item_snapshot' USING ERRCODE = 'P0001';
    END IF;
    v_subtotal := v_subtotal + (v_item->>'totalCents')::integer;
  END LOOP;

  v_phone_digits := pg_catalog.regexp_replace(COALESCE(p_payload->>'customerPhone', ''), '\D', '', 'g');

  IF v_consumer_account_id IS NOT NULL THEN
    INSERT INTO public.customers (tenant_id, consumer_account_id, name, phone)
    VALUES (p_tenant_id, v_consumer_account_id, p_payload->>'customerName', v_phone_digits)
    ON CONFLICT (tenant_id, consumer_account_id) WHERE consumer_account_id IS NOT NULL
    DO UPDATE SET name = EXCLUDED.name, phone = EXCLUDED.phone, updated_at = pg_catalog.now()
    RETURNING id INTO v_customer_id;
  ELSE
    INSERT INTO public.customers (tenant_id, name, phone)
    VALUES (p_tenant_id, p_payload->>'customerName', v_phone_digits)
    ON CONFLICT (tenant_id, phone) WHERE consumer_account_id IS NULL
    DO UPDATE SET name = EXCLUDED.name, updated_at = pg_catalog.now()
    RETURNING id INTO v_customer_id;
  END IF;

  -- Benefício promocional exclusivo por pedido: cupom OU cashback (autenticado) OU recompensa em pontos (autenticado)
  IF NULLIF(pg_catalog.btrim(COALESCE(p_payload->>'couponId', '')), '') IS NOT NULL THEN
    v_coupon_id := (p_payload->>'couponId')::uuid;
    SELECT * INTO v_coupon
    FROM public.coupons
    WHERE id = v_coupon_id
      AND tenant_id = p_tenant_id
      AND store_id = p_store_id
    FOR UPDATE;

    IF NOT FOUND OR NOT v_coupon.active THEN
      RAISE EXCEPTION 'coupon_unavailable' USING ERRCODE = 'P0001';
    END IF;
    IF v_coupon.starts_at IS NOT NULL AND pg_catalog.now() < v_coupon.starts_at THEN
      RAISE EXCEPTION 'coupon_not_started' USING ERRCODE = 'P0001';
    END IF;
    IF v_coupon.expires_at IS NOT NULL AND pg_catalog.now() > v_coupon.expires_at THEN
      RAISE EXCEPTION 'coupon_expired' USING ERRCODE = 'P0001';
    END IF;
    IF v_coupon.applies_to_fulfillment <> 'both' AND v_coupon.applies_to_fulfillment <> (p_payload->>'fulfillmentType') THEN
      RAISE EXCEPTION 'coupon_fulfillment_mismatch' USING ERRCODE = 'P0001';
    END IF;
    IF v_subtotal < COALESCE(v_coupon.min_order_cents, 0) THEN
      RAISE EXCEPTION 'coupon_min_order_not_met' USING ERRCODE = 'P0001';
    END IF;

    IF pg_catalog.cardinality(v_coupon.eligible_product_ids) = 0
       AND pg_catalog.cardinality(v_coupon.eligible_category_ids) = 0 THEN
      v_eligible_subtotal := v_subtotal;
    ELSE
      v_eligible_subtotal := 0;
      FOR v_item IN SELECT value FROM jsonb_array_elements(p_payload->'items') LOOP
        SELECT category_id INTO v_prod_cat_id
        FROM public.catalog_products
        WHERE tenant_id = p_tenant_id AND id = (v_item->>'productId')::uuid;

        IF ((v_item->>'productId')::uuid = ANY(v_coupon.eligible_product_ids))
           OR (v_prod_cat_id IS NOT NULL AND v_prod_cat_id = ANY(v_coupon.eligible_category_ids)) THEN
          v_eligible_subtotal := v_eligible_subtotal + (v_item->>'totalCents')::integer;
        END IF;
      END LOOP;
    END IF;

    IF v_eligible_subtotal <= 0 THEN
      RAISE EXCEPTION 'coupon_no_eligible_items' USING ERRCODE = 'P0001';
    END IF;

    IF v_coupon.first_order_only THEN
      SELECT count(*) INTO v_prior_orders
      FROM public.orders o
      WHERE o.tenant_id = p_tenant_id
        AND o.store_id = p_store_id
        AND o.operational_status <> 'canceled'
        AND (
          o.customer_id = v_customer_id
          OR (v_consumer_account_id IS NOT NULL AND o.consumer_account_id = v_consumer_account_id)
          OR (v_phone_digits <> '' AND pg_catalog.regexp_replace(COALESCE(o.customer_phone, ''), '\D', '', 'g') = v_phone_digits)
        );
      IF v_prior_orders > 0 THEN
        RAISE EXCEPTION 'coupon_first_order_only' USING ERRCODE = 'P0001';
      END IF;
    END IF;

    IF v_coupon.max_total_uses IS NOT NULL THEN
      SELECT count(*) INTO v_total_uses
      FROM public.coupon_redemptions
      WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND coupon_id = v_coupon.id AND status = 'applied';
      IF v_total_uses >= v_coupon.max_total_uses THEN
        RAISE EXCEPTION 'coupon_usage_limit_reached' USING ERRCODE = 'P0001';
      END IF;
    END IF;

    v_phone_hash := NULLIF(pg_catalog.btrim(COALESCE(p_payload->>'customerPhoneHash', '')), '');
    IF v_coupon.max_uses_per_customer IS NOT NULL THEN
      SELECT count(*) INTO v_customer_uses
      FROM public.coupon_redemptions cr
      LEFT JOIN public.orders ord ON ord.id = cr.order_id
      WHERE cr.tenant_id = p_tenant_id
        AND cr.store_id = p_store_id
        AND cr.coupon_id = v_coupon.id
        AND cr.status = 'applied'
        AND (
          cr.customer_id = v_customer_id
          OR (v_consumer_account_id IS NOT NULL AND ord.consumer_account_id = v_consumer_account_id)
          OR (v_phone_hash IS NOT NULL AND cr.customer_phone_hash = v_phone_hash)
        );
      IF v_customer_uses >= v_coupon.max_uses_per_customer THEN
        RAISE EXCEPTION 'coupon_customer_limit_reached' USING ERRCODE = 'P0001';
      END IF;
    END IF;

    IF v_coupon.discount_type = 'percentage' THEN
      v_discount := FLOOR((v_eligible_subtotal::bigint * v_coupon.discount_value::bigint) / 100)::integer;
      IF v_coupon.max_discount_cents IS NOT NULL THEN
        v_discount := LEAST(v_discount, v_coupon.max_discount_cents);
      END IF;
    ELSE
      v_discount := LEAST(v_eligible_subtotal, v_coupon.discount_value);
    END IF;
    v_discount := GREATEST(0, LEAST(v_subtotal, v_discount));

    IF p_payload ? 'discountCents' AND p_payload->>'discountCents' IS NOT NULL THEN
      IF (p_payload->>'discountCents')::integer <> v_discount THEN
        RAISE EXCEPTION 'coupon_policy_changed' USING ERRCODE = 'P0001';
      END IF;
    END IF;

    v_coupon_code := v_coupon.code;
    v_promo_snapshot := jsonb_build_object(
      'type', 'coupon',
      'couponId', v_coupon.id,
      'code', v_coupon.code,
      'discountType', v_coupon.discount_type,
      'discountValue', v_coupon.discount_value,
      'discountCents', v_discount
    );
  ELSIF COALESCE((p_payload->>'cashbackRedeemedCents')::integer, 0) > 0 THEN
    IF v_consumer_account_id IS NULL THEN
      RAISE EXCEPTION 'consumer_required_for_loyalty' USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO v_cb_settings
    FROM public.cashback_settings
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id
    FOR SHARE;
    IF NOT FOUND OR NOT v_cb_settings.enabled THEN
      RAISE EXCEPTION 'cashback_program_disabled' USING ERRCODE = 'P0001';
    END IF;

    v_cashback_redeem := LEAST(v_subtotal, (p_payload->>'cashbackRedeemedCents')::integer);
    IF v_cashback_redeem <= 0 THEN
      RAISE EXCEPTION 'invalid_cashback_amount' USING ERRCODE = 'P0001';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('cb_wallet:' || p_tenant_id::text || ':' || p_store_id::text || ':' || v_customer_id::text)
    );

    -- Adquire lock FOR UPDATE nos lotes antes de apurar o saldo disponível.
    v_available_cb := 0;
    FOR v_cb_row IN
      SELECT id, remaining_cents
      FROM public.cashback_transactions
      WHERE tenant_id = p_tenant_id
        AND store_id = p_store_id
        AND customer_id = v_customer_id
        AND type = 'earn'
        AND remaining_cents > 0
        AND (expires_at IS NULL OR expires_at > pg_catalog.clock_timestamp())
      ORDER BY expires_at ASC NULLS LAST, created_at ASC, id ASC
      FOR UPDATE
    LOOP
      v_available_cb := v_available_cb + v_cb_row.remaining_cents;
    END LOOP;

    IF v_available_cb < v_cashback_redeem THEN
      RAISE EXCEPTION 'insufficient_cashback_balance' USING ERRCODE = 'P0001';
    END IF;

    v_discount := v_cashback_redeem;
    v_promo_snapshot := jsonb_build_object(
      'type', 'cashback',
      'cashbackRedeemedCents', v_cashback_redeem
    );
  ELSIF NULLIF(pg_catalog.btrim(COALESCE(p_payload->>'pointsRewardId', '')), '') IS NOT NULL THEN
    IF v_consumer_account_id IS NULL THEN
      RAISE EXCEPTION 'consumer_required_for_loyalty' USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO v_pts_settings
    FROM public.loyalty_points_settings
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id
    FOR SHARE;
    IF NOT FOUND OR NOT v_pts_settings.enabled THEN
      RAISE EXCEPTION 'loyalty_program_disabled' USING ERRCODE = 'P0001';
    END IF;

    v_points_reward_id := (p_payload->>'pointsRewardId')::uuid;
    SELECT * INTO v_reward
    FROM public.loyalty_rewards
    WHERE id = v_points_reward_id
      AND tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND active = true
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'loyalty_reward_unavailable' USING ERRCODE = 'P0001';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('pts_wallet:' || p_tenant_id::text || ':' || p_store_id::text || ':' || v_customer_id::text)
    );

    v_available_pts := 0;
    FOR v_pts_row IN
      SELECT id, remaining_points
      FROM public.loyalty_points_transactions
      WHERE tenant_id = p_tenant_id
        AND store_id = p_store_id
        AND customer_id = v_customer_id
        AND type = 'earn'
        AND remaining_points > 0
        AND (expires_at IS NULL OR expires_at > pg_catalog.clock_timestamp())
      ORDER BY expires_at ASC NULLS LAST, created_at ASC, id ASC
      FOR UPDATE
    LOOP
      v_available_pts := v_available_pts + v_pts_row.remaining_points;
    END LOOP;

    IF v_available_pts < GREATEST(v_reward.points_cost, COALESCE(v_pts_settings.min_points_to_redeem, 0)) THEN
      RAISE EXCEPTION 'insufficient_points_balance' USING ERRCODE = 'P0001';
    END IF;

    v_points_redeemed := v_reward.points_cost;
    v_discount := LEAST(v_subtotal, v_reward.discount_cents);
    v_promo_snapshot := jsonb_build_object(
      'type', 'points_reward',
      'rewardId', v_reward.id,
      'rewardName', v_reward.name,
      'pointsCost', v_reward.points_cost,
      'discountCents', v_discount
    );
  END IF;

  v_total := GREATEST(0, v_subtotal + v_delivery_fee - v_discount);
  IF p_payload->>'paymentMethod' = 'cash' AND p_payload ? 'changeForCents' AND p_payload->>'changeForCents' IS NOT NULL AND (p_payload->>'changeForCents')::integer < v_total THEN
    RAISE EXCEPTION 'invalid_change_amount' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.store_order_counters (tenant_id, store_id, next_number)
  VALUES (p_tenant_id, p_store_id, 1)
  ON CONFLICT (tenant_id, store_id) DO UPDATE SET next_number = public.store_order_counters.next_number + 1
  RETURNING next_number INTO v_number;

  INSERT INTO public.orders (
    tenant_id, store_id, customer_id, consumer_account_id, order_number, idempotency_key, request_hash,
    fulfillment_type, delivery_zone_id, delivery_zone_name, delivery_area_id, delivery_quote_id, delivery_coverage_snapshot,
    delivery_address, customer_name, customer_phone, subtotal_cents, delivery_fee_cents, discount_cents, total_cents,
    coupon_id, coupon_code, cashback_redeemed_cents, points_reward_id, points_redeemed, promotion_snapshot,
    payment_method, change_for_cents, notes
  ) VALUES (
    p_tenant_id, p_store_id, v_customer_id, v_consumer_account_id, v_number, p_idempotency_key, p_request_hash,
    p_payload->>'fulfillmentType', v_zone_id, v_zone_name, v_area_id, v_quote_id, v_coverage_snapshot,
    CASE WHEN p_payload->>'fulfillmentType' = 'delivery' THEN p_payload->'deliveryAddress' ELSE NULL END,
    p_payload->>'customerName', v_phone_digits, v_subtotal, v_delivery_fee, v_discount, v_total,
    v_coupon_id, v_coupon_code, v_cashback_redeem, v_points_reward_id, v_points_redeemed, v_promo_snapshot,
    p_payload->>'paymentMethod',
    CASE WHEN p_payload ? 'changeForCents' AND p_payload->>'changeForCents' IS NOT NULL THEN (p_payload->>'changeForCents')::integer END,
    NULLIF(p_payload->>'notes', '')
  ) RETURNING id INTO v_order_id;

  IF v_coupon_id IS NOT NULL THEN
    INSERT INTO public.coupon_redemptions (
      tenant_id, store_id, coupon_id, order_id, customer_id, customer_phone_hash, discount_cents, status
    ) VALUES (
      p_tenant_id, p_store_id, v_coupon_id, v_order_id, v_customer_id, v_phone_hash, v_discount, 'applied'
    );
  END IF;

  IF v_cashback_redeem > 0 THEN
    v_to_consume := v_cashback_redeem;
    FOR v_cb_row IN
      SELECT id, remaining_cents
      FROM public.cashback_transactions
      WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND customer_id = v_customer_id
        AND type = 'earn' AND remaining_cents > 0 AND (expires_at IS NULL OR expires_at > pg_catalog.clock_timestamp())
      ORDER BY expires_at ASC NULLS LAST, created_at ASC, id ASC
      FOR UPDATE
    LOOP
      EXIT WHEN v_to_consume <= 0;
      v_take := LEAST(v_cb_row.remaining_cents, v_to_consume);
      UPDATE public.cashback_transactions SET remaining_cents = remaining_cents - v_take WHERE id = v_cb_row.id;
      v_to_consume := v_to_consume - v_take;
    END LOOP;

    IF v_to_consume <> 0 THEN
      RAISE EXCEPTION 'insufficient_cashback_balance' USING ERRCODE = 'P0001';
    END IF;

    INSERT INTO public.cashback_transactions (
      tenant_id, store_id, customer_id, order_id, type, amount_cents, remaining_cents,
      idempotency_key, description, actor_user_id
    ) VALUES (
      p_tenant_id, p_store_id, v_customer_id, v_order_id, 'redeem', v_cashback_redeem, 0,
      'redeem_cb:' || v_order_id::text, 'Resgate no pedido #' || v_number, NULL
    );
  END IF;

  IF v_points_redeemed > 0 THEN
    v_to_consume := v_points_redeemed;
    FOR v_pts_row IN
      SELECT id, remaining_points
      FROM public.loyalty_points_transactions
      WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND customer_id = v_customer_id
        AND type = 'earn' AND remaining_points > 0 AND (expires_at IS NULL OR expires_at > pg_catalog.clock_timestamp())
      ORDER BY expires_at ASC NULLS LAST, created_at ASC, id ASC
      FOR UPDATE
    LOOP
      EXIT WHEN v_to_consume <= 0;
      v_take := LEAST(v_pts_row.remaining_points, v_to_consume);
      UPDATE public.loyalty_points_transactions SET remaining_points = remaining_points - v_take WHERE id = v_pts_row.id;
      v_to_consume := v_to_consume - v_take;
    END LOOP;

    IF v_to_consume <> 0 THEN
      RAISE EXCEPTION 'insufficient_points_balance' USING ERRCODE = 'P0001';
    END IF;

    INSERT INTO public.loyalty_points_transactions (
      tenant_id, store_id, customer_id, order_id, reward_id, type, points, remaining_points,
      idempotency_key, description, actor_user_id
    ) VALUES (
      p_tenant_id, p_store_id, v_customer_id, v_order_id, v_points_reward_id, 'redeem', v_points_redeemed, 0,
      'redeem_pts:' || v_order_id::text, 'Resgate de recompensa no pedido #' || v_number, NULL
    );
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_payload->'items') LOOP
    INSERT INTO public.order_items (tenant_id, order_id, product_id, product_name, variant_id, variant_name, quantity, unit_price_cents, extras_cents, total_cents)
    VALUES (
      p_tenant_id, v_order_id, (v_item->>'productId')::uuid, v_item->>'productName',
      (v_item->>'variantId')::uuid, v_item->>'variantName', (v_item->>'quantity')::integer,
      (v_item->>'unitPriceCents')::integer, (v_item->>'extrasCents')::integer, (v_item->>'totalCents')::integer
    ) RETURNING id INTO v_item_id;

    FOR v_modifier IN SELECT value FROM jsonb_array_elements(COALESCE(v_item->'modifiers', '[]'::jsonb)) LOOP
      INSERT INTO public.order_item_modifiers (tenant_id, order_item_id, group_id, group_name, option_id, option_name, quantity, unit_price_cents, total_cents)
      VALUES (
        p_tenant_id, v_item_id, (v_modifier->>'groupId')::uuid, v_modifier->>'groupName',
        (v_modifier->>'optionId')::uuid, v_modifier->>'optionName', (v_modifier->>'quantity')::integer,
        (v_modifier->>'unitPriceCents')::integer, (v_modifier->>'totalCents')::integer
      );
    END LOOP;
  END LOOP;

  RETURN jsonb_build_object(
    'id', v_order_id,
    'publicToken', (SELECT public_token FROM public.orders WHERE id = v_order_id),
    'orderNumber', v_number,
    'subtotalCents', v_subtotal,
    'discountCents', v_discount,
    'totalCents', v_total,
    'deliveryFeeCents', v_delivery_fee,
    'couponCode', v_coupon_code,
    'cashbackRedeemedCents', v_cashback_redeem,
    'pointsRedeemed', v_points_redeemed,
    'operationalStatus', 'pending',
    'paymentStatus', 'pending',
    'replayed', false
  );
END;
$$;

-- Coordenação de locks + verificação v_to_consume = 0 no PDV (create_pos_order)
CREATE OR REPLACE FUNCTION public.create_pos_order(
  p_tenant_id uuid,
  p_store_id uuid,
  p_actor_id uuid,
  p_idempotency_key uuid,
  p_request_hash text,
  p_payload jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_existing public.orders%ROWTYPE;
  v_cash_session public.cash_sessions%ROWTYPE;
  v_customer public.customers%ROWTYPE;
  v_coupon public.coupons%ROWTYPE;
  v_cb_settings public.cashback_settings%ROWTYPE;
  v_pts_settings public.loyalty_points_settings%ROWTYPE;
  v_reward public.loyalty_rewards%ROWTYPE;
  v_cb_row RECORD;
  v_pts_row RECORD;
  v_order_id uuid;
  v_item_id uuid;
  v_number integer;
  v_item jsonb;
  v_modifier jsonb;
  v_subtotal integer := 0;
  v_discount integer := 0;
  v_total integer;
  v_payment_method text;
  v_payment_status text;
  v_confirm_payment boolean := false;
  v_change_for_cents integer := NULL;
  v_change_cents integer := NULL;
  v_customer_id uuid := NULL;
  v_customer_name text := NULL;
  v_customer_phone text := NULL;
  v_cash_session_id uuid := NULL;
  v_proof_reference text := NULL;
  v_notes text := NULL;
  v_coupon_id uuid := NULL;
  v_coupon_code text := NULL;
  v_cashback_redeem integer := 0;
  v_points_reward_id uuid := NULL;
  v_points_redeemed integer := 0;
  v_promo_snapshot jsonb := NULL;
  v_total_uses integer := 0;
  v_customer_uses integer := 0;
  v_available_cb integer := 0;
  v_available_pts integer := 0;
  v_to_consume integer := 0;
  v_take integer := 0;
BEGIN
  IF p_request_hash !~ '^[0-9a-f]{64}$'
     OR pg_catalog.jsonb_typeof(p_payload) <> 'object'
     OR pg_catalog.jsonb_typeof(p_payload->'items') <> 'array'
     OR pg_catalog.jsonb_array_length(p_payload->'items') NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'invalid_pos_order_payload' USING ERRCODE = 'P0001';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('pos_order_idem:' || p_tenant_id::text || ':' || p_idempotency_key::text, 0)
  );

  SELECT * INTO v_existing
  FROM public.orders
  WHERE tenant_id = p_tenant_id AND idempotency_key = p_idempotency_key;

  IF FOUND THEN
    IF v_existing.request_hash <> p_request_hash THEN
      RAISE EXCEPTION 'idempotency_key_reused' USING ERRCODE = 'P0001';
    END IF;
    RETURN jsonb_build_object(
      'id', v_existing.id,
      'publicToken', v_existing.public_token,
      'orderNumber', v_existing.order_number,
      'source', v_existing.source,
      'fulfillmentType', v_existing.fulfillment_type,
      'customerId', v_existing.customer_id,
      'customerName', v_existing.customer_name,
      'subtotalCents', v_existing.subtotal_cents,
      'discountCents', v_existing.discount_cents,
      'totalCents', v_existing.total_cents,
      'couponCode', v_existing.coupon_code,
      'cashbackRedeemedCents', v_existing.cashback_redeemed_cents,
      'pointsRedeemed', v_existing.points_redeemed,
      'operationalStatus', v_existing.operational_status,
      'paymentMethod', v_existing.payment_method,
      'paymentStatus', v_existing.payment_status,
      'changeForCents', v_existing.change_for_cents,
      'changeCents', v_existing.change_cents,
      'replayed', true
    );
  END IF;

  v_payment_method := p_payload->>'paymentMethod';
  IF v_payment_method NOT IN ('cash', 'card', 'pix') THEN
    RAISE EXCEPTION 'invalid_payment_method' USING ERRCODE = 'P0001';
  END IF;

  IF NULLIF(pg_catalog.btrim(COALESCE(p_payload->>'customerId', '')), '') IS NOT NULL THEN
    SELECT * INTO v_customer
    FROM public.customers
    WHERE id = (p_payload->>'customerId')::uuid
      AND tenant_id = p_tenant_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'customer_not_found' USING ERRCODE = 'P0001';
    END IF;
    v_customer_id := v_customer.id;
    v_customer_name := v_customer.name;
    v_customer_phone := v_customer.phone;
  ELSE
    v_customer_name := NULLIF(pg_catalog.btrim(COALESCE(p_payload->>'customerName', '')), '');
    v_customer_phone := NULLIF(pg_catalog.regexp_replace(COALESCE(p_payload->>'customerPhone', ''), '\D', '', 'g'), '');
    IF v_customer_phone IS NOT NULL THEN
      INSERT INTO public.customers (tenant_id, name, phone)
      VALUES (p_tenant_id, COALESCE(v_customer_name, 'Cliente Balcão'), v_customer_phone)
      ON CONFLICT (tenant_id, phone) WHERE consumer_account_id IS NULL
      DO UPDATE SET name = COALESCE(NULLIF(EXCLUDED.name, 'Cliente Balcão'), public.customers.name), updated_at = pg_catalog.now()
      RETURNING id, name INTO v_customer_id, v_customer_name;
    END IF;
  END IF;

  FOR v_item IN SELECT value FROM pg_catalog.jsonb_array_elements(p_payload->'items') LOOP
    IF COALESCE((v_item->>'quantity')::integer, 0) NOT BETWEEN 1 AND 50
       OR COALESCE((v_item->>'unitPriceCents')::integer, -1) < 0
       OR COALESCE((v_item->>'extrasCents')::integer, -1) < 0
       OR COALESCE((v_item->>'totalCents')::integer, -1) <> (v_item->>'quantity')::integer * ((v_item->>'unitPriceCents')::integer + (v_item->>'extrasCents')::integer) THEN
      RAISE EXCEPTION 'invalid_item_snapshot' USING ERRCODE = 'P0001';
    END IF;
    v_subtotal := v_subtotal + (v_item->>'totalCents')::integer;
  END LOOP;

  IF NULLIF(pg_catalog.btrim(COALESCE(p_payload->>'couponId', '')), '') IS NOT NULL THEN
    v_coupon_id := (p_payload->>'couponId')::uuid;
    SELECT * INTO v_coupon
    FROM public.coupons
    WHERE id = v_coupon_id
      AND tenant_id = p_tenant_id
      AND store_id = p_store_id
    FOR UPDATE;

    IF NOT FOUND OR NOT v_coupon.active THEN
      RAISE EXCEPTION 'coupon_unavailable' USING ERRCODE = 'P0001';
    END IF;
    IF v_coupon.starts_at IS NOT NULL AND pg_catalog.now() < v_coupon.starts_at THEN
      RAISE EXCEPTION 'coupon_not_started' USING ERRCODE = 'P0001';
    END IF;
    IF v_coupon.expires_at IS NOT NULL AND pg_catalog.now() > v_coupon.expires_at THEN
      RAISE EXCEPTION 'coupon_expired' USING ERRCODE = 'P0001';
    END IF;
    IF v_coupon.applies_to_fulfillment = 'delivery' THEN
      RAISE EXCEPTION 'coupon_fulfillment_mismatch' USING ERRCODE = 'P0001';
    END IF;

    IF v_coupon.max_total_uses IS NOT NULL THEN
      SELECT count(*) INTO v_total_uses
      FROM public.coupon_redemptions
      WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND coupon_id = v_coupon.id AND status = 'applied';
      IF v_total_uses >= v_coupon.max_total_uses THEN
        RAISE EXCEPTION 'coupon_usage_limit_reached' USING ERRCODE = 'P0001';
      END IF;
    END IF;

    IF v_coupon.max_uses_per_customer IS NOT NULL AND v_customer_id IS NOT NULL THEN
      SELECT count(*) INTO v_customer_uses
      FROM public.coupon_redemptions
      WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND coupon_id = v_coupon.id
        AND customer_id = v_customer_id AND status = 'applied';
      IF v_customer_uses >= v_coupon.max_uses_per_customer THEN
        RAISE EXCEPTION 'coupon_customer_limit_reached' USING ERRCODE = 'P0001';
      END IF;
    END IF;

    v_discount := GREATEST(0, LEAST(v_subtotal, COALESCE((p_payload->>'discountCents')::integer, 0)));
    v_coupon_code := v_coupon.code;
    v_promo_snapshot := jsonb_build_object(
      'type', 'coupon',
      'couponId', v_coupon.id,
      'code', v_coupon.code,
      'discountType', v_coupon.discount_type,
      'discountValue', v_coupon.discount_value,
      'discountCents', v_discount
    );
  ELSIF COALESCE((p_payload->>'cashbackRedeemedCents')::integer, 0) > 0 THEN
    IF v_customer_id IS NULL THEN
      RAISE EXCEPTION 'customer_required_for_cashback' USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO v_cb_settings
    FROM public.cashback_settings
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id
    FOR SHARE;
    IF NOT FOUND OR NOT v_cb_settings.enabled THEN
      RAISE EXCEPTION 'cashback_program_disabled' USING ERRCODE = 'P0001';
    END IF;

    v_cashback_redeem := LEAST(v_subtotal, (p_payload->>'cashbackRedeemedCents')::integer);
    IF v_cashback_redeem <= 0 THEN
      RAISE EXCEPTION 'invalid_cashback_amount' USING ERRCODE = 'P0001';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('cb_wallet:' || p_tenant_id::text || ':' || p_store_id::text || ':' || v_customer_id::text)
    );

    v_available_cb := 0;
    FOR v_cb_row IN
      SELECT id, remaining_cents
      FROM public.cashback_transactions
      WHERE tenant_id = p_tenant_id
        AND store_id = p_store_id
        AND customer_id = v_customer_id
        AND type = 'earn'
        AND remaining_cents > 0
        AND (expires_at IS NULL OR expires_at > pg_catalog.clock_timestamp())
      ORDER BY expires_at ASC NULLS LAST, created_at ASC, id ASC
      FOR UPDATE
    LOOP
      v_available_cb := v_available_cb + v_cb_row.remaining_cents;
    END LOOP;

    IF v_available_cb < v_cashback_redeem THEN
      RAISE EXCEPTION 'insufficient_cashback_balance' USING ERRCODE = 'P0001';
    END IF;

    v_discount := v_cashback_redeem;
    v_promo_snapshot := jsonb_build_object(
      'type', 'cashback',
      'cashbackRedeemedCents', v_cashback_redeem
    );
  ELSIF NULLIF(pg_catalog.btrim(COALESCE(p_payload->>'pointsRewardId', '')), '') IS NOT NULL THEN
    IF v_customer_id IS NULL THEN
      RAISE EXCEPTION 'customer_required_for_loyalty' USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO v_pts_settings
    FROM public.loyalty_points_settings
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id
    FOR SHARE;
    IF NOT FOUND OR NOT v_pts_settings.enabled THEN
      RAISE EXCEPTION 'loyalty_program_disabled' USING ERRCODE = 'P0001';
    END IF;

    v_points_reward_id := (p_payload->>'pointsRewardId')::uuid;
    SELECT * INTO v_reward
    FROM public.loyalty_rewards
    WHERE id = v_points_reward_id
      AND tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND active = true
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'loyalty_reward_unavailable' USING ERRCODE = 'P0001';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('pts_wallet:' || p_tenant_id::text || ':' || p_store_id::text || ':' || v_customer_id::text)
    );

    v_available_pts := 0;
    FOR v_pts_row IN
      SELECT id, remaining_points
      FROM public.loyalty_points_transactions
      WHERE tenant_id = p_tenant_id
        AND store_id = p_store_id
        AND customer_id = v_customer_id
        AND type = 'earn'
        AND remaining_points > 0
        AND (expires_at IS NULL OR expires_at > pg_catalog.clock_timestamp())
      ORDER BY expires_at ASC NULLS LAST, created_at ASC, id ASC
      FOR UPDATE
    LOOP
      v_available_pts := v_available_pts + v_pts_row.remaining_points;
    END LOOP;

    IF v_available_pts < GREATEST(v_reward.points_cost, COALESCE(v_pts_settings.min_points_to_redeem, 0)) THEN
      RAISE EXCEPTION 'insufficient_points_balance' USING ERRCODE = 'P0001';
    END IF;

    v_points_redeemed := v_reward.points_cost;
    v_discount := LEAST(v_subtotal, v_reward.discount_cents);
    v_promo_snapshot := jsonb_build_object(
      'type', 'points_reward',
      'rewardId', v_reward.id,
      'rewardName', v_reward.name,
      'pointsCost', v_reward.points_cost,
      'discountCents', v_discount
    );
  END IF;

  v_total := GREATEST(0, v_subtotal - v_discount);
  v_confirm_payment := COALESCE((p_payload->>'confirmPayment')::boolean, false);
  v_proof_reference := NULLIF(pg_catalog.btrim(COALESCE(p_payload->>'proofReference', '')), '');
  v_notes := NULLIF(pg_catalog.btrim(COALESCE(p_payload->>'notes', '')), '');

  IF p_payload ? 'changeForCents' AND p_payload->>'changeForCents' IS NOT NULL THEN
    IF v_payment_method <> 'cash' THEN RAISE EXCEPTION 'invalid_change_payment_method' USING ERRCODE = 'P0001'; END IF;
    v_change_for_cents := (p_payload->>'changeForCents')::integer;
    IF v_change_for_cents < v_total THEN RAISE EXCEPTION 'invalid_change_amount' USING ERRCODE = 'P0001'; END IF;
    IF v_change_for_cents > v_total THEN v_change_cents := v_change_for_cents - v_total; END IF;
  END IF;

  IF v_confirm_payment THEN
    SELECT * INTO v_cash_session
    FROM public.cash_sessions
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND status = 'open'
    FOR UPDATE;

    IF FOUND THEN v_cash_session_id := v_cash_session.id; END IF;
    IF v_payment_method = 'cash' AND v_cash_session_id IS NULL THEN
      RAISE EXCEPTION 'cash_session_required' USING ERRCODE = 'P0001';
    END IF;
    v_payment_status := 'paid';
  ELSE
    v_payment_status := 'pending';
  END IF;

  INSERT INTO public.store_order_counters (tenant_id, store_id, next_number)
  VALUES (p_tenant_id, p_store_id, 1)
  ON CONFLICT (tenant_id, store_id) DO UPDATE SET next_number = public.store_order_counters.next_number + 1
  RETURNING next_number INTO v_number;

  INSERT INTO public.orders (
    tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash,
    source, fulfillment_type, customer_name, customer_phone,
    subtotal_cents, delivery_fee_cents, discount_cents, total_cents,
    coupon_id, coupon_code, cashback_redeemed_cents, points_reward_id, points_redeemed, promotion_snapshot,
    payment_method, payment_status, operational_status, change_for_cents, notes, created_by_user_id
  ) VALUES (
    p_tenant_id, p_store_id, v_customer_id, v_number, p_idempotency_key, p_request_hash,
    'pos', 'pickup', v_customer_name, v_customer_phone,
    v_subtotal, 0, v_discount, v_total,
    v_coupon_id, v_coupon_code, v_cashback_redeem, v_points_reward_id, v_points_redeemed, v_promo_snapshot,
    v_payment_method, v_payment_status, 'accepted', v_change_for_cents, v_notes, p_actor_id
  ) RETURNING id INTO v_order_id;

  IF v_coupon_id IS NOT NULL THEN
    INSERT INTO public.coupon_redemptions (
      tenant_id, store_id, coupon_id, order_id, customer_id, discount_cents, status
    ) VALUES (
      p_tenant_id, p_store_id, v_coupon_id, v_order_id, v_customer_id, v_discount, 'applied'
    );
  END IF;

  IF v_cashback_redeem > 0 THEN
    v_to_consume := v_cashback_redeem;
    FOR v_cb_row IN
      SELECT id, remaining_cents
      FROM public.cashback_transactions
      WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND customer_id = v_customer_id
        AND type = 'earn' AND remaining_cents > 0 AND (expires_at IS NULL OR expires_at > pg_catalog.clock_timestamp())
      ORDER BY expires_at ASC NULLS LAST, created_at ASC, id ASC
      FOR UPDATE
    LOOP
      EXIT WHEN v_to_consume <= 0;
      v_take := LEAST(v_cb_row.remaining_cents, v_to_consume);
      UPDATE public.cashback_transactions SET remaining_cents = remaining_cents - v_take WHERE id = v_cb_row.id;
      v_to_consume := v_to_consume - v_take;
    END LOOP;

    IF v_to_consume <> 0 THEN
      RAISE EXCEPTION 'insufficient_cashback_balance' USING ERRCODE = 'P0001';
    END IF;

    INSERT INTO public.cashback_transactions (
      tenant_id, store_id, customer_id, order_id, type, amount_cents, remaining_cents,
      idempotency_key, description, actor_user_id
    ) VALUES (
      p_tenant_id, p_store_id, v_customer_id, v_order_id, 'redeem', v_cashback_redeem, 0,
      'redeem_cb:' || v_order_id::text, 'Resgate no pedido PDV #' || v_number, p_actor_id
    );
  END IF;

  IF v_points_redeemed > 0 THEN
    v_to_consume := v_points_redeemed;
    FOR v_pts_row IN
      SELECT id, remaining_points
      FROM public.loyalty_points_transactions
      WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND customer_id = v_customer_id
        AND type = 'earn' AND remaining_points > 0 AND (expires_at IS NULL OR expires_at > pg_catalog.clock_timestamp())
      ORDER BY expires_at ASC NULLS LAST, created_at ASC, id ASC
      FOR UPDATE
    LOOP
      EXIT WHEN v_to_consume <= 0;
      v_take := LEAST(v_pts_row.remaining_points, v_to_consume);
      UPDATE public.loyalty_points_transactions SET remaining_points = remaining_points - v_take WHERE id = v_pts_row.id;
      v_to_consume := v_to_consume - v_take;
    END LOOP;

    IF v_to_consume <> 0 THEN
      RAISE EXCEPTION 'insufficient_points_balance' USING ERRCODE = 'P0001';
    END IF;

    INSERT INTO public.loyalty_points_transactions (
      tenant_id, store_id, customer_id, order_id, reward_id, type, points, remaining_points,
      idempotency_key, description, actor_user_id
    ) VALUES (
      p_tenant_id, p_store_id, v_customer_id, v_order_id, v_points_reward_id, 'redeem', v_points_redeemed, 0,
      'redeem_pts:' || v_order_id::text, 'Resgate de recompensa no pedido PDV #' || v_number, p_actor_id
    );
  END IF;

  FOR v_item IN SELECT value FROM pg_catalog.jsonb_array_elements(p_payload->'items') LOOP
    INSERT INTO public.order_items (
      tenant_id, order_id, product_id, product_name, variant_id, variant_name,
      quantity, unit_price_cents, extras_cents, total_cents, notes
    ) VALUES (
      p_tenant_id, v_order_id, (v_item->>'productId')::uuid, v_item->>'productName',
      (v_item->>'variantId')::uuid, v_item->>'variantName', (v_item->>'quantity')::integer,
      (v_item->>'unitPriceCents')::integer, (v_item->>'extrasCents')::integer, (v_item->>'totalCents')::integer,
      NULLIF(pg_catalog.btrim(COALESCE(v_item->>'notes', '')), '')
    ) RETURNING id INTO v_item_id;

    FOR v_modifier IN SELECT value FROM pg_catalog.jsonb_array_elements(COALESCE(v_item->'modifiers', '[]'::jsonb)) LOOP
      INSERT INTO public.order_item_modifiers (
        tenant_id, order_item_id, group_id, group_name, option_id, option_name, quantity, unit_price_cents, total_cents
      ) VALUES (
        p_tenant_id, v_item_id, (v_modifier->>'groupId')::uuid, v_modifier->>'groupName',
        (v_modifier->>'optionId')::uuid, v_modifier->>'optionName', (v_modifier->>'quantity')::integer,
        (v_modifier->>'unitPriceCents')::integer, (v_modifier->>'totalCents')::integer
      );
    END LOOP;
  END LOOP;

  INSERT INTO public.order_status_history (
    tenant_id, order_id, previous_status, new_status, changed_by_user_id, source, reason
  ) VALUES (
    p_tenant_id, v_order_id, NULL, 'accepted', p_actor_id, 'store', 'Pedido lançado no PDV de balcão'
  );

  PERFORM public.apply_order_inventory_consumption(p_tenant_id, p_store_id, v_order_id, p_actor_id);

  INSERT INTO public.payment_records (
    tenant_id, order_id, method, status, amount_cents
  ) VALUES (
    p_tenant_id, v_order_id, v_payment_method, v_payment_status, v_total
  );

  IF v_confirm_payment THEN
    INSERT INTO public.payment_events (
      tenant_id, store_id, order_id, cash_session_id,
      action, method, amount_cents, change_cents,
      performed_by_user_id, proof_reference, idempotency_key, created_at
    ) VALUES (
      p_tenant_id, p_store_id, v_order_id, v_cash_session_id,
      'confirm', v_payment_method, v_total, v_change_cents,
      p_actor_id, v_proof_reference, p_idempotency_key, pg_catalog.now()
    );
  END IF;

  RETURN jsonb_build_object(
    'id', v_order_id,
    'publicToken', (SELECT public_token FROM public.orders WHERE id = v_order_id),
    'orderNumber', v_number,
    'source', 'pos',
    'fulfillmentType', 'pickup',
    'customerId', v_customer_id,
    'customerName', v_customer_name,
    'subtotalCents', v_subtotal,
    'discountCents', v_discount,
    'totalCents', v_total,
    'couponCode', v_coupon_code,
    'cashbackRedeemedCents', v_cashback_redeem,
    'pointsRedeemed', v_points_redeemed,
    'operationalStatus', 'accepted',
    'paymentMethod', v_payment_method,
    'paymentStatus', v_payment_status,
    'changeForCents', v_change_for_cents,
    'changeCents', v_change_cents,
    'cashSessionId', v_cash_session_id,
    'replayed', false
  );
END;
$$;

-- Coordenação de locks de carteira no crédito (accrue_order_loyalty) e na reversão (reverse_order_loyalty)
CREATE OR REPLACE FUNCTION public.accrue_order_loyalty(
  p_tenant_id uuid,
  p_store_id uuid,
  p_order_id uuid,
  p_actor_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_cb public.cashback_settings%ROWTYPE;
  v_pts public.loyalty_points_settings%ROWTYPE;
  v_eligible_cents integer := 0;
  v_cb_earned integer := 0;
  v_pts_earned integer := 0;
  v_cb_expires timestamptz := NULL;
  v_pts_expires timestamptz := NULL;
BEGIN
  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id AND tenant_id = p_tenant_id AND store_id = p_store_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('eligible', false, 'reason', 'order_not_found');
  END IF;

  IF v_order.customer_id IS NULL OR v_order.payment_status <> 'paid' OR v_order.operational_status = 'canceled' THEN
    RETURN jsonb_build_object('eligible', false, 'reason', 'not_paid_or_anonymous');
  END IF;

  v_eligible_cents := GREATEST(0, COALESCE(v_order.total_cents, 0) - COALESCE(v_order.delivery_fee_cents, 0));
  IF v_eligible_cents <= 0 THEN
    RETURN jsonb_build_object('eligible', false, 'reason', 'zero_eligible_amount');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('cb_wallet:' || p_tenant_id::text || ':' || p_store_id::text || ':' || v_order.customer_id::text)
  );
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('pts_wallet:' || p_tenant_id::text || ':' || p_store_id::text || ':' || v_order.customer_id::text)
  );

  SELECT * INTO v_cb
  FROM public.cashback_settings
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id
  FOR SHARE;

  IF FOUND AND v_cb.enabled AND v_cb.percent_bps > 0 AND v_eligible_cents >= v_cb.min_order_cents THEN
    IF v_cb.allow_with_coupon OR v_order.coupon_id IS NULL THEN
      v_cb_earned := FLOOR((v_eligible_cents::bigint * v_cb.percent_bps::bigint) / 10000)::integer;
      IF v_cb.max_cashback_per_order_cents IS NOT NULL THEN
        v_cb_earned := LEAST(v_cb_earned, v_cb.max_cashback_per_order_cents);
      END IF;
      IF v_cb_earned > 0 THEN
        IF v_cb.expiration_days IS NOT NULL THEN
          v_cb_expires := pg_catalog.now() + pg_catalog.make_interval(days => v_cb.expiration_days);
        END IF;
        INSERT INTO public.cashback_transactions (
          tenant_id, store_id, customer_id, order_id, type, amount_cents, remaining_cents,
          expires_at, idempotency_key, description, actor_user_id
        ) VALUES (
          p_tenant_id, p_store_id, v_order.customer_id, v_order.id, 'earn', v_cb_earned, v_cb_earned,
          v_cb_expires, 'earn_cb:' || v_order.id::text, 'Cashback do pedido #' || v_order.order_number, p_actor_id
        ) ON CONFLICT (tenant_id, store_id, idempotency_key) DO NOTHING;
      END IF;
    END IF;
  END IF;

  SELECT * INTO v_pts
  FROM public.loyalty_points_settings
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id
  FOR SHARE;

  IF FOUND AND v_pts.enabled AND v_pts.points_per_real > 0 THEN
    v_pts_earned := FLOOR(v_eligible_cents / 100.0)::integer * v_pts.points_per_real;
    IF v_pts_earned > 0 THEN
      IF v_pts.expiration_days IS NOT NULL THEN
        v_pts_expires := pg_catalog.now() + pg_catalog.make_interval(days => v_pts.expiration_days);
      END IF;
      INSERT INTO public.loyalty_points_transactions (
        tenant_id, store_id, customer_id, order_id, type, points, remaining_points,
        expires_at, idempotency_key, description, actor_user_id
      ) VALUES (
        p_tenant_id, p_store_id, v_order.customer_id, v_order.id, 'earn', v_pts_earned, v_pts_earned,
        v_pts_expires, 'earn_pts:' || v_order.id::text, 'Pontos do pedido #' || v_order.order_number, p_actor_id
      ) ON CONFLICT (tenant_id, store_id, idempotency_key) DO NOTHING;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'eligible', true,
    'cashbackEarnedCents', v_cb_earned,
    'pointsEarned', v_pts_earned
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.reverse_order_loyalty(
  p_tenant_id uuid,
  p_store_id uuid,
  p_order_id uuid,
  p_actor_id uuid DEFAULT NULL,
  p_reason text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_earn_cb public.cashback_transactions%ROWTYPE;
  v_redeem_cb public.cashback_transactions%ROWTYPE;
  v_earn_pts public.loyalty_points_transactions%ROWTYPE;
  v_redeem_pts public.loyalty_points_transactions%ROWTYPE;
BEGIN
  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id AND tenant_id = p_tenant_id AND store_id = p_store_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('reversed', false, 'reason', 'order_not_found');
  END IF;

  UPDATE public.coupon_redemptions
  SET status = 'reversed', reversed_at = pg_catalog.now()
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND order_id = p_order_id AND status = 'applied';

  IF v_order.customer_id IS NOT NULL THEN
    -- Adquire locks das carteiras na mesma ordem canônica do checkout/PDV para evitar corridas.
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('cb_wallet:' || p_tenant_id::text || ':' || p_store_id::text || ':' || v_order.customer_id::text)
    );
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('pts_wallet:' || p_tenant_id::text || ':' || p_store_id::text || ':' || v_order.customer_id::text)
    );

    -- Reverter cashback ganho neste pedido (idempotente; exclui devolução rev_redeem_cb)
    SELECT * INTO v_earn_cb
    FROM public.cashback_transactions
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND order_id = p_order_id
      AND type = 'earn'
      AND idempotency_key NOT LIKE 'rev_%'
    LIMIT 1
    FOR UPDATE;

    IF FOUND THEN
      UPDATE public.cashback_transactions SET remaining_cents = 0 WHERE id = v_earn_cb.id;
      INSERT INTO public.cashback_transactions (
        tenant_id, store_id, customer_id, order_id, type, amount_cents, remaining_cents,
        idempotency_key, description, actor_user_id
      ) VALUES (
        p_tenant_id, p_store_id, v_order.customer_id, p_order_id, 'reverse_earn', v_earn_cb.amount_cents, 0,
        'rev_earn_cb:' || p_order_id::text, COALESCE(p_reason, 'Estorno de cashback do pedido #' || v_order.order_number), p_actor_id
      ) ON CONFLICT (tenant_id, store_id, idempotency_key) DO NOTHING;
    END IF;

    -- Devolver cashback resgatado neste pedido (idempotente)
    SELECT * INTO v_redeem_cb
    FROM public.cashback_transactions
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND order_id = p_order_id AND type = 'redeem'
    LIMIT 1
    FOR UPDATE;

    IF FOUND THEN
      INSERT INTO public.cashback_transactions (
        tenant_id, store_id, customer_id, order_id, type, amount_cents, remaining_cents,
        idempotency_key, description, actor_user_id
      ) VALUES (
        p_tenant_id, p_store_id, v_order.customer_id, p_order_id, 'earn', v_redeem_cb.amount_cents, v_redeem_cb.amount_cents,
        'rev_redeem_cb:' || p_order_id::text, COALESCE(p_reason, 'Devolução de cashback do pedido #' || v_order.order_number), p_actor_id
      ) ON CONFLICT (tenant_id, store_id, idempotency_key) DO NOTHING;
    END IF;

    -- Reverter pontos ganhos neste pedido (idempotente; exclui devolução rev_redeem_pts)
    SELECT * INTO v_earn_pts
    FROM public.loyalty_points_transactions
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND order_id = p_order_id
      AND type = 'earn'
      AND idempotency_key NOT LIKE 'rev_%'
    LIMIT 1
    FOR UPDATE;

    IF FOUND THEN
      UPDATE public.loyalty_points_transactions SET remaining_points = 0 WHERE id = v_earn_pts.id;
      INSERT INTO public.loyalty_points_transactions (
        tenant_id, store_id, customer_id, order_id, type, points, remaining_points,
        idempotency_key, description, actor_user_id
      ) VALUES (
        p_tenant_id, p_store_id, v_order.customer_id, p_order_id, 'reverse_earn', v_earn_pts.points, 0,
        'rev_earn_pts:' || p_order_id::text, COALESCE(p_reason, 'Estorno de pontos do pedido #' || v_order.order_number), p_actor_id
      ) ON CONFLICT (tenant_id, store_id, idempotency_key) DO NOTHING;
    END IF;

    -- Devolver pontos resgatados neste pedido (idempotente)
    SELECT * INTO v_redeem_pts
    FROM public.loyalty_points_transactions
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND order_id = p_order_id AND type = 'redeem'
    LIMIT 1
    FOR UPDATE;

    IF FOUND THEN
      INSERT INTO public.loyalty_points_transactions (
        tenant_id, store_id, customer_id, order_id, reward_id, type, points, remaining_points,
        idempotency_key, description, actor_user_id
      ) VALUES (
        p_tenant_id, p_store_id, v_order.customer_id, p_order_id, v_redeem_pts.reward_id, 'earn', v_redeem_pts.points, v_redeem_pts.points,
        'rev_redeem_pts:' || p_order_id::text, COALESCE(p_reason, 'Devolução de pontos do pedido #' || v_order.order_number), p_actor_id
      ) ON CONFLICT (tenant_id, store_id, idempotency_key) DO NOTHING;
    END IF;
  END IF;

  RETURN jsonb_build_object('reversed', true, 'orderId', p_order_id);
END;
$$;

-- ============================================================================
-- 11. Ciclo de vida atômico de identidade, revogação durável, refresh distribuído
--     e replay idempotente pré-check sem mutações
-- ============================================================================

CREATE OR REPLACE FUNCTION public.register_consumer_account_atomic(
  p_auth_user_id uuid,
  p_full_name text,
  p_email text,
  p_phone text DEFAULT NULL,
  p_email_verified boolean DEFAULT false,
  p_marketing_opt_in boolean DEFAULT false,
  p_whatsapp_opt_in boolean DEFAULT false,
  p_push_opt_in boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_existing_kind text;
  v_consumer public.consumer_accounts%ROWTYPE;
BEGIN
  IF p_auth_user_id IS NULL OR NULLIF(pg_catalog.btrim(COALESCE(p_email, '')), '') IS NULL THEN
    RAISE EXCEPTION 'invalid_consumer_registration' USING ERRCODE = 'P0001';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('identity:' || p_auth_user_id::text, 0));

  SELECT ic.identity_kind INTO v_existing_kind
  FROM public.identity_classifications ic
  WHERE ic.auth_user_id = p_auth_user_id;

  IF v_existing_kind IN ('operational', 'platform')
     OR EXISTS (SELECT 1 FROM public.platform_users pu WHERE pu.user_id = p_auth_user_id AND pu.status <> 'revoked')
     OR EXISTS (SELECT 1 FROM public.tenant_memberships tm WHERE tm.user_id = p_auth_user_id)
     OR EXISTS (SELECT 1 FROM public.store_memberships sm WHERE sm.user_id = p_auth_user_id)
     OR EXISTS (SELECT 1 FROM public.profiles pr WHERE pr.id = p_auth_user_id) THEN
    RETURN jsonb_build_object('outcome', 'conflict_operational');
  END IF;

  SELECT * INTO v_consumer
  FROM public.consumer_accounts ca
  WHERE ca.auth_user_id = p_auth_user_id
  FOR UPDATE;

  IF FOUND THEN
    INSERT INTO public.identity_classifications (auth_user_id, identity_kind, consumer_account_id, status)
    VALUES (p_auth_user_id, 'consumer', v_consumer.id, CASE WHEN v_consumer.status = 'deleted' THEN 'pending_deletion' ELSE 'active' END)
    ON CONFLICT (auth_user_id) DO NOTHING;
    RETURN jsonb_build_object('outcome', 'existing', 'consumer', pg_catalog.to_jsonb(v_consumer));
  END IF;

  IF v_existing_kind = 'consumer' THEN
    -- Caso conta já tenha sido anonimizada/excluída antes da exclusão no GoTrue, não recria acesso.
    IF EXISTS (
      SELECT 1 FROM public.identity_classifications ic
      WHERE ic.auth_user_id = p_auth_user_id AND ic.status IN ('pending_deletion', 'deleted')
    ) THEN
      RETURN jsonb_build_object('outcome', 'conflict_operational');
    END IF;
  END IF;

  INSERT INTO public.consumer_accounts (
    auth_user_id,
    full_name,
    email,
    phone,
    email_verified,
    marketing_opt_in,
    whatsapp_opt_in,
    push_opt_in,
    privacy_accepted_at,
    status
  ) VALUES (
    p_auth_user_id,
    pg_catalog.btrim(p_full_name),
    pg_catalog.lower(pg_catalog.btrim(p_email)),
    NULLIF(pg_catalog.btrim(COALESCE(p_phone, '')), ''),
    COALESCE(p_email_verified, false),
    COALESCE(p_marketing_opt_in, false),
    COALESCE(p_whatsapp_opt_in, false),
    COALESCE(p_push_opt_in, false),
    pg_catalog.clock_timestamp(),
    'active'
  )
  RETURNING * INTO v_consumer;

  INSERT INTO public.identity_classifications (auth_user_id, identity_kind, consumer_account_id, status)
  VALUES (p_auth_user_id, 'consumer', v_consumer.id, 'active')
  ON CONFLICT (auth_user_id) DO UPDATE
    SET consumer_account_id = v_consumer.id,
        status = 'active',
        updated_at = pg_catalog.clock_timestamp();

  UPDATE public.consumer_signup_intents
  SET consumed_at = pg_catalog.clock_timestamp(),
      updated_at = pg_catalog.clock_timestamp()
  WHERE auth_user_id = p_auth_user_id
    AND consumed_at IS NULL;

  RETURN jsonb_build_object('outcome', 'created', 'consumer', pg_catalog.to_jsonb(v_consumer));
END;
$$;

REVOKE ALL ON FUNCTION public.register_consumer_account_atomic(uuid, text, text, text, boolean, boolean, boolean, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_consumer_account_atomic(uuid, text, text, text, boolean, boolean, boolean, boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.record_consumer_signup_intent(
  p_auth_user_id uuid,
  p_full_name text,
  p_email text,
  p_phone text DEFAULT NULL,
  p_marketing_opt_in boolean DEFAULT false,
  p_whatsapp_opt_in boolean DEFAULT false,
  p_push_opt_in boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_existing_kind text;
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF p_auth_user_id IS NULL OR NULLIF(pg_catalog.btrim(COALESCE(p_email, '')), '') IS NULL OR NULLIF(pg_catalog.btrim(COALESCE(p_full_name, '')), '') IS NULL THEN
    RAISE EXCEPTION 'invalid_consumer_registration' USING ERRCODE = 'P0001';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('identity:' || p_auth_user_id::text, 0));

  SELECT ic.identity_kind INTO v_existing_kind
  FROM public.identity_classifications ic
  WHERE ic.auth_user_id = p_auth_user_id;

  IF v_existing_kind IN ('operational', 'platform')
     OR EXISTS (SELECT 1 FROM public.platform_users pu WHERE pu.user_id = p_auth_user_id AND pu.status <> 'revoked')
     OR EXISTS (SELECT 1 FROM public.tenant_memberships tm WHERE tm.user_id = p_auth_user_id)
     OR EXISTS (SELECT 1 FROM public.store_memberships sm WHERE sm.user_id = p_auth_user_id)
     OR EXISTS (SELECT 1 FROM public.profiles pr WHERE pr.id = p_auth_user_id)
     OR EXISTS (
       SELECT 1 FROM public.identity_classifications ic
       WHERE ic.auth_user_id = p_auth_user_id AND ic.status IN ('pending_deletion', 'deleted')
     ) THEN
    RETURN jsonb_build_object('outcome', 'conflict_operational');
  END IF;

  INSERT INTO public.consumer_signup_intents (
    auth_user_id, email, full_name, phone,
    marketing_opt_in, whatsapp_opt_in, push_opt_in,
    privacy_accepted_at, expires_at, consumed_at
  ) VALUES (
    p_auth_user_id,
    pg_catalog.lower(pg_catalog.btrim(p_email)),
    pg_catalog.btrim(p_full_name),
    NULLIF(pg_catalog.btrim(COALESCE(p_phone, '')), ''),
    COALESCE(p_marketing_opt_in, false),
    COALESCE(p_whatsapp_opt_in, false),
    COALESCE(p_push_opt_in, false),
    v_now,
    v_now + interval '7 days',
    NULL
  )
  ON CONFLICT (auth_user_id) DO UPDATE
    SET email = EXCLUDED.email,
        full_name = EXCLUDED.full_name,
        phone = EXCLUDED.phone,
        marketing_opt_in = EXCLUDED.marketing_opt_in,
        whatsapp_opt_in = EXCLUDED.whatsapp_opt_in,
        push_opt_in = EXCLUDED.push_opt_in,
        privacy_accepted_at = EXCLUDED.privacy_accepted_at,
        expires_at = EXCLUDED.expires_at,
        updated_at = v_now
    WHERE public.consumer_signup_intents.consumed_at IS NULL;

  RETURN jsonb_build_object('outcome', 'recorded', 'privacyAcceptedAt', v_now);
END;
$$;

REVOKE ALL ON FUNCTION public.record_consumer_signup_intent(uuid, text, text, text, boolean, boolean, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_consumer_signup_intent(uuid, text, text, text, boolean, boolean, boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.recover_consumer_from_signup_intent(
  p_auth_user_id uuid,
  p_email_verified boolean DEFAULT true
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_existing_kind text;
  v_consumer public.consumer_accounts%ROWTYPE;
  v_intent public.consumer_signup_intents%ROWTYPE;
BEGIN
  IF p_auth_user_id IS NULL THEN
    RETURN jsonb_build_object('outcome', 'invalid_user');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('identity:' || p_auth_user_id::text, 0));

  SELECT ic.identity_kind INTO v_existing_kind
  FROM public.identity_classifications ic
  WHERE ic.auth_user_id = p_auth_user_id;

  IF v_existing_kind IN ('operational', 'platform')
     OR EXISTS (SELECT 1 FROM public.platform_users pu WHERE pu.user_id = p_auth_user_id AND pu.status <> 'revoked')
     OR EXISTS (SELECT 1 FROM public.tenant_memberships tm WHERE tm.user_id = p_auth_user_id)
     OR EXISTS (SELECT 1 FROM public.store_memberships sm WHERE sm.user_id = p_auth_user_id)
     OR EXISTS (SELECT 1 FROM public.profiles pr WHERE pr.id = p_auth_user_id)
     OR EXISTS (
       SELECT 1 FROM public.identity_classifications ic
       WHERE ic.auth_user_id = p_auth_user_id AND ic.status IN ('pending_deletion', 'deleted')
     ) THEN
    RETURN jsonb_build_object('outcome', 'conflict_operational');
  END IF;

  SELECT * INTO v_consumer
  FROM public.consumer_accounts ca
  WHERE ca.auth_user_id = p_auth_user_id
  FOR UPDATE;

  IF FOUND THEN
    IF v_consumer.status <> 'active' OR v_consumer.anonymized_at IS NOT NULL THEN
      RETURN jsonb_build_object('outcome', 'conflict_operational');
    END IF;
    RETURN jsonb_build_object('outcome', 'existing', 'consumer', pg_catalog.to_jsonb(v_consumer));
  END IF;

  SELECT * INTO v_intent
  FROM public.consumer_signup_intents si
  WHERE si.auth_user_id = p_auth_user_id
    AND si.consumed_at IS NULL
    AND si.expires_at > pg_catalog.clock_timestamp()
    AND si.privacy_accepted_at IS NOT NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'no_signup_intent');
  END IF;

  INSERT INTO public.consumer_accounts (
    auth_user_id,
    full_name,
    email,
    phone,
    email_verified,
    marketing_opt_in,
    whatsapp_opt_in,
    push_opt_in,
    privacy_accepted_at,
    status
  ) VALUES (
    p_auth_user_id,
    v_intent.full_name,
    v_intent.email,
    v_intent.phone,
    COALESCE(p_email_verified, false),
    v_intent.marketing_opt_in,
    v_intent.whatsapp_opt_in,
    v_intent.push_opt_in,
    v_intent.privacy_accepted_at,
    'active'
  )
  RETURNING * INTO v_consumer;

  INSERT INTO public.identity_classifications (auth_user_id, identity_kind, consumer_account_id, status)
  VALUES (p_auth_user_id, 'consumer', v_consumer.id, 'active')
  ON CONFLICT (auth_user_id) DO UPDATE
    SET consumer_account_id = v_consumer.id,
        status = 'active',
        updated_at = pg_catalog.clock_timestamp();

  UPDATE public.consumer_signup_intents
  SET consumed_at = pg_catalog.clock_timestamp(),
      updated_at = pg_catalog.clock_timestamp()
  WHERE auth_user_id = p_auth_user_id;

  RETURN jsonb_build_object('outcome', 'recovered', 'consumer', pg_catalog.to_jsonb(v_consumer));
END;
$$;

REVOKE ALL ON FUNCTION public.recover_consumer_from_signup_intent(uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recover_consumer_from_signup_intent(uuid, boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.confirm_consumer_auth_deleted(
  p_auth_user_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_auth_user_id IS NULL THEN
    RETURN jsonb_build_object('confirmed', false);
  END IF;

  UPDATE public.identity_classifications
  SET status = 'deleted',
      auth_deleted_at = COALESCE(auth_deleted_at, pg_catalog.clock_timestamp()),
      updated_at = pg_catalog.clock_timestamp()
  WHERE auth_user_id = p_auth_user_id
    AND identity_kind = 'consumer';

  RETURN jsonb_build_object('confirmed', FOUND);
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_consumer_auth_deleted(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_consumer_auth_deleted(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.revoke_consumer_sessions_atomic(
  p_auth_user_id uuid,
  p_session_id uuid DEFAULT NULL,
  p_scope text DEFAULT 'local',
  p_reason text DEFAULT 'logout'
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_scope text := CASE WHEN p_scope = 'global' THEN 'global' ELSE 'local' END;
BEGIN
  IF p_auth_user_id IS NULL THEN
    RAISE EXCEPTION 'invalid_auth_user_id' USING ERRCODE = 'P0001';
  END IF;

  IF p_session_id IS NOT NULL THEN
    INSERT INTO public.consumer_revoked_sessions (session_id, auth_user_id, reason, revoked_at)
    VALUES (p_session_id, p_auth_user_id, COALESCE(NULLIF(pg_catalog.btrim(p_reason), ''), 'logout_' || v_scope), pg_catalog.clock_timestamp())
    ON CONFLICT (session_id) DO NOTHING;

    UPDATE public.consumer_refresh_grace
    SET state = 'revoked', encrypted_payload = NULL, updated_at = pg_catalog.clock_timestamp()
    WHERE auth_user_id = p_auth_user_id AND auth_session_id = p_session_id;
  END IF;

  IF v_scope = 'global' THEN
    UPDATE public.consumer_accounts
    SET session_revoked_after = pg_catalog.clock_timestamp(),
        recovery_session_id = NULL,
        recovery_authorized_until = NULL,
        updated_at = pg_catalog.clock_timestamp()
    WHERE auth_user_id = p_auth_user_id;

    UPDATE public.consumer_refresh_grace
    SET state = 'revoked', encrypted_payload = NULL, updated_at = pg_catalog.clock_timestamp()
    WHERE auth_user_id = p_auth_user_id;
  END IF;

  RETURN jsonb_build_object('revoked', true, 'scope', v_scope);
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_consumer_sessions_atomic(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_consumer_sessions_atomic(uuid, uuid, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.record_consumer_recovery_authorization(
  p_auth_user_id uuid,
  p_session_id uuid,
  p_ttl_seconds integer DEFAULT 900
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_auth_user_id IS NULL OR p_session_id IS NULL THEN
    RETURN false;
  END IF;

  UPDATE public.consumer_accounts
  SET recovery_session_id = p_session_id,
      recovery_authorized_until = pg_catalog.clock_timestamp() + pg_catalog.make_interval(secs => GREATEST(60, LEAST(COALESCE(p_ttl_seconds, 900), 3600))),
      updated_at = pg_catalog.clock_timestamp()
  WHERE auth_user_id = p_auth_user_id
    AND status = 'active'
    AND anonymized_at IS NULL;

  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.record_consumer_recovery_authorization(uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_consumer_recovery_authorization(uuid, uuid, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.prepare_consumer_password_change(
  p_auth_user_id uuid,
  p_session_id uuid,
  p_use_recovery boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_account public.consumer_accounts%ROWTYPE;
BEGIN
  IF p_auth_user_id IS NULL OR p_session_id IS NULL THEN
    RETURN jsonb_build_object('authorized', false, 'reason', 'invalid_session');
  END IF;

  SELECT * INTO v_account
  FROM public.consumer_accounts
  WHERE auth_user_id = p_auth_user_id
    AND status = 'active'
    AND anonymized_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('authorized', false, 'reason', 'account_inactive');
  END IF;

  IF NOT public.is_consumer_session_active(p_auth_user_id, p_session_id) THEN
    RETURN jsonb_build_object('authorized', false, 'reason', 'session_inactive');
  END IF;

  IF p_use_recovery THEN
    IF v_account.recovery_session_id IS NULL
       OR v_account.recovery_session_id <> p_session_id
       OR v_account.recovery_authorized_until IS NULL
       OR v_account.recovery_authorized_until <= pg_catalog.clock_timestamp() THEN
      RETURN jsonb_build_object('authorized', false, 'reason', 'recovery_not_authorized');
    END IF;
  END IF;

  -- Consome recuperação em uso único e estabelece revogação global durável ANTES da chamada externa ao GoTrue (fail-closed).
  INSERT INTO public.consumer_revoked_sessions (session_id, auth_user_id, reason, revoked_at)
  VALUES (p_session_id, p_auth_user_id, 'password_changed', pg_catalog.clock_timestamp())
  ON CONFLICT (session_id) DO NOTHING;

  UPDATE public.consumer_accounts
  SET session_revoked_after = pg_catalog.clock_timestamp(),
      recovery_session_id = NULL,
      recovery_authorized_until = NULL,
      updated_at = pg_catalog.clock_timestamp()
  WHERE id = v_account.id;

  UPDATE public.consumer_refresh_grace
  SET state = 'revoked',
      encrypted_payload = NULL,
      updated_at = pg_catalog.clock_timestamp()
  WHERE auth_user_id = p_auth_user_id;

  RETURN jsonb_build_object('authorized', true, 'sessionsRevokedBeforeExternalCall', true);
END;
$$;

REVOKE ALL ON FUNCTION public.prepare_consumer_password_change(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prepare_consumer_password_change(uuid, uuid, boolean) TO service_role;

DROP FUNCTION IF EXISTS public.bump_consumer_jar_fence(uuid, uuid);

CREATE OR REPLACE FUNCTION public.bump_consumer_jar_fence(
  p_jar_id uuid DEFAULT NULL,
  p_consumer_id uuid DEFAULT NULL,
  p_session_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_jar_id uuid := COALESCE(p_jar_id, gen_random_uuid());
  v_gen bigint;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('cbff_jar:' || v_jar_id::text, 0));

  DELETE FROM public.consumer_bff_jars
  WHERE jar_id IN (
    SELECT j.jar_id
    FROM public.consumer_bff_jars j
    WHERE j.expires_at <= pg_catalog.clock_timestamp()
      AND j.jar_id <> v_jar_id
    ORDER BY j.expires_at ASC
    LIMIT 20
  );

  INSERT INTO public.consumer_bff_jars (
    jar_id, generation, active_consumer_id, active_session_id, expires_at
  ) VALUES (
    v_jar_id,
    1,
    p_consumer_id,
    p_session_id,
    pg_catalog.clock_timestamp() + interval '30 days'
  )
  ON CONFLICT (jar_id) DO UPDATE
    SET generation = public.consumer_bff_jars.generation + 1,
        active_consumer_id = p_consumer_id,
        active_session_id = p_session_id,
        expires_at = EXCLUDED.expires_at,
        updated_at = pg_catalog.clock_timestamp()
  RETURNING generation INTO v_gen;

  RETURN jsonb_build_object(
    'jarId', v_jar_id,
    'jarGen', v_gen,
    'activeConsumerId', p_consumer_id,
    'activeSessionId', p_session_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.bump_consumer_jar_fence(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bump_consumer_jar_fence(uuid, uuid, uuid) TO service_role;

DROP FUNCTION IF EXISTS public.verify_consumer_jar_fence(uuid, bigint);

CREATE OR REPLACE FUNCTION public.verify_consumer_jar_fence(
  p_jar_id uuid,
  p_expected_generation bigint,
  p_consumer_id uuid DEFAULT NULL,
  p_session_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row public.consumer_bff_jars%ROWTYPE;
BEGIN
  IF p_jar_id IS NULL OR p_expected_generation IS NULL OR p_expected_generation < 1 THEN
    RETURN jsonb_build_object('valid', false, 'reason', 'invalid_jar');
  END IF;

  SELECT * INTO v_row
  FROM public.consumer_bff_jars
  WHERE jar_id = p_jar_id
    AND expires_at > pg_catalog.clock_timestamp();

  IF NOT FOUND THEN
    RETURN jsonb_build_object('valid', false, 'reason', 'jar_not_found');
  END IF;

  IF v_row.generation <> p_expected_generation THEN
    RETURN jsonb_build_object(
      'valid', false,
      'reason', 'stale_generation',
      'currentGeneration', v_row.generation,
      'activeConsumerId', v_row.active_consumer_id,
      'activeSessionId', v_row.active_session_id
    );
  END IF;

  IF v_row.active_consumer_id IS NULL OR v_row.active_session_id IS NULL THEN
    RETURN jsonb_build_object('valid', false, 'reason', 'jar_logged_out');
  END IF;

  IF p_consumer_id IS NULL OR v_row.active_consumer_id <> p_consumer_id THEN
    RETURN jsonb_build_object(
      'valid', false,
      'reason', 'consumer_mismatch',
      'activeConsumerId', v_row.active_consumer_id
    );
  END IF;

  IF p_session_id IS NULL OR v_row.active_session_id <> p_session_id THEN
    RETURN jsonb_build_object(
      'valid', false,
      'reason', 'session_mismatch',
      'activeSessionId', v_row.active_session_id
    );
  END IF;

  RETURN jsonb_build_object(
    'valid', true,
    'currentGeneration', v_row.generation,
    'activeConsumerId', v_row.active_consumer_id,
    'activeSessionId', v_row.active_session_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.verify_consumer_jar_fence(uuid, bigint, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_consumer_jar_fence(uuid, bigint, uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.claim_consumer_refresh_slot(
  p_token_hash text,
  p_owner_id text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row public.consumer_refresh_grace%ROWTYPE;
  v_gen bigint;
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' OR NULLIF(pg_catalog.btrim(COALESCE(p_owner_id, '')), '') IS NULL THEN
    RAISE EXCEPTION 'invalid_refresh_slot' USING ERRCODE = 'P0001';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('cbff_refresh:' || p_token_hash, 0));

  -- Limpeza estritamente limitada (máximo 20 linhas expiradas por chamada) evitando scan global ilimitado.
  DELETE FROM public.consumer_refresh_grace
  WHERE token_hash IN (
    SELECT g.token_hash
    FROM public.consumer_refresh_grace g
    WHERE g.expires_at <= pg_catalog.clock_timestamp()
      AND g.token_hash <> p_token_hash
    ORDER BY g.expires_at ASC
    LIMIT 20
  );

  SELECT * INTO v_row
  FROM public.consumer_refresh_grace
  WHERE token_hash = p_token_hash;

  IF FOUND THEN
    IF v_row.state = 'revoked' THEN
      RETURN jsonb_build_object('action', 'revoked');
    END IF;
    IF v_row.state = 'completed' AND v_row.encrypted_payload IS NOT NULL AND v_row.expires_at > pg_catalog.clock_timestamp() THEN
      RETURN jsonb_build_object(
        'action', 'hit',
        'encryptedPayload', v_row.encrypted_payload,
        'authUserId', v_row.auth_user_id,
        'authSessionId', v_row.auth_session_id,
        'generation', v_row.generation
      );
    END IF;
    IF v_row.state = 'in_flight' THEN
      IF v_row.lease_until > pg_catalog.clock_timestamp() THEN
        RETURN jsonb_build_object('action', 'wait', 'generation', v_row.generation);
      END IF;
      -- Lease expirou com rotação potencialmente já consumida no GoTrue: não repetir cegamente o mesmo refresh_token.
      UPDATE public.consumer_refresh_grace
      SET state = 'revoked',
          encrypted_payload = NULL,
          expires_at = pg_catalog.clock_timestamp() + interval '60 seconds',
          updated_at = pg_catalog.clock_timestamp()
      WHERE token_hash = p_token_hash;
      RETURN jsonb_build_object('action', 'ambiguous', 'generation', v_row.generation);
    END IF;
  END IF;

  INSERT INTO public.consumer_refresh_grace (
    token_hash, owner_id, generation, state, lease_until, encrypted_payload, expires_at
  ) VALUES (
    p_token_hash,
    p_owner_id,
    1,
    'in_flight',
    pg_catalog.clock_timestamp() + interval '8 seconds',
    NULL,
    pg_catalog.clock_timestamp() + interval '30 seconds'
  )
  ON CONFLICT (token_hash) DO UPDATE
    SET owner_id = EXCLUDED.owner_id,
        generation = public.consumer_refresh_grace.generation + 1,
        auth_user_id = NULL,
        auth_session_id = NULL,
        state = 'in_flight',
        lease_until = EXCLUDED.lease_until,
        encrypted_payload = NULL,
        expires_at = EXCLUDED.expires_at,
        updated_at = pg_catalog.clock_timestamp()
    WHERE public.consumer_refresh_grace.state <> 'revoked'
      AND public.consumer_refresh_grace.expires_at <= pg_catalog.clock_timestamp()
  RETURNING generation INTO v_gen;

  IF v_gen IS NULL THEN
    RETURN jsonb_build_object('action', 'revoked');
  END IF;

  RETURN jsonb_build_object('action', 'acquired', 'generation', v_gen);
END;
$$;

REVOKE ALL ON FUNCTION public.claim_consumer_refresh_slot(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_consumer_refresh_slot(text, text) TO service_role;

DROP FUNCTION IF EXISTS public.complete_consumer_refresh_slot(text, text, uuid, uuid, text, boolean);

CREATE OR REPLACE FUNCTION public.complete_consumer_refresh_slot(
  p_token_hash text,
  p_owner_id text,
  p_generation bigint DEFAULT 1,
  p_auth_user_id uuid DEFAULT NULL,
  p_auth_session_id uuid DEFAULT NULL,
  p_encrypted_payload text DEFAULT NULL,
  p_success boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row public.consumer_refresh_grace%ROWTYPE;
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' OR NULLIF(pg_catalog.btrim(COALESCE(p_owner_id, '')), '') IS NULL OR p_generation IS NULL THEN
    RETURN jsonb_build_object('updated', false, 'revoked', false);
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('cbff_refresh:' || p_token_hash, 0));

  SELECT * INTO v_row
  FROM public.consumer_refresh_grace
  WHERE token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('updated', false, 'revoked', false);
  END IF;

  IF v_row.state = 'revoked' THEN
    RETURN jsonb_build_object('updated', false, 'revoked', true);
  END IF;

  IF v_row.state <> 'in_flight'
     OR v_row.owner_id <> p_owner_id
     OR v_row.generation <> p_generation
     OR v_row.lease_until <= pg_catalog.clock_timestamp() THEN
    RETURN jsonb_build_object('updated', false, 'revoked', false);
  END IF;

  IF p_success AND p_encrypted_payload IS NOT NULL AND p_auth_user_id IS NOT NULL AND p_auth_session_id IS NOT NULL THEN
    IF NOT public.is_consumer_session_active(p_auth_user_id, p_auth_session_id) THEN
      UPDATE public.consumer_refresh_grace
      SET state = 'revoked',
          encrypted_payload = NULL,
          expires_at = pg_catalog.clock_timestamp() + interval '60 seconds',
          updated_at = pg_catalog.clock_timestamp()
      WHERE token_hash = p_token_hash
        AND owner_id = p_owner_id
        AND generation = p_generation
        AND state = 'in_flight';
      RETURN jsonb_build_object('updated', false, 'revoked', true);
    END IF;

    UPDATE public.consumer_refresh_grace
    SET auth_user_id = p_auth_user_id,
        auth_session_id = p_auth_session_id,
        state = 'completed',
        encrypted_payload = p_encrypted_payload,
        lease_until = pg_catalog.clock_timestamp() + interval '20 seconds',
        expires_at = pg_catalog.clock_timestamp() + interval '20 seconds',
        updated_at = pg_catalog.clock_timestamp()
    WHERE token_hash = p_token_hash
      AND owner_id = p_owner_id
      AND generation = p_generation
      AND state = 'in_flight'
      AND lease_until > pg_catalog.clock_timestamp();

    RETURN jsonb_build_object('updated', FOUND, 'revoked', false);
  END IF;

  UPDATE public.consumer_refresh_grace
  SET state = 'revoked',
      encrypted_payload = NULL,
      expires_at = pg_catalog.clock_timestamp() + interval '60 seconds',
      updated_at = pg_catalog.clock_timestamp()
  WHERE token_hash = p_token_hash
    AND owner_id = p_owner_id
    AND generation = p_generation
    AND state = 'in_flight'
    AND lease_until > pg_catalog.clock_timestamp();

  RETURN jsonb_build_object('updated', FOUND, 'revoked', true);
END;
$$;

REVOKE ALL ON FUNCTION public.complete_consumer_refresh_slot(text, text, bigint, uuid, uuid, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_consumer_refresh_slot(text, text, bigint, uuid, uuid, text, boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.find_public_order_replay(
  p_tenant_id uuid,
  p_store_id uuid,
  p_idempotency_key uuid,
  p_request_hash text,
  p_consumer_account_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_consumer public.consumer_accounts%ROWTYPE;
  v_existing public.orders%ROWTYPE;
BEGIN
  IF p_tenant_id IS NULL OR p_store_id IS NULL OR p_idempotency_key IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid_order_payload' USING ERRCODE = 'P0001';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('order_idem:' || p_tenant_id::text || ':' || p_store_id::text || ':' || p_idempotency_key::text, 0)
  );

  IF p_consumer_account_id IS NOT NULL THEN
    SELECT * INTO v_consumer
    FROM public.consumer_accounts
    WHERE id = p_consumer_account_id
      AND status = 'active'
      AND anonymized_at IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'consumer_not_active' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  SELECT * INTO v_existing
  FROM public.orders
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND idempotency_key = p_idempotency_key;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF v_existing.consumer_account_id IS DISTINCT FROM p_consumer_account_id THEN
    RAISE EXCEPTION 'idempotency_key_reused' USING ERRCODE = 'P0001';
  END IF;

  IF v_existing.request_hash <> p_request_hash THEN
    RAISE EXCEPTION 'idempotency_key_reused' USING ERRCODE = 'P0001';
  END IF;

  RETURN jsonb_build_object(
    'id', v_existing.id,
    'publicToken', v_existing.public_token,
    'orderNumber', v_existing.order_number,
    'subtotalCents', v_existing.subtotal_cents,
    'discountCents', v_existing.discount_cents,
    'totalCents', v_existing.total_cents,
    'deliveryFeeCents', v_existing.delivery_fee_cents,
    'couponCode', v_existing.coupon_code,
    'cashbackRedeemedCents', v_existing.cashback_redeemed_cents,
    'pointsRedeemed', v_existing.points_redeemed,
    'operationalStatus', v_existing.operational_status,
    'paymentStatus', v_existing.payment_status,
    'replayed', true
  );
END;
$$;

REVOKE ALL ON FUNCTION public.find_public_order_replay(uuid, uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.find_public_order_replay(uuid, uuid, uuid, text, uuid) TO service_role;

COMMIT;
