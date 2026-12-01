-- MVP-16D: Storefront Profissional, White-label por Loja e Portal do Consumidor
-- Preserva integralmente migrations #1..#53.
-- Todas as tabelas possuem RLS habilitada e acesso direto revogado para anon/authenticated.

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

-- ============================================================================
-- 2. Identidade visual (white-label) por loja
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
  ON public.store_branding_cleanup (tenant_id, store_id, state, next_attempt_at);

CREATE OR REPLACE TRIGGER trigger_store_branding_cleanup_updated_at
  BEFORE UPDATE ON public.store_branding_cleanup
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

ALTER TABLE public.store_branding_cleanup ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.store_branding_cleanup FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.store_branding_cleanup TO service_role;

-- ============================================================================
-- 3. Identidade autenticada do consumidor (isolada da equipe operacional)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.consumer_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_user_id uuid NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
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
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS consumer_accounts_status_idx
  ON public.consumer_accounts (status, auth_user_id);

CREATE OR REPLACE TRIGGER trigger_consumer_accounts_updated_at
  BEFORE UPDATE ON public.consumer_accounts
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

ALTER TABLE public.consumer_accounts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.consumer_accounts FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.consumer_accounts TO service_role;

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
  consumer_account_id uuid NOT NULL REFERENCES public.consumer_accounts(id) ON DELETE CASCADE,
  rating integer NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment text NULL CHECK (comment IS NULL OR pg_catalog.char_length(comment) <= 500),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  FOREIGN KEY (tenant_id, store_id, order_id) REFERENCES public.orders(tenant_id, store_id, id) ON DELETE CASCADE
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
--    Nunca aprovam estorno automático nem alteram estado financeiro sozinhas.
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.consumer_after_sales_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  consumer_account_id uuid NOT NULL REFERENCES public.consumer_accounts(id) ON DELETE CASCADE,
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
  FOREIGN KEY (tenant_id, store_id, order_id) REFERENCES public.orders(tenant_id, store_id, id) ON DELETE SET NULL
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
--    Impede sequestro de cliente/histórico/cashback por coincidência de telefone.
-- ============================================================================
ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS consumer_account_id uuid NULL REFERENCES public.consumer_accounts(id) ON DELETE SET NULL;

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
  ADD COLUMN IF NOT EXISTS consumer_account_id uuid NULL REFERENCES public.consumer_accounts(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS orders_consumer_store_created_idx
  ON public.orders (tenant_id, store_id, consumer_account_id, created_at DESC)
  WHERE consumer_account_id IS NOT NULL;

-- ============================================================================
-- 9. RPCs seguras (SECURITY DEFINER, SET search_path = '', service_role only)
-- ============================================================================

-- 9.1 Validação de sessão ativa do consumidor no GoTrue + bloqueio de platform_users
CREATE OR REPLACE FUNCTION public.is_consumer_session_active(
  p_auth_user_id uuid,
  p_auth_session_id uuid DEFAULT NULL
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_consumer_active boolean := false;
  v_platform_active boolean := false;
  v_user_json jsonb;
  v_banned_until text;
  v_session_ok boolean := false;
  v_tokens_ok boolean := true;
BEGIN
  IF p_auth_user_id IS NULL THEN
    RETURN false;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.consumer_accounts ca
    WHERE ca.auth_user_id = p_auth_user_id
      AND ca.status = 'active'
  ) INTO v_consumer_active;

  IF NOT v_consumer_active THEN
    RETURN false;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.platform_users pu
    WHERE pu.user_id = p_auth_user_id
      AND pu.status = 'active'
  ) INTO v_platform_active;

  IF v_platform_active THEN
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

  IF p_auth_session_id IS NOT NULL THEN
    IF pg_catalog.to_regclass('auth.sessions') IS NULL THEN
      RETURN false;
    END IF;

    EXECUTE
      'SELECT EXISTS (
         SELECT 1
           FROM auth.sessions s
          WHERE s.id = $1
            AND s.user_id = $2
            AND (s.not_after IS NULL OR s.not_after > pg_catalog.clock_timestamp())
       )'
      INTO v_session_ok
      USING p_auth_session_id, p_auth_user_id;

    IF NOT COALESCE(v_session_ok, false) THEN
      RETURN false;
    END IF;

    IF pg_catalog.to_regclass('auth.refresh_tokens') IS NOT NULL
       AND EXISTS (
         SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'auth' AND table_name = 'refresh_tokens' AND column_name = 'session_id'
       ) THEN
      EXECUTE
        'SELECT (
           NOT EXISTS (SELECT 1 FROM auth.refresh_tokens rt WHERE rt.session_id = $1)
           OR EXISTS (SELECT 1 FROM auth.refresh_tokens rt WHERE rt.session_id = $1 AND COALESCE(rt.revoked, false) = false)
         )'
        INTO v_tokens_ok
        USING p_auth_session_id;
    END IF;

    IF NOT COALESCE(v_tokens_ok, false) THEN
      RETURN false;
    END IF;
  END IF;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.is_consumer_session_active(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_consumer_session_active(uuid, uuid) TO service_role;

-- 9.2 Upsert atômico de endereço do consumidor garantindo no máximo 1 padrão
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

-- 9.3 Associação explícita e verificada de pedido realizado como visitante
--     Exige posse do public_token (UUID) + correspondência do telefone do pedido,
--     e nunca vincula pedidos históricos em massa nem transfere saldos de terceiros.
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
    AND status = 'active';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'consumer_not_active' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE public_token = p_public_token
    AND tenant_id = p_tenant_id
    AND store_id = p_store_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'order_not_found' USING ERRCODE = 'P0001';
  END IF;

  IF v_order.consumer_account_id IS NOT NULL THEN
    IF v_order.consumer_account_id = p_consumer_account_id THEN
      RETURN jsonb_build_object('claimed', true, 'alreadyLinked', true, 'orderId', v_order.id, 'orderNumber', v_order.order_number);
    END IF;
    RAISE EXCEPTION 'order_already_claimed' USING ERRCODE = 'P0001';
  END IF;

  v_phone_digits := pg_catalog.regexp_replace(COALESCE(p_confirm_phone, ''), '\D', '', 'g');
  v_order_phone_digits := pg_catalog.regexp_replace(COALESCE(v_order.customer_phone, ''), '\D', '', 'g');

  IF v_phone_digits = '' OR v_order_phone_digits = '' OR v_phone_digits <> v_order_phone_digits THEN
    RAISE EXCEPTION 'order_claim_verification_failed' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.orders
  SET consumer_account_id = p_consumer_account_id,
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

-- 9.4 Atualização segura de create_public_order:
--     Preserva integralmente checkout de visitante, cobertura geográfica, cupons e idempotência,
--     e habilita vínculo com consumer_account_id + resgate atômico de cashback/pontos apenas para consumidor autenticado.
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

  SELECT * INTO v_existing FROM public.orders WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.request_hash <> p_request_hash THEN RAISE EXCEPTION 'idempotency_key_reused' USING ERRCODE = 'P0001'; END IF;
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

  IF NULLIF(pg_catalog.btrim(COALESCE(p_payload->>'consumerAccountId', '')), '') IS NOT NULL THEN
    v_consumer_account_id := (p_payload->>'consumerAccountId')::uuid;
    SELECT * INTO v_consumer
    FROM public.consumer_accounts
    WHERE id = v_consumer_account_id
      AND status = 'active';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'consumer_not_active' USING ERRCODE = 'P0001';
    END IF;
  END IF;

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

  IF v_consumer_account_id IS NOT NULL THEN
    INSERT INTO public.customers (tenant_id, consumer_account_id, name, phone)
    VALUES (p_tenant_id, v_consumer_account_id, p_payload->>'customerName', p_payload->>'customerPhone')
    ON CONFLICT (tenant_id, consumer_account_id) WHERE consumer_account_id IS NOT NULL
    DO UPDATE SET name = EXCLUDED.name, phone = EXCLUDED.phone, updated_at = pg_catalog.now()
    RETURNING id INTO v_customer_id;
  ELSE
    INSERT INTO public.customers (tenant_id, name, phone)
    VALUES (p_tenant_id, p_payload->>'customerName', p_payload->>'customerPhone')
    ON CONFLICT (tenant_id, phone) WHERE consumer_account_id IS NULL
    DO UPDATE SET name = EXCLUDED.name, updated_at = pg_catalog.now()
    RETURNING id INTO v_customer_id;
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
      FROM public.coupon_redemptions
      WHERE tenant_id = p_tenant_id
        AND store_id = p_store_id
        AND coupon_id = v_coupon.id
        AND status = 'applied'
        AND (customer_id = v_customer_id OR (v_phone_hash IS NOT NULL AND customer_phone_hash = v_phone_hash));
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
    IF v_consumer_account_id IS NULL THEN
      RAISE EXCEPTION 'consumer_required_for_loyalty' USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO v_cb_settings
    FROM public.cashback_settings
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id;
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

    SELECT COALESCE(SUM(remaining_cents), 0) INTO v_available_cb
    FROM public.cashback_transactions
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND customer_id = v_customer_id
      AND type = 'earn'
      AND remaining_cents > 0
      AND (expires_at IS NULL OR expires_at > pg_catalog.now());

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
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id;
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

    SELECT COALESCE(SUM(remaining_points), 0) INTO v_available_pts
    FROM public.loyalty_points_transactions
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND customer_id = v_customer_id
      AND type = 'earn'
      AND remaining_points > 0
      AND (expires_at IS NULL OR expires_at > pg_catalog.now());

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
    tenant_id,
    store_id,
    customer_id,
    consumer_account_id,
    order_number,
    idempotency_key,
    request_hash,
    fulfillment_type,
    delivery_zone_id,
    delivery_zone_name,
    delivery_area_id,
    delivery_quote_id,
    delivery_coverage_snapshot,
    delivery_address,
    customer_name,
    customer_phone,
    subtotal_cents,
    delivery_fee_cents,
    discount_cents,
    total_cents,
    coupon_id,
    coupon_code,
    cashback_redeemed_cents,
    points_reward_id,
    points_redeemed,
    promotion_snapshot,
    payment_method,
    change_for_cents,
    notes
  ) VALUES (
    p_tenant_id,
    p_store_id,
    v_customer_id,
    v_consumer_account_id,
    v_number,
    p_idempotency_key,
    p_request_hash,
    p_payload->>'fulfillmentType',
    v_zone_id,
    v_zone_name,
    v_area_id,
    v_quote_id,
    v_coverage_snapshot,
    CASE WHEN p_payload->>'fulfillmentType' = 'delivery' THEN p_payload->'deliveryAddress' ELSE NULL END,
    p_payload->>'customerName',
    p_payload->>'customerPhone',
    v_subtotal,
    v_delivery_fee,
    v_discount,
    v_total,
    v_coupon_id,
    v_coupon_code,
    v_cashback_redeem,
    v_points_reward_id,
    v_points_redeemed,
    v_promo_snapshot,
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
        AND type = 'earn' AND remaining_cents > 0 AND (expires_at IS NULL OR expires_at > pg_catalog.now())
      ORDER BY expires_at ASC NULLS LAST, created_at ASC
      FOR UPDATE
    LOOP
      EXIT WHEN v_to_consume <= 0;
      v_take := LEAST(v_cb_row.remaining_cents, v_to_consume);
      UPDATE public.cashback_transactions SET remaining_cents = remaining_cents - v_take WHERE id = v_cb_row.id;
      v_to_consume := v_to_consume - v_take;
    END LOOP;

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
        AND type = 'earn' AND remaining_points > 0 AND (expires_at IS NULL OR expires_at > pg_catalog.now())
      ORDER BY expires_at ASC NULLS LAST, created_at ASC
      FOR UPDATE
    LOOP
      EXIT WHEN v_to_consume <= 0;
      v_take := LEAST(v_pts_row.remaining_points, v_to_consume);
      UPDATE public.loyalty_points_transactions SET remaining_points = remaining_points - v_take WHERE id = v_pts_row.id;
      v_to_consume := v_to_consume - v_take;
    END LOOP;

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
      p_tenant_id,
      v_order_id,
      (v_item->>'productId')::uuid,
      v_item->>'productName',
      (v_item->>'variantId')::uuid,
      v_item->>'variantName',
      (v_item->>'quantity')::integer,
      (v_item->>'unitPriceCents')::integer,
      (v_item->>'extrasCents')::integer,
      (v_item->>'totalCents')::integer
    ) RETURNING id INTO v_item_id;

    FOR v_modifier IN SELECT value FROM jsonb_array_elements(COALESCE(v_item->'modifiers', '[]'::jsonb)) LOOP
      INSERT INTO public.order_item_modifiers (tenant_id, order_item_id, group_id, group_name, option_id, option_name, quantity, unit_price_cents, total_cents)
      VALUES (
        p_tenant_id,
        v_item_id,
        (v_modifier->>'groupId')::uuid,
        v_modifier->>'groupName',
        (v_modifier->>'optionId')::uuid,
        v_modifier->>'optionName',
        (v_modifier->>'quantity')::integer,
        (v_modifier->>'unitPriceCents')::integer,
        (v_modifier->>'totalCents')::integer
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

COMMIT;
