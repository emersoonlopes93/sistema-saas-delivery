-- ==============================================================================
-- MVP-20B + MVP-22B: Gestão profissional de entregadores, remuneração flexível,
-- turnos remunerados (separados de presença online/offline) e snapshots de rota.
-- Migration aditiva sobre #72 (preserva imutabilidade da migration #72).
-- ==============================================================================

-- 1. Validador imutável de tabela de faixas de distância para remuneração
-- Formato esperado: array JSONB de objetos { "upToKm": number|null, "amountCents": int }
CREATE OR REPLACE FUNCTION public.driver_pay_rate_table_valid(p_table jsonb)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_len integer;
  v_idx integer;
  v_item jsonb;
  v_up_to numeric;
  v_prev_up_to numeric := NULL;
  v_amount integer;
  v_seen_open boolean := false;
BEGIN
  IF p_table IS NULL OR jsonb_typeof(p_table) <> 'array' THEN
    RETURN false;
  END IF;
  v_len := jsonb_array_length(p_table);
  IF v_len = 0 THEN
    -- Array vazio só é válido quando pay_mode <> 'distance_table' (validado em constraint de tabela).
    RETURN true;
  END IF;
  IF v_len > 20 THEN
    RETURN false;
  END IF;

  FOR v_idx IN 0..(v_len - 1) LOOP
    v_item := p_table -> v_idx;
    IF jsonb_typeof(v_item) <> 'object' THEN
      RETURN false;
    END IF;
    IF NOT (v_item ? 'amountCents') OR jsonb_typeof(v_item -> 'amountCents') <> 'number' THEN
      RETURN false;
    END IF;
    IF (v_item ->> 'amountCents') !~ '^[0-9]+$' THEN
      RETURN false;
    END IF;
    v_amount := (v_item ->> 'amountCents')::integer;
    IF v_amount < 0 OR v_amount > 100000000 THEN
      RETURN false;
    END IF;

    IF (v_item -> 'upToKm') IS NULL OR jsonb_typeof(v_item -> 'upToKm') = 'null' THEN
      IF v_idx <> v_len - 1 THEN
        RETURN false; -- faixa aberta apenas na última posição
      END IF;
      v_seen_open := true;
    ELSIF jsonb_typeof(v_item -> 'upToKm') = 'number' THEN
      v_up_to := (v_item ->> 'upToKm')::numeric;
      IF v_up_to <= 0 OR v_up_to > 1000 THEN
        RETURN false;
      END IF;
      IF v_prev_up_to IS NOT NULL AND v_up_to <= v_prev_up_to THEN
        RETURN false; -- exige ordem estritamente crescente (não sobreposta)
      END IF;
      v_prev_up_to := v_up_to;
    ELSE
      RETURN false;
    END IF;
  END LOOP;

  RETURN v_seen_open;
END;
$$;

REVOKE ALL ON FUNCTION public.driver_pay_rate_table_valid(jsonb) FROM PUBLIC, anon, authenticated;

-- 2. Cadastro operacional de entregadores (complementa tenant_memberships + store_memberships; sem senhas/tokens)
CREATE TABLE IF NOT EXISTS public.driver_operational_profiles (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  display_name text NULL CHECK (display_name IS NULL OR char_length(btrim(display_name)) BETWEEN 2 AND 120),
  phone text NULL CHECK (phone IS NULL OR char_length(btrim(phone)) <= 30),
  vehicle_type text NOT NULL DEFAULT 'motorcycle'
    CHECK (vehicle_type IN ('motorcycle', 'bicycle', 'car', 'on_foot', 'other')),
  operational_active boolean NOT NULL DEFAULT true,
  notes text NULL CHECK (notes IS NULL OR char_length(notes) <= 500),
  updated_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id)
);

CREATE INDEX IF NOT EXISTS driver_profiles_tenant_active_idx
  ON public.driver_operational_profiles (tenant_id, operational_active);

-- Metadados operacionais anexados a convites pendentes de role=driver; transferidos na aceitação.
CREATE TABLE IF NOT EXISTS public.driver_invitation_profiles (
  invitation_id uuid PRIMARY KEY REFERENCES public.team_invitations(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  display_name text NULL CHECK (display_name IS NULL OR char_length(btrim(display_name)) BETWEEN 2 AND 120),
  phone text NULL CHECK (phone IS NULL OR char_length(btrim(phone)) <= 30),
  vehicle_type text NOT NULL DEFAULT 'motorcycle'
    CHECK (vehicle_type IN ('motorcycle', 'bicycle', 'car', 'on_foot', 'other')),
  notes text NULL CHECK (notes IS NULL OR char_length(notes) <= 500),
  store_pay_override jsonb NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 3. Configuração padrão de remuneração por unidade + override por entregador/unidade
CREATE TABLE IF NOT EXISTS public.delivery_store_pay_settings (
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  pay_mode text NOT NULL DEFAULT 'none'
    CHECK (pay_mode IN ('none', 'fixed', 'normal_fee', 'percentage_normal_fee', 'distance_table')),
  daily_rate_cents integer NOT NULL DEFAULT 0 CHECK (daily_rate_cents BETWEEN 0 AND 100000000),
  fixed_amount_cents integer NOT NULL DEFAULT 0 CHECK (fixed_amount_cents BETWEEN 0 AND 100000000),
  percentage_bps integer NOT NULL DEFAULT 0 CHECK (percentage_bps BETWEEN 0 AND 10000),
  rate_table jsonb NOT NULL DEFAULT '[]'::jsonb,
  updated_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, store_id),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT delivery_store_pay_settings_rate_table_chk CHECK (
    public.driver_pay_rate_table_valid(rate_table)
    AND (pay_mode <> 'distance_table' OR jsonb_array_length(rate_table) >= 1)
  )
);

CREATE TABLE IF NOT EXISTS public.driver_store_pay_overrides (
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  driver_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  override_enabled boolean NOT NULL DEFAULT true,
  pay_mode text NOT NULL DEFAULT 'none'
    CHECK (pay_mode IN ('none', 'fixed', 'normal_fee', 'percentage_normal_fee', 'distance_table')),
  daily_rate_cents integer NOT NULL DEFAULT 0 CHECK (daily_rate_cents BETWEEN 0 AND 100000000),
  fixed_amount_cents integer NOT NULL DEFAULT 0 CHECK (fixed_amount_cents BETWEEN 0 AND 100000000),
  percentage_bps integer NOT NULL DEFAULT 0 CHECK (percentage_bps BETWEEN 0 AND 10000),
  rate_table jsonb NOT NULL DEFAULT '[]'::jsonb,
  updated_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, store_id, driver_id),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT driver_store_pay_overrides_rate_table_chk CHECK (
    public.driver_pay_rate_table_valid(rate_table)
    AND (pay_mode <> 'distance_table' OR jsonb_array_length(rate_table) >= 1)
  )
);

-- 4. Turnos remunerados (independentes de presença online/offline/heartbeat/crash)
CREATE TABLE IF NOT EXISTS public.driver_pay_shifts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  driver_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed', 'canceled')),
  competence_date date NOT NULL,
  daily_rate_cents integer NOT NULL DEFAULT 0 CHECK (daily_rate_cents BETWEEN 0 AND 100000000),
  daily_consolidated_cents integer NOT NULL DEFAULT 0 CHECK (daily_consolidated_cents BETWEEN 0 AND 100000000),
  rule_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  opened_at timestamptz NOT NULL DEFAULT now(),
  opened_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  closed_at timestamptz NULL,
  closed_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  notes text NULL CHECK (notes IS NULL OR char_length(notes) <= 500),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS driver_pay_shifts_one_open_idx
  ON public.driver_pay_shifts (tenant_id, store_id, driver_id)
  WHERE status = 'open';

CREATE INDEX IF NOT EXISTS driver_pay_shifts_scope_date_idx
  ON public.driver_pay_shifts (tenant_id, store_id, competence_date DESC, opened_at DESC);

CREATE INDEX IF NOT EXISTS driver_pay_shifts_driver_idx
  ON public.driver_pay_shifts (tenant_id, store_id, driver_id, opened_at DESC);

-- 5. Ganhos operacionais por entrega efetivamente concluída (NÃO é ledger nem pagamento)
CREATE TABLE IF NOT EXISTS public.driver_delivery_earnings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  driver_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  assignment_version integer NOT NULL CHECK (assignment_version >= 1),
  shift_id uuid NULL REFERENCES public.driver_pay_shifts(id) ON DELETE SET NULL,
  status text NOT NULL CHECK (status IN ('confirmed', 'pending_resolution', 'adjusted')),
  pending_reason text NULL CHECK (pending_reason IS NULL OR pending_reason IN ('missing_road_distance', 'missing_normal_fee', 'other')),
  pay_mode text NOT NULL CHECK (pay_mode IN ('none', 'fixed', 'normal_fee', 'percentage_normal_fee', 'distance_table')),
  normal_delivery_fee_cents integer NULL CHECK (normal_delivery_fee_cents IS NULL OR normal_delivery_fee_cents >= 0),
  road_distance_meters integer NULL CHECK (road_distance_meters IS NULL OR road_distance_meters >= 0),
  amount_cents integer NOT NULL DEFAULT 0 CHECK (amount_cents BETWEEN 0 AND 100000000),
  rule_snapshot jsonb NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz NULL,
  resolved_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  resolution_note text NULL CHECK (resolution_note IS NULL OR char_length(resolution_note) <= 500),
  adjustment_cents integer NOT NULL DEFAULT 0 CHECK (adjustment_cents BETWEEN -100000000 AND 100000000),
  adjustment_reason text NULL CHECK (adjustment_reason IS NULL OR char_length(adjustment_reason) <= 500),
  adjusted_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  adjusted_at timestamptz NULL,
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT driver_delivery_earnings_one_per_order UNIQUE (order_id)
);

CREATE INDEX IF NOT EXISTS driver_delivery_earnings_driver_idx
  ON public.driver_delivery_earnings (tenant_id, store_id, driver_id, completed_at DESC);

CREATE INDEX IF NOT EXISTS driver_delivery_earnings_pending_idx
  ON public.driver_delivery_earnings (tenant_id, store_id, status, completed_at DESC)
  WHERE status = 'pending_resolution';

-- 6. Extensão aditiva em order_delivery_runs para snapshot de regra e métricas de rota viária
ALTER TABLE public.order_delivery_runs
  ADD COLUMN IF NOT EXISTS pay_snapshot jsonb NULL,
  ADD COLUMN IF NOT EXISTS estimated_earning_cents integer NULL CHECK (estimated_earning_cents IS NULL OR estimated_earning_cents >= 0),
  ADD COLUMN IF NOT EXISTS estimated_earning_status text NULL CHECK (estimated_earning_status IS NULL OR estimated_earning_status IN ('not_configured', 'estimated', 'pending_resolution')),
  ADD COLUMN IF NOT EXISTS route_distance_meters integer NULL CHECK (route_distance_meters IS NULL OR route_distance_meters >= 0),
  ADD COLUMN IF NOT EXISTS route_duration_seconds integer NULL CHECK (route_duration_seconds IS NULL OR route_duration_seconds >= 0),
  ADD COLUMN IF NOT EXISTS route_provider text NULL CHECK (route_provider IS NULL OR char_length(route_provider) <= 60);

-- 7. RLS e negação estrita de Data API direta
ALTER TABLE public.driver_operational_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.driver_invitation_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.delivery_store_pay_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.driver_store_pay_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.driver_pay_shifts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.driver_delivery_earnings ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.driver_operational_profiles, public.driver_invitation_profiles,
  public.delivery_store_pay_settings, public.driver_store_pay_overrides,
  public.driver_pay_shifts, public.driver_delivery_earnings
  FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.driver_operational_profiles,
  public.driver_invitation_profiles, public.delivery_store_pay_settings,
  public.driver_store_pay_overrides, public.driver_pay_shifts,
  public.driver_delivery_earnings
  TO service_role;

-- 8. Atualização compatível de driver_membership_active para respeitar desativação operacional
CREATE OR REPLACE FUNCTION public.driver_membership_active(
  p_tenant_id uuid,
  p_store_id uuid,
  p_driver_id uuid
) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.tenant_memberships tm
    JOIN public.roles r ON r.id = tm.role_id
    JOIN public.store_memberships sm ON sm.user_id = tm.user_id AND sm.store_id = p_store_id
    JOIN public.stores s ON s.id = sm.store_id AND s.tenant_id = p_tenant_id
    LEFT JOIN public.driver_operational_profiles dp
      ON dp.tenant_id = p_tenant_id AND dp.user_id = p_driver_id
    WHERE tm.tenant_id = p_tenant_id
      AND tm.user_id = p_driver_id
      AND tm.status = 'active'
      AND r.code = 'driver'
      AND sm.status = 'active'
      AND s.status = 'active'
      AND COALESCE(dp.operational_active, true) = true
  );
$$;

REVOKE ALL ON FUNCTION public.driver_membership_active(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.driver_membership_active(uuid, uuid, uuid) TO service_role;

-- Atualização compatível de assign_order_driver para respeitar desativação operacional
-- e usar display_name operacional quando definido (mantém parâmetros idênticos à migration #72).
CREATE OR REPLACE FUNCTION public.assign_order_driver(
  p_tenant_id uuid,
  p_store_id uuid,
  p_order_id uuid,
  p_driver_id uuid,
  p_actor_id uuid,
  p_expected_version integer,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_driver_name text;
  v_driver_email text;
  v_next_version integer;
  v_assignment_id uuid;
  v_now timestamptz := now();
  v_reason text := NULLIF(trim(p_reason), '');
  v_is_reassignment boolean;
  v_seq integer;
BEGIN
  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id AND tenant_id = p_tenant_id AND store_id = p_store_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('assigned', false, 'reason', 'order_not_found');
  END IF;
  IF v_order.fulfillment_type <> 'delivery' THEN
    RETURN jsonb_build_object('assigned', false, 'reason', 'pickup_not_allowed');
  END IF;
  IF NOT public.order_delivery_is_merchant_owned(
    v_order.fulfillment_type, v_order.source, v_order.external_provider,
    v_order.delivery_ownership, v_order.delivery_zone_name
  ) THEN
    RETURN jsonb_build_object('assigned', false, 'reason', 'not_own_delivery');
  END IF;
  IF v_order.operational_status NOT IN ('accepted', 'preparing', 'ready', 'dispatched') THEN
    RETURN jsonb_build_object('assigned', false, 'reason', 'invalid_order_status', 'currentStatus', v_order.operational_status);
  END IF;

  SELECT COALESCE(NULLIF(dp.display_name, ''), p.full_name, ''), COALESCE(p.email, '')
  INTO v_driver_name, v_driver_email
  FROM public.tenant_memberships tm
  JOIN public.roles r ON r.id = tm.role_id
  JOIN public.store_memberships sm ON sm.user_id = tm.user_id AND sm.store_id = p_store_id
  JOIN public.stores s ON s.id = sm.store_id AND s.tenant_id = p_tenant_id
  LEFT JOIN public.profiles p ON p.id = tm.user_id
  LEFT JOIN public.driver_operational_profiles dp ON dp.tenant_id = p_tenant_id AND dp.user_id = p_driver_id
  WHERE tm.tenant_id = p_tenant_id
    AND tm.user_id = p_driver_id
    AND tm.status = 'active'
    AND r.code = 'driver'
    AND sm.status = 'active'
    AND s.status = 'active'
    AND COALESCE(dp.operational_active, true) = true
  FOR SHARE OF tm, sm;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('assigned', false, 'reason', 'driver_not_authorized');
  END IF;

  IF p_expected_version IS NULL OR v_order.assignment_version <> p_expected_version THEN
    RETURN jsonb_build_object('assigned', false, 'reason', 'version_conflict', 'currentVersion', v_order.assignment_version);
  END IF;

  IF v_order.assigned_driver_id IS NOT NULL AND v_order.assigned_driver_id = p_driver_id THEN
    RETURN jsonb_build_object('assigned', false, 'reason', 'same_driver', 'currentVersion', v_order.assignment_version);
  END IF;

  INSERT INTO public.profiles (id, email, full_name)
  SELECT u.id, COALESCE(u.email, ''), COALESCE(u.raw_user_meta_data->>'full_name', '')
  FROM auth.users u
  WHERE u.id IN (p_actor_id, p_driver_id)
  ON CONFLICT (id) DO NOTHING;

  v_is_reassignment := (v_order.assigned_driver_id IS NOT NULL);
  v_next_version := v_order.assignment_version + 1;

  UPDATE public.orders
  SET assigned_driver_id = p_driver_id,
      assigned_at = v_now,
      assigned_by_user_id = p_actor_id,
      assignment_version = v_next_version,
      updated_at = v_now
  WHERE id = v_order.id;

  INSERT INTO public.order_driver_assignments (
    tenant_id, store_id, order_id, previous_driver_id, driver_id, assigned_by_user_id,
    order_status, assignment_version, reason, created_at
  ) VALUES (
    p_tenant_id, p_store_id, v_order.id, v_order.assigned_driver_id, p_driver_id, p_actor_id,
    v_order.operational_status, v_next_version, v_reason, v_now
  )
  RETURNING id INTO v_assignment_id;

  IF v_order.assigned_driver_id IS NOT NULL THEN
    DELETE FROM public.driver_last_locations
    WHERE tenant_id = p_tenant_id AND order_id = v_order.id;
    INSERT INTO public.delivery_run_events (
      tenant_id, store_id, order_id, assignment_version, driver_id, actor_user_id, event_type, reason
    ) VALUES (
      p_tenant_id, p_store_id, v_order.id, v_order.assignment_version, v_order.assigned_driver_id,
      p_actor_id, 'reassigned', v_reason
    );
  END IF;

  v_seq := public.driver_next_stop_sequence(p_tenant_id, p_store_id, p_driver_id);
  INSERT INTO public.order_delivery_runs (
    tenant_id, order_id, store_id, driver_id, assignment_version, state, stop_sequence, offered_at, updated_at
  ) VALUES (
    p_tenant_id, v_order.id, p_store_id, p_driver_id, v_next_version, 'offered', v_seq, v_now, v_now
  )
  ON CONFLICT (tenant_id, order_id) DO UPDATE SET
    store_id = EXCLUDED.store_id,
    driver_id = EXCLUDED.driver_id,
    assignment_version = EXCLUDED.assignment_version,
    state = 'offered',
    stop_sequence = EXCLUDED.stop_sequence,
    offered_at = EXCLUDED.offered_at,
    accepted_at = NULL, rejected_at = NULL, picked_up_at = NULL, departed_at = NULL,
    arrived_destination_at = NULL, exception_kind = NULL, exception_reason = NULL,
    exception_at = NULL, completed_at = NULL, closed_reason = NULL,
    updated_at = EXCLUDED.updated_at;

  INSERT INTO public.delivery_run_events (
    tenant_id, store_id, order_id, assignment_version, driver_id, actor_user_id, event_type, reason
  ) VALUES (
    p_tenant_id, p_store_id, v_order.id, v_next_version, p_driver_id, p_actor_id, 'offered', v_reason
  )
  ON CONFLICT DO NOTHING;

  RETURN jsonb_build_object(
    'assigned', true,
    'assignmentId', v_assignment_id,
    'orderId', v_order.id,
    'orderNumber', v_order.order_number,
    'previousDriverId', v_order.assigned_driver_id,
    'driverId', p_driver_id,
    'driverName', v_driver_name,
    'driverEmail', v_driver_email,
    'assignmentVersion', v_next_version,
    'assignedAt', v_now,
    'isReassignment', v_is_reassignment,
    'operationalStatus', v_order.operational_status
  );
END;
$$;

REVOKE ALL ON FUNCTION public.assign_order_driver(uuid, uuid, uuid, uuid, uuid, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assign_order_driver(uuid, uuid, uuid, uuid, uuid, integer, text) TO service_role;

-- 9. Trigger: transfere metadados de driver_invitation_profiles na aceitação do convite
CREATE OR REPLACE FUNCTION public.sync_driver_profile_on_invite_accept()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_meta public.driver_invitation_profiles%ROWTYPE;
  v_user_id uuid;
  v_ov jsonb;
  v_store_id uuid;
BEGIN
  IF NEW.status <> 'accepted' OR OLD.status = 'accepted' THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_meta
  FROM public.driver_invitation_profiles
  WHERE invitation_id = NEW.id;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  SELECT p.id INTO v_user_id
  FROM public.profiles p
  WHERE pg_catalog.lower(pg_catalog.btrim(p.email)) = pg_catalog.lower(pg_catalog.btrim(NEW.email))
  ORDER BY p.created_at DESC
  LIMIT 1;
  IF v_user_id IS NULL THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.driver_operational_profiles (
    tenant_id, user_id, display_name, phone, vehicle_type, operational_active, notes
  ) VALUES (
    NEW.tenant_id, v_user_id, v_meta.display_name, v_meta.phone, v_meta.vehicle_type, true, v_meta.notes
  )
  ON CONFLICT (tenant_id, user_id) DO UPDATE SET
    display_name = COALESCE(EXCLUDED.display_name, public.driver_operational_profiles.display_name),
    phone = COALESCE(EXCLUDED.phone, public.driver_operational_profiles.phone),
    vehicle_type = EXCLUDED.vehicle_type,
    operational_active = true,
    notes = COALESCE(EXCLUDED.notes, public.driver_operational_profiles.notes),
    updated_at = now();

  IF v_meta.store_pay_override IS NOT NULL AND jsonb_typeof(v_meta.store_pay_override) = 'object' THEN
    v_ov := v_meta.store_pay_override;
    IF (v_ov ? 'storeId') AND COALESCE((v_ov ->> 'overrideEnabled')::boolean, false) THEN
      v_store_id := (v_ov ->> 'storeId')::uuid;
      INSERT INTO public.driver_store_pay_overrides (
        tenant_id, store_id, driver_id, override_enabled, pay_mode,
        daily_rate_cents, fixed_amount_cents, percentage_bps, rate_table
      ) VALUES (
        NEW.tenant_id, v_store_id, v_user_id, true,
        COALESCE(v_ov ->> 'payMode', 'none'),
        GREATEST(0, COALESCE((v_ov ->> 'dailyRateCents')::integer, 0)),
        GREATEST(0, COALESCE((v_ov ->> 'fixedAmountCents')::integer, 0)),
        LEAST(10000, GREATEST(0, COALESCE((v_ov ->> 'percentageBps')::integer, 0))),
        COALESCE(v_ov -> 'rateTable', '[]'::jsonb)
      )
      ON CONFLICT (tenant_id, store_id, driver_id) DO UPDATE SET
        override_enabled = EXCLUDED.override_enabled,
        pay_mode = EXCLUDED.pay_mode,
        daily_rate_cents = EXCLUDED.daily_rate_cents,
        fixed_amount_cents = EXCLUDED.fixed_amount_cents,
        percentage_bps = EXCLUDED.percentage_bps,
        rate_table = EXCLUDED.rate_table,
        updated_at = now();
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_driver_profile_on_invite_accept() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trigger_team_invitations_sync_driver_profile ON public.team_invitations;
CREATE TRIGGER trigger_team_invitations_sync_driver_profile
  AFTER UPDATE OF status ON public.team_invitations
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_driver_profile_on_invite_accept();

-- 10. Resolução determinística de regra, taxa normal canônica e cálculo em centavos
CREATE OR REPLACE FUNCTION public.resolve_driver_effective_pay_rule(
  p_tenant_id uuid,
  p_store_id uuid,
  p_driver_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ov public.driver_store_pay_overrides%ROWTYPE;
  v_st public.delivery_store_pay_settings%ROWTYPE;
BEGIN
  IF p_driver_id IS NOT NULL THEN
    SELECT * INTO v_ov
    FROM public.driver_store_pay_overrides
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND driver_id = p_driver_id;
    IF FOUND AND v_ov.override_enabled THEN
      RETURN jsonb_build_object(
        'configured', true,
        'source', 'driver_override',
        'payMode', v_ov.pay_mode,
        'dailyRateCents', v_ov.daily_rate_cents,
        'fixedAmountCents', v_ov.fixed_amount_cents,
        'percentageBps', v_ov.percentage_bps,
        'rateTable', v_ov.rate_table
      );
    END IF;
  END IF;

  SELECT * INTO v_st
  FROM public.delivery_store_pay_settings
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id;
  IF FOUND AND v_st.enabled THEN
    RETURN jsonb_build_object(
      'configured', true,
      'source', 'store_default',
      'payMode', v_st.pay_mode,
      'dailyRateCents', v_st.daily_rate_cents,
      'fixedAmountCents', v_st.fixed_amount_cents,
      'percentageBps', v_st.percentage_bps,
      'rateTable', v_st.rate_table
    );
  END IF;

  RETURN jsonb_build_object(
    'configured', false,
    'source', 'unconfigured',
    'payMode', 'none',
    'dailyRateCents', 0,
    'fixedAmountCents', 0,
    'percentageBps', 0,
    'rateTable', '[]'::jsonb
  );
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_driver_effective_pay_rule(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_driver_effective_pay_rule(uuid, uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.resolve_order_normal_delivery_fee_cents(p_order public.orders)
RETURNS integer
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_snap_fee integer;
  v_quote_fee integer;
  v_area_fee integer;
  v_zone_fee integer;
BEGIN
  -- 1. Snapshot da cotação geográfica capturado no checkout (antes de descontos/frete grátis promocional)
  IF p_order.delivery_coverage_snapshot IS NOT NULL
     AND (p_order.delivery_coverage_snapshot ? 'feeCents')
     AND (p_order.delivery_coverage_snapshot ->> 'feeCents') ~ '^[0-9]+$' THEN
    v_snap_fee := (p_order.delivery_coverage_snapshot ->> 'feeCents')::integer;
    RETURN v_snap_fee;
  END IF;

  -- 2. Registro imutável de delivery_quotes
  IF p_order.delivery_quote_id IS NOT NULL THEN
    SELECT q.fee_cents INTO v_quote_fee
    FROM public.delivery_quotes q
    WHERE q.id = p_order.delivery_quote_id AND q.tenant_id = p_order.tenant_id;
    IF FOUND AND v_quote_fee IS NOT NULL THEN
      RETURN v_quote_fee;
    END IF;
  END IF;

  -- 3. Preço de entrega cobrado pela loja explicitado em conciliação
  IF p_order.store_charged_delivery_price_cents IS NOT NULL AND (
    (p_order.external_provider IS NULL AND p_order.store_charged_delivery_price_cents >= 0)
    OR (p_order.external_provider IS NOT NULL AND p_order.store_charged_delivery_price_cents > 0)
  ) THEN
    RETURN p_order.store_charged_delivery_price_cents;
  END IF;

  -- 4. Área geográfica ou zona associada ao pedido próprio (capturada no snapshot histórico)
  IF p_order.delivery_area_id IS NOT NULL AND p_order.external_provider IS NULL THEN
    SELECT a.fee_cents INTO v_area_fee
    FROM public.delivery_areas a
    WHERE a.id = p_order.delivery_area_id AND a.tenant_id = p_order.tenant_id;
    IF FOUND AND v_area_fee IS NOT NULL THEN
      RETURN v_area_fee;
    END IF;
  END IF;

  IF p_order.delivery_zone_id IS NOT NULL AND p_order.external_provider IS NULL THEN
    SELECT z.fee_cents INTO v_zone_fee
    FROM public.delivery_zones z
    WHERE z.id = p_order.delivery_zone_id AND z.tenant_id = p_order.tenant_id;
    IF FOUND AND v_zone_fee IS NOT NULL THEN
      RETURN v_zone_fee;
    END IF;
  END IF;

  -- 5. Pedido próprio sem cotação/área/zona: soma taxa + subsídios somente quando > 0;
  -- caso contrário (ex.: cupom/frete grátis sem taxa normal canônica registrada), retorna NULL -> pendência auditável.
  IF p_order.external_provider IS NULL THEN
    IF GREATEST(
      0,
      COALESCE(p_order.delivery_fee_cents, 0)
      + COALESCE(p_order.merchant_delivery_subsidy_cents, 0)
      + COALESCE(p_order.platform_delivery_subsidy_cents, 0)
    ) > 0 THEN
      RETURN COALESCE(p_order.delivery_fee_cents, 0)
        + COALESCE(p_order.merchant_delivery_subsidy_cents, 0)
        + COALESCE(p_order.platform_delivery_subsidy_cents, 0);
    END IF;
    RETURN NULL;
  END IF;

  -- Marketplace sem snapshot de cobertura, cotação ou store_charged_delivery_price_cents positivo:
  -- diferenças de parceiro não permitem inferir taxa normal; retorna NULL (gera pendência auditável).
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_order_normal_delivery_fee_cents(public.orders) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.compute_driver_variable_earning(
  p_rule jsonb,
  p_normal_fee_cents integer,
  p_road_distance_meters integer
) RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_configured boolean := COALESCE((p_rule ->> 'configured')::boolean, false);
  v_mode text := COALESCE(p_rule ->> 'payMode', 'none');
  v_fixed integer := GREATEST(0, COALESCE((p_rule ->> 'fixedAmountCents')::integer, 0));
  v_bps integer := LEAST(10000, GREATEST(0, COALESCE((p_rule ->> 'percentageBps')::integer, 0)));
  v_table jsonb := COALESCE(p_rule -> 'rateTable', '[]'::jsonb);
  v_len integer;
  v_idx integer;
  v_tier jsonb;
  v_up_to numeric;
  v_tier_amount integer;
BEGIN
  IF NOT v_configured OR v_mode = 'none' THEN
    RETURN jsonb_build_object(
      'configured', v_configured,
      'payMode', v_mode,
      'status', 'not_configured',
      'amountCents', 0,
      'pendingReason', NULL
    );
  END IF;

  IF v_mode = 'fixed' THEN
    RETURN jsonb_build_object(
      'configured', true,
      'payMode', v_mode,
      'status', 'confirmed',
      'amountCents', v_fixed,
      'pendingReason', NULL
    );
  END IF;

  IF v_mode = 'normal_fee' THEN
    IF p_normal_fee_cents IS NULL THEN
      RETURN jsonb_build_object(
        'configured', true, 'payMode', v_mode, 'status', 'pending_resolution',
        'amountCents', 0, 'pendingReason', 'missing_normal_fee'
      );
    END IF;
    RETURN jsonb_build_object(
      'configured', true, 'payMode', v_mode, 'status', 'confirmed',
      'amountCents', GREATEST(0, p_normal_fee_cents), 'pendingReason', NULL
    );
  END IF;

  IF v_mode = 'percentage_normal_fee' THEN
    IF p_normal_fee_cents IS NULL THEN
      RETURN jsonb_build_object(
        'configured', true, 'payMode', v_mode, 'status', 'pending_resolution',
        'amountCents', 0, 'pendingReason', 'missing_normal_fee'
      );
    END IF;
    RETURN jsonb_build_object(
      'configured', true, 'payMode', v_mode, 'status', 'confirmed',
      'amountCents', round((GREATEST(0, p_normal_fee_cents)::numeric * v_bps::numeric) / 10000.0)::integer,
      'pendingReason', NULL
    );
  END IF;

  IF v_mode = 'distance_table' THEN
    IF p_road_distance_meters IS NULL OR p_road_distance_meters < 0 THEN
      RETURN jsonb_build_object(
        'configured', true, 'payMode', v_mode, 'status', 'pending_resolution',
        'amountCents', 0, 'pendingReason', 'missing_road_distance'
      );
    END IF;
    IF jsonb_typeof(v_table) <> 'array' OR jsonb_array_length(v_table) = 0 THEN
      RETURN jsonb_build_object(
        'configured', true, 'payMode', v_mode, 'status', 'pending_resolution',
        'amountCents', 0, 'pendingReason', 'missing_road_distance'
      );
    END IF;
    v_len := jsonb_array_length(v_table);
    FOR v_idx IN 0..(v_len - 1) LOOP
      v_tier := v_table -> v_idx;
      v_tier_amount := GREATEST(0, COALESCE((v_tier ->> 'amountCents')::integer, 0));
      IF (v_tier -> 'upToKm') IS NULL OR jsonb_typeof(v_tier -> 'upToKm') = 'null' THEN
        RETURN jsonb_build_object(
          'configured', true, 'payMode', v_mode, 'status', 'confirmed',
          'amountCents', v_tier_amount, 'pendingReason', NULL
        );
      END IF;
      v_up_to := (v_tier ->> 'upToKm')::numeric;
      IF p_road_distance_meters <= round(v_up_to * 1000.0) THEN
        RETURN jsonb_build_object(
          'configured', true, 'payMode', v_mode, 'status', 'confirmed',
          'amountCents', v_tier_amount, 'pendingReason', NULL
        );
      END IF;
    END LOOP;
    RETURN jsonb_build_object(
      'configured', true, 'payMode', v_mode, 'status', 'pending_resolution',
      'amountCents', 0, 'pendingReason', 'missing_road_distance'
    );
  END IF;

  RETURN jsonb_build_object(
    'configured', false, 'payMode', 'none', 'status', 'not_configured',
    'amountCents', 0, 'pendingReason', NULL
  );
END;
$$;

REVOKE ALL ON FUNCTION public.compute_driver_variable_earning(jsonb, integer, integer) FROM PUBLIC, anon, authenticated;

-- 11. Triggers de snapshot (na oferta/atribuição/reatribuição) e consolidação (na conclusão)
CREATE OR REPLACE FUNCTION public.capture_run_pay_snapshot()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_rule jsonb;
  v_normal_fee integer;
  v_calc jsonb;
  v_same_assignment boolean;
BEGIN
  IF NEW.driver_id IS NULL THEN
    RETURN NEW;
  END IF;

  v_same_assignment := (
    TG_OP = 'UPDATE'
    AND NEW.assignment_version = OLD.assignment_version
    AND NEW.driver_id = OLD.driver_id
  );

  -- Bloqueia mutação de distância, snapshot e estimativa após encerramento ou ganho já consolidado.
  IF v_same_assignment AND (
    OLD.state IN ('delivered', 'canceled', 'invalidated')
    OR EXISTS (SELECT 1 FROM public.driver_delivery_earnings e WHERE e.order_id = NEW.order_id)
  ) THEN
    NEW.route_distance_meters := OLD.route_distance_meters;
    NEW.route_duration_seconds := OLD.route_duration_seconds;
    NEW.route_provider := OLD.route_provider;
    NEW.pay_snapshot := OLD.pay_snapshot;
    NEW.estimated_earning_cents := OLD.estimated_earning_cents;
    NEW.estimated_earning_status := OLD.estimated_earning_status;
    RETURN NEW;
  END IF;

  -- Preserva distância canônica loja->cliente já validada para a atribuição vigente.
  IF v_same_assignment
     AND OLD.route_distance_meters IS NOT NULL
     AND NEW.route_distance_meters IS DISTINCT FROM OLD.route_distance_meters THEN
    NEW.route_distance_meters := OLD.route_distance_meters;
    NEW.route_duration_seconds := OLD.route_duration_seconds;
    NEW.route_provider := OLD.route_provider;
  END IF;

  -- Corrida legada (pré-migration #73) sem snapshot não ganha snapshot retroativo no meio do ciclo.
  IF v_same_assignment AND OLD.pay_snapshot IS NULL THEN
    RETURN NEW;
  END IF;

  IF v_same_assignment
     AND NEW.route_distance_meters IS NOT DISTINCT FROM OLD.route_distance_meters
     AND OLD.pay_snapshot IS NOT NULL THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = NEW.order_id AND tenant_id = NEW.tenant_id;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  -- Preserva regra e taxa normal já congeladas na versão/entregador atual quando só a rota viária é persistida.
  IF v_same_assignment AND OLD.pay_snapshot IS NOT NULL THEN
    v_rule := OLD.pay_snapshot;
    v_normal_fee := CASE
      WHEN (v_rule ? 'normalFeeCents') AND (v_rule ->> 'normalFeeCents') ~ '^[0-9]+$'
        THEN (v_rule ->> 'normalFeeCents')::integer
      ELSE NULL
    END;
  ELSE
    v_rule := public.resolve_driver_effective_pay_rule(NEW.tenant_id, NEW.store_id, NEW.driver_id);
    IF NOT public.order_delivery_is_merchant_owned(
      v_order.fulfillment_type, v_order.source, v_order.external_provider,
      v_order.delivery_ownership, v_order.delivery_zone_name
    ) THEN
      NEW.pay_snapshot := v_rule;
      NEW.estimated_earning_cents := NULL;
      NEW.estimated_earning_status := 'not_configured';
      RETURN NEW;
    END IF;
    v_normal_fee := public.resolve_order_normal_delivery_fee_cents(v_order);
    v_rule := v_rule || jsonb_build_object('normalFeeCents', v_normal_fee);
  END IF;

  IF NOT public.order_delivery_is_merchant_owned(
    v_order.fulfillment_type, v_order.source, v_order.external_provider,
    v_order.delivery_ownership, v_order.delivery_zone_name
  ) THEN
    NEW.pay_snapshot := v_rule;
    NEW.estimated_earning_cents := NULL;
    NEW.estimated_earning_status := 'not_configured';
    RETURN NEW;
  END IF;

  v_calc := public.compute_driver_variable_earning(v_rule, v_normal_fee, NEW.route_distance_meters);

  NEW.pay_snapshot := v_rule;
  IF (v_calc ->> 'status') = 'not_configured' THEN
    NEW.estimated_earning_cents := NULL;
    NEW.estimated_earning_status := 'not_configured';
  ELSIF (v_calc ->> 'status') = 'pending_resolution' THEN
    NEW.estimated_earning_cents := NULL;
    NEW.estimated_earning_status := 'pending_resolution';
  ELSE
    NEW.estimated_earning_cents := (v_calc ->> 'amountCents')::integer;
    NEW.estimated_earning_status := 'estimated';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.capture_run_pay_snapshot() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trigger_runs_capture_pay_snapshot ON public.order_delivery_runs;
CREATE TRIGGER trigger_runs_capture_pay_snapshot
  BEFORE INSERT OR UPDATE OF assignment_version, driver_id, route_distance_meters ON public.order_delivery_runs
  FOR EACH ROW
  EXECUTE FUNCTION public.capture_run_pay_snapshot();

CREATE OR REPLACE FUNCTION public.consolidate_driver_earning_on_delivered()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_rule jsonb;
  v_normal_fee integer;
  v_calc jsonb;
  v_shift_id uuid;
  v_status text;
BEGIN
  IF NEW.state <> 'delivered' OR OLD.state = 'delivered' THEN
    RETURN NEW;
  END IF;
  IF NEW.driver_id IS NULL THEN
    RETURN NEW;
  END IF;

  -- Corrida legada sem pay_snapshot (pré-migration #73) nunca gera remuneração retroativa indevida.
  IF NEW.pay_snapshot IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = NEW.order_id AND tenant_id = NEW.tenant_id;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  -- Nunca creditar corrida que não é de logística própria.
  IF NOT public.order_delivery_is_merchant_owned(
    v_order.fulfillment_type, v_order.source, v_order.external_provider,
    v_order.delivery_ownership, v_order.delivery_zone_name
  ) THEN
    RETURN NEW;
  END IF;

  v_rule := NEW.pay_snapshot;
  IF NOT COALESCE((v_rule ->> 'configured')::boolean, false)
     OR COALESCE(v_rule ->> 'payMode', 'none') = 'none' THEN
    RETURN NEW; -- controle variável desativado/não configurado; não cria ganho artificial
  END IF;

  v_normal_fee := CASE
    WHEN (v_rule ? 'normalFeeCents') AND (v_rule ->> 'normalFeeCents') ~ '^[0-9]+$'
      THEN (v_rule ->> 'normalFeeCents')::integer
    ELSE NULL
  END;
  v_calc := public.compute_driver_variable_earning(v_rule, v_normal_fee, NEW.route_distance_meters);
  v_status := v_calc ->> 'status';
  IF v_status = 'not_configured' THEN
    RETURN NEW;
  END IF;

  SELECT s.id INTO v_shift_id
  FROM public.driver_pay_shifts s
  WHERE s.tenant_id = NEW.tenant_id
    AND s.store_id = NEW.store_id
    AND s.driver_id = NEW.driver_id
    AND s.status = 'open'
  ORDER BY s.opened_at DESC
  LIMIT 1;

  INSERT INTO public.driver_delivery_earnings (
    tenant_id, store_id, driver_id, order_id, assignment_version, shift_id,
    status, pending_reason, pay_mode, normal_delivery_fee_cents, road_distance_meters,
    amount_cents, rule_snapshot, completed_at
  ) VALUES (
    NEW.tenant_id, NEW.store_id, NEW.driver_id, NEW.order_id, NEW.assignment_version, v_shift_id,
    v_status, NULLIF(v_calc ->> 'pendingReason', ''), v_calc ->> 'payMode',
    v_normal_fee, NEW.route_distance_meters,
    GREATEST(0, COALESCE((v_calc ->> 'amountCents')::integer, 0)),
    v_rule, COALESCE(NEW.completed_at, now())
  )
  ON CONFLICT (order_id) DO NOTHING;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.consolidate_driver_earning_on_delivered() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trigger_runs_consolidate_earning ON public.order_delivery_runs;
CREATE TRIGGER trigger_runs_consolidate_earning
  AFTER UPDATE OF state ON public.order_delivery_runs
  FOR EACH ROW
  EXECUTE FUNCTION public.consolidate_driver_earning_on_delivered();

-- 12. RPCs atômicas de turno remunerado e resolução manual de pendência
CREATE OR REPLACE FUNCTION public.driver_pay_shift_open(
  p_tenant_id uuid,
  p_store_id uuid,
  p_driver_id uuid,
  p_actor_id uuid,
  p_notes text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tz text;
  v_date date;
  v_rule jsonb;
  v_daily integer;
  v_shift public.driver_pay_shifts%ROWTYPE;
BEGIN
  IF NOT public.driver_membership_active(p_tenant_id, p_store_id, p_driver_id) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'driver_not_authorized');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('driver_pay_shift:' || p_store_id::text || ':' || p_driver_id::text, 0)
  );

  SELECT * INTO v_shift
  FROM public.driver_pay_shifts
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND driver_id = p_driver_id AND status = 'open'
  FOR UPDATE;
  IF FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'shift_already_open', 'shiftId', v_shift.id);
  END IF;

  SELECT COALESCE(NULLIF(pg_catalog.btrim(s.settings ->> 'timezone'), ''), 'America/Sao_Paulo')
  INTO v_tz
  FROM public.stores s
  WHERE s.id = p_store_id AND s.tenant_id = p_tenant_id;
  v_date := (now() AT TIME ZONE COALESCE(v_tz, 'America/Sao_Paulo'))::date;

  v_rule := public.resolve_driver_effective_pay_rule(p_tenant_id, p_store_id, p_driver_id);
  v_daily := CASE
    WHEN COALESCE((v_rule ->> 'configured')::boolean, false)
    THEN GREATEST(0, COALESCE((v_rule ->> 'dailyRateCents')::integer, 0))
    ELSE 0
  END;

  INSERT INTO public.driver_pay_shifts (
    tenant_id, store_id, driver_id, status, competence_date,
    daily_rate_cents, daily_consolidated_cents, rule_snapshot, opened_by, notes
  ) VALUES (
    p_tenant_id, p_store_id, p_driver_id, 'open', v_date,
    v_daily, 0, v_rule, p_actor_id, left(NULLIF(trim(p_notes), ''), 500)
  )
  RETURNING * INTO v_shift;

  RETURN jsonb_build_object(
    'ok', true,
    'shiftId', v_shift.id,
    'competenceDate', v_shift.competence_date,
    'dailyRateCents', v_shift.daily_rate_cents,
    'openedAt', v_shift.opened_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.driver_pay_shift_open(uuid, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.driver_pay_shift_open(uuid, uuid, uuid, uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.driver_pay_shift_close(
  p_tenant_id uuid,
  p_store_id uuid,
  p_shift_id uuid,
  p_actor_id uuid,
  p_notes text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_shift public.driver_pay_shifts%ROWTYPE;
  v_now timestamptz := now();
  v_note text := left(NULLIF(trim(p_notes), ''), 500);
BEGIN
  SELECT * INTO v_shift
  FROM public.driver_pay_shifts
  WHERE id = p_shift_id AND tenant_id = p_tenant_id AND store_id = p_store_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
  END IF;
  IF v_shift.status <> 'open' THEN
    RETURN jsonb_build_object('ok', true, 'replayed', true, 'status', v_shift.status, 'dailyConsolidatedCents', v_shift.daily_consolidated_cents);
  END IF;

  UPDATE public.driver_pay_shifts
  SET status = 'closed',
      daily_consolidated_cents = v_shift.daily_rate_cents,
      closed_at = v_now,
      closed_by = p_actor_id,
      notes = COALESCE(v_note, notes)
  WHERE id = v_shift.id;

  -- Vincula ganhos avulsos concluídos durante a janela do turno que ainda não tenham shift_id
  UPDATE public.driver_delivery_earnings
  SET shift_id = v_shift.id
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND driver_id = v_shift.driver_id
    AND shift_id IS NULL
    AND completed_at >= v_shift.opened_at
    AND completed_at <= v_now;

  RETURN jsonb_build_object(
    'ok', true,
    'replayed', false,
    'shiftId', v_shift.id,
    'status', 'closed',
    'dailyConsolidatedCents', v_shift.daily_rate_cents,
    'closedAt', v_now
  );
END;
$$;

REVOKE ALL ON FUNCTION public.driver_pay_shift_close(uuid, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.driver_pay_shift_close(uuid, uuid, uuid, uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.resolve_driver_earning_pending(
  p_tenant_id uuid,
  p_store_id uuid,
  p_earning_id uuid,
  p_actor_id uuid,
  p_amount_cents integer,
  p_road_distance_meters integer,
  p_normal_fee_cents integer,
  p_note text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_e public.driver_delivery_earnings%ROWTYPE;
  v_note text := left(NULLIF(trim(p_note), ''), 500);
  v_calc jsonb;
  v_amount integer;
BEGIN
  IF v_note IS NULL OR length(v_note) < 3 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'reason_required');
  END IF;

  SELECT * INTO v_e
  FROM public.driver_delivery_earnings
  WHERE id = p_earning_id AND tenant_id = p_tenant_id AND store_id = p_store_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
  END IF;

  IF p_amount_cents IS NOT NULL THEN
    IF p_amount_cents < 0 OR p_amount_cents > 100000000 THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'invalid_amount');
    END IF;
    v_amount := p_amount_cents;
  ELSE
    v_calc := public.compute_driver_variable_earning(
      v_e.rule_snapshot,
      COALESCE(p_normal_fee_cents, v_e.normal_delivery_fee_cents),
      COALESCE(p_road_distance_meters, v_e.road_distance_meters)
    );
    IF (v_calc ->> 'status') <> 'confirmed' THEN
      RETURN jsonb_build_object('ok', false, 'reason', coalesce(v_calc ->> 'pendingReason', 'cannot_compute'));
    END IF;
    v_amount := (v_calc ->> 'amountCents')::integer;
  END IF;

  UPDATE public.driver_delivery_earnings
  SET status = CASE WHEN status = 'pending_resolution' THEN 'confirmed' ELSE 'adjusted' END,
      pending_reason = NULL,
      road_distance_meters = COALESCE(p_road_distance_meters, road_distance_meters),
      normal_delivery_fee_cents = COALESCE(p_normal_fee_cents, normal_delivery_fee_cents),
      amount_cents = v_amount,
      resolved_at = now(),
      resolved_by = p_actor_id,
      resolution_note = v_note
  WHERE id = v_e.id;

  RETURN jsonb_build_object('ok', true, 'id', v_e.id, 'amountCents', v_amount, 'status', CASE WHEN v_e.status = 'pending_resolution' THEN 'confirmed' ELSE 'adjusted' END);
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_driver_earning_pending(uuid, uuid, uuid, uuid, integer, integer, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_driver_earning_pending(uuid, uuid, uuid, uuid, integer, integer, integer, text) TO service_role;
