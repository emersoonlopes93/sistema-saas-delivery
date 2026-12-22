-- Migration #80: stores without configured operating hours start closed by default
-- (schedule_enforced = true, reason = 'schedule_not_configured'), while preserving
-- explicit manual_open/manual_closed/manual_pause overrides and schedule_enforced = false opt-outs.
BEGIN;

ALTER TABLE public.store_operating_status
  ALTER COLUMN schedule_enforced SET DEFAULT true;

-- Bring existing unconfigured stores (0 weekly shifts, 0 open exception shifts, no manual override)
-- into the safe closed-by-default state so newly created accounts cannot appear open without hours.
UPDATE public.store_operating_status os
SET schedule_enforced = true,
    version = version + 1,
    updated_at = now()
WHERE os.schedule_enforced = false
  AND os.manual_override = 'none'
  AND NOT EXISTS (
    SELECT 1
    FROM public.store_operating_hours h
    WHERE h.tenant_id = os.tenant_id
      AND h.store_id = os.store_id
  )
  AND NOT EXISTS (
    SELECT 1
    FROM public.store_operating_exception_hours eh
    WHERE eh.tenant_id = os.tenant_id
      AND eh.store_id = os.store_id
  );

CREATE OR REPLACE FUNCTION public.evaluate_store_operating_state(
  p_tenant_id uuid,
  p_store_id uuid,
  p_at timestamptz DEFAULT clock_timestamp()
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_status public.store_operating_status%ROWTYPE;
  v_timezone text;
  v_local timestamp;
  v_date date;
  v_time time;
  v_dow integer;
  v_has_schedule boolean := false;
  v_exception public.store_operating_exception_days%ROWTYPE;
  v_previous_exception public.store_operating_exception_days%ROWTYPE;
  v_shift_id uuid;
  v_shift_kind text;
  v_is_break boolean := false;
  v_state text := 'closed';
  v_reason text := 'outside_schedule';
BEGIN
  SELECT os.* INTO v_status
  FROM public.store_operating_status os
  WHERE os.tenant_id = p_tenant_id AND os.store_id = p_store_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'store_operating_status_not_found' USING ERRCODE = 'P0002'; END IF;

  SELECT COALESCE(NULLIF(trim(s.settings->>'timezone'), ''), 'America/Sao_Paulo')
    INTO v_timezone
  FROM public.stores s
  WHERE s.tenant_id = p_tenant_id AND s.id = p_store_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'store_not_found' USING ERRCODE = 'P0002'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name = v_timezone) THEN
    v_timezone := 'America/Sao_Paulo';
  END IF;

  v_local := p_at AT TIME ZONE v_timezone;
  v_date := v_local::date;
  v_time := v_local::time;
  v_dow := extract(dow FROM v_local)::integer;

  IF v_status.manual_override = 'closed'
     AND (v_status.manual_override_until IS NULL OR v_status.manual_override_until > p_at) THEN
    v_state := 'closed'; v_reason := 'manual_closed';
  ELSIF v_status.is_paused AND (v_status.pause_until IS NULL OR v_status.pause_until > p_at) THEN
    v_state := 'paused'; v_reason := 'manual_pause';
  ELSIF v_status.manual_override = 'open'
     AND (v_status.manual_override_until IS NULL OR v_status.manual_override_until > p_at) THEN
    v_state := 'open'; v_reason := 'manual_open';
  ELSIF NOT v_status.schedule_enforced THEN
    v_state := 'open'; v_reason := 'schedule_not_enforced';
  ELSE
    SELECT (
      EXISTS (
        SELECT 1 FROM public.store_operating_hours h
        WHERE h.tenant_id = p_tenant_id AND h.store_id = p_store_id
      )
      OR EXISTS (
        SELECT 1 FROM public.store_operating_exception_days e
        WHERE e.tenant_id = p_tenant_id AND e.store_id = p_store_id
      )
    ) INTO v_has_schedule;

    IF NOT v_has_schedule THEN
      v_state := 'closed';
      v_reason := 'schedule_not_configured';
    ELSE
      SELECT * INTO v_exception
      FROM public.store_operating_exception_days
      WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND exception_date = v_date;

      IF FOUND THEN
        IF v_exception.is_closed THEN
          v_reason := 'exception_closed';
        ELSE
          SELECT id INTO v_shift_id
          FROM public.store_operating_exception_hours
          WHERE tenant_id = p_tenant_id AND store_id = p_store_id
            AND exception_day_id = v_exception.id
            AND local_time_range @> v_local
          LIMIT 1;
          IF FOUND THEN v_shift_kind := 'exception'; END IF;
        END IF;
      ELSE
        SELECT id INTO v_shift_id
        FROM public.store_operating_hours
        WHERE tenant_id = p_tenant_id AND store_id = p_store_id
          AND day_of_week = v_dow
          AND NOT spans_next_day
          AND v_time >= open_time AND v_time < close_time
        LIMIT 1;
        IF FOUND THEN v_shift_kind := 'weekly'; END IF;

        IF v_shift_id IS NULL THEN
          SELECT * INTO v_previous_exception
          FROM public.store_operating_exception_days
          WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND exception_date = v_date - 1;
          IF FOUND AND NOT v_previous_exception.is_closed THEN
            SELECT id INTO v_shift_id
            FROM public.store_operating_exception_hours
            WHERE tenant_id = p_tenant_id AND store_id = p_store_id
              AND exception_day_id = v_previous_exception.id
              AND local_time_range @> v_local
            LIMIT 1;
            IF FOUND THEN v_shift_kind := 'exception'; END IF;
          ELSIF NOT FOUND THEN
            SELECT id INTO v_shift_id
            FROM public.store_operating_hours
            WHERE tenant_id = p_tenant_id AND store_id = p_store_id
              AND day_of_week = ((v_dow + 6) % 7)
              AND spans_next_day
              AND v_time < close_time
            LIMIT 1;
            IF FOUND THEN v_shift_kind := 'weekly'; END IF;
          END IF;
        END IF;

        IF v_shift_id IS NULL THEN
          SELECT id INTO v_shift_id
          FROM public.store_operating_hours
          WHERE tenant_id = p_tenant_id AND store_id = p_store_id
            AND day_of_week = v_dow
            AND spans_next_day
            AND v_time >= open_time
          LIMIT 1;
          IF FOUND THEN v_shift_kind := 'weekly'; END IF;
        END IF;
      END IF;

      IF v_shift_id IS NOT NULL THEN
        IF v_shift_kind = 'weekly' THEN
          SELECT EXISTS (
            SELECT 1 FROM public.store_operating_breaks b
            WHERE b.tenant_id = p_tenant_id AND b.store_id = p_store_id
              AND b.operating_hour_id = v_shift_id
              AND (
                (NOT b.spans_next_day AND v_time >= b.break_start_time AND v_time < b.break_end_time)
                OR (b.spans_next_day AND (v_time >= b.break_start_time OR v_time < b.break_end_time))
              )
          ) INTO v_is_break;
        ELSE
          SELECT EXISTS (
            SELECT 1 FROM public.store_operating_exception_breaks b
            WHERE b.tenant_id = p_tenant_id AND b.store_id = p_store_id
              AND b.exception_hour_id = v_shift_id
              AND (
                (NOT b.spans_next_day AND v_time >= b.break_start_time AND v_time < b.break_end_time)
                OR (b.spans_next_day AND (v_time >= b.break_start_time OR v_time < b.break_end_time))
              )
          ) INTO v_is_break;
        END IF;
        IF v_is_break THEN v_state := 'paused'; v_reason := 'scheduled_break';
        ELSE v_state := 'open'; v_reason := COALESCE(v_shift_kind, 'schedule'); END IF;
      END IF;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'status', v_state,
    'reason', v_reason,
    'timezone', v_timezone,
    'localDateTime', to_char(v_local, 'YYYY-MM-DD"T"HH24:MI:SS'),
    'scheduleEnforced', v_status.schedule_enforced,
    'deliveryOutsideHoursPolicy', v_status.delivery_outside_hours_policy,
    'pickupOutsideHoursPolicy', v_status.pickup_outside_hours_policy,
    'version', v_status.version,
    'manualOverride', v_status.manual_override,
    'isPaused', v_status.is_paused
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.replace_store_operating_schedule(
  p_tenant_id uuid,
  p_store_id uuid,
  p_actor_id uuid,
  p_expected_version bigint,
  p_config jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_status public.store_operating_status%ROWTYPE;
  v_day jsonb;
  v_shift jsonb;
  v_break jsonb;
  v_exception jsonb;
  v_shift_id uuid;
  v_exception_id uuid;
  v_timezone text;
BEGIN
  IF jsonb_typeof(p_config) <> 'object'
     OR jsonb_typeof(COALESCE(p_config->'weekly', '[]'::jsonb)) <> 'array'
     OR jsonb_typeof(COALESCE(p_config->'exceptions', '[]'::jsonb)) <> 'array'
     OR jsonb_array_length(COALESCE(p_config->'weekly', '[]'::jsonb)) > 7
     OR jsonb_array_length(COALESCE(p_config->'exceptions', '[]'::jsonb)) > 100 THEN
    RAISE EXCEPTION 'invalid_operating_schedule' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(1297303636, pg_catalog.hashtext(p_store_id::text));
  SELECT * INTO v_status FROM public.store_operating_status
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'store_operating_status_not_found' USING ERRCODE = 'P0002'; END IF;
  IF v_status.version <> p_expected_version THEN RAISE EXCEPTION 'operating_schedule_stale' USING ERRCODE = 'P0001'; END IF;

  v_timezone := trim(COALESCE(p_config->>'timezone', ''));
  IF v_timezone <> '' THEN
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name = v_timezone) THEN
      RAISE EXCEPTION 'invalid_store_timezone' USING ERRCODE = '22023';
    END IF;
    UPDATE public.stores
    SET settings = jsonb_set(settings, '{timezone}', to_jsonb(v_timezone), true)
    WHERE tenant_id = p_tenant_id AND id = p_store_id;
  END IF;

  DELETE FROM public.store_operating_exception_days WHERE tenant_id = p_tenant_id AND store_id = p_store_id;
  DELETE FROM public.store_operating_hours WHERE tenant_id = p_tenant_id AND store_id = p_store_id;

  FOR v_day IN SELECT value FROM jsonb_array_elements(COALESCE(p_config->'weekly', '[]'::jsonb)) LOOP
    IF jsonb_typeof(COALESCE(v_day->'shifts', '[]'::jsonb)) <> 'array'
       OR jsonb_array_length(COALESCE(v_day->'shifts', '[]'::jsonb)) > 8 THEN
      RAISE EXCEPTION 'invalid_operating_day' USING ERRCODE = '22023';
    END IF;
    FOR v_shift IN SELECT value FROM jsonb_array_elements(COALESCE(v_day->'shifts', '[]'::jsonb)) LOOP
      INSERT INTO public.store_operating_hours(tenant_id, store_id, day_of_week, open_time, close_time, spans_next_day)
      VALUES (p_tenant_id, p_store_id, (v_day->>'dayOfWeek')::smallint,
        (v_shift->>'openTime')::time, (v_shift->>'closeTime')::time,
        COALESCE((v_shift->>'spansNextDay')::boolean, false))
      RETURNING id INTO v_shift_id;
      IF jsonb_typeof(COALESCE(v_shift->'breaks', '[]'::jsonb)) <> 'array'
         OR jsonb_array_length(COALESCE(v_shift->'breaks', '[]'::jsonb)) > 8 THEN
        RAISE EXCEPTION 'invalid_operating_breaks' USING ERRCODE = '22023';
      END IF;
      FOR v_break IN SELECT value FROM jsonb_array_elements(COALESCE(v_shift->'breaks', '[]'::jsonb)) LOOP
        INSERT INTO public.store_operating_breaks(tenant_id, store_id, operating_hour_id, break_start_time, break_end_time, spans_next_day)
        VALUES (p_tenant_id, p_store_id, v_shift_id, (v_break->>'startTime')::time,
          (v_break->>'endTime')::time, COALESCE((v_break->>'spansNextDay')::boolean, false));
      END LOOP;
    END LOOP;
  END LOOP;

  FOR v_exception IN SELECT value FROM jsonb_array_elements(COALESCE(p_config->'exceptions', '[]'::jsonb)) LOOP
    IF jsonb_typeof(COALESCE(v_exception->'shifts', '[]'::jsonb)) <> 'array'
       OR jsonb_array_length(COALESCE(v_exception->'shifts', '[]'::jsonb)) > 8 THEN
      RAISE EXCEPTION 'invalid_operating_exception' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.store_operating_exception_days(tenant_id, store_id, exception_date, is_closed, description)
    VALUES (p_tenant_id, p_store_id, (v_exception->>'date')::date,
      COALESCE((v_exception->>'isClosed')::boolean, false), NULLIF(trim(v_exception->>'description'), ''))
    RETURNING id INTO v_exception_id;
    IF COALESCE((v_exception->>'isClosed')::boolean, false)
       AND jsonb_array_length(COALESCE(v_exception->'shifts', '[]'::jsonb)) > 0 THEN
      RAISE EXCEPTION 'closed_exception_has_shifts' USING ERRCODE = '22023';
    END IF;
    FOR v_shift IN SELECT value FROM jsonb_array_elements(COALESCE(v_exception->'shifts', '[]'::jsonb)) LOOP
      INSERT INTO public.store_operating_exception_hours(tenant_id, store_id, exception_day_id, exception_date, open_time, close_time, spans_next_day)
      VALUES (p_tenant_id, p_store_id, v_exception_id, (v_exception->>'date')::date,
        (v_shift->>'openTime')::time, (v_shift->>'closeTime')::time,
        COALESCE((v_shift->>'spansNextDay')::boolean, false))
      RETURNING id INTO v_shift_id;
      IF jsonb_typeof(COALESCE(v_shift->'breaks', '[]'::jsonb)) <> 'array'
         OR jsonb_array_length(COALESCE(v_shift->'breaks', '[]'::jsonb)) > 8 THEN
        RAISE EXCEPTION 'invalid_operating_exception_breaks' USING ERRCODE = '22023';
      END IF;
      FOR v_break IN SELECT value FROM jsonb_array_elements(COALESCE(v_shift->'breaks', '[]'::jsonb)) LOOP
        INSERT INTO public.store_operating_exception_breaks(tenant_id, store_id, exception_hour_id, break_start_time, break_end_time, spans_next_day)
        VALUES (p_tenant_id, p_store_id, v_shift_id, (v_break->>'startTime')::time,
          (v_break->>'endTime')::time, COALESCE((v_break->>'spansNextDay')::boolean, false));
      END LOOP;
    END LOOP;
  END LOOP;

  UPDATE public.store_operating_status
  SET schedule_enforced = COALESCE((p_config->>'scheduleEnforced')::boolean, true),
      delivery_outside_hours_policy = COALESCE(NULLIF(p_config->>'deliveryOutsideHoursPolicy', ''), 'reject'),
      pickup_outside_hours_policy = COALESCE(NULLIF(p_config->>'pickupOutsideHoursPolicy', ''), 'reject'),
      version = version + 1,
      updated_by = p_actor_id,
      updated_at = now()
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id
  RETURNING * INTO v_status;

  INSERT INTO public.audit_logs(tenant_id, user_id, action, entity_type, entity_id, new_values)
  VALUES (p_tenant_id, p_actor_id, 'STORE_OPERATING_SCHEDULE_REPLACED', 'store', p_store_id,
    jsonb_build_object('version', v_status.version, 'scheduleEnforced', v_status.schedule_enforced));
  RETURN public.evaluate_store_operating_state(p_tenant_id, p_store_id, clock_timestamp());
END;
$$;

CREATE OR REPLACE FUNCTION public.enforce_storefront_operating_state()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE v_state jsonb; v_policy text; v_reason text;
BEGIN
  IF NEW.source <> 'storefront' THEN RETURN NEW; END IF;
  IF pg_catalog.current_setting('transaction_isolation', true) <> 'read committed' THEN
    RAISE EXCEPTION 'operating_state_requires_read_committed' USING ERRCODE = 'P0001';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(1297303636, pg_catalog.hashtext(NEW.store_id::text));
  v_state := public.evaluate_store_operating_state(NEW.tenant_id, NEW.store_id, clock_timestamp());
  IF v_state->>'status' <> 'open' THEN
    v_reason := v_state->>'reason';
    IF v_reason IN ('manual_closed', 'manual_pause', 'exception_closed', 'scheduled_break', 'schedule_not_configured') THEN
      RAISE EXCEPTION 'store_not_accepting_orders:%', v_reason USING ERRCODE = 'P0001';
    END IF;
    v_policy := CASE WHEN NEW.fulfillment_type = 'delivery'
      THEN v_state->>'deliveryOutsideHoursPolicy'
      ELSE v_state->>'pickupOutsideHoursPolicy' END;
    IF v_policy = 'reject' THEN
      RAISE EXCEPTION 'store_not_accepting_orders:%', v_reason USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION
  public.evaluate_store_operating_state(uuid, uuid, timestamptz),
  public.replace_store_operating_schedule(uuid, uuid, uuid, bigint, jsonb),
  public.enforce_storefront_operating_state()
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.evaluate_store_operating_state(uuid, uuid, timestamptz),
  public.replace_store_operating_schedule(uuid, uuid, uuid, bigint, jsonb)
TO service_role;

COMMIT;
