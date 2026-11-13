-- Migration 20261114120000: MVP-09 Marketing, CRM e Fidelidade (crm_loyalty)
-- Tabelas: coupons, coupon_redemptions, cashback_settings, cashback_transactions,
--          loyalty_points_settings, loyalty_rewards, loyalty_points_transactions,
--          marketing_campaigns, marketing_audit_logs
-- Alterações aditivas em public.orders
-- RPCs: create_public_order (atualizada), create_pos_order (atualizada),
--       accrue_order_loyalty, reverse_order_loyalty

BEGIN;

-- 1. Cupons de desconto por loja
CREATE TABLE IF NOT EXISTS public.coupons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  code text NOT NULL CHECK (code ~ '^[A-Z0-9_-]{3,32}$'),
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 120),
  description text NULL CHECK (description IS NULL OR char_length(description) <= 500),
  discount_type text NOT NULL CHECK (discount_type IN ('percentage', 'fixed')),
  discount_value integer NOT NULL CHECK (
    discount_value > 0
    AND (discount_type <> 'percentage' OR discount_value <= 100)
  ),
  max_discount_cents integer NULL CHECK (
    max_discount_cents IS NULL
    OR (discount_type = 'percentage' AND max_discount_cents > 0)
  ),
  min_order_cents integer NOT NULL DEFAULT 0 CHECK (min_order_cents >= 0),
  applies_to_fulfillment text NOT NULL DEFAULT 'both' CHECK (applies_to_fulfillment IN ('delivery', 'pickup', 'both')),
  first_order_only boolean NOT NULL DEFAULT false,
  max_total_uses integer NULL CHECK (max_total_uses IS NULL OR max_total_uses > 0),
  max_uses_per_customer integer NULL CHECK (max_uses_per_customer IS NULL OR max_uses_per_customer > 0),
  eligible_product_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  eligible_category_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  starts_at timestamptz NULL,
  expires_at timestamptz NULL,
  active boolean NOT NULL DEFAULT true,
  created_by_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  UNIQUE (tenant_id, store_id, id),
  UNIQUE (tenant_id, store_id, code),
  CHECK (starts_at IS NULL OR expires_at IS NULL OR expires_at > starts_at)
);

CREATE INDEX IF NOT EXISTS coupons_store_active_idx
  ON public.coupons (tenant_id, store_id, active, code);

CREATE OR REPLACE TRIGGER trigger_coupons_updated_at
  BEFORE UPDATE ON public.coupons
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- 2. Aplicações / resgates de cupons por pedido
CREATE TABLE IF NOT EXISTS public.coupon_redemptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  coupon_id uuid NOT NULL,
  order_id uuid NOT NULL,
  customer_id uuid NULL REFERENCES public.customers(id) ON DELETE SET NULL,
  customer_phone_hash text NULL,
  discount_cents integer NOT NULL CHECK (discount_cents >= 0),
  status text NOT NULL DEFAULT 'applied' CHECK (status IN ('applied', 'reversed')),
  reversed_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, store_id, coupon_id) REFERENCES public.coupons(tenant_id, store_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (order_id) REFERENCES public.orders(id) ON DELETE CASCADE,
  UNIQUE (tenant_id, store_id, order_id)
);

CREATE INDEX IF NOT EXISTS coupon_redemptions_coupon_status_idx
  ON public.coupon_redemptions (tenant_id, store_id, coupon_id, status);

CREATE INDEX IF NOT EXISTS coupon_redemptions_customer_idx
  ON public.coupon_redemptions (tenant_id, store_id, customer_id, status);

CREATE INDEX IF NOT EXISTS coupon_redemptions_phone_hash_idx
  ON public.coupon_redemptions (tenant_id, store_id, customer_phone_hash, status)
  WHERE customer_phone_hash IS NOT NULL;

-- 3. Configuração de cashback por loja
CREATE TABLE IF NOT EXISTS public.cashback_settings (
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  percent_bps integer NOT NULL DEFAULT 0 CHECK (percent_bps BETWEEN 0 AND 10000),
  max_cashback_per_order_cents integer NULL CHECK (max_cashback_per_order_cents IS NULL OR max_cashback_per_order_cents >= 0),
  min_order_cents integer NOT NULL DEFAULT 0 CHECK (min_order_cents >= 0),
  expiration_days integer NULL CHECK (expiration_days IS NULL OR expiration_days > 0),
  allow_with_coupon boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, store_id),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE
);

CREATE OR REPLACE TRIGGER trigger_cashback_settings_updated_at
  BEFORE UPDATE ON public.cashback_settings
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- 4. Movimentações auditáveis de cashback (carteira por loja/cliente)
CREATE TABLE IF NOT EXISTS public.cashback_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  customer_id uuid NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  order_id uuid NULL REFERENCES public.orders(id) ON DELETE SET NULL,
  type text NOT NULL CHECK (type IN ('earn', 'redeem', 'reverse_earn', 'reverse_redeem', 'expire', 'adjust')),
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  remaining_cents integer NOT NULL DEFAULT 0 CHECK (remaining_cents >= 0 AND remaining_cents <= amount_cents),
  expires_at timestamptz NULL,
  idempotency_key text NOT NULL,
  description text NULL CHECK (description IS NULL OR char_length(description) <= 300),
  actor_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  UNIQUE (tenant_id, store_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS cashback_tx_customer_idx
  ON public.cashback_transactions (tenant_id, store_id, customer_id, created_at DESC);

-- 5. Configuração do programa de pontos por loja
CREATE TABLE IF NOT EXISTS public.loyalty_points_settings (
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  points_per_real integer NOT NULL DEFAULT 1 CHECK (points_per_real >= 0),
  min_points_to_redeem integer NOT NULL DEFAULT 100 CHECK (min_points_to_redeem >= 1),
  expiration_days integer NULL CHECK (expiration_days IS NULL OR expiration_days > 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, store_id),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE
);

CREATE OR REPLACE TRIGGER trigger_loyalty_points_settings_updated_at
  BEFORE UPDATE ON public.loyalty_points_settings
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- 6. Catálogo de recompensas em pontos por loja
CREATE TABLE IF NOT EXISTS public.loyalty_rewards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 120),
  description text NULL CHECK (description IS NULL OR char_length(description) <= 500),
  points_cost integer NOT NULL CHECK (points_cost > 0),
  discount_cents integer NOT NULL CHECK (discount_cents > 0),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  UNIQUE (tenant_id, store_id, id)
);

CREATE INDEX IF NOT EXISTS loyalty_rewards_store_active_idx
  ON public.loyalty_rewards (tenant_id, store_id, active, points_cost);

CREATE OR REPLACE TRIGGER trigger_loyalty_rewards_updated_at
  BEFORE UPDATE ON public.loyalty_rewards
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- 7. Movimentações auditáveis de pontos
CREATE TABLE IF NOT EXISTS public.loyalty_points_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  customer_id uuid NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  order_id uuid NULL REFERENCES public.orders(id) ON DELETE SET NULL,
  reward_id uuid NULL,
  type text NOT NULL CHECK (type IN ('earn', 'redeem', 'reverse_earn', 'reverse_redeem', 'expire', 'adjust')),
  points integer NOT NULL CHECK (points > 0),
  remaining_points integer NOT NULL DEFAULT 0 CHECK (remaining_points >= 0 AND remaining_points <= points),
  expires_at timestamptz NULL,
  idempotency_key text NOT NULL,
  description text NULL CHECK (description IS NULL OR char_length(description) <= 300),
  actor_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, store_id, reward_id) REFERENCES public.loyalty_rewards(tenant_id, store_id, id) ON DELETE SET NULL,
  UNIQUE (tenant_id, store_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS loyalty_points_tx_customer_idx
  ON public.loyalty_points_transactions (tenant_id, store_id, customer_id, created_at DESC);

-- 8. Campanhas promocionais associadas a segmentos e cupons
CREATE TABLE IF NOT EXISTS public.marketing_campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 120),
  description text NULL CHECK (description IS NULL OR char_length(description) <= 500),
  segment_type text NOT NULL DEFAULT 'all' CHECK (
    segment_type IN ('all', 'new', 'recurring', 'inactive', 'top_frequency', 'top_spend', 'near_reward')
  ),
  coupon_id uuid NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'paused', 'ended')),
  starts_at timestamptz NULL,
  ends_at timestamptz NULL,
  created_by_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, store_id, coupon_id) REFERENCES public.coupons(tenant_id, store_id, id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS marketing_campaigns_store_status_idx
  ON public.marketing_campaigns (tenant_id, store_id, status);

CREATE OR REPLACE TRIGGER trigger_marketing_campaigns_updated_at
  BEFORE UPDATE ON public.marketing_campaigns
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- 9. Trilha de auditoria de marketing e fidelidade
CREATE TABLE IF NOT EXISTS public.marketing_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid NULL,
  action text NOT NULL,
  actor_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS marketing_audit_logs_store_created_idx
  ON public.marketing_audit_logs (tenant_id, store_id, created_at DESC);

-- 10. Colunas aditivas em public.orders (100% compatíveis com pedidos históricos)
ALTER TABLE public.orders
  DROP CONSTRAINT IF EXISTS orders_discount_cents_check;

ALTER TABLE public.orders
  ADD CONSTRAINT orders_discount_cents_check CHECK (discount_cents >= 0 AND discount_cents <= subtotal_cents + delivery_fee_cents);

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS coupon_id uuid NULL REFERENCES public.coupons(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS coupon_code text NULL,
  ADD COLUMN IF NOT EXISTS cashback_redeemed_cents integer NOT NULL DEFAULT 0 CHECK (cashback_redeemed_cents >= 0),
  ADD COLUMN IF NOT EXISTS points_reward_id uuid NULL REFERENCES public.loyalty_rewards(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS points_redeemed integer NOT NULL DEFAULT 0 CHECK (points_redeemed >= 0),
  ADD COLUMN IF NOT EXISTS promotion_snapshot jsonb NULL;

-- 11. RLS e restrição de acesso direto (acesso via backend service_role)
ALTER TABLE public.coupons ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.coupon_redemptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cashback_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cashback_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_points_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_rewards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_points_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketing_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketing_audit_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.coupons,
  public.coupon_redemptions,
  public.cashback_settings,
  public.cashback_transactions,
  public.loyalty_points_settings,
  public.loyalty_rewards,
  public.loyalty_points_transactions,
  public.marketing_campaigns,
  public.marketing_audit_logs
FROM PUBLIC, anon, authenticated;

-- 12. RPC: create_public_order atualizada com suporte transacional a cupom e desconto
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
  v_live_eval jsonb;
  v_mode text;
  v_zone_id uuid := NULL;
  v_zone_name text := NULL;
  v_area_id uuid := NULL;
  v_quote_id uuid := NULL;
  v_coverage_snapshot jsonb := NULL;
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
  v_promo_snapshot jsonb := NULL;
  v_total_uses integer := 0;
  v_customer_uses integer := 0;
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
            'evaluatedAt', clock_timestamp()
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
      IF v_quote.expires_at < clock_timestamp() THEN RAISE EXCEPTION 'delivery_quote_expired' USING ERRCODE = 'P0001'; END IF;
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
        'evaluatedAt', clock_timestamp()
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

  INSERT INTO public.customers (tenant_id, name, phone)
  VALUES (p_tenant_id, p_payload->>'customerName', p_payload->>'customerPhone')
  ON CONFLICT (tenant_id, phone) DO UPDATE SET name = EXCLUDED.name, updated_at = now()
  RETURNING id INTO v_customer_id;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_payload->'items') LOOP
    IF COALESCE((v_item->>'quantity')::integer, 0) NOT BETWEEN 1 AND 50
       OR COALESCE((v_item->>'unitPriceCents')::integer, -1) < 0
       OR COALESCE((v_item->>'extrasCents')::integer, -1) < 0
       OR COALESCE((v_item->>'totalCents')::integer, -1) <> (v_item->>'quantity')::integer * ((v_item->>'unitPriceCents')::integer + (v_item->>'extrasCents')::integer) THEN
      RAISE EXCEPTION 'invalid_item_snapshot' USING ERRCODE = 'P0001';
    END IF;
    v_subtotal := v_subtotal + (v_item->>'totalCents')::integer;
  END LOOP;

  -- Cupom validado e bloqueado transacionalmente contra concorrência
  IF NULLIF(trim(COALESCE(p_payload->>'couponId', '')), '') IS NOT NULL THEN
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
    IF v_coupon.starts_at IS NOT NULL AND now() < v_coupon.starts_at THEN
      RAISE EXCEPTION 'coupon_not_started' USING ERRCODE = 'P0001';
    END IF;
    IF v_coupon.expires_at IS NOT NULL AND now() > v_coupon.expires_at THEN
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

    v_phone_hash := NULLIF(trim(COALESCE(p_payload->>'customerPhoneHash', '')), '');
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
    promotion_snapshot,
    payment_method,
    change_for_cents,
    notes
  ) VALUES (
    p_tenant_id,
    p_store_id,
    v_customer_id,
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
    'operationalStatus', 'pending',
    'paymentStatus', 'pending',
    'replayed', false
  );
END;
$$;

-- 13. RPC: create_pos_order atualizada com suporte transacional a cupom, cashback e pontos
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
  v_existing_event public.payment_events%ROWTYPE;
  v_settings public.store_order_settings%ROWTYPE;
  v_customer public.customers%ROWTYPE;
  v_cash_session public.cash_sessions%ROWTYPE;
  v_coupon public.coupons%ROWTYPE;
  v_reward public.loyalty_rewards%ROWTYPE;
  v_cb_row RECORD;
  v_pts_row RECORD;
  v_customer_id uuid := NULL;
  v_customer_name text;
  v_customer_phone text := NULL;
  v_order_id uuid;
  v_item_id uuid;
  v_number integer;
  v_item jsonb;
  v_modifier jsonb;
  v_subtotal integer := 0;
  v_discount integer := 0;
  v_total integer;
  v_payment_method text;
  v_payment_status text := 'pending';
  v_confirm_payment boolean := false;
  v_change_for_cents integer := NULL;
  v_change_cents integer := 0;
  v_cash_session_id uuid := NULL;
  v_proof_reference text;
  v_notes text;
  v_customer_id_raw text;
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
  v_payment_event_id uuid := NULL;
  v_inventory_result jsonb;
BEGIN
  IF p_tenant_id IS NULL OR p_store_id IS NULL OR p_actor_id IS NULL OR p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'invalid_pos_context' USING ERRCODE = 'P0001';
  END IF;

  IF p_request_hash !~ '^[0-9a-f]{64}$'
     OR jsonb_typeof(p_payload) <> 'object'
     OR jsonb_typeof(p_payload->'items') <> 'array'
     OR jsonb_array_length(p_payload->'items') NOT BETWEEN 1 AND 30 THEN
    RAISE EXCEPTION 'invalid_order_payload' USING ERRCODE = 'P0001';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtext('pos_order:' || p_tenant_id::text || ':' || p_store_id::text || ':' || p_idempotency_key::text)
  );

  SELECT * INTO v_existing
  FROM public.orders
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND idempotency_key = p_idempotency_key;

  IF FOUND THEN
    IF v_existing.request_hash <> p_request_hash THEN
      RAISE EXCEPTION 'idempotency_key_reused' USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO v_existing_event
    FROM public.payment_events
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND order_id = v_existing.id
      AND action = 'confirm'
    ORDER BY created_at DESC
    LIMIT 1;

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
      'changeCents', COALESCE(v_existing_event.change_cents, 0),
      'cashSessionId', v_existing_event.cash_session_id,
      'replayed', true
    );
  END IF;

  SELECT * INTO v_settings
  FROM public.store_order_settings
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'checkout_not_configured' USING ERRCODE = 'P0001';
  END IF;

  v_payment_method := p_payload->>'paymentMethod';
  IF v_payment_method NOT IN ('cash', 'card', 'pix') THEN
    RAISE EXCEPTION 'invalid_payment_method' USING ERRCODE = 'P0001';
  END IF;

  IF (v_payment_method = 'cash' AND NOT v_settings.cash_enabled)
     OR (v_payment_method = 'card' AND NOT v_settings.card_enabled)
     OR (v_payment_method = 'pix' AND NOT v_settings.pix_enabled) THEN
    RAISE EXCEPTION 'payment_method_not_available' USING ERRCODE = 'P0001';
  END IF;

  v_customer_id_raw := NULLIF(trim(COALESCE(p_payload->>'customerId', '')), '');
  IF v_customer_id_raw IS NOT NULL THEN
    SELECT * INTO v_customer
    FROM public.customers
    WHERE id = v_customer_id_raw::uuid
      AND tenant_id = p_tenant_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'customer_not_found' USING ERRCODE = 'P0001';
    END IF;

    v_customer_id := v_customer.id;
    v_customer_name := v_customer.name;
    v_customer_phone := v_customer.phone;
  ELSE
    v_customer_id := NULL;
    v_customer_name := COALESCE(NULLIF(trim(COALESCE(p_payload->>'customerName', '')), ''), 'Cliente Balcão');
    v_customer_phone := NULLIF(regexp_replace(COALESCE(p_payload->>'customerPhone', ''), '\D', '', 'g'), '');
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

  -- Benefício promocional no PDV (cupom OU cashback OU recompensa em pontos)
  IF NULLIF(trim(COALESCE(p_payload->>'couponId', '')), '') IS NOT NULL THEN
    v_coupon_id := (p_payload->>'couponId')::uuid;
    SELECT * INTO v_coupon
    FROM public.coupons
    WHERE id = v_coupon_id
      AND tenant_id = p_tenant_id
      AND store_id = p_store_id
    FOR UPDATE;

    IF NOT FOUND OR NOT v_coupon.active THEN RAISE EXCEPTION 'coupon_unavailable' USING ERRCODE = 'P0001'; END IF;
    IF v_coupon.starts_at IS NOT NULL AND now() < v_coupon.starts_at THEN RAISE EXCEPTION 'coupon_not_started' USING ERRCODE = 'P0001'; END IF;
    IF v_coupon.expires_at IS NOT NULL AND now() > v_coupon.expires_at THEN RAISE EXCEPTION 'coupon_expired' USING ERRCODE = 'P0001'; END IF;

    IF v_coupon.max_total_uses IS NOT NULL THEN
      SELECT count(*) INTO v_total_uses
      FROM public.coupon_redemptions
      WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND coupon_id = v_coupon.id AND status = 'applied';
      IF v_total_uses >= v_coupon.max_total_uses THEN RAISE EXCEPTION 'coupon_usage_limit_reached' USING ERRCODE = 'P0001'; END IF;
    END IF;

    IF v_coupon.max_uses_per_customer IS NOT NULL AND v_customer_id IS NOT NULL THEN
      SELECT count(*) INTO v_customer_uses
      FROM public.coupon_redemptions
      WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND coupon_id = v_coupon.id AND status = 'applied' AND customer_id = v_customer_id;
      IF v_customer_uses >= v_coupon.max_uses_per_customer THEN RAISE EXCEPTION 'coupon_customer_limit_reached' USING ERRCODE = 'P0001'; END IF;
    END IF;

    v_discount := GREATEST(0, LEAST(v_subtotal, COALESCE((p_payload->>'discountCents')::integer, 0)));
    v_coupon_code := v_coupon.code;
    v_promo_snapshot := jsonb_build_object(
      'type', 'coupon',
      'couponId', v_coupon.id,
      'code', v_coupon.code,
      'discountCents', v_discount
    );
  ELSIF COALESCE((p_payload->>'cashbackRedeemedCents')::integer, 0) > 0 THEN
    IF v_customer_id IS NULL THEN
      RAISE EXCEPTION 'customer_required_for_loyalty' USING ERRCODE = 'P0001';
    END IF;
    v_cashback_redeem := LEAST(v_subtotal, (p_payload->>'cashbackRedeemedCents')::integer);

    PERFORM pg_advisory_xact_lock(
      hashtext('cb_wallet:' || p_tenant_id::text || ':' || p_store_id::text || ':' || v_customer_id::text)
    );

    SELECT COALESCE(SUM(remaining_cents), 0) INTO v_available_cb
    FROM public.cashback_transactions
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND customer_id = v_customer_id
      AND type = 'earn'
      AND remaining_cents > 0
      AND (expires_at IS NULL OR expires_at > now());

    IF v_available_cb < v_cashback_redeem THEN
      RAISE EXCEPTION 'insufficient_cashback_balance' USING ERRCODE = 'P0001';
    END IF;

    v_discount := v_cashback_redeem;
    v_promo_snapshot := jsonb_build_object(
      'type', 'cashback',
      'cashbackRedeemedCents', v_cashback_redeem
    );
  ELSIF NULLIF(trim(COALESCE(p_payload->>'pointsRewardId', '')), '') IS NOT NULL THEN
    IF v_customer_id IS NULL THEN
      RAISE EXCEPTION 'customer_required_for_loyalty' USING ERRCODE = 'P0001';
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

    PERFORM pg_advisory_xact_lock(
      hashtext('pts_wallet:' || p_tenant_id::text || ':' || p_store_id::text || ':' || v_customer_id::text)
    );

    SELECT COALESCE(SUM(remaining_points), 0) INTO v_available_pts
    FROM public.loyalty_points_transactions
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND customer_id = v_customer_id
      AND type = 'earn'
      AND remaining_points > 0
      AND (expires_at IS NULL OR expires_at > now());

    IF v_available_pts < v_reward.points_cost THEN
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
  v_proof_reference := NULLIF(trim(COALESCE(p_payload->>'proofReference', '')), '');
  v_notes := NULLIF(trim(COALESCE(p_payload->>'notes', '')), '');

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

  -- Registrar consumo FIFO de cupom / cashback / pontos após criar o pedido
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
        AND type = 'earn' AND remaining_cents > 0 AND (expires_at IS NULL OR expires_at > now())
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
      'redeem_cb:' || v_order_id::text, 'Resgate no pedido PDV #' || v_number, p_actor_id
    );
  END IF;

  IF v_points_redeemed > 0 THEN
    v_to_consume := v_points_redeemed;
    FOR v_pts_row IN
      SELECT id, remaining_points
      FROM public.loyalty_points_transactions
      WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND customer_id = v_customer_id
        AND type = 'earn' AND remaining_points > 0 AND (expires_at IS NULL OR expires_at > now())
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
      'redeem_pts:' || v_order_id::text, 'Resgate de recompensa no pedido PDV #' || v_number, p_actor_id
    );
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_payload->'items') LOOP
    INSERT INTO public.order_items (
      tenant_id, order_id, product_id, product_name, variant_id, variant_name,
      quantity, unit_price_cents, extras_cents, total_cents, notes
    ) VALUES (
      p_tenant_id, v_order_id, (v_item->>'productId')::uuid, v_item->>'productName',
      (v_item->>'variantId')::uuid, v_item->>'variantName', (v_item->>'quantity')::integer,
      (v_item->>'unitPriceCents')::integer, (v_item->>'extrasCents')::integer, (v_item->>'totalCents')::integer,
      NULLIF(trim(COALESCE(v_item->>'notes', '')), '')
    ) RETURNING id INTO v_item_id;

    FOR v_modifier IN SELECT value FROM jsonb_array_elements(COALESCE(v_item->'modifiers', '[]'::jsonb)) LOOP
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
      p_actor_id, v_proof_reference, p_idempotency_key, now()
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

-- 14. RPC: accrue_order_loyalty (idempotente após pagamento confirmado)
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

  -- Valor elegível efetivamente pago pelos produtos (exclui frete e parcela já paga com descontos/cashback/pontos)
  v_eligible_cents := GREATEST(0, COALESCE(v_order.total_cents, 0) - COALESCE(v_order.delivery_fee_cents, 0));
  IF v_eligible_cents <= 0 THEN
    RETURN jsonb_build_object('eligible', false, 'reason', 'zero_eligible_amount');
  END IF;

  SELECT * INTO v_cb
  FROM public.cashback_settings
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id;

  IF FOUND AND v_cb.enabled AND v_cb.percent_bps > 0 AND v_eligible_cents >= v_cb.min_order_cents THEN
    IF v_cb.allow_with_coupon OR v_order.coupon_id IS NULL THEN
      v_cb_earned := FLOOR((v_eligible_cents::bigint * v_cb.percent_bps::bigint) / 10000)::integer;
      IF v_cb.max_cashback_per_order_cents IS NOT NULL THEN
        v_cb_earned := LEAST(v_cb_earned, v_cb.max_cashback_per_order_cents);
      END IF;
      IF v_cb_earned > 0 THEN
        IF v_cb.expiration_days IS NOT NULL THEN
          v_cb_expires := now() + make_interval(days => v_cb.expiration_days);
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
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id;

  IF FOUND AND v_pts.enabled AND v_pts.points_per_real > 0 THEN
    v_pts_earned := FLOOR(v_eligible_cents / 100.0)::integer * v_pts.points_per_real;
    IF v_pts_earned > 0 THEN
      IF v_pts.expiration_days IS NOT NULL THEN
        v_pts_expires := now() + make_interval(days => v_pts.expiration_days);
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

-- 15. RPC: reverse_order_loyalty (idempotente em cancelamento/estorno)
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
  SET status = 'reversed', reversed_at = now()
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND order_id = p_order_id AND status = 'applied';

  IF v_order.customer_id IS NOT NULL THEN
    -- Reverter cashback ganho neste pedido
    SELECT * INTO v_earn_cb
    FROM public.cashback_transactions
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND order_id = p_order_id AND type = 'earn'
    LIMIT 1;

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

    -- Devolver cashback resgatado neste pedido
    SELECT * INTO v_redeem_cb
    FROM public.cashback_transactions
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND order_id = p_order_id AND type = 'redeem'
    LIMIT 1;

    IF FOUND THEN
      INSERT INTO public.cashback_transactions (
        tenant_id, store_id, customer_id, order_id, type, amount_cents, remaining_cents,
        idempotency_key, description, actor_user_id
      ) VALUES (
        p_tenant_id, p_store_id, v_order.customer_id, p_order_id, 'earn', v_redeem_cb.amount_cents, v_redeem_cb.amount_cents,
        'rev_redeem_cb:' || p_order_id::text, COALESCE(p_reason, 'Devolução de cashback do pedido #' || v_order.order_number), p_actor_id
      ) ON CONFLICT (tenant_id, store_id, idempotency_key) DO NOTHING;
    END IF;

    -- Reverter pontos ganhos neste pedido
    SELECT * INTO v_earn_pts
    FROM public.loyalty_points_transactions
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND order_id = p_order_id AND type = 'earn'
    LIMIT 1;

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

    -- Devolver pontos resgatados neste pedido
    SELECT * INTO v_redeem_pts
    FROM public.loyalty_points_transactions
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND order_id = p_order_id AND type = 'redeem'
    LIMIT 1;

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

REVOKE ALL ON FUNCTION public.accrue_order_loyalty(uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.accrue_order_loyalty(uuid, uuid, uuid, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.reverse_order_loyalty(uuid, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reverse_order_loyalty(uuid, uuid, uuid, uuid, text) TO service_role;

COMMIT;

