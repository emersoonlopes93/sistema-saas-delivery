-- MVP-16F.1 (Migration #82): Atomic onboarding support for multiple operating shifts per day
-- and distance-band delivery areas (SHADOW mode) alongside backward-compatible neighborhood zones.
CREATE OR REPLACE FUNCTION public.complete_onboarding(payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  uid uuid := auth.uid();
  cfg jsonb := payload->'setup';
  result jsonb;
  tid uuid;
  sid uuid;
  existed boolean;
  delivery boolean;
  pickup boolean;
  cash boolean;
  card boolean;
  pix boolean;
  delivery_mode text;
  shifts jsonb;
  shift_elem jsonb;
  s_open time;
  s_close time;
  bands jsonb;
  band_elem jsonb;
  band_idx integer := 0;
  b_min integer;
  b_max integer;
  b_fee integer;
  b_name text;
  lat double precision;
  lon double precision;
  fee integer;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'authenticated user required' USING ERRCODE='42501'; END IF;
  IF cfg IS NOT NULL AND (
    public.is_operational_user_eligible(uid) IS NOT TRUE
    OR NOT EXISTS (
      SELECT 1
      FROM auth.users u
      WHERE u.id = uid
        AND NULLIF(pg_catalog.to_jsonb(u)->>'email_confirmed_at', '')::timestamptz IS NOT NULL
        AND NULLIF(pg_catalog.to_jsonb(u)->>'deleted_at', '') IS NULL
        AND (
          NULLIF(pg_catalog.to_jsonb(u)->>'banned_until', '') IS NULL
          OR (pg_catalog.to_jsonb(u)->>'banned_until')::timestamptz <= pg_catalog.clock_timestamp()
        )
    )
  ) THEN
    RAISE EXCEPTION 'onboarding not eligible' USING ERRCODE='42501';
  END IF;
  IF cfg IS NULL THEN
    result := public.complete_onboarding_before_setup(payload);
    DELETE FROM public.merchant_onboarding_drafts WHERE user_id=uid;
    RETURN result;
  END IF;
  IF jsonb_typeof(cfg) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'invalid setup' USING ERRCODE='22023'; END IF;
  delivery := (cfg->>'delivery')::boolean;
  pickup := (cfg->>'pickup')::boolean;
  cash := (cfg->>'cash')::boolean;
  card := (cfg->>'card')::boolean;
  pix := (cfg->>'pix')::boolean;
  IF delivery IS NULL OR pickup IS NULL OR cash IS NULL OR card IS NULL OR pix IS NULL
    OR NOT (delivery OR pickup) OR NOT (cash OR card OR pix)
    OR jsonb_typeof(cfg->'days') IS DISTINCT FROM 'array'
    OR jsonb_array_length(cfg->'days') NOT BETWEEN 1 AND 7
    OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(cfg->'days') d WHERE d IS NULL OR d !~ '^[0-6]$')
  THEN RAISE EXCEPTION 'invalid setup' USING ERRCODE='22023'; END IF;

  -- Normalize shifts: accept explicit shifts array (1..4) or legacy opening/closing pair.
  IF cfg ? 'shifts' AND cfg->'shifts' IS NOT NULL THEN
    shifts := cfg->'shifts';
    IF jsonb_typeof(shifts) IS DISTINCT FROM 'array' OR jsonb_array_length(shifts) NOT BETWEEN 1 AND 4 THEN
      RAISE EXCEPTION 'invalid shifts setup' USING ERRCODE='22023';
    END IF;
  ELSE
    shifts := jsonb_build_array(jsonb_build_object('opening', cfg->>'opening', 'closing', cfg->>'closing'));
  END IF;

  FOR shift_elem IN SELECT value FROM jsonb_array_elements(shifts) LOOP
    IF jsonb_typeof(shift_elem) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'invalid shifts setup' USING ERRCODE='22023';
    END IF;
    s_open := (shift_elem->>'opening')::time;
    s_close := (shift_elem->>'closing')::time;
    IF s_open IS NULL OR s_close IS NULL OR s_open = s_close THEN
      RAISE EXCEPTION 'invalid shifts setup' USING ERRCODE='22023';
    END IF;
  END LOOP;

  delivery_mode := coalesce(NULLIF(cfg->>'deliveryMode', ''), 'neighborhood');
  IF delivery_mode NOT IN ('neighborhood', 'distance_band') THEN
    RAISE EXCEPTION 'invalid delivery mode' USING ERRCODE='22023';
  END IF;

  IF delivery THEN
    IF delivery_mode = 'distance_band' THEN
      IF jsonb_typeof(cfg->'storeCoordinates') IS DISTINCT FROM 'object' THEN
        RAISE EXCEPTION 'invalid store coordinates' USING ERRCODE='22023';
      END IF;
      lat := (cfg#>>'{storeCoordinates,latitude}')::double precision;
      lon := (cfg#>>'{storeCoordinates,longitude}')::double precision;
      IF lat IS NULL OR lon IS NULL OR lat NOT BETWEEN -90 AND 90 OR lon NOT BETWEEN -180 AND 180 THEN
        RAISE EXCEPTION 'invalid store coordinates' USING ERRCODE='22023';
      END IF;
      bands := cfg->'distanceBands';
      IF jsonb_typeof(bands) IS DISTINCT FROM 'array' OR jsonb_array_length(bands) NOT BETWEEN 1 AND 5 THEN
        RAISE EXCEPTION 'invalid distance bands setup' USING ERRCODE='22023';
      END IF;
      FOR band_elem IN SELECT value FROM jsonb_array_elements(bands) LOOP
        IF jsonb_typeof(band_elem) IS DISTINCT FROM 'object' THEN
          RAISE EXCEPTION 'invalid distance bands setup' USING ERRCODE='22023';
        END IF;
        b_min := (band_elem->>'minDistanceMeters')::integer;
        b_max := (band_elem->>'maxDistanceMeters')::integer;
        b_fee := (band_elem->>'feeCents')::integer;
        IF b_min IS NULL OR b_max IS NULL OR b_fee IS NULL
          OR b_min < 0 OR b_max > 100000 OR b_min >= b_max
          OR b_fee NOT BETWEEN 0 AND 100000000
        THEN RAISE EXCEPTION 'invalid distance bands setup' USING ERRCODE='22023'; END IF;
      END LOOP;
    ELSE
      fee := (cfg->>'feeCents')::integer;
      IF fee IS NULL OR fee NOT BETWEEN 0 AND 100000000
        OR coalesce(length(btrim(cfg->>'neighborhood')),0) NOT BETWEEN 2 AND 100
      THEN RAISE EXCEPTION 'invalid delivery setup' USING ERRCODE='22023'; END IF;
    END IF;
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('identity:' || uid::text, 0));
  SELECT EXISTS (SELECT 1 FROM public.tenant_memberships WHERE user_id=uid AND status='active') INTO existed;
  IF existed AND NOT EXISTS (SELECT 1 FROM public.tenant_memberships m JOIN public.tenants t ON t.id=m.tenant_id
    WHERE m.user_id=uid AND m.status='active' AND t.slug=pg_catalog.btrim(payload#>>'{tenant,slug}'))
  THEN RAISE EXCEPTION 'onboarding already completed' USING ERRCODE='42501'; END IF;

  result := public.complete_onboarding_before_setup(payload - 'setup');
  IF NOT existed THEN
    tid := (result#>>'{tenant,id}')::uuid;
    sid := (result#>>'{store,id}')::uuid;
    UPDATE public.store_order_settings SET delivery_enabled=delivery,pickup_enabled=pickup,
      cash_enabled=cash,card_enabled=card,pix_enabled=pix WHERE tenant_id=tid AND store_id=sid;
    UPDATE public.stores SET settings=coalesce(settings,'{}'::jsonb) ||
      jsonb_build_object('allowDelivery',delivery,'allowTakeout',pickup)
      WHERE tenant_id=tid AND id=sid;

    FOR shift_elem IN SELECT value FROM jsonb_array_elements(shifts) LOOP
      s_open := (shift_elem->>'opening')::time;
      s_close := (shift_elem->>'closing')::time;
      INSERT INTO public.store_operating_hours(tenant_id,store_id,day_of_week,open_time,close_time,spans_next_day)
        SELECT DISTINCT tid,sid,d::smallint,s_open,s_close,s_close<s_open FROM jsonb_array_elements_text(cfg->'days') d;
    END LOOP;

    UPDATE public.store_operating_status SET schedule_enforced=true WHERE tenant_id=tid AND store_id=sid;
    result := jsonb_set(result,'{store,settings}',(SELECT settings FROM public.stores WHERE id=sid AND tenant_id=tid));

    IF delivery THEN
      IF delivery_mode = 'distance_band' THEN
        band_idx := 0;
        FOR band_elem IN SELECT value FROM jsonb_array_elements(bands) LOOP
          band_idx := band_idx + 1;
          b_min := (band_elem->>'minDistanceMeters')::integer;
          b_max := (band_elem->>'maxDistanceMeters')::integer;
          b_fee := (band_elem->>'feeCents')::integer;
          IF b_min = 0 THEN
            b_name := format('Até %s km', rtrim(to_char(b_max::numeric / 1000.0, 'FM999990.##'), '.'));
          ELSE
            b_name := format('%s a %s km',
              rtrim(to_char(b_min::numeric / 1000.0, 'FM999990.##'), '.'),
              rtrim(to_char(b_max::numeric / 1000.0, 'FM999990.##'), '.'));
          END IF;
          INSERT INTO public.delivery_areas(
            tenant_id, store_id, name, effect, kind, center,
            min_distance_meters, max_distance_meters, priority, fee_cents, active, created_by, updated_by
          ) VALUES (
            tid, sid, b_name, 'allow', 'distance_band',
            extensions.ST_SetSRID(extensions.ST_MakePoint(lon, lat), 4326),
            b_min, b_max, 100 - band_idx, b_fee, true, uid, uid
          );
        END LOOP;
        INSERT INTO public.delivery_area_modes(tenant_id,store_id,mode) VALUES(tid,sid,'SHADOW')
          ON CONFLICT (store_id) DO UPDATE SET mode='SHADOW' WHERE public.delivery_area_modes.tenant_id=tid;
      ELSE
        INSERT INTO public.delivery_zones(tenant_id,store_id,name,fee_cents) VALUES(tid,sid,btrim(cfg->>'neighborhood'),fee);
        INSERT INTO public.delivery_area_modes(tenant_id,store_id,mode) VALUES(tid,sid,'LEGACY')
          ON CONFLICT (store_id) DO UPDATE SET mode='LEGACY' WHERE public.delivery_area_modes.tenant_id=tid;
      END IF;
    END IF;
  END IF;
  DELETE FROM public.merchant_onboarding_drafts WHERE user_id=uid;
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION public.complete_onboarding(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_onboarding(jsonb) TO authenticated, service_role;
