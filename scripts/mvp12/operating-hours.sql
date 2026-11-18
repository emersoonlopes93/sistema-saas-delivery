\set ON_ERROR_STOP on

INSERT INTO public.tenants(id, name, slug)
VALUES ('12000000-0000-4000-8000-000000000001', 'MVP12 Tenant A', 'mvp12-a'),
       ('12000000-0000-4000-8000-000000000002', 'MVP12 Tenant B', 'mvp12-b');
INSERT INTO public.stores(id, tenant_id, name, slug, settings)
VALUES ('12000000-0000-4000-8000-000000000011', '12000000-0000-4000-8000-000000000001', 'MVP12 Store A', 'store-a', '{"timezone":"America/Sao_Paulo"}'),
       ('12000000-0000-4000-8000-000000000012', '12000000-0000-4000-8000-000000000002', 'MVP12 Store B', 'store-b', '{"timezone":"America/Sao_Paulo"}');
INSERT INTO public.customers(id, tenant_id, name, phone)
VALUES ('12000000-0000-4000-8000-000000000021', '12000000-0000-4000-8000-000000000001', 'Cliente MVP12', '11999999999');
INSERT INTO public.delivery_zones(id, tenant_id, store_id, name, fee_cents)
VALUES ('12000000-0000-4000-8000-000000000031', '12000000-0000-4000-8000-000000000001', '12000000-0000-4000-8000-000000000011', 'Zona MVP12', 500);

DO $$
DECLARE v_state jsonb; v_version bigint;
BEGIN
  SELECT version INTO v_version FROM public.store_operating_status
  WHERE store_id = '12000000-0000-4000-8000-000000000011';
  PERFORM public.replace_store_operating_schedule(
    '12000000-0000-4000-8000-000000000001',
    '12000000-0000-4000-8000-000000000011', NULL, v_version,
    '{
      "timezone":"America/Sao_Paulo",
      "scheduleEnforced":true,
      "deliveryOutsideHoursPolicy":"reject",
      "pickupOutsideHoursPolicy":"reject",
      "weekly":[{"dayOfWeek":1,"shifts":[{"openTime":"18:00","closeTime":"02:00","spansNextDay":true,"breaks":[{"startTime":"23:30","endTime":"00:15","spansNextDay":true}]}]}],
      "exceptions":[]
    }'::jsonb
  );

  v_state := public.evaluate_store_operating_state(
    '12000000-0000-4000-8000-000000000001', '12000000-0000-4000-8000-000000000011',
    '2026-11-17 02:40:00+00'); -- segunda 23:40 local
  IF v_state->>'status' <> 'paused' OR v_state->>'reason' <> 'scheduled_break' THEN
    RAISE EXCEPTION 'overnight break failed: %', v_state;
  END IF;

  v_state := public.evaluate_store_operating_state(
    '12000000-0000-4000-8000-000000000001', '12000000-0000-4000-8000-000000000011',
    '2026-11-17 04:00:00+00'); -- terça 01:00 local
  IF v_state->>'status' <> 'open' THEN RAISE EXCEPTION 'overnight shift failed: %', v_state; END IF;

  v_state := public.evaluate_store_operating_state(
    '12000000-0000-4000-8000-000000000001', '12000000-0000-4000-8000-000000000011',
    '2026-11-17 06:00:00+00'); -- terça 03:00 local
  IF v_state->>'status' <> 'closed' THEN RAISE EXCEPTION 'outside schedule failed: %', v_state; END IF;

  BEGIN
    PERFORM public.evaluate_store_operating_state(
      '12000000-0000-4000-8000-000000000002', '12000000-0000-4000-8000-000000000011', clock_timestamp());
    RAISE EXCEPTION 'cross tenant evaluation unexpectedly succeeded';
  EXCEPTION WHEN no_data_found THEN NULL;
  END;
END $$;

-- A closed exception replaces the entire civil day, including carry-over.
INSERT INTO public.store_operating_exception_days(tenant_id, store_id, exception_date, is_closed, description)
VALUES ('12000000-0000-4000-8000-000000000001', '12000000-0000-4000-8000-000000000011', '2026-11-17', true, 'Feriado');
DO $$ DECLARE v_state jsonb; BEGIN
  v_state := public.evaluate_store_operating_state(
    '12000000-0000-4000-8000-000000000001', '12000000-0000-4000-8000-000000000011', '2026-11-17 04:00:00+00');
  IF v_state->>'status' <> 'closed' OR v_state->>'reason' <> 'exception_closed' THEN
    RAISE EXCEPTION 'closed exception did not override carry-over: %', v_state;
  END IF;
END $$;
DELETE FROM public.store_operating_exception_days WHERE store_id = '12000000-0000-4000-8000-000000000011';

-- The authoritative insert trigger blocks a storefront order while closed.
DO $$
BEGIN
  BEGIN
    INSERT INTO public.orders(tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash,
      source, fulfillment_type, customer_name, customer_phone, subtotal_cents, total_cents, payment_method)
    VALUES ('12000000-0000-4000-8000-000000000001', '12000000-0000-4000-8000-000000000011',
      '12000000-0000-4000-8000-000000000021', 1, gen_random_uuid(), repeat('a', 64),
      'storefront', 'pickup', 'Cliente MVP12', '11999999999', 1000, 1000, 'card');
    RAISE EXCEPTION 'closed storefront order unexpectedly inserted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'store_not_accepting_orders:%' THEN RAISE; END IF;
  END;
END $$;

-- Delivery is independently rejected while its channel policy remains reject.
DO $$
BEGIN
  BEGIN
    INSERT INTO public.orders(tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash,
      source, fulfillment_type, delivery_zone_id, delivery_zone_name, delivery_address,
      customer_name, customer_phone, subtotal_cents, delivery_fee_cents, total_cents, payment_method)
    VALUES ('12000000-0000-4000-8000-000000000001', '12000000-0000-4000-8000-000000000011',
      '12000000-0000-4000-8000-000000000021', 2, gen_random_uuid(), repeat('f', 64),
      'storefront', 'delivery', '12000000-0000-4000-8000-000000000031', 'Zona MVP12', '{"formatted":"Rua Teste, 1"}',
      'Cliente MVP12', '11999999999', 1000, 500, 1500, 'card');
    RAISE EXCEPTION 'closed storefront delivery unexpectedly inserted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'store_not_accepting_orders:%' THEN RAISE; END IF;
  END;
END $$;

-- A deliberate per-channel accept policy is honored without changing the schedule.
UPDATE public.store_operating_status
SET pickup_outside_hours_policy = 'accept', version = version + 1
WHERE tenant_id = '12000000-0000-4000-8000-000000000001'
  AND store_id = '12000000-0000-4000-8000-000000000011';
INSERT INTO public.orders(tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash,
  source, fulfillment_type, customer_name, customer_phone, subtotal_cents, total_cents, payment_method)
VALUES ('12000000-0000-4000-8000-000000000001', '12000000-0000-4000-8000-000000000011',
  '12000000-0000-4000-8000-000000000021', 1, gen_random_uuid(), repeat('b', 64),
  'storefront', 'pickup', 'Cliente MVP12', '11999999999', 1000, 1000, 'card');

-- Manual close wins over schedule AND over outside-hours accept policy; pause wins over manual open and accept policy.
DO $$ DECLARE v_version bigint; v_state jsonb; v_shift_id uuid; v_today date; v_now time; v_open time; v_close time; BEGIN
  SELECT version INTO v_version FROM public.store_operating_status WHERE store_id = '12000000-0000-4000-8000-000000000011';
  v_state := public.set_store_operating_status(
    '12000000-0000-4000-8000-000000000001', '12000000-0000-4000-8000-000000000011', NULL, v_version,
    'closed', 'emergência', NULL, false, NULL, NULL);
  IF v_state->>'reason' <> 'manual_closed' THEN RAISE EXCEPTION 'manual close failed: %', v_state; END IF;

  -- Even with pickup_outside_hours_policy='accept', manual_closed must reject INSERT INTO orders.
  BEGIN
    INSERT INTO public.orders(tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash,
      source, fulfillment_type, customer_name, customer_phone, subtotal_cents, total_cents, payment_method)
    VALUES ('12000000-0000-4000-8000-000000000001', '12000000-0000-4000-8000-000000000011',
      '12000000-0000-4000-8000-000000000021', 2, gen_random_uuid(), repeat('g', 64),
      'storefront', 'pickup', 'Cliente MVP12', '11999999999', 1000, 1000, 'card');
    RAISE EXCEPTION 'manual_closed storefront order unexpectedly inserted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'store_not_accepting_orders:manual_closed' THEN RAISE; END IF;
  END;

  v_version := (v_state->>'version')::bigint;
  v_state := public.set_store_operating_status(
    '12000000-0000-4000-8000-000000000001', '12000000-0000-4000-8000-000000000011', NULL, v_version,
    'open', 'plantão', NULL, true, 'lotação', NULL);
  IF v_state->>'status' <> 'paused' OR v_state->>'reason' <> 'manual_pause' THEN RAISE EXCEPTION 'pause precedence failed: %', v_state; END IF;

  -- Even with pickup_outside_hours_policy='accept', manual_pause must reject INSERT INTO orders.
  BEGIN
    INSERT INTO public.orders(tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash,
      source, fulfillment_type, customer_name, customer_phone, subtotal_cents, total_cents, payment_method)
    VALUES ('12000000-0000-4000-8000-000000000001', '12000000-0000-4000-8000-000000000011',
      '12000000-0000-4000-8000-000000000021', 3, gen_random_uuid(), repeat('h', 64),
      'storefront', 'pickup', 'Cliente MVP12', '11999999999', 1000, 1000, 'card');
    RAISE EXCEPTION 'manual_pause storefront order unexpectedly inserted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'store_not_accepting_orders:manual_pause' THEN RAISE; END IF;
  END;

  -- Exception closed (full-day holiday) must reject even with pickup_outside_hours_policy='accept'.
  v_version := (v_state->>'version')::bigint;
  v_state := public.set_store_operating_status(
    '12000000-0000-4000-8000-000000000001', '12000000-0000-4000-8000-000000000011', NULL, v_version,
    'none', NULL, NULL, false, NULL, NULL);
  v_today := (clock_timestamp() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_state := public.replace_store_operating_schedule(
    '12000000-0000-4000-8000-000000000001', '12000000-0000-4000-8000-000000000011', NULL, (v_state->>'version')::bigint,
    jsonb_build_object(
      'timezone', 'America/Sao_Paulo',
      'scheduleEnforced', true,
      'deliveryOutsideHoursPolicy', 'accept',
      'pickupOutsideHoursPolicy', 'accept',
      'weekly', '[]'::jsonb,
      'exceptions', jsonb_build_array(jsonb_build_object('date', v_today::text, 'isClosed', true, 'description', 'Feriado', 'shifts', '[]'::jsonb))
    )
  );
  BEGIN
    INSERT INTO public.orders(tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash,
      source, fulfillment_type, customer_name, customer_phone, subtotal_cents, total_cents, payment_method)
    VALUES ('12000000-0000-4000-8000-000000000001', '12000000-0000-4000-8000-000000000011',
      '12000000-0000-4000-8000-000000000021', 4, gen_random_uuid(), repeat('i', 64),
      'storefront', 'pickup', 'Cliente MVP12', '11999999999', 1000, 1000, 'card');
    RAISE EXCEPTION 'exception_closed storefront order unexpectedly inserted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'store_not_accepting_orders:exception_closed' THEN RAISE; END IF;
  END;

  -- Scheduled break must reject unconditionally at ANY time of day, even when outside-hours policy is 'accept'.
  v_now := (clock_timestamp() AT TIME ZONE 'America/Sao_Paulo')::time;
  IF v_now >= time '01:00' AND v_now < time '22:00' THEN
    v_open := (date_trunc('minute', v_now) - interval '30 minutes')::time;
    v_close := (date_trunc('minute', v_now) + interval '90 minutes')::time;
    v_state := public.replace_store_operating_schedule(
      '12000000-0000-4000-8000-000000000001', '12000000-0000-4000-8000-000000000011', NULL, (v_state->>'version')::bigint,
      jsonb_build_object(
        'timezone', 'America/Sao_Paulo',
        'scheduleEnforced', true,
        'deliveryOutsideHoursPolicy', 'accept',
        'pickupOutsideHoursPolicy', 'accept',
        'weekly', '[]'::jsonb,
        'exceptions', jsonb_build_array(jsonb_build_object(
          'date', v_today::text,
          'isClosed', false,
          'shifts', jsonb_build_array(jsonb_build_object(
            'openTime', to_char(v_open, 'HH24:MI'),
            'closeTime', to_char(v_close, 'HH24:MI'),
            'spansNextDay', false,
            'breaks', jsonb_build_array(jsonb_build_object(
              'startTime', to_char((date_trunc('minute', v_now) - interval '5 minutes')::time, 'HH24:MI'),
              'endTime', to_char((date_trunc('minute', v_now) + interval '15 minutes')::time, 'HH24:MI'),
              'spansNextDay', false
            ))
          ))
        ))
      )
    );
  ELSE
    -- Covers 22:00..23:59:59 (today's overnight shift) and 00:00..00:59:59 (yesterday's overnight shift)
    v_state := public.replace_store_operating_schedule(
      '12000000-0000-4000-8000-000000000001', '12000000-0000-4000-8000-000000000011', NULL, (v_state->>'version')::bigint,
      jsonb_build_object(
        'timezone', 'America/Sao_Paulo',
        'scheduleEnforced', true,
        'deliveryOutsideHoursPolicy', 'accept',
        'pickupOutsideHoursPolicy', 'accept',
        'weekly', '[]'::jsonb,
        'exceptions', jsonb_build_array(jsonb_build_object(
          'date', (CASE WHEN v_now >= time '22:00' THEN v_today ELSE v_today - 1 END)::text,
          'isClosed', false,
          'shifts', jsonb_build_array(jsonb_build_object(
            'openTime', '21:00',
            'closeTime', '02:00',
            'spansNextDay', true,
            'breaks', jsonb_build_array(jsonb_build_object(
              'startTime', '21:30',
              'endTime', '01:00',
              'spansNextDay', true
            ))
          ))
        ))
      )
    );
  END IF;
  BEGIN
    INSERT INTO public.orders(tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash,
      source, fulfillment_type, customer_name, customer_phone, subtotal_cents, total_cents, payment_method)
    VALUES ('12000000-0000-4000-8000-000000000001', '12000000-0000-4000-8000-000000000011',
      '12000000-0000-4000-8000-000000000021', 5, gen_random_uuid(), repeat('j', 64),
      'storefront', 'pickup', 'Cliente MVP12', '11999999999', 1000, 1000, 'card');
    RAISE EXCEPTION 'scheduled_break storefront order unexpectedly inserted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'store_not_accepting_orders:scheduled_break' THEN RAISE; END IF;
  END;

  -- Overnight break validation on 18:00-02:00 shift (spans_next_day = true):
  -- 1) Valid 23:30-00:15 (spans_next_day=true) and 00:30-01:00 (spans_next_day=false)
  v_state := public.replace_store_operating_schedule(
    '12000000-0000-4000-8000-000000000001', '12000000-0000-4000-8000-000000000011', NULL, (v_state->>'version')::bigint,
    '{
      "timezone": "America/Sao_Paulo",
      "scheduleEnforced": false,
      "deliveryOutsideHoursPolicy": "reject",
      "pickupOutsideHoursPolicy": "reject",
      "weekly": [{
        "dayOfWeek": 5,
        "shifts": [{
          "openTime": "18:00",
          "closeTime": "02:00",
          "spansNextDay": true,
          "breaks": [
            { "startTime": "23:30", "endTime": "00:15", "spansNextDay": true },
            { "startTime": "00:30", "endTime": "01:00", "spansNextDay": false }
          ]
        }]
      }],
      "exceptions": []
    }'::jsonb
  );
  SELECT id INTO v_shift_id FROM public.store_operating_hours
  WHERE store_id = '12000000-0000-4000-8000-000000000011' AND day_of_week = 5 LIMIT 1;

  -- 2) Invalid 00:30-00:15 with spansNextDay=true must be rejected
  BEGIN
    INSERT INTO public.store_operating_breaks(tenant_id, store_id, operating_hour_id, break_start_time, break_end_time, spans_next_day)
    VALUES ('12000000-0000-4000-8000-000000000001', '12000000-0000-4000-8000-000000000011', v_shift_id, '00:30', '00:15', true);
    RAISE EXCEPTION 'inverted overnight break 00:30-00:15 unexpectedly accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  -- 3) Break exceeding shift bounds (01:30-02:30) must be rejected
  BEGIN
    INSERT INTO public.store_operating_breaks(tenant_id, store_id, operating_hour_id, break_start_time, break_end_time, spans_next_day)
    VALUES ('12000000-0000-4000-8000-000000000001', '12000000-0000-4000-8000-000000000011', v_shift_id, '01:30', '02:30', false);
    RAISE EXCEPTION 'out-of-shift overnight break unexpectedly accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  -- 4) Overlapping breaks after midnight (23:45-00:45 spans_next_day=true overlaps 00:30-01:00) must be rejected
  BEGIN
    INSERT INTO public.store_operating_breaks(tenant_id, store_id, operating_hour_id, break_start_time, break_end_time, spans_next_day)
    VALUES ('12000000-0000-4000-8000-000000000001', '12000000-0000-4000-8000-000000000011', v_shift_id, '23:45', '00:45', true);
    RAISE EXCEPTION 'overlapping after-midnight break unexpectedly accepted';
  EXCEPTION WHEN exclusion_violation THEN NULL;
  END;
END $$;

SELECT 'MVP12_OPERATING_HOURS_SQL_PASS' AS result;
