-- Checkout 03A. All consumer input reaches these tables only through the API's
-- service-role client and create_public_order. Direct Data API access is denied.

CREATE TABLE public.store_order_settings (
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  delivery_enabled boolean NOT NULL DEFAULT true,
  pickup_enabled boolean NOT NULL DEFAULT true,
  cash_enabled boolean NOT NULL DEFAULT true,
  card_enabled boolean NOT NULL DEFAULT true,
  pix_enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, store_id),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT,
  CHECK (delivery_enabled OR pickup_enabled),
  CHECK (cash_enabled OR card_enabled OR pix_enabled)
);

INSERT INTO public.store_order_settings (tenant_id, store_id)
SELECT tenant_id, id FROM public.stores
ON CONFLICT (tenant_id, store_id) DO NOTHING;

CREATE TABLE public.delivery_zones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 100),
  fee_cents integer NOT NULL CHECK (fee_cents BETWEEN 0 AND 100000000),
  active boolean NOT NULL DEFAULT true,
  position integer NOT NULL DEFAULT 0 CHECK (position >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, store_id, name),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE public.customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 160),
  phone text NOT NULL CHECK (length(trim(phone)) BETWEEN 8 AND 30),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, phone)
);

CREATE TABLE public.store_order_counters (
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  next_number integer NOT NULL DEFAULT 0 CHECK (next_number >= 0),
  PRIMARY KEY (tenant_id, store_id),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE public.orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  public_token uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  order_number integer NOT NULL CHECK (order_number > 0),
  idempotency_key uuid NOT NULL,
  request_hash text NOT NULL CHECK (length(request_hash) = 64),
  source text NOT NULL DEFAULT 'storefront' CHECK (source IN ('storefront')),
  fulfillment_type text NOT NULL CHECK (fulfillment_type IN ('delivery', 'pickup')),
  delivery_zone_id uuid,
  delivery_zone_name text,
  delivery_address jsonb,
  customer_name text NOT NULL,
  customer_phone text NOT NULL,
  subtotal_cents integer NOT NULL CHECK (subtotal_cents >= 0),
  delivery_fee_cents integer NOT NULL DEFAULT 0 CHECK (delivery_fee_cents >= 0),
  discount_cents integer NOT NULL DEFAULT 0 CHECK (discount_cents = 0),
  total_cents integer NOT NULL CHECK (total_cents >= 0),
  currency text NOT NULL DEFAULT 'BRL' CHECK (currency = 'BRL'),
  payment_method text NOT NULL CHECK (payment_method IN ('cash', 'card', 'pix')),
  payment_status text NOT NULL DEFAULT 'pending' CHECK (payment_status IN ('pending', 'paid', 'canceled', 'refunded')),
  operational_status text NOT NULL DEFAULT 'pending' CHECK (operational_status IN ('pending', 'accepted', 'preparing', 'ready', 'dispatched', 'delivered', 'canceled')),
  change_for_cents integer CHECK (change_for_cents >= 0),
  notes text CHECK (notes IS NULL OR length(notes) <= 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, store_id, order_number),
  UNIQUE (tenant_id, store_id, idempotency_key),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, customer_id) REFERENCES public.customers(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, delivery_zone_id) REFERENCES public.delivery_zones(tenant_id, id) ON DELETE RESTRICT,
  CHECK ((fulfillment_type = 'pickup' AND delivery_zone_id IS NULL AND delivery_address IS NULL AND delivery_fee_cents = 0)
      OR (fulfillment_type = 'delivery' AND delivery_zone_id IS NOT NULL AND delivery_address IS NOT NULL AND delivery_zone_name IS NOT NULL)),
  CHECK (total_cents = subtotal_cents + delivery_fee_cents - discount_cents),
  CHECK (payment_method <> 'cash' OR change_for_cents IS NULL OR change_for_cents >= total_cents),
  CHECK (payment_method = 'cash' OR change_for_cents IS NULL)
);
CREATE INDEX orders_store_created_idx ON public.orders(tenant_id, store_id, created_at DESC);

CREATE TABLE public.order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  order_id uuid NOT NULL,
  product_id uuid NOT NULL,
  product_name text NOT NULL,
  variant_id uuid NOT NULL,
  variant_name text NOT NULL,
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 50),
  unit_price_cents integer NOT NULL CHECK (unit_price_cents >= 0),
  extras_cents integer NOT NULL CHECK (extras_cents >= 0),
  total_cents integer NOT NULL CHECK (total_cents >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES public.orders(tenant_id, id) ON DELETE RESTRICT,
  CHECK (total_cents = quantity * (unit_price_cents + extras_cents))
);

CREATE TABLE public.order_item_modifiers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  order_item_id uuid NOT NULL,
  group_id uuid NOT NULL,
  group_name text NOT NULL,
  option_id uuid NOT NULL,
  option_name text NOT NULL,
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 100),
  unit_price_cents integer NOT NULL CHECK (unit_price_cents >= 0),
  total_cents integer NOT NULL CHECK (total_cents >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, order_item_id) REFERENCES public.order_items(tenant_id, id) ON DELETE RESTRICT,
  CHECK (total_cents = quantity * unit_price_cents)
);

CREATE TABLE public.order_status_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  order_id uuid NOT NULL,
  previous_status text,
  new_status text NOT NULL CHECK (new_status IN ('pending', 'accepted', 'preparing', 'ready', 'dispatched', 'delivered', 'canceled')),
  changed_by_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  source text NOT NULL CHECK (source IN ('customer', 'store', 'system')),
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, order_id) REFERENCES public.orders(tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE public.payment_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  order_id uuid NOT NULL,
  method text NOT NULL CHECK (method IN ('cash', 'card', 'pix')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'canceled', 'refunded')),
  amount_cents integer NOT NULL CHECK (amount_cents >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, order_id) REFERENCES public.orders(tenant_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, order_id)
);

ALTER TABLE public.store_order_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.delivery_zones ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.store_order_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_item_modifiers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_status_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_records ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.store_order_settings, public.delivery_zones, public.customers, public.store_order_counters,
  public.orders, public.order_items, public.order_item_modifiers, public.order_status_history, public.payment_records
  FROM anon, authenticated;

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
  v_customer_id uuid;
  v_order_id uuid;
  v_item_id uuid;
  v_number integer;
  v_item jsonb;
  v_modifier jsonb;
  v_subtotal integer := 0;
  v_delivery_fee integer := 0;
  v_total integer;
BEGIN
  IF p_request_hash !~ '^[0-9a-f]{64}$' OR jsonb_typeof(p_payload) <> 'object' OR jsonb_typeof(p_payload->'items') <> 'array' OR jsonb_array_length(p_payload->'items') NOT BETWEEN 1 AND 30 THEN
    RAISE EXCEPTION 'invalid_order_payload' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_existing FROM public.orders WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.request_hash <> p_request_hash THEN RAISE EXCEPTION 'idempotency_key_reused' USING ERRCODE = 'P0001'; END IF;
    RETURN jsonb_build_object('id', v_existing.id, 'publicToken', v_existing.public_token, 'orderNumber', v_existing.order_number, 'totalCents', v_existing.total_cents, 'operationalStatus', v_existing.operational_status, 'paymentStatus', v_existing.payment_status, 'replayed', true);
  END IF;

  SELECT * INTO v_settings FROM public.store_order_settings WHERE tenant_id = p_tenant_id AND store_id = p_store_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'checkout_not_configured' USING ERRCODE = 'P0001'; END IF;
  IF p_payload->>'fulfillmentType' = 'delivery' THEN
    IF NOT v_settings.delivery_enabled OR p_payload->>'deliveryZoneId' IS NULL OR p_payload->'deliveryAddress' IS NULL THEN RAISE EXCEPTION 'delivery_not_available' USING ERRCODE = 'P0001'; END IF;
    SELECT * INTO v_zone FROM public.delivery_zones WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND id = (p_payload->>'deliveryZoneId')::uuid AND active;
    IF NOT FOUND THEN RAISE EXCEPTION 'delivery_zone_not_available' USING ERRCODE = 'P0001'; END IF;
    v_delivery_fee := v_zone.fee_cents;
  ELSIF p_payload->>'fulfillmentType' = 'pickup' THEN
    IF NOT v_settings.pickup_enabled THEN RAISE EXCEPTION 'pickup_not_available' USING ERRCODE = 'P0001'; END IF;
  ELSE RAISE EXCEPTION 'invalid_fulfillment_type' USING ERRCODE = 'P0001'; END IF;
  IF (p_payload->>'paymentMethod' = 'cash' AND NOT v_settings.cash_enabled) OR (p_payload->>'paymentMethod' = 'card' AND NOT v_settings.card_enabled) OR (p_payload->>'paymentMethod' = 'pix' AND NOT v_settings.pix_enabled) THEN RAISE EXCEPTION 'payment_method_not_available' USING ERRCODE = 'P0001'; END IF;

  INSERT INTO public.customers (tenant_id, name, phone) VALUES (p_tenant_id, p_payload->>'customerName', p_payload->>'customerPhone')
  ON CONFLICT (tenant_id, phone) DO UPDATE SET name = EXCLUDED.name, updated_at = now() RETURNING id INTO v_customer_id;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_payload->'items') LOOP
    IF COALESCE((v_item->>'quantity')::integer, 0) NOT BETWEEN 1 AND 50 OR COALESCE((v_item->>'unitPriceCents')::integer, -1) < 0 OR COALESCE((v_item->>'extrasCents')::integer, -1) < 0 OR COALESCE((v_item->>'totalCents')::integer, -1) <> (v_item->>'quantity')::integer * ((v_item->>'unitPriceCents')::integer + (v_item->>'extrasCents')::integer) THEN RAISE EXCEPTION 'invalid_item_snapshot' USING ERRCODE = 'P0001'; END IF;
    v_subtotal := v_subtotal + (v_item->>'totalCents')::integer;
  END LOOP;
  v_total := v_subtotal + v_delivery_fee;
  IF p_payload->>'paymentMethod' = 'cash' AND p_payload ? 'changeForCents' AND (p_payload->>'changeForCents')::integer < v_total THEN RAISE EXCEPTION 'invalid_change_amount' USING ERRCODE = 'P0001'; END IF;

  INSERT INTO public.store_order_counters (tenant_id, store_id, next_number) VALUES (p_tenant_id, p_store_id, 1)
  ON CONFLICT (tenant_id, store_id) DO UPDATE SET next_number = public.store_order_counters.next_number + 1
  RETURNING next_number INTO v_number;
  INSERT INTO public.orders (tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash, fulfillment_type, delivery_zone_id, delivery_zone_name, delivery_address, customer_name, customer_phone, subtotal_cents, delivery_fee_cents, total_cents, payment_method, change_for_cents, notes)
  VALUES (p_tenant_id, p_store_id, v_customer_id, v_number, p_idempotency_key, p_request_hash, p_payload->>'fulfillmentType', v_zone.id, v_zone.name, CASE WHEN p_payload->>'fulfillmentType' = 'delivery' THEN p_payload->'deliveryAddress' ELSE NULL END, p_payload->>'customerName', p_payload->>'customerPhone', v_subtotal, v_delivery_fee, v_total, p_payload->>'paymentMethod', CASE WHEN p_payload ? 'changeForCents' THEN (p_payload->>'changeForCents')::integer END, NULLIF(p_payload->>'notes',''))
  RETURNING id INTO v_order_id;
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_payload->'items') LOOP
    INSERT INTO public.order_items (tenant_id, order_id, product_id, product_name, variant_id, variant_name, quantity, unit_price_cents, extras_cents, total_cents)
    VALUES (p_tenant_id, v_order_id, (v_item->>'productId')::uuid, v_item->>'productName', (v_item->>'variantId')::uuid, v_item->>'variantName', (v_item->>'quantity')::integer, (v_item->>'unitPriceCents')::integer, (v_item->>'extrasCents')::integer, (v_item->>'totalCents')::integer) RETURNING id INTO v_item_id;
    FOR v_modifier IN SELECT value FROM jsonb_array_elements(COALESCE(v_item->'modifiers','[]'::jsonb)) LOOP
      INSERT INTO public.order_item_modifiers (tenant_id, order_item_id, group_id, group_name, option_id, option_name, quantity, unit_price_cents, total_cents)
      VALUES (p_tenant_id, v_item_id, (v_modifier->>'groupId')::uuid, v_modifier->>'groupName', (v_modifier->>'optionId')::uuid, v_modifier->>'optionName', (v_modifier->>'quantity')::integer, (v_modifier->>'unitPriceCents')::integer, (v_modifier->>'totalCents')::integer);
    END LOOP;
  END LOOP;
  INSERT INTO public.order_status_history (tenant_id, order_id, previous_status, new_status, source) VALUES (p_tenant_id, v_order_id, NULL, 'pending', 'customer');
  INSERT INTO public.payment_records (tenant_id, order_id, method, status, amount_cents) VALUES (p_tenant_id, v_order_id, p_payload->>'paymentMethod', 'pending', v_total);
  RETURN (SELECT jsonb_build_object('id', id, 'publicToken', public_token, 'orderNumber', order_number, 'totalCents', total_cents, 'deliveryFeeCents', delivery_fee_cents, 'operationalStatus', operational_status, 'paymentStatus', payment_status, 'replayed', false) FROM public.orders WHERE id = v_order_id);
END;
$$;
REVOKE ALL ON FUNCTION public.create_public_order(uuid, uuid, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_public_order(uuid, uuid, uuid, text, jsonb) TO service_role;
