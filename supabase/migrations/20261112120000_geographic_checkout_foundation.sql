BEGIN;

GRANT USAGE ON SCHEMA extensions TO service_role;

CREATE TABLE public.delivery_quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  mode text NOT NULL CHECK (mode IN ('LEGACY', 'SHADOW', 'GEOGRAPHIC')),
  address_hash text NOT NULL CHECK (address_hash ~ '^[0-9a-f]{64}$'),
  normalized_address jsonb NOT NULL,
  geocoded_longitude double precision NOT NULL CHECK (geocoded_longitude BETWEEN -180 AND 180),
  geocoded_latitude double precision NOT NULL CHECK (geocoded_latitude BETWEEN -90 AND 90),
  geocode_provider text NOT NULL CHECK (length(btrim(geocode_provider)) BETWEEN 2 AND 80),
  geocode_precision text NOT NULL CHECK (geocode_precision IN ('rooftop', 'range_interpolated', 'geometric_center')),
  covered boolean NOT NULL,
  decision text NOT NULL CHECK (decision IN ('allowed', 'excluded', 'outside')),
  area_id uuid REFERENCES public.delivery_areas(id) ON DELETE SET NULL,
  exclusion_id uuid REFERENCES public.delivery_areas(id) ON DELETE SET NULL,
  area_name text,
  rule_kind text CHECK (rule_kind IS NULL OR rule_kind IN ('polygon', 'multipolygon', 'radius', 'distance_band')),
  rule_version bigint CHECK (rule_version IS NULL OR rule_version >= 1),
  priority integer,
  fee_cents integer CHECK (fee_cents IS NULL OR fee_cents BETWEEN 0 AND 100000000),
  expires_at timestamptz NOT NULL DEFAULT (clock_timestamp() + interval '15 minutes'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX delivery_quotes_lookup_idx ON public.delivery_quotes(tenant_id, store_id, id);

ALTER TABLE public.delivery_quotes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.delivery_quotes FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.delivery_quotes FROM service_role;
GRANT SELECT, INSERT ON public.delivery_quotes TO service_role;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS delivery_area_id uuid REFERENCES public.delivery_areas(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS delivery_quote_id uuid REFERENCES public.delivery_quotes(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS delivery_coverage_snapshot jsonb;

DO $$
DECLARE
  v_conname text;
BEGIN
  SELECT c.conname INTO v_conname
  FROM pg_constraint c
  WHERE c.conrelid = 'public.orders'::regclass
    AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) LIKE '%delivery_zone_id%'
    AND pg_get_constraintdef(c.oid) LIKE '%fulfillment_type%';
  IF v_conname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.orders DROP CONSTRAINT %I', v_conname);
  END IF;
END $$;

ALTER TABLE public.orders
  DROP CONSTRAINT IF EXISTS orders_fulfillment_coverage_chk,
  ADD CONSTRAINT orders_fulfillment_coverage_chk CHECK (
    (fulfillment_type = 'pickup' AND delivery_zone_id IS NULL AND delivery_area_id IS NULL AND delivery_address IS NULL AND delivery_fee_cents = 0)
    OR (fulfillment_type = 'delivery' AND (delivery_zone_id IS NOT NULL OR delivery_area_id IS NOT NULL) AND delivery_address IS NOT NULL AND delivery_zone_name IS NOT NULL)
  );

CREATE OR REPLACE FUNCTION public.evaluate_delivery_coverage_point(
  p_tenant_id uuid,
  p_store_id uuid,
  p_longitude double precision,
  p_latitude double precision
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_point extensions.geometry;
  v_row public.delivery_areas%ROWTYPE;
BEGIN
  IF p_longitude IS NULL OR p_latitude IS NULL OR NOT (p_longitude BETWEEN -180 AND 180 AND p_latitude BETWEEN -90 AND 90) THEN
    RAISE EXCEPTION 'invalid_point' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.stores s
    JOIN public.tenants t ON t.id = s.tenant_id
    WHERE s.tenant_id = p_tenant_id AND s.id = p_store_id AND s.status = 'active' AND t.status = 'active'
  ) THEN
    RAISE EXCEPTION 'invalid_store_scope' USING ERRCODE = '42501';
  END IF;

  v_point := extensions.ST_SetSRID(extensions.ST_MakePoint(p_longitude, p_latitude), 4326);

  SELECT a.* INTO v_row
  FROM public.delivery_areas a
  WHERE a.tenant_id = p_tenant_id
    AND a.store_id = p_store_id
    AND a.active
    AND (
      (a.geometry IS NOT NULL AND extensions.ST_Covers(a.geometry, v_point))
      OR (
        a.kind = 'radius'
        AND extensions.ST_DWithin(a.center::extensions.geography, v_point::extensions.geography, 100000)
        AND extensions.ST_DWithin(a.center::extensions.geography, v_point::extensions.geography, a.radius_meters)
      )
      OR (
        a.kind = 'distance_band'
        AND extensions.ST_DWithin(a.center::extensions.geography, v_point::extensions.geography, 100000)
        AND extensions.ST_DWithin(a.center::extensions.geography, v_point::extensions.geography, a.max_distance_meters)
        AND extensions.ST_Distance(a.center::extensions.geography, v_point::extensions.geography) >= a.min_distance_meters
      )
    )
  ORDER BY (a.effect = 'exclude') DESC, a.priority DESC, a.fee_cents ASC, a.created_at ASC, a.id ASC
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('covered', false, 'decision', 'outside');
  END IF;

  IF v_row.effect = 'exclude' THEN
    RETURN jsonb_build_object(
      'covered', false,
      'decision', 'excluded',
      'exclusionId', v_row.id,
      'ruleVersion', v_row.version
    );
  END IF;

  RETURN jsonb_build_object(
    'covered', true,
    'decision', 'allowed',
    'areaId', v_row.id,
    'areaName', v_row.name,
    'ruleKind', v_row.kind,
    'ruleVersion', v_row.version,
    'feeCents', v_row.fee_cents,
    'priority', v_row.priority
  );
END $$;

REVOKE ALL ON FUNCTION public.evaluate_delivery_coverage_point(uuid, uuid, double precision, double precision) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.evaluate_delivery_coverage_point(uuid, uuid, double precision, double precision) TO service_role;

CREATE OR REPLACE FUNCTION public.create_delivery_quote(
  p_tenant_id uuid,
  p_store_id uuid,
  p_address_hash text,
  p_normalized_address jsonb,
  p_longitude double precision,
  p_latitude double precision,
  p_provider text,
  p_precision text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_mode text;
  v_eval jsonb;
  v_decision text;
  v_covered boolean;
  v_quote public.delivery_quotes%ROWTYPE;
BEGIN
  IF p_address_hash IS NULL OR p_address_hash !~ '^[0-9a-f]{64}$' OR jsonb_typeof(p_normalized_address) <> 'object' THEN
    RAISE EXCEPTION 'invalid_quote_address' USING ERRCODE = '22023';
  END IF;
  IF p_precision IS NULL OR p_precision NOT IN ('rooftop', 'range_interpolated', 'geometric_center') THEN
    RAISE EXCEPTION 'insufficient_geocode_precision' USING ERRCODE = '22023';
  END IF;

  v_eval := public.evaluate_delivery_coverage_point(p_tenant_id, p_store_id, p_longitude, p_latitude);
  SELECT mode INTO v_mode FROM public.delivery_area_modes WHERE tenant_id = p_tenant_id AND store_id = p_store_id;
  v_mode := COALESCE(v_mode, 'LEGACY');

  v_decision := v_eval->>'decision';
  v_covered := COALESCE((v_eval->>'covered')::boolean, false);

  INSERT INTO public.delivery_quotes (
    tenant_id,
    store_id,
    mode,
    address_hash,
    normalized_address,
    geocoded_longitude,
    geocoded_latitude,
    geocode_provider,
    geocode_precision,
    covered,
    decision,
    area_id,
    exclusion_id,
    area_name,
    rule_kind,
    rule_version,
    priority,
    fee_cents
  ) VALUES (
    p_tenant_id,
    p_store_id,
    v_mode,
    p_address_hash,
    p_normalized_address,
    p_longitude,
    p_latitude,
    btrim(p_provider),
    p_precision,
    v_covered,
    v_decision,
    CASE WHEN v_eval ? 'areaId' THEN (v_eval->>'areaId')::uuid ELSE NULL END,
    CASE WHEN v_eval ? 'exclusionId' THEN (v_eval->>'exclusionId')::uuid ELSE NULL END,
    v_eval->>'areaName',
    v_eval->>'ruleKind',
    CASE WHEN v_eval ? 'ruleVersion' THEN (v_eval->>'ruleVersion')::bigint ELSE NULL END,
    CASE WHEN v_eval ? 'priority' THEN (v_eval->>'priority')::integer ELSE NULL END,
    CASE WHEN v_eval ? 'feeCents' THEN (v_eval->>'feeCents')::integer ELSE NULL END
  ) RETURNING * INTO v_quote;

  IF v_decision = 'allowed' THEN
    RETURN jsonb_build_object(
      'quoteId', v_quote.id,
      'mode', v_quote.mode,
      'decision', 'allowed',
      'covered', true,
      'areaId', v_quote.area_id,
      'areaName', v_quote.area_name,
      'ruleKind', v_quote.rule_kind,
      'ruleVersion', v_quote.rule_version,
      'priority', v_quote.priority,
      'feeCents', v_quote.fee_cents,
      'confirmedCoordinates', jsonb_build_object('longitude', v_quote.geocoded_longitude, 'latitude', v_quote.geocoded_latitude),
      'addressHash', v_quote.address_hash,
      'expiresAt', v_quote.expires_at
    );
  ELSIF v_decision = 'excluded' THEN
    RETURN jsonb_build_object(
      'quoteId', v_quote.id,
      'mode', v_quote.mode,
      'decision', 'excluded',
      'covered', false,
      'exclusionId', v_quote.exclusion_id,
      'ruleVersion', v_quote.rule_version,
      'confirmedCoordinates', jsonb_build_object('longitude', v_quote.geocoded_longitude, 'latitude', v_quote.geocoded_latitude),
      'addressHash', v_quote.address_hash,
      'expiresAt', v_quote.expires_at
    );
  ELSE
    RETURN jsonb_build_object(
      'quoteId', v_quote.id,
      'mode', v_quote.mode,
      'decision', 'outside',
      'covered', false,
      'confirmedCoordinates', jsonb_build_object('longitude', v_quote.geocoded_longitude, 'latitude', v_quote.geocoded_latitude),
      'addressHash', v_quote.address_hash,
      'expiresAt', v_quote.expires_at
    );
  END IF;
END $$;

REVOKE ALL ON FUNCTION public.create_delivery_quote(uuid, uuid, text, jsonb, double precision, double precision, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_delivery_quote(uuid, uuid, text, jsonb, double precision, double precision, text, text) TO service_role;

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
  v_total integer;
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
      'totalCents', v_existing.total_cents,
      'deliveryFeeCents', v_existing.delivery_fee_cents,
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

      -- SHADOW mode: compare with geographic quote/PostGIS without ever altering the commercial price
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
      -- Transactional Geographic Quote Confirmation (requires explicit backend authorization + non-LEGACY store mode)
      IF v_mode = 'LEGACY' OR COALESCE((p_payload->>'allowGeographicQuoteConfirmation')::boolean, false) IS NOT TRUE THEN
        RAISE EXCEPTION 'geographic_checkout_not_enabled' USING ERRCODE = 'P0001';
      END IF;

      SELECT * INTO v_quote
      FROM public.delivery_quotes
      WHERE id = (p_payload->>'deliveryQuoteId')::uuid
        AND tenant_id = p_tenant_id
        AND store_id = p_store_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'delivery_quote_not_found' USING ERRCODE = 'P0001';
      END IF;
      IF v_quote.expires_at < clock_timestamp() THEN
        RAISE EXCEPTION 'delivery_quote_expired' USING ERRCODE = 'P0001';
      END IF;
      IF p_payload->>'deliveryAddressHash' IS NULL OR v_quote.address_hash <> (p_payload->>'deliveryAddressHash') THEN
        RAISE EXCEPTION 'delivery_quote_address_mismatch' USING ERRCODE = 'P0001';
      END IF;
      IF NOT v_quote.covered OR v_quote.decision <> 'allowed' OR v_quote.area_id IS NULL OR v_quote.fee_cents IS NULL THEN
        RAISE EXCEPTION 'delivery_address_not_covered' USING ERRCODE = 'P0001';
      END IF;

      -- Transactional live revalidation against current PostGIS areas
      v_live_eval := public.evaluate_delivery_coverage_point(p_tenant_id, p_store_id, v_quote.geocoded_longitude, v_quote.geocoded_latitude);
      IF COALESCE((v_live_eval->>'covered')::boolean, false) IS NOT TRUE OR (v_live_eval->>'decision') <> 'allowed' THEN
        RAISE EXCEPTION 'delivery_address_not_covered' USING ERRCODE = 'P0001';
      END IF;
      IF (v_live_eval->>'areaId')::uuid <> v_quote.area_id
         OR (v_live_eval->>'ruleVersion')::bigint <> v_quote.rule_version
         OR (v_live_eval->>'feeCents')::integer <> v_quote.fee_cents THEN
        RAISE EXCEPTION 'delivery_quote_stale' USING ERRCODE = 'P0001';
      END IF;
      IF p_payload->>'expectedDeliveryFeeCents' IS NULL OR (p_payload->>'expectedDeliveryFeeCents')::integer <> (v_live_eval->>'feeCents')::integer THEN
        RAISE EXCEPTION 'delivery_fee_mismatch' USING ERRCODE = 'P0001';
      END IF;

      v_delivery_fee := (v_live_eval->>'feeCents')::integer;
      v_zone_name := v_live_eval->>'areaName';
      v_area_id := (v_live_eval->>'areaId')::uuid;
      v_quote_id := v_quote.id;
      v_coverage_snapshot := jsonb_build_object(
        'mode', 'GEOGRAPHIC_FOUNDATION',
        'priceAuthority', 'POSTGIS_DELIVERY_AREA',
        'quoteId', v_quote.id,
        'areaId', v_area_id,
        'areaName', v_zone_name,
        'ruleKind', v_live_eval->>'ruleKind',
        'ruleVersion', (v_live_eval->>'ruleVersion')::bigint,
        'priority', (v_live_eval->>'priority')::integer,
        'quotedFeeCents', v_quote.fee_cents,
        'appliedFeeCents', v_delivery_fee,
        'geocodeProvider', v_quote.geocode_provider,
        'geocodePrecision', v_quote.geocode_precision,
        'addressHash', v_quote.address_hash,
        'evaluatedAt', clock_timestamp()
      );
    ELSE
      RAISE EXCEPTION 'delivery_not_available' USING ERRCODE = 'P0001';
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

  v_total := v_subtotal + v_delivery_fee;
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
    total_cents,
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
    v_total,
    p_payload->>'paymentMethod',
    CASE WHEN p_payload ? 'changeForCents' AND p_payload->>'changeForCents' IS NOT NULL THEN (p_payload->>'changeForCents')::integer END,
    NULLIF(p_payload->>'notes', '')
  ) RETURNING id INTO v_order_id;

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

  INSERT INTO public.order_status_history (tenant_id, order_id, previous_status, new_status, source)
  VALUES (p_tenant_id, v_order_id, NULL, 'pending', 'customer');

  INSERT INTO public.payment_records (tenant_id, order_id, method, status, amount_cents)
  VALUES (p_tenant_id, v_order_id, p_payload->>'paymentMethod', 'pending', v_total);

  RETURN (
    SELECT jsonb_build_object(
      'id', id,
      'publicToken', public_token,
      'orderNumber', order_number,
      'totalCents', total_cents,
      'deliveryFeeCents', delivery_fee_cents,
      'operationalStatus', operational_status,
      'paymentStatus', payment_status,
      'replayed', false
    )
    FROM public.orders
    WHERE id = v_order_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_public_order(uuid, uuid, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_public_order(uuid, uuid, uuid, text, jsonb) TO service_role;

COMMIT;

