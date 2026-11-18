-- MVP-12: store operating hours and authoritative storefront availability.
-- Safe by default: existing stores are provisioned with schedule_enforced=false.
BEGIN;

CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE public.store_operating_status (
  tenant_id uuid NOT NULL,
  store_id uuid PRIMARY KEY,
  schedule_enforced boolean NOT NULL DEFAULT false,
  delivery_outside_hours_policy text NOT NULL DEFAULT 'reject'
    CHECK (delivery_outside_hours_policy IN ('reject', 'accept')),
  pickup_outside_hours_policy text NOT NULL DEFAULT 'reject'
    CHECK (pickup_outside_hours_policy IN ('reject', 'accept')),
  manual_override text NOT NULL DEFAULT 'none'
    CHECK (manual_override IN ('none', 'open', 'closed')),
  manual_override_reason text NULL CHECK (manual_override_reason IS NULL OR char_length(manual_override_reason) <= 300),
  manual_override_until timestamptz NULL,
  is_paused boolean NOT NULL DEFAULT false,
  pause_reason text NULL CHECK (pause_reason IS NULL OR char_length(pause_reason) <= 300),
  pause_until timestamptz NULL,
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_by uuid NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT store_operating_status_store_fk
    FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT store_operating_status_manual_coherence CHECK (
    (manual_override = 'none' AND manual_override_reason IS NULL AND manual_override_until IS NULL)
    OR manual_override <> 'none'
  ),
  CONSTRAINT store_operating_status_pause_coherence CHECK (
    is_paused OR (pause_reason IS NULL AND pause_until IS NULL)
  )
);

CREATE INDEX store_operating_status_tenant_idx ON public.store_operating_status(tenant_id, store_id);

CREATE TABLE public.store_operating_hours (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  day_of_week smallint NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
  open_time time NOT NULL,
  close_time time NOT NULL,
  spans_next_day boolean NOT NULL DEFAULT false,
  weekly_minute_range int4range GENERATED ALWAYS AS (
    int4range(
      day_of_week * 1440 + extract(hour FROM open_time)::integer * 60 + extract(minute FROM open_time)::integer,
      day_of_week * 1440 + CASE WHEN spans_next_day THEN 1440 ELSE 0 END
        + extract(hour FROM close_time)::integer * 60 + extract(minute FROM close_time)::integer,
      '[)'
    )
  ) STORED,
  wrapped_weekly_minute_range int4range GENERATED ALWAYS AS (
    int4range(
      (CASE WHEN day_of_week = 0 THEN 7 ELSE day_of_week END) * 1440
        + extract(hour FROM open_time)::integer * 60 + extract(minute FROM open_time)::integer,
      (CASE WHEN day_of_week = 0 THEN 7 ELSE day_of_week END) * 1440
        + CASE WHEN spans_next_day THEN 1440 ELSE 0 END
        + extract(hour FROM close_time)::integer * 60 + extract(minute FROM close_time)::integer,
      '[)'
    )
  ) STORED,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, store_id, id),
  CONSTRAINT store_operating_hours_store_fk
    FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT store_operating_hours_time_check CHECK (
    (NOT spans_next_day AND open_time < close_time)
    OR (spans_next_day AND close_time <= open_time)
  ),
  CONSTRAINT store_operating_hours_no_overlap EXCLUDE USING gist (
    store_id WITH =,
    weekly_minute_range WITH &&
  ),
  CONSTRAINT store_operating_hours_no_sunday_wrap EXCLUDE USING gist (
    store_id WITH =,
    wrapped_weekly_minute_range WITH &&
  )
);

CREATE INDEX store_operating_hours_lookup_idx
  ON public.store_operating_hours(tenant_id, store_id, day_of_week);

CREATE TABLE public.store_operating_breaks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  operating_hour_id uuid NOT NULL,
  break_start_time time NOT NULL,
  break_end_time time NOT NULL,
  spans_next_day boolean NOT NULL DEFAULT false,
  break_minute_range int4range GENERATED ALWAYS AS (
    int4range(
      extract(hour FROM break_start_time)::integer * 60 + extract(minute FROM break_start_time)::integer,
      CASE WHEN spans_next_day THEN 1440 ELSE 0 END
        + extract(hour FROM break_end_time)::integer * 60 + extract(minute FROM break_end_time)::integer,
      '[)'
    )
  ) STORED,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT store_operating_breaks_hour_fk
    FOREIGN KEY (tenant_id, store_id, operating_hour_id)
    REFERENCES public.store_operating_hours(tenant_id, store_id, id) ON DELETE CASCADE,
  CONSTRAINT store_operating_breaks_time_check CHECK (
    (NOT spans_next_day AND break_start_time < break_end_time)
    OR (spans_next_day AND break_end_time <= break_start_time)
  ),
  CONSTRAINT store_operating_breaks_no_overlap EXCLUDE USING gist (
    operating_hour_id WITH =,
    break_minute_range WITH &&
  )
);

CREATE TABLE public.store_operating_exception_days (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  exception_date date NOT NULL,
  is_closed boolean NOT NULL DEFAULT false,
  description text NULL CHECK (description IS NULL OR char_length(description) <= 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, store_id, id),
  UNIQUE (tenant_id, store_id, id, exception_date),
  UNIQUE (tenant_id, store_id, exception_date),
  CONSTRAINT store_operating_exception_days_store_fk
    FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX store_operating_exception_days_lookup_idx
  ON public.store_operating_exception_days(tenant_id, store_id, exception_date);

CREATE TABLE public.store_operating_exception_hours (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  exception_day_id uuid NOT NULL,
  exception_date date NOT NULL,
  open_time time NOT NULL,
  close_time time NOT NULL,
  spans_next_day boolean NOT NULL DEFAULT false,
  local_time_range tsrange GENERATED ALWAYS AS (
    tsrange(
      exception_date + open_time,
      exception_date + close_time + CASE WHEN spans_next_day THEN interval '1 day' ELSE interval '0 day' END,
      '[)'
    )
  ) STORED,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, store_id, id),
  CONSTRAINT store_operating_exception_hours_day_fk
    FOREIGN KEY (tenant_id, store_id, exception_day_id, exception_date)
    REFERENCES public.store_operating_exception_days(tenant_id, store_id, id, exception_date) ON DELETE CASCADE,
  CONSTRAINT store_operating_exception_hours_time_check CHECK (
    (NOT spans_next_day AND open_time < close_time)
    OR (spans_next_day AND close_time <= open_time)
  ),
  CONSTRAINT store_operating_exception_hours_no_overlap EXCLUDE USING gist (
    store_id WITH =,
    local_time_range WITH &&
  )
);

CREATE TABLE public.store_operating_exception_breaks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  exception_hour_id uuid NOT NULL,
  break_start_time time NOT NULL,
  break_end_time time NOT NULL,
  spans_next_day boolean NOT NULL DEFAULT false,
  break_minute_range int4range GENERATED ALWAYS AS (
    int4range(
      extract(hour FROM break_start_time)::integer * 60 + extract(minute FROM break_start_time)::integer,
      CASE WHEN spans_next_day THEN 1440 ELSE 0 END
        + extract(hour FROM break_end_time)::integer * 60 + extract(minute FROM break_end_time)::integer,
      '[)'
    )
  ) STORED,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT store_operating_exception_breaks_hour_fk
    FOREIGN KEY (tenant_id, store_id, exception_hour_id)
    REFERENCES public.store_operating_exception_hours(tenant_id, store_id, id) ON DELETE CASCADE,
  CONSTRAINT store_operating_exception_breaks_time_check CHECK (
    (NOT spans_next_day AND break_start_time < break_end_time)
    OR (spans_next_day AND break_end_time <= break_start_time)
  ),
  CONSTRAINT store_operating_exception_breaks_no_overlap EXCLUDE USING gist (
    exception_hour_id WITH =,
    break_minute_range WITH &&
  )
);

CREATE OR REPLACE FUNCTION public.validate_store_operating_break()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_open time;
  v_close time;
  v_shift_spans boolean;
  v_open_min integer;
  v_start_raw integer;
  v_end_raw integer;
  v_start integer;
  v_end integer;
  v_shift_end integer;
  v_overlap boolean := false;
BEGIN
  IF TG_TABLE_NAME = 'store_operating_breaks' THEN
    SELECT open_time, close_time, spans_next_day
      INTO v_open, v_close, v_shift_spans
    FROM public.store_operating_hours
    WHERE tenant_id = NEW.tenant_id AND store_id = NEW.store_id AND id = NEW.operating_hour_id;
  ELSE
    SELECT open_time, close_time, spans_next_day
      INTO v_open, v_close, v_shift_spans
    FROM public.store_operating_exception_hours
    WHERE tenant_id = NEW.tenant_id AND store_id = NEW.store_id AND id = NEW.exception_hour_id;
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'operating_shift_not_found' USING ERRCODE = '23503'; END IF;

  v_open_min := extract(hour FROM v_open)::integer * 60 + extract(minute FROM v_open)::integer;
  v_shift_end := extract(hour FROM v_close)::integer * 60 + extract(minute FROM v_close)::integer
    + CASE WHEN v_shift_spans THEN 1440 ELSE 0 END;

  v_start_raw := extract(hour FROM NEW.break_start_time)::integer * 60 + extract(minute FROM NEW.break_start_time)::integer;
  v_end_raw := extract(hour FROM NEW.break_end_time)::integer * 60 + extract(minute FROM NEW.break_end_time)::integer;

  IF NEW.spans_next_day THEN
    v_start := v_start_raw;
    v_end := v_end_raw + 1440;
  ELSIF v_shift_spans AND v_start_raw < v_open_min THEN
    v_start := v_start_raw + 1440;
    v_end := v_end_raw + 1440;
  ELSE
    v_start := v_start_raw;
    v_end := v_end_raw;
  END IF;

  IF v_end <= v_start THEN
    RAISE EXCEPTION 'operating_break_invalid_range' USING ERRCODE = '23514';
  END IF;

  IF v_start <= v_open_min OR v_end >= v_shift_end THEN
    RAISE EXCEPTION 'operating_break_outside_shift' USING ERRCODE = '23514';
  END IF;

  IF TG_TABLE_NAME = 'store_operating_breaks' THEN
    SELECT EXISTS (
      SELECT 1 FROM public.store_operating_breaks b
      WHERE b.operating_hour_id = NEW.operating_hour_id
        AND b.id <> NEW.id
        AND int4range(
          extract(hour FROM b.break_start_time)::integer * 60 + extract(minute FROM b.break_start_time)::integer
            + CASE WHEN (NOT b.spans_next_day AND v_shift_spans AND (extract(hour FROM b.break_start_time)::integer * 60 + extract(minute FROM b.break_start_time)::integer) < v_open_min) THEN 1440 ELSE 0 END,
          extract(hour FROM b.break_end_time)::integer * 60 + extract(minute FROM b.break_end_time)::integer
            + CASE WHEN b.spans_next_day OR (v_shift_spans AND (extract(hour FROM b.break_start_time)::integer * 60 + extract(minute FROM b.break_start_time)::integer) < v_open_min) THEN 1440 ELSE 0 END,
          '[)'
        ) && int4range(v_start, v_end, '[)')
    ) INTO v_overlap;
  ELSE
    SELECT EXISTS (
      SELECT 1 FROM public.store_operating_exception_breaks b
      WHERE b.exception_hour_id = NEW.exception_hour_id
        AND b.id <> NEW.id
        AND int4range(
          extract(hour FROM b.break_start_time)::integer * 60 + extract(minute FROM b.break_start_time)::integer
            + CASE WHEN (NOT b.spans_next_day AND v_shift_spans AND (extract(hour FROM b.break_start_time)::integer * 60 + extract(minute FROM b.break_start_time)::integer) < v_open_min) THEN 1440 ELSE 0 END,
          extract(hour FROM b.break_end_time)::integer * 60 + extract(minute FROM b.break_end_time)::integer
            + CASE WHEN b.spans_next_day OR (v_shift_spans AND (extract(hour FROM b.break_start_time)::integer * 60 + extract(minute FROM b.break_start_time)::integer) < v_open_min) THEN 1440 ELSE 0 END,
          '[)'
        ) && int4range(v_start, v_end, '[)')
    ) INTO v_overlap;
  END IF;

  IF v_overlap THEN
    RAISE EXCEPTION 'operating_break_overlap' USING ERRCODE = '23P01';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER validate_store_operating_break_before_write
BEFORE INSERT OR UPDATE ON public.store_operating_breaks
FOR EACH ROW EXECUTE FUNCTION public.validate_store_operating_break();

CREATE TRIGGER validate_store_operating_exception_break_before_write
BEFORE INSERT OR UPDATE ON public.store_operating_exception_breaks
FOR EACH ROW EXECUTE FUNCTION public.validate_store_operating_break();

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
  SET schedule_enforced = COALESCE((p_config->>'scheduleEnforced')::boolean, false),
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

CREATE OR REPLACE FUNCTION public.set_store_operating_status(
  p_tenant_id uuid,
  p_store_id uuid,
  p_actor_id uuid,
  p_expected_version bigint,
  p_manual_override text,
  p_manual_override_reason text,
  p_manual_override_until timestamptz,
  p_is_paused boolean,
  p_pause_reason text,
  p_pause_until timestamptz
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE v_status public.store_operating_status%ROWTYPE;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(1297303636, pg_catalog.hashtext(p_store_id::text));
  SELECT * INTO v_status FROM public.store_operating_status
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'store_operating_status_not_found' USING ERRCODE = 'P0002'; END IF;
  IF v_status.version <> p_expected_version THEN RAISE EXCEPTION 'operating_schedule_stale' USING ERRCODE = 'P0001'; END IF;

  UPDATE public.store_operating_status
  SET manual_override = p_manual_override,
      manual_override_reason = CASE WHEN p_manual_override = 'none' THEN NULL ELSE NULLIF(trim(p_manual_override_reason), '') END,
      manual_override_until = CASE WHEN p_manual_override = 'none' THEN NULL ELSE p_manual_override_until END,
      is_paused = p_is_paused,
      pause_reason = CASE WHEN p_is_paused THEN NULLIF(trim(p_pause_reason), '') ELSE NULL END,
      pause_until = CASE WHEN p_is_paused THEN p_pause_until ELSE NULL END,
      version = version + 1,
      updated_by = p_actor_id,
      updated_at = now()
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id
  RETURNING * INTO v_status;

  INSERT INTO public.audit_logs(tenant_id, user_id, action, entity_type, entity_id, new_values)
  VALUES (p_tenant_id, p_actor_id, 'STORE_OPERATING_STATUS_CHANGED', 'store', p_store_id,
    jsonb_build_object('version', v_status.version, 'manualOverride', v_status.manual_override, 'isPaused', v_status.is_paused));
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
    IF v_reason IN ('manual_closed', 'manual_pause', 'exception_closed', 'scheduled_break') THEN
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

CREATE TRIGGER enforce_storefront_operating_state_before_insert
BEFORE INSERT ON public.orders
FOR EACH ROW EXECUTE FUNCTION public.enforce_storefront_operating_state();

CREATE OR REPLACE FUNCTION public.provision_store_operating_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.store_operating_status(tenant_id, store_id)
  VALUES (NEW.tenant_id, NEW.id)
  ON CONFLICT (store_id) DO NOTHING;
  RETURN NEW;
END;
$$;

CREATE TRIGGER provision_store_operating_status_after_insert
AFTER INSERT ON public.stores
FOR EACH ROW EXECUTE FUNCTION public.provision_store_operating_status();

INSERT INTO public.store_operating_status(tenant_id, store_id)
SELECT tenant_id, id FROM public.stores
ON CONFLICT (store_id) DO NOTHING;

CREATE TRIGGER store_operating_status_updated_at
BEFORE UPDATE ON public.store_operating_status
FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();
CREATE TRIGGER store_operating_hours_updated_at
BEFORE UPDATE ON public.store_operating_hours
FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();
CREATE TRIGGER store_operating_exception_days_updated_at
BEFORE UPDATE ON public.store_operating_exception_days
FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

ALTER TABLE public.store_operating_status ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.store_operating_hours ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.store_operating_breaks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.store_operating_exception_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.store_operating_exception_hours ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.store_operating_exception_breaks ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.store_operating_status, public.store_operating_hours,
  public.store_operating_breaks, public.store_operating_exception_days,
  public.store_operating_exception_hours, public.store_operating_exception_breaks
  FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.store_operating_status, public.store_operating_hours,
  public.store_operating_breaks, public.store_operating_exception_days,
  public.store_operating_exception_hours, public.store_operating_exception_breaks
  TO service_role;

REVOKE ALL ON FUNCTION public.validate_store_operating_break(),
  public.evaluate_store_operating_state(uuid, uuid, timestamptz),
  public.replace_store_operating_schedule(uuid, uuid, uuid, bigint, jsonb),
  public.set_store_operating_status(uuid, uuid, uuid, bigint, text, text, timestamptz, boolean, text, timestamptz),
  public.enforce_storefront_operating_state(), public.provision_store_operating_status()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.evaluate_store_operating_state(uuid, uuid, timestamptz),
  public.replace_store_operating_schedule(uuid, uuid, uuid, bigint, jsonb),
  public.set_store_operating_status(uuid, uuid, uuid, bigint, text, text, timestamptz, boolean, text, timestamptz)
  TO service_role;

COMMIT;
