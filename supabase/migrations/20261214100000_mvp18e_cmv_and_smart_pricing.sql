-- ============================================================================
-- Migration 20261214100000: MVP-18E — CMV Histórico Coerente e Precificação Inteligente por Canal
-- Reutiliza InventoryModule (MVP-18A/B/C/D), CatalogModule (MVP-17/17.2/17.3), FinanceModule (MVP-10.6) e NotificationsModule (MVP-18D).
-- Aditiva, fail-closed, compatível com supabase_admin e ordem paralela das migrations da PR #75.
-- ============================================================================

BEGIN;

-- ============================================================================
-- 1. Perfis de taxas e custos variáveis por loja e canal
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.pricing_channel_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  channel text NOT NULL CHECK (channel IN ('storefront', 'pos', 'ifood', '99food', 'local_other')),
  delivery_mode text NOT NULL DEFAULT 'any' CHECK (delivery_mode IN ('any', 'pickup', 'own_delivery', 'marketplace_delivery')),
  payment_mode text NOT NULL DEFAULT 'any' CHECK (payment_mode IN ('any', 'pix', 'card', 'cash', 'online', 'marketplace_paid')),
  name text NOT NULL CHECK (char_length(pg_catalog.btrim(name)) BETWEEN 2 AND 120),
  -- NULL = taxa não informada; 0 = taxa explicitamente conhecida como zero
  commission_bps integer NULL CHECK (commission_bps IS NULL OR commission_bps BETWEEN 0 AND 9999),
  commission_base text NOT NULL DEFAULT 'gross_price' CHECK (commission_base IN ('gross_price', 'net_after_merchant_discount', 'gross_plus_delivery')),
  payment_fee_bps integer NULL CHECK (payment_fee_bps IS NULL OR payment_fee_bps BETWEEN 0 AND 9999),
  payment_fee_base text NOT NULL DEFAULT 'net_after_merchant_discount' CHECK (payment_fee_base IN ('gross_price', 'net_after_merchant_discount', 'gross_plus_delivery')),
  estimated_tax_bps integer NULL CHECK (estimated_tax_bps IS NULL OR estimated_tax_bps BETWEEN 0 AND 9999),
  tax_base text NOT NULL DEFAULT 'net_after_merchant_discount' CHECK (tax_base IN ('gross_price', 'net_after_merchant_discount')),
  other_variable_bps integer NULL CHECK (other_variable_bps IS NULL OR other_variable_bps BETWEEN 0 AND 9999),
  merchant_discount_bps integer NULL CHECK (merchant_discount_bps IS NULL OR merchant_discount_bps BETWEEN 0 AND 9999),
  fixed_fee_per_order_cents integer NULL CHECK (fixed_fee_per_order_cents IS NULL OR fixed_fee_per_order_cents BETWEEN 0 AND 10000000),
  merchant_delivery_subsidy_cents integer NULL CHECK (merchant_delivery_subsidy_cents IS NULL OR merchant_delivery_subsidy_cents BETWEEN 0 AND 10000000),
  other_fixed_per_order_cents integer NULL CHECK (other_fixed_per_order_cents IS NULL OR other_fixed_per_order_cents BETWEEN 0 AND 10000000),
  target_contribution_margin_bps integer NULL CHECK (target_contribution_margin_bps IS NULL OR target_contribution_margin_bps BETWEEN 0 AND 9500),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  effective_from timestamptz NOT NULL DEFAULT now(),
  source_note text NULL CHECK (source_note IS NULL OR char_length(source_note) <= 240),
  notes text NULL CHECK (notes IS NULL OR char_length(notes) <= 1000),
  active boolean NOT NULL DEFAULT true,
  archived_at timestamptz NULL,
  created_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  UNIQUE (tenant_id, store_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS pricing_channel_profiles_active_scope_uidx
  ON public.pricing_channel_profiles (tenant_id, store_id, channel, delivery_mode, payment_mode)
  WHERE active = true;

CREATE INDEX IF NOT EXISTS pricing_channel_profiles_store_active_idx
  ON public.pricing_channel_profiles (tenant_id, store_id, active, channel);

CREATE OR REPLACE FUNCTION public.pricing_channel_profiles_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.store_id IS DISTINCT FROM OLD.store_id THEN
      RAISE EXCEPTION 'pricing_profile_scope_immutable' USING ERRCODE = 'P0001';
    END IF;
    NEW.revision := OLD.revision + 1;
    NEW.updated_at := now();
    IF NEW.active = false AND OLD.active = true THEN
      NEW.archived_at := COALESCE(NEW.archived_at, now());
    ELSIF NEW.active = true AND OLD.active = false THEN
      NEW.archived_at := NULL;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trigger_pricing_channel_profiles_guard ON public.pricing_channel_profiles;
CREATE TRIGGER trigger_pricing_channel_profiles_guard
  BEFORE UPDATE ON public.pricing_channel_profiles
  FOR EACH ROW EXECUTE FUNCTION public.pricing_channel_profiles_guard();

-- ============================================================================
-- 2. Custos variáveis adicionais por produto/variante na loja (sem dupla inclusão)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.pricing_product_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  product_id uuid NOT NULL,
  variant_id uuid NULL,
  extra_packaging_cents integer NOT NULL DEFAULT 0 CHECK (extra_packaging_cents BETWEEN 0 AND 10000000),
  estimated_loss_bps integer NOT NULL DEFAULT 0 CHECK (estimated_loss_bps BETWEEN 0 AND 9000),
  other_variable_unit_cents integer NOT NULL DEFAULT 0 CHECK (other_variable_unit_cents BETWEEN 0 AND 10000000),
  target_margin_override_bps integer NULL CHECK (target_margin_override_bps IS NULL OR target_margin_override_bps BETWEEN 0 AND 9500),
  packaging_already_in_recipe boolean NOT NULL DEFAULT false,
  loss_already_in_yield boolean NOT NULL DEFAULT false,
  notes text NULL CHECK (notes IS NULL OR char_length(notes) <= 500),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  updated_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (product_id) REFERENCES public.catalog_products(id) ON DELETE CASCADE,
  FOREIGN KEY (variant_id) REFERENCES public.catalog_variants(id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS pricing_product_settings_scope_uidx
  ON public.pricing_product_settings (
    tenant_id,
    store_id,
    product_id,
    COALESCE(variant_id, '00000000-0000-0000-0000-000000000000'::uuid)
  );

CREATE INDEX IF NOT EXISTS pricing_product_settings_store_idx
  ON public.pricing_product_settings (tenant_id, store_id, product_id);

CREATE OR REPLACE FUNCTION public.pricing_product_settings_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
       OR NEW.store_id IS DISTINCT FROM OLD.store_id
       OR NEW.product_id IS DISTINCT FROM OLD.product_id THEN
      RAISE EXCEPTION 'pricing_product_settings_scope_immutable' USING ERRCODE = 'P0001';
    END IF;
    NEW.revision := OLD.revision + 1;
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trigger_pricing_product_settings_guard ON public.pricing_product_settings;
CREATE TRIGGER trigger_pricing_product_settings_guard
  BEFORE UPDATE ON public.pricing_product_settings
  FOR EACH ROW EXECUTE FUNCTION public.pricing_product_settings_guard();

-- ============================================================================
-- 3. Histórico imutável de simulações persistidas e auditoria de aplicação de preços
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.pricing_simulations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  simulation_kind text NOT NULL CHECK (simulation_kind IN ('unit', 'basket')),
  channel text NOT NULL CHECK (channel IN ('storefront', 'pos', 'ifood', '99food', 'local_other')),
  channel_profile_id uuid NULL,
  channel_profile_revision integer NULL CHECK (channel_profile_revision IS NULL OR channel_profile_revision >= 1),
  channel_profile_snapshot jsonb NOT NULL,
  cost_reference_mode text NOT NULL CHECK (cost_reference_mode IN ('store_average_cost', 'latest_purchase_replacement', 'manual_simulation')),
  is_incomplete_or_hypothetical boolean NOT NULL DEFAULT false,
  input_snapshot jsonb NOT NULL,
  result_snapshot jsonb NOT NULL,
  created_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, store_id, channel_profile_id) REFERENCES public.pricing_channel_profiles(tenant_id, store_id, id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS pricing_simulations_store_created_idx
  ON public.pricing_simulations (tenant_id, store_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.pricing_price_applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  product_id uuid NOT NULL REFERENCES public.catalog_products(id) ON DELETE CASCADE,
  variant_id uuid NOT NULL REFERENCES public.catalog_variants(id) ON DELETE CASCADE,
  price_scope text NOT NULL CHECK (price_scope IN ('store_override', 'tenant_global')),
  channel text NOT NULL CHECK (channel IN ('storefront', 'pos', 'ifood', '99food', 'local_other')),
  previous_price_cents integer NOT NULL CHECK (previous_price_cents >= 0),
  applied_price_cents integer NOT NULL CHECK (applied_price_cents >= 0),
  affected_store_count integer NOT NULL DEFAULT 1 CHECK (affected_store_count >= 1),
  simulation_id uuid NULL REFERENCES public.pricing_simulations(id) ON DELETE SET NULL,
  reason text NULL CHECK (reason IS NULL OR char_length(reason) <= 300),
  actor_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS pricing_price_applications_store_created_idx
  ON public.pricing_price_applications (tenant_id, store_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.pricing_immutable_record_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'pricing_audit_record_immutable' USING ERRCODE = 'P0001';
END;
$$;

DROP TRIGGER IF EXISTS trigger_pricing_simulations_immutable ON public.pricing_simulations;
CREATE TRIGGER trigger_pricing_simulations_immutable
  BEFORE UPDATE OR DELETE ON public.pricing_simulations
  FOR EACH ROW EXECUTE FUNCTION public.pricing_immutable_record_guard();

DROP TRIGGER IF EXISTS trigger_pricing_price_applications_immutable ON public.pricing_price_applications;
CREATE TRIGGER trigger_pricing_price_applications_immutable
  BEFORE UPDATE OR DELETE ON public.pricing_price_applications
  FOR EACH ROW EXECUTE FUNCTION public.pricing_immutable_record_guard();

-- ============================================================================
-- 4. Alertas de margem na Central de Notificações (MVP-18D opt-in por loja)
-- ============================================================================
ALTER TABLE public.store_operational_alert_settings
  ADD COLUMN IF NOT EXISTS margin_alerts_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS margin_alert_tolerance_bps integer NOT NULL DEFAULT 200
    CHECK (margin_alert_tolerance_bps BETWEEN 0 AND 5000);

ALTER TABLE public.operational_notifications
  ADD COLUMN IF NOT EXISTS product_id uuid NULL,
  ADD COLUMN IF NOT EXISTS channel_key text NULL;

DO $$
DECLARE
  v_con record;
BEGIN
  -- Atualiza constraint de module_key para aceitar 'pricing'
  FOR v_con IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.operational_notifications'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%module_key%'
  LOOP
    EXECUTE format('ALTER TABLE public.operational_notifications DROP CONSTRAINT %I', v_con.conname);
  END LOOP;

  ALTER TABLE public.operational_notifications
    ADD CONSTRAINT operational_notifications_module_key_check
    CHECK (module_key IS NULL OR module_key IN ('orders', 'inventory', 'integrations', 'printing', 'pricing'));

  ALTER TABLE public.operational_notifications
    DROP CONSTRAINT IF EXISTS operational_notifications_event_type_check;
  ALTER TABLE public.operational_notifications
    ADD CONSTRAINT operational_notifications_event_type_check CHECK (
      event_type IN (
        'order.created',
        'order.ready',
        'order.canceled',
        'order.acceptance_delayed',
        'order.preparation_delayed',
        'courier.arrived_at_store',
        'courier.waiting_pickup_delayed',
        'integration.degraded',
        'integration.recovered',
        'printing.job_failed',
        'inventory.low_stock',
        'inventory.out_of_stock',
        'inventory.negative_stock',
        'inventory.production_needed',
        'pricing.margin_below_target',
        'pricing.negative_contribution'
      )
    );

  ALTER TABLE public.operational_notifications
    DROP CONSTRAINT IF EXISTS operational_notifications_origin_check;
  ALTER TABLE public.operational_notifications
    ADD CONSTRAINT operational_notifications_origin_check CHECK (
      origin IN ('storefront', 'pos', '99food', 'ifood', 'system', 'inventory', 'printing', 'pricing')
    );
END $$;

CREATE INDEX IF NOT EXISTS operational_notifications_pricing_scope_idx
  ON public.operational_notifications (tenant_id, store_id, product_id, channel_key)
  WHERE product_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.sync_pricing_margin_alert(
  p_tenant_id uuid,
  p_store_id uuid,
  p_product_id uuid,
  p_variant_id uuid,
  p_channel_key text,
  p_product_name text,
  p_status text, -- 'ok' | 'below_target' | 'negative_contribution'
  p_margin_bps integer,
  p_target_bps integer,
  p_contribution_cents integer
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_settings public.store_operational_alert_settings%ROWTYPE;
  v_scope text := 'pricing_margin:' || p_store_id::text || ':' || p_product_id::text || ':' || COALESCE(p_variant_id::text, 'all') || ':' || p_channel_key;
  v_existing public.operational_notifications%ROWTYPE;
  v_now timestamptz := now();
  v_event text;
  v_prio text;
  v_title text;
  v_msg text;
  v_meta jsonb;
  v_effective_status text := p_status;
BEGIN
  SELECT * INTO v_settings
  FROM public.store_operational_alert_settings
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id;

  -- Se categoria desativada na loja ou margem recuperada (dentro da tolerância), resolve pendência ativa
  IF NOT COALESCE(v_settings.margin_alerts_enabled, false) THEN
    v_effective_status := 'ok';
  ELSIF v_effective_status = 'below_target'
        AND p_target_bps IS NOT NULL
        AND p_margin_bps IS NOT NULL
        AND p_margin_bps >= (p_target_bps - COALESCE(v_settings.margin_alert_tolerance_bps, 200)) THEN
    v_effective_status := 'ok';
  END IF;

  SELECT * INTO v_existing
  FROM public.operational_notifications
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND dedupe_scope_key = v_scope
    AND operational_state <> 'resolved'
  ORDER BY occurred_at DESC
  LIMIT 1
  FOR UPDATE;

  IF v_effective_status = 'ok' THEN
    IF v_existing.id IS NOT NULL THEN
      UPDATE public.operational_notifications
      SET operational_state = 'resolved',
          resolved_at = COALESCE(resolved_at, v_now),
          resolved_reason = CASE WHEN NOT COALESCE(v_settings.margin_alerts_enabled, false) THEN 'margin_alerts_disabled' ELSE 'margin_recovered' END,
          updated_at = v_now
      WHERE id = v_existing.id;
      RETURN pg_catalog.jsonb_build_object('action', 'resolved', 'id', v_existing.id);
    END IF;
    RETURN pg_catalog.jsonb_build_object('action', 'noop');
  END IF;

  IF v_effective_status = 'negative_contribution' THEN
    v_event := 'pricing.negative_contribution';
    v_prio := 'high';
    v_title := 'Contribuição negativa · ' || pg_catalog.left(COALESCE(p_product_name, 'Produto'), 80);
    v_msg := 'Canal ' || p_channel_key || ' · contribuição estimada negativa. Revise preço ou custos na central de precificação.';
  ELSE
    v_event := 'pricing.margin_below_target';
    v_prio := 'medium';
    v_title := 'Margem abaixo da meta · ' || pg_catalog.left(COALESCE(p_product_name, 'Produto'), 80);
    v_msg := 'Canal ' || p_channel_key || ' · margem estimada abaixo da meta configurada para esta loja.';
  END IF;

  v_meta := pg_catalog.jsonb_build_object(
    'productId', p_product_id,
    'variantId', p_variant_id,
    'channel', p_channel_key,
    'marginBps', p_margin_bps,
    'targetBps', p_target_bps,
    'contributionCents', p_contribution_cents
  );

  IF v_existing.id IS NOT NULL THEN
    IF v_existing.event_type IS DISTINCT FROM v_event OR v_existing.priority IS DISTINCT FROM v_prio THEN
      UPDATE public.operational_notifications
      SET event_type = v_event,
          priority = v_prio,
          title = v_title,
          message = v_msg,
          metadata_sanitized = v_meta,
          updated_at = v_now
      WHERE id = v_existing.id;
      RETURN pg_catalog.jsonb_build_object('action', 'escalated', 'id', v_existing.id, 'eventType', v_event);
    END IF;
    RETURN pg_catalog.jsonb_build_object('action', 'deduplicated', 'id', v_existing.id, 'eventType', v_existing.event_type);
  END IF;

  INSERT INTO public.operational_notifications (
    tenant_id, store_id, event_type, origin, priority,
    title, message, target_path, idempotency_key, dedupe_scope_key,
    operational_state, requires_acknowledgment, metadata_sanitized,
    occurred_at, expires_at, is_bell_pending, module_key, product_id, channel_key
  ) VALUES (
    p_tenant_id, p_store_id, v_event, 'pricing', v_prio,
    v_title, v_msg, '/inventory/pricing?productId=' || p_product_id::text || '&channel=' || p_channel_key,
    v_scope || ':' || gen_random_uuid()::text, v_scope,
    'active', true, v_meta,
    v_now, NULL, true, 'pricing', p_product_id, p_channel_key
  )
  RETURNING id INTO v_existing.id;

  RETURN pg_catalog.jsonb_build_object('action', 'opened', 'id', v_existing.id, 'eventType', v_event);
END;
$$;

-- ============================================================================
-- 5. Evolução de get_profitability_analytics: denominadores coerentes de CMV e cobertura
-- ============================================================================
CREATE OR REPLACE FUNCTION public.get_profitability_analytics(
  p_tenant_id uuid,
  p_store_id uuid,
  p_start_date date,
  p_end_date date,
  p_channel text DEFAULT NULL,
  p_delivery_mode text DEFAULT NULL,
  p_search text DEFAULT NULL,
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100);
  v_offset integer := GREATEST(COALESCE(p_offset, 0), 0);
  v_search text := NULLIF(lower(pg_catalog.btrim(COALESCE(p_search, ''))), '');
  v_summary jsonb;
  v_coverage jsonb;
  v_by_channel jsonb;
  v_by_mode jsonb;
  v_by_product jsonb;
  v_orders jsonb;
  v_total_filtered integer := 0;
BEGIN
  WITH filtered AS (
    SELECT p.*
    FROM public.order_financial_projections p
    WHERE p.tenant_id = p_tenant_id
      AND p.store_id = p_store_id
      AND p.competence_date >= p_start_date
      AND p.competence_date <= p_end_date
      AND (p_channel IS NULL OR p_channel = 'all' OR p.sales_channel = p_channel)
      AND (
        p_delivery_mode IS NULL OR p_delivery_mode = 'all'
        OR (p_delivery_mode = 'delivery' AND p.delivery_mode IN ('own_delivery', 'marketplace_delivery', 'delivery'))
        OR (p_delivery_mode = 'pickup' AND p.delivery_mode = 'pickup')
        OR (p_delivery_mode NOT IN ('delivery', 'pickup') AND p.delivery_mode = p_delivery_mode)
      )
      AND (
        v_search IS NULL
        OR lower(COALESCE(p.provenance_json->>'orderNumber', '')) LIKE '%' || v_search || '%'
        OR lower(p.sales_channel) LIKE '%' || v_search || '%'
      )
  ),
  agg AS (
    SELECT
      count(*)::integer AS total_rows,
      count(*) FILTER (WHERE operational_status <> 'canceled')::integer AS active_orders_count,
      count(*) FILTER (WHERE operational_status <> 'canceled' AND cmv_state = 'known')::integer AS known_cmv_count,
      count(*) FILTER (WHERE operational_status <> 'canceled' AND cmv_state = 'partial')::integer AS partial_cmv_count,
      count(*) FILTER (WHERE operational_status <> 'canceled' AND cmv_state NOT IN ('known', 'partial'))::integer AS unavailable_cmv_count,
      count(*) FILTER (WHERE operational_status <> 'canceled' AND financial_state = 'known')::integer AS known_fin_count,
      count(*) FILTER (WHERE operational_status <> 'canceled' AND financial_state IN ('estimated', 'partial'))::integer AS est_fin_count,
      count(*) FILTER (WHERE operational_status <> 'canceled' AND financial_state NOT IN ('known', 'estimated', 'partial'))::integer AS unavail_fin_count,
      COALESCE(SUM(COALESCE(announced_price_cents, 0)) FILTER (WHERE operational_status <> 'canceled'), 0)::bigint AS announced_total,
      COALESCE(SUM(COALESCE(effective_gross_sale_cents, 0)) FILTER (WHERE operational_status <> 'canceled'), 0)::bigint AS effective_gross_total,
      COALESCE(SUM(COALESCE(effective_gross_sale_cents, 0)) FILTER (WHERE operational_status <> 'canceled' AND cmv_state = 'known'), 0)::bigint AS covered_effective_gross_total,
      COALESCE(SUM(COALESCE(effective_gross_sale_cents, 0)) FILTER (WHERE operational_status <> 'canceled' AND cmv_state <> 'known'), 0)::bigint AS uncovered_effective_gross_total,
      COALESCE(SUM(COALESCE(calculated_receivable_cents, estimated_receivable_cents, 0)), 0)::bigint AS net_receivable_total,
      COALESCE(SUM(COALESCE(calculated_receivable_cents, estimated_receivable_cents, 0)) FILTER (WHERE operational_status <> 'canceled' AND cmv_state = 'known'), 0)::bigint AS covered_net_receivable_total,
      COALESCE(SUM(COALESCE(confirmed_bank_receipt_cents, 0)), 0)::bigint AS confirmed_bank_total,
      COALESCE(SUM(COALESCE(commission_cents, 0)), 0)::bigint AS commission_total,
      COALESCE(SUM(COALESCE(payment_fees_cents, 0)), 0)::bigint AS payment_fees_total,
      COALESCE(SUM(COALESCE(logistics_costs_cents, 0)), 0)::bigint AS logistics_total,
      COALESCE(SUM(COALESCE(merchant_discounts_cents, 0)), 0)::bigint AS merchant_disc_total,
      COALESCE(SUM(COALESCE(marketplace_subsidies_cents, 0)), 0)::bigint AS subsidies_total,
      COALESCE(SUM(COALESCE(historical_cmv_cents, 0)) FILTER (WHERE operational_status <> 'canceled' AND cmv_state = 'known'), 0)::bigint AS historical_cmv_total,
      COALESCE(SUM(COALESCE(historical_cmv_cents, 0)) FILTER (WHERE operational_status <> 'canceled' AND cmv_state = 'partial'), 0)::bigint AS partial_cmv_known_subtotal,
      COALESCE(SUM(COALESCE(unrecoverable_cancelled_cmv_cents, 0)), 0)::bigint AS unrec_cmv_total,
      COALESCE(SUM(
        CASE
          WHEN operational_status <> 'canceled' AND cmv_state = 'known'
            THEN COALESCE(calculated_receivable_cents, estimated_receivable_cents, 0) - COALESCE(historical_cmv_cents, 0)
          ELSE 0
        END
      ), 0)::bigint AS contribution_total
    FROM filtered
  ),
  channel_agg AS (
    SELECT
      sales_channel,
      count(*) FILTER (WHERE operational_status <> 'canceled')::integer AS orders_count,
      COALESCE(SUM(COALESCE(announced_price_cents, 0)) FILTER (WHERE operational_status <> 'canceled'), 0)::bigint AS announced_price_cents,
      COALESCE(SUM(COALESCE(effective_gross_sale_cents, 0)) FILTER (WHERE operational_status <> 'canceled'), 0)::bigint AS effective_gross_sale_cents,
      COALESCE(SUM(COALESCE(effective_gross_sale_cents, 0)) FILTER (WHERE operational_status <> 'canceled' AND cmv_state = 'known'), 0)::bigint AS covered_effective_gross_cents,
      COALESCE(SUM(COALESCE(effective_gross_sale_cents, 0)) FILTER (WHERE operational_status <> 'canceled' AND cmv_state <> 'known'), 0)::bigint AS uncovered_effective_gross_cents,
      COALESCE(SUM(COALESCE(merchant_discounts_cents, 0)), 0)::bigint AS merchant_discounts_cents,
      COALESCE(SUM(COALESCE(marketplace_subsidies_cents, 0)), 0)::bigint AS marketplace_subsidies_cents,
      COALESCE(SUM(COALESCE(commission_cents, 0)), 0)::bigint AS commission_cents,
      COALESCE(SUM(COALESCE(payment_fees_cents, 0)), 0)::bigint AS payment_fees_cents,
      COALESCE(SUM(COALESCE(logistics_costs_cents, 0)), 0)::bigint AS logistics_costs_cents,
      COALESCE(SUM(COALESCE(calculated_receivable_cents, estimated_receivable_cents, 0)), 0)::bigint AS net_receivable_cents,
      COALESCE(SUM(COALESCE(calculated_receivable_cents, estimated_receivable_cents, 0)) FILTER (WHERE operational_status <> 'canceled' AND cmv_state = 'known'), 0)::bigint AS covered_net_receivable_cents,
      COALESCE(SUM(COALESCE(confirmed_bank_receipt_cents, 0)), 0)::bigint AS confirmed_bank_receipt_cents,
      count(*) FILTER (WHERE operational_status <> 'canceled' AND cmv_state = 'known')::integer AS cmv_known_orders_count,
      count(*) FILTER (WHERE operational_status <> 'canceled' AND financial_state = 'known')::integer AS financial_known_orders_count,
      COALESCE(SUM(COALESCE(historical_cmv_cents, 0)) FILTER (WHERE operational_status <> 'canceled' AND cmv_state = 'known'), 0)::bigint AS historical_cmv_cents,
      COALESCE(SUM(COALESCE(calculated_receivable_cents, estimated_receivable_cents, 0) - COALESCE(historical_cmv_cents, 0)) FILTER (WHERE operational_status <> 'canceled' AND cmv_state = 'known'), 0)::bigint AS contribution_after_cmv_cents
    FROM filtered
    GROUP BY sales_channel
  ),
  mode_agg AS (
    SELECT
      delivery_mode,
      count(*) FILTER (WHERE operational_status <> 'canceled')::integer AS orders_count,
      COALESCE(SUM(COALESCE(effective_gross_sale_cents, 0)) FILTER (WHERE operational_status <> 'canceled'), 0)::bigint AS effective_gross_sale_cents,
      COALESCE(SUM(COALESCE(calculated_receivable_cents, estimated_receivable_cents, 0)), 0)::bigint AS net_receivable_cents,
      COALESCE(SUM(COALESCE(calculated_receivable_cents, estimated_receivable_cents, 0)) FILTER (WHERE operational_status <> 'canceled' AND cmv_state = 'known'), 0)::bigint AS covered_net_receivable_cents,
      COALESCE(SUM(COALESCE(logistics_costs_cents, 0)), 0)::bigint AS logistics_costs_cents,
      bool_or(operational_status <> 'canceled' AND cmv_state = 'known') AS has_known_cmv,
      COALESCE(SUM(COALESCE(historical_cmv_cents, 0)) FILTER (WHERE operational_status <> 'canceled' AND cmv_state = 'known'), 0)::bigint AS historical_cmv_cents,
      COALESCE(SUM(COALESCE(calculated_receivable_cents, estimated_receivable_cents, 0) - COALESCE(historical_cmv_cents, 0)) FILTER (WHERE operational_status <> 'canceled' AND cmv_state = 'known'), 0)::bigint AS contribution_after_cmv_cents
    FROM filtered
    GROUP BY delivery_mode
  ),
  order_items_enriched AS (
    SELECT
      f.order_id,
      COALESCE(f.calculated_receivable_cents, f.estimated_receivable_cents, 0)::numeric AS order_net,
      (f.cmv_state = 'known' AND f.historical_cmv_cents IS NOT NULL) AS cmv_known,
      COALESCE(f.historical_cmv_cents, 0)::numeric AS order_cmv,
      oi.product_id,
      oi.product_name,
      oi.quantity,
      oi.total_cents AS item_total_cents,
      pr.category_id,
      cat.name AS category_name,
      count(*) OVER (PARTITION BY f.order_id) AS items_in_order,
      SUM(oi.total_cents) OVER (PARTITION BY f.order_id) AS order_items_sum
    FROM filtered f
    JOIN public.order_items oi
      ON oi.tenant_id = p_tenant_id
     AND oi.order_id = f.order_id
    LEFT JOIN public.catalog_products pr ON pr.id = oi.product_id
    LEFT JOIN public.catalog_categories cat ON cat.id = pr.category_id
    WHERE f.operational_status <> 'canceled'
  ),
  prod_agg AS (
    SELECT
      COALESCE(product_id::text, 'unmapped:' || product_name) AS product_id,
      MAX(product_name) AS product_name,
      MAX(category_id::text) AS category_id,
      MAX(category_name) AS category_name,
      SUM(COALESCE(quantity, 1))::integer AS units_sold,
      count(*) FILTER (WHERE items_in_order = 1)::integer AS direct_orders_count,
      count(*) FILTER (WHERE items_in_order > 1)::integer AS multi_item_allocated_orders_count,
      SUM(COALESCE(item_total_cents, 0))::bigint AS effective_gross_sale_cents,
      SUM(CASE WHEN cmv_known THEN COALESCE(item_total_cents, 0) ELSE 0 END)::bigint AS covered_effective_gross_cents,
      SUM(CASE WHEN NOT cmv_known THEN COALESCE(item_total_cents, 0) ELSE 0 END)::bigint AS uncovered_effective_gross_cents,
      SUM(ROUND(order_net * (CASE WHEN items_in_order = 1 OR order_items_sum <= 0 THEN 1.0 / items_in_order ELSE COALESCE(item_total_cents, 0)::numeric / order_items_sum END)))::bigint AS estimated_net_receivable_cents,
      SUM(CASE WHEN cmv_known THEN ROUND(order_net * (CASE WHEN items_in_order = 1 OR order_items_sum <= 0 THEN 1.0 / items_in_order ELSE COALESCE(item_total_cents, 0)::numeric / order_items_sum END)) ELSE 0 END)::bigint AS covered_net_receivable_cents,
      SUM(CASE WHEN cmv_known THEN ROUND(order_cmv * (CASE WHEN items_in_order = 1 OR order_items_sum <= 0 THEN 1.0 / items_in_order ELSE COALESCE(item_total_cents, 0)::numeric / order_items_sum END)) ELSE 0 END)::bigint AS historical_cmv_cents,
      SUM(CASE WHEN cmv_known THEN ROUND(order_net * (CASE WHEN items_in_order = 1 OR order_items_sum <= 0 THEN 1.0 / items_in_order ELSE COALESCE(item_total_cents, 0)::numeric / order_items_sum END)) - ROUND(order_cmv * (CASE WHEN items_in_order = 1 OR order_items_sum <= 0 THEN 1.0 / items_in_order ELSE COALESCE(item_total_cents, 0)::numeric / order_items_sum END)) ELSE 0 END)::bigint AS post_cmv_contribution_cents,
      count(*) FILTER (WHERE cmv_known)::integer AS cmv_known_count,
      count(*)::integer AS total_appearances
    FROM order_items_enriched
    GROUP BY COALESCE(product_id::text, 'unmapped:' || product_name)
    ORDER BY effective_gross_sale_cents DESC
    LIMIT 100
  ),
  paged_orders AS (
    SELECT *
    FROM filtered
    ORDER BY competence_date DESC, updated_at DESC, order_id DESC
    LIMIT v_limit OFFSET v_offset
  )
  SELECT
    agg.total_rows,
    pg_catalog.jsonb_build_object(
      'ordersCount', agg.active_orders_count,
      'announcedPriceTotalCents', agg.announced_total,
      'effectiveGrossSaleCents', agg.effective_gross_total,
      'coveredEffectiveGrossSaleCents', agg.covered_effective_gross_total,
      'uncoveredEffectiveGrossSaleCents', agg.uncovered_effective_gross_total,
      'netReceivableTotalCents', agg.net_receivable_total,
      'coveredNetReceivableTotalCents', agg.covered_net_receivable_total,
      'confirmedBankReceiptCents', agg.confirmed_bank_total,
      'marketplaceCommissionTotalCents', agg.commission_total,
      'gatewayFeesTotalCents', agg.payment_fees_total,
      'logisticsCostsTotalCents', agg.logistics_total,
      'merchantDiscountsTotalCents', agg.merchant_disc_total,
      'marketplaceSubsidiesTotalCents', agg.subsidies_total,
      'historicalCmvTotalCents', agg.historical_cmv_total,
      'partialCmvKnownSubtotalCents', agg.partial_cmv_known_subtotal,
      'unrecoverableCancelledCmvCents', agg.unrec_cmv_total,
      'grossMarginBeforeChannelFeesCents', (agg.covered_effective_gross_total - agg.historical_cmv_total),
      'contributionMarginAfterCmvCents', agg.contribution_total
    ),
    pg_catalog.jsonb_build_object(
      'totalOrdersCount', agg.active_orders_count,
      'knownCmvOrdersCount', agg.known_cmv_count,
      'partialCmvOrdersCount', agg.partial_cmv_count,
      'unavailableCmvOrdersCount', agg.unavailable_cmv_count,
      'cmvCoveragePercent', CASE WHEN agg.active_orders_count > 0 THEN ROUND((agg.known_cmv_count::numeric / agg.active_orders_count) * 100)::integer ELSE 100 END,
      'knownFinancialOrdersCount', agg.known_fin_count,
      'estimatedFinancialOrdersCount', agg.est_fin_count,
      'unavailableFinancialOrdersCount', agg.unavail_fin_count,
      'financialCoveragePercent', CASE WHEN agg.active_orders_count > 0 THEN ROUND(((agg.known_fin_count + agg.est_fin_count)::numeric / agg.active_orders_count) * 100)::integer ELSE 100 END,
      'isPartial', (agg.unavailable_cmv_count > 0 OR agg.partial_cmv_count > 0 OR agg.unavail_fin_count > 0)
    ),
    COALESCE((SELECT jsonb_agg(to_jsonb(channel_agg)) FROM channel_agg), '[]'::jsonb),
    COALESCE((SELECT jsonb_agg(to_jsonb(mode_agg)) FROM mode_agg), '[]'::jsonb),
    COALESCE((SELECT jsonb_agg(to_jsonb(prod_agg)) FROM prod_agg), '[]'::jsonb),
    COALESCE((SELECT jsonb_agg(to_jsonb(paged_orders)) FROM paged_orders), '[]'::jsonb)
  INTO v_total_filtered, v_summary, v_coverage, v_by_channel, v_by_mode, v_by_product, v_orders
  FROM agg;

  RETURN pg_catalog.jsonb_build_object(
    'totalFiltered', v_total_filtered,
    'summary', v_summary,
    'coverage', v_coverage,
    'byChannel', v_by_channel,
    'byDeliveryMode', v_by_mode,
    'byProduct', v_by_product,
    'orders', v_orders,
    'limit', v_limit,
    'offset', v_offset
  );
END;
$$;

-- ============================================================================
-- 6. RLS, Privilégios Mínimos e Grants Explícitos (service_role only)
-- ============================================================================
ALTER TABLE public.pricing_channel_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pricing_product_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pricing_simulations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pricing_price_applications ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.pricing_channel_profiles,
  public.pricing_product_settings,
  public.pricing_simulations,
  public.pricing_price_applications
FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE
  public.pricing_channel_profiles,
  public.pricing_product_settings,
  public.pricing_simulations,
  public.pricing_price_applications
TO service_role;

-- Funções internas/triggers: bloqueio estrito inclusive para service_role
REVOKE ALL ON FUNCTION public.pricing_channel_profiles_guard() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pricing_product_settings_guard() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pricing_immutable_record_guard() FROM PUBLIC, anon, authenticated, service_role;

-- RPCs chamadas pelo backend autenticado via service_role
REVOKE ALL ON FUNCTION public.sync_pricing_margin_alert(uuid, uuid, uuid, uuid, text, text, text, integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sync_pricing_margin_alert(uuid, uuid, uuid, uuid, text, text, text, integer, integer, integer) TO service_role;

REVOKE ALL ON FUNCTION public.get_profitability_analytics(uuid, uuid, date, date, text, text, text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_profitability_analytics(uuid, uuid, date, date, text, text, text, integer, integer) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;

