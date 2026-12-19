-- Explicit customer-confirmed delivery point, checked by the service's reverse geocoding.
-- Keep original coverage evaluation, immutable quote binding, ACL and fee calculation.
ALTER TABLE public.delivery_quotes DROP CONSTRAINT delivery_quotes_geocode_precision_check,
  ADD CONSTRAINT delivery_quotes_geocode_precision_check CHECK
    (geocode_precision IN ('rooftop','range_interpolated','geometric_center','user_confirmed')),
  ADD CONSTRAINT delivery_quotes_pin_provenance_check CHECK
    ((geocode_precision = 'user_confirmed') = (geocode_provider = 'geoapify_user_confirmed'));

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
  IF p_precision IS NULL OR p_precision NOT IN ('rooftop', 'range_interpolated', 'geometric_center', 'user_confirmed') THEN
    RAISE EXCEPTION 'insufficient_geocode_precision' USING ERRCODE = '22023';
  END IF;

  IF (p_precision = 'user_confirmed') IS DISTINCT FROM (p_provider = 'geoapify_user_confirmed') THEN
    RAISE EXCEPTION 'invalid_pin_provenance' USING ERRCODE = '22023';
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
