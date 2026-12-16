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
  FOREIGN KEY (tenant_id, store_id, channel_profile_id) REFERENCES public.pricing_channel_profiles(tenant_id, store_id, id) ON DELETE SET NULL,
  UNIQUE (tenant_id, store_id, id)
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
  simulation_id uuid NULL,
  reason text NULL CHECK (reason IS NULL OR char_length(reason) <= 300),
  actor_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, store_id, simulation_id) REFERENCES public.pricing_simulations(tenant_id, store_id, id) ON DELETE SET NULL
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
          resolved_reason = CASE
            WHEN NOT COALESCE(v_settings.margin_alerts_enabled, false) THEN 'margin_alerts_disabled'
            ELSE 'margin_recovered'
          END,
          updated_at = v_now
      WHERE id = v_existing.id;
      RETURN pg_catalog.jsonb_build_object('action', 'resolved', 'id', v_existing.id);
    END IF;
    RETURN pg_catalog.jsonb_build_object('action', 'noop');
  END IF;

  IF v_effective_status IN ('cost_coverage_lost', 'product_archived') THEN
    IF v_existing.id IS NOT NULL THEN
      UPDATE public.operational_notifications
      SET operational_state = 'resolved',
          resolved_at = COALESCE(resolved_at, v_now),
          resolved_reason = v_effective_status,
          updated_at = v_now
      WHERE id = v_existing.id;
      RETURN pg_catalog.jsonb_build_object('action', 'resolved', 'id', v_existing.id, 'reason', v_effective_status);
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
    IF v_existing.metadata_sanitized IS DISTINCT FROM v_meta THEN
      UPDATE public.operational_notifications
      SET metadata_sanitized = v_meta,
          updated_at = v_now
      WHERE id = v_existing.id;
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
-- 4B. Aplicação transacional segura de preço local + auditoria imutável
-- ============================================================================
CREATE OR REPLACE FUNCTION public.apply_catalog_price(
  p_tenant_id uuid,
  p_store_id uuid,
  p_actor_id uuid,
  p_payload jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_product_id uuid := NULLIF(p_payload->>'productId', '')::uuid;
  v_variant_id uuid := NULLIF(p_payload->>'variantId', '')::uuid;
  v_channel text := p_payload->>'channel';
  v_scope text := p_payload->>'scope';
  v_new_price integer := (p_payload->>'newPriceCents')::integer;
  v_expected_price integer := (p_payload->>'expectedCurrentPriceCents')::integer;
  v_expected_updated_at text := NULLIF(p_payload->>'expectedVariantUpdatedAt', '');
  v_confirm_global boolean := COALESCE((p_payload->>'confirmTenantWideScope')::boolean, false);
  v_simulation_id uuid := NULLIF(p_payload->>'simulationId', '')::uuid;
  v_reason text := NULLIF(pg_catalog.btrim(COALESCE(p_payload->>'reason', '')), '');
  v_store public.stores%ROWTYPE;
  v_prod public.catalog_products%ROWTYPE;
  v_var public.catalog_variants%ROWTYPE;
  v_sv public.catalog_store_variants%ROWTYPE;
  v_sim public.pricing_simulations%ROWTYPE;
  v_current_price integer;
  v_affected_stores integer := 1;
  v_app_id uuid;
  v_now timestamptz := now();
BEGIN
  IF v_channel IN ('ifood', '99food') THEN
    RAISE EXCEPTION 'pricing_external_channel_blocked' USING ERRCODE = 'P0001';
  END IF;
  IF v_scope NOT IN ('store_override', 'tenant_global') OR v_new_price IS NULL OR v_new_price < 0 THEN
    RAISE EXCEPTION 'pricing_invalid_apply_payload' USING ERRCODE = 'P0001';
  END IF;
  IF v_scope = 'tenant_global' AND NOT v_confirm_global THEN
    RAISE EXCEPTION 'pricing_global_confirmation_required' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_store
  FROM public.stores
  WHERE tenant_id = p_tenant_id AND id = p_store_id AND status <> 'archived';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'pricing_store_not_found' USING ERRCODE = 'P0001';
  END IF;

  -- Lock determinístico em variante/produto
  SELECT * INTO v_var
  FROM public.catalog_variants
  WHERE tenant_id = p_tenant_id AND product_id = v_product_id AND id = v_variant_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'pricing_variant_not_found' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_prod
  FROM public.catalog_products
  WHERE tenant_id = p_tenant_id AND id = v_product_id
  FOR SHARE;
  IF NOT FOUND OR v_prod.status = 'archived' OR NOT COALESCE(v_var.active, true) THEN
    RAISE EXCEPTION 'pricing_variant_archived_or_inactive' USING ERRCODE = 'P0001';
  END IF;
  IF v_prod.product_kind = 'pizza' THEN
    RAISE EXCEPTION 'pricing_pizza_requires_matrix' USING ERRCODE = 'P0001';
  END IF;

  IF v_expected_updated_at IS NOT NULL AND v_var.updated_at::timestamptz IS DISTINCT FROM v_expected_updated_at::timestamptz THEN
    RAISE EXCEPTION 'pricing_variant_stale_version' USING ERRCODE = 'P0001';
  END IF;

  IF v_simulation_id IS NOT NULL THEN
    SELECT * INTO v_sim
    FROM public.pricing_simulations
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND id = v_simulation_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'pricing_simulation_not_found' USING ERRCODE = 'P0001';
    END IF;
    IF v_sim.simulation_kind <> 'unit'
       OR (v_sim.input_snapshot->>'productId')::uuid IS DISTINCT FROM v_product_id
       OR NULLIF(v_sim.input_snapshot->>'variantId', '')::uuid IS DISTINCT FROM v_variant_id
       OR v_sim.channel IS DISTINCT FROM v_channel THEN
      RAISE EXCEPTION 'pricing_simulation_context_mismatch' USING ERRCODE = 'P0001';
    END IF;
    IF COALESCE(v_sim.is_incomplete_or_hypothetical, true) THEN
      RAISE EXCEPTION 'pricing_simulation_incomplete_or_hypothetical' USING ERRCODE = 'P0001';
    END IF;
    -- Se a composição envolver combos/complementos dinâmicos, exige aprovação manual explícita (sem atribuir validade comprovada à simulação)
    IF v_prod.product_kind <> 'simple'
       OR jsonb_array_length(COALESCE(v_sim.input_snapshot->'selectedModifierOptionIds', '[]'::jsonb)) > 0 THEN
      RAISE EXCEPTION 'pricing_simulation_stale' USING ERRCODE = 'P0001';
    END IF;
    IF EXISTS (
      SELECT 1
      FROM public.pricing_product_settings ps
      WHERE ps.tenant_id = p_tenant_id
        AND ps.store_id = p_store_id
        AND ps.product_id = v_product_id
        AND (ps.variant_id = v_variant_id OR ps.variant_id IS NULL)
        AND GREATEST(ps.created_at, ps.updated_at) > v_sim.created_at
    ) THEN
      RAISE EXCEPTION 'pricing_simulation_stale' USING ERRCODE = 'P0001';
    END IF;
    IF EXISTS (
      SELECT 1
      FROM public.inventory_recipes r
      WHERE r.tenant_id = p_tenant_id
        AND r.target_type = 'variant'
        AND r.variant_id = v_variant_id
        AND GREATEST(r.created_at, r.updated_at) > v_sim.created_at
    ) OR EXISTS (
      SELECT 1
      FROM public.inventory_recipes r
      JOIN public.inventory_recipe_items ri
        ON ri.tenant_id = p_tenant_id AND ri.recipe_id = r.id
      WHERE r.tenant_id = p_tenant_id
        AND r.target_type = 'variant'
        AND r.variant_id = v_variant_id
        AND GREATEST(ri.created_at, ri.updated_at) > v_sim.created_at
    ) OR EXISTS (
      SELECT 1
      FROM public.inventory_preparations pr
      WHERE pr.tenant_id = p_tenant_id
        AND GREATEST(pr.created_at, pr.updated_at) > v_sim.created_at
    ) THEN
      RAISE EXCEPTION 'pricing_simulation_stale' USING ERRCODE = 'P0001';
    END IF;
    IF v_sim.channel_profile_id IS NOT NULL THEN
      IF NOT EXISTS (
        SELECT 1
        FROM public.pricing_channel_profiles cp
        WHERE cp.tenant_id = p_tenant_id
          AND cp.store_id = p_store_id
          AND cp.id = v_sim.channel_profile_id
          AND cp.active = true
          AND cp.revision = v_sim.channel_profile_revision
        FOR SHARE
      ) THEN
        RAISE EXCEPTION 'pricing_simulation_stale' USING ERRCODE = 'P0001';
      END IF;
    END IF;
    IF v_sim.cost_reference_mode = 'store_average_cost' THEN
      IF EXISTS (
        SELECT 1
        FROM jsonb_array_elements(COALESCE(v_sim.result_snapshot->'cost'->'components', '[]'::jsonb)) comp
        LEFT JOIN public.inventory_store_balances b
          ON b.tenant_id = p_tenant_id
         AND b.store_id = p_store_id
         AND b.ingredient_id = NULLIF(comp->>'ingredientId', '')::uuid
        WHERE NULLIF(comp->>'ingredientId', '') IS NOT NULL
          AND (
            b.ingredient_id IS NULL
            OR COALESCE(b.current_qty_milli, 0) <= 0
            OR COALESCE(b.known_cost_qty_milli, 0) < b.current_qty_milli
            OR (b.valuation_updated_at IS NOT NULL AND b.valuation_updated_at > v_sim.created_at)
          )
      ) THEN
        RAISE EXCEPTION 'pricing_simulation_stale' USING ERRCODE = 'P0001';
      END IF;
    ELSIF v_sim.cost_reference_mode = 'latest_purchase_replacement' THEN
      IF EXISTS (
        SELECT 1
        FROM jsonb_array_elements(COALESCE(v_sim.result_snapshot->'cost'->'components', '[]'::jsonb)) comp
        JOIN public.inventory_purchase_items ipi
          ON ipi.tenant_id = p_tenant_id
         AND ipi.store_id = p_store_id
         AND ipi.ingredient_id = NULLIF(comp->>'ingredientId', '')::uuid
        JOIN public.inventory_purchases ip
          ON ip.tenant_id = p_tenant_id
         AND ip.id = ipi.purchase_id
         AND ip.status = 'confirmed'
        WHERE NULLIF(comp->>'ingredientId', '') IS NOT NULL
          AND GREATEST(ipi.created_at, COALESCE(ip.confirmed_at, ipi.created_at)) > v_sim.created_at
      ) THEN
        RAISE EXCEPTION 'pricing_simulation_stale' USING ERRCODE = 'P0001';
      END IF;
    END IF;
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_store_id::text || ':' || v_variant_id::text, 1805)
  );

  SELECT * INTO v_sv
  FROM public.catalog_store_variants
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND variant_id = v_variant_id
  FOR UPDATE;

  IF v_scope = 'store_override' THEN
    v_current_price := COALESCE(v_sv.price_override_cents, v_var.price_cents);
  ELSE
    v_current_price := v_var.price_cents;
  END IF;

  IF v_current_price IS DISTINCT FROM v_expected_price THEN
    RAISE EXCEPTION 'pricing_price_stale_conflict' USING ERRCODE = 'P0001';
  END IF;

  IF v_scope = 'store_override' THEN
    INSERT INTO public.catalog_store_variants (
      tenant_id, store_id, product_id, variant_id, available, price_override_cents
    ) VALUES (
      p_tenant_id, p_store_id, v_product_id, v_variant_id, COALESCE(v_sv.available, true), v_new_price
    )
    ON CONFLICT (tenant_id, store_id, variant_id) DO UPDATE
      SET price_override_cents = EXCLUDED.price_override_cents;
    v_affected_stores := 1;
  ELSE
    UPDATE public.catalog_variants
    SET price_cents = v_new_price,
        updated_at = v_now
    WHERE tenant_id = p_tenant_id AND id = v_variant_id;

    SELECT GREATEST(1, count(*)::integer) INTO v_affected_stores
    FROM public.stores s
    WHERE s.tenant_id = p_tenant_id
      AND s.status <> 'archived'
      AND NOT EXISTS (
        SELECT 1 FROM public.catalog_store_variants csv
        WHERE csv.tenant_id = p_tenant_id
          AND csv.store_id = s.id
          AND csv.variant_id = v_variant_id
          AND csv.price_override_cents IS NOT NULL
      );
  END IF;

  INSERT INTO public.pricing_price_applications (
    tenant_id, store_id, product_id, variant_id, price_scope, channel,
    previous_price_cents, applied_price_cents, affected_store_count,
    simulation_id, reason, actor_user_id, created_at
  ) VALUES (
    p_tenant_id, p_store_id, v_product_id, v_variant_id, v_scope, v_channel,
    v_current_price, v_new_price, v_affected_stores,
    v_simulation_id, v_reason, p_actor_id, v_now
  )
  RETURNING id INTO v_app_id;

  RETURN pg_catalog.jsonb_build_object(
    'applicationId', v_app_id,
    'productId', v_product_id,
    'variantId', v_variant_id,
    'scope', v_scope,
    'applicationMode', CASE WHEN v_simulation_id IS NULL THEN 'manual_approved' ELSE 'simulation_validated' END,
    'previousPriceCents', v_current_price,
    'appliedPriceCents', v_new_price,
    'affectedStoreCount', v_affected_stores
  );
END;
$$;

-- ============================================================================
-- 4C. Avaliação autônoma de alertas de margem pelo OperationalAlertsWorker (fórmula unificada + cursor persistente)
-- ============================================================================
ALTER TABLE public.store_operational_alert_settings
  ADD COLUMN IF NOT EXISTS pricing_margin_cursor_variant_id uuid NULL;

CREATE OR REPLACE FUNCTION public.evaluate_store_pricing_margin_alerts(
  p_tenant_id uuid,
  p_store_id uuid,
  p_limit integer DEFAULT 100
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_settings public.store_operational_alert_settings%ROWTYPE;
  v_prof public.pricing_channel_profiles%ROWTYPE;
  v_rec record;
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 100), 1), 500);
  v_cursor uuid := NULL;
  v_last_variant_id uuid := NULL;
  v_processed integer := 0;
  v_resolved integer := 0;
  v_opened integer := 0;
  v_direct_cost bigint;
  v_loss_bps integer;
  v_loss_cents bigint;
  v_extra_var_unit bigint;
  v_disc_cents bigint;
  v_eff_rev bigint;
  v_comm_base_val bigint;
  v_pay_base_val bigint;
  v_tax_base_val bigint;
  v_comm_cents bigint;
  v_pay_cents bigint;
  v_tax_cents bigint;
  v_other_var_cents bigint;
  v_fixed_order_cents bigint;
  v_contrib bigint;
  v_margin_bps integer;
  v_target_bps integer;
  v_alert_status text;
  v_res jsonb;
BEGIN
  SELECT * INTO v_settings
  FROM public.store_operational_alert_settings
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id
  FOR UPDATE;

  -- Se opt-in desligado na loja, resolve pendências ativas de precificação e reseta cursor
  IF NOT COALESCE(v_settings.margin_alerts_enabled, false) THEN
    IF FOUND THEN
      UPDATE public.store_operational_alert_settings
      SET pricing_margin_cursor_variant_id = NULL,
          updated_at = now()
      WHERE tenant_id = p_tenant_id AND store_id = p_store_id;
    END IF;
    UPDATE public.operational_notifications
    SET operational_state = 'resolved',
        resolved_at = COALESCE(resolved_at, now()),
        resolved_reason = 'margin_alerts_disabled',
        updated_at = now()
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND module_key = 'pricing'
      AND resolved_at IS NULL;
    GET DIAGNOSTICS v_resolved = ROW_COUNT;
    RETURN pg_catalog.jsonb_build_object('enabled', false, 'resolved', v_resolved);
  END IF;

  v_cursor := v_settings.pricing_margin_cursor_variant_id;

  -- Auto-resolve alertas obsoletos (produto arquivado/inativo/não-simples ou variante indisponível)
  UPDATE public.operational_notifications n
  SET operational_state = 'resolved',
      resolved_at = COALESCE(n.resolved_at, now()),
      resolved_reason = CASE
        WHEN EXISTS (
          SELECT 1 FROM public.catalog_products p
          WHERE p.tenant_id = p_tenant_id AND p.id = n.product_id AND p.status = 'archived'
        ) THEN 'product_archived'
        ELSE 'variant_inactive_or_unavailable'
      END,
      updated_at = now()
  WHERE n.tenant_id = p_tenant_id
    AND n.store_id = p_store_id
    AND n.module_key = 'pricing'
    AND n.resolved_at IS NULL
    AND n.product_id IS NOT NULL
    AND (
      NOT EXISTS (
        SELECT 1 FROM public.catalog_products p
        WHERE p.tenant_id = p_tenant_id
          AND p.id = n.product_id
          AND p.status = 'active'
          AND p.product_kind = 'simple'
      )
      OR (
        NULLIF(n.metadata_sanitized->>'variantId', '') IS NOT NULL AND NOT EXISTS (
          SELECT 1
          FROM public.catalog_variants v
          LEFT JOIN public.catalog_store_variants csv
            ON csv.tenant_id = p_tenant_id AND csv.store_id = p_store_id AND csv.variant_id = v.id
          WHERE v.tenant_id = p_tenant_id
            AND v.id = (n.metadata_sanitized->>'variantId')::uuid
            AND COALESCE(v.active, true) = true
            AND COALESCE(csv.available, true) = true
        )
      )
    );

  -- Seleciona perfil autoritativo determinístico para o canal storefront (padrão any/any primeiro)
  SELECT * INTO v_prof
  FROM public.pricing_channel_profiles
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND channel = 'storefront'
    AND active = true
  ORDER BY
    CASE WHEN delivery_mode = 'any' AND payment_mode = 'any' THEN 0
         WHEN delivery_mode = 'any' THEN 1
         WHEN payment_mode = 'any' THEN 2
         ELSE 3 END,
    delivery_mode ASC,
    payment_mode ASC,
    id ASC
  LIMIT 1;

  IF NOT FOUND
     OR v_prof.commission_bps IS NULL
     OR v_prof.payment_fee_bps IS NULL
     OR v_prof.estimated_tax_bps IS NULL
     OR v_prof.other_variable_bps IS NULL
     OR v_prof.merchant_discount_bps IS NULL
     OR v_prof.fixed_fee_per_order_cents IS NULL
     OR v_prof.merchant_delivery_subsidy_cents IS NULL
     OR v_prof.other_fixed_per_order_cents IS NULL
     OR v_prof.target_contribution_margin_bps IS NULL THEN
    UPDATE public.operational_notifications
    SET operational_state = 'resolved',
        resolved_at = COALESCE(resolved_at, now()),
        resolved_reason = 'profile_unavailable',
        updated_at = now()
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND module_key = 'pricing'
      AND resolved_at IS NULL;
    RETURN pg_catalog.jsonb_build_object('enabled', true, 'skipped', 'incomplete_authoritative_profile');
  END IF;

  FOR v_rec IN
    WITH expanded AS (
      SELECT * FROM public.inventory_expanded_recipe_items(p_tenant_id, p_store_id)
    ),
    variant_costs AS (
      SELECT
        r.variant_id,
        bool_and(
          COALESCE(b.current_qty_milli, 0) > 0
          AND COALESCE(b.known_cost_qty_milli, 0) >= COALESCE(b.current_qty_milli, 0)
        ) AS cost_complete,
        ROUND(SUM(
          CASE
            WHEN COALESCE(b.current_qty_milli, 0) > 0 AND COALESCE(b.known_cost_qty_milli, 0) >= b.current_qty_milli
              THEN (e.quantity_milli * b.known_value_cents::numeric) / b.current_qty_milli::numeric
            ELSE 0
          END
        ))::bigint AS direct_cost_cents
      FROM public.inventory_recipes r
      JOIN expanded e ON e.recipe_id = r.id
      LEFT JOIN public.inventory_store_balances b
        ON b.tenant_id = p_tenant_id AND b.store_id = p_store_id AND b.ingredient_id = e.ingredient_id
      WHERE r.tenant_id = p_tenant_id
        AND r.target_type = 'variant'
        AND r.variant_id IS NOT NULL
      GROUP BY r.variant_id
    )
    SELECT
      p.id AS product_id,
      p.name AS product_name,
      v.id AS variant_id,
      COALESCE(csv.price_override_cents, v.price_cents) AS price_cents,
      vc.cost_complete,
      vc.direct_cost_cents,
      EXISTS (
        SELECT 1
        FROM public.catalog_product_groups cpg
        JOIN public.catalog_modifier_groups cmg
          ON cmg.tenant_id = p_tenant_id AND cmg.id = cpg.group_id
        WHERE cpg.tenant_id = p_tenant_id
          AND cpg.product_id = p.id
          AND COALESCE(cmg.active, true) = true
          AND COALESCE(cmg.min_quantity, 0) > 0
      ) AS has_required_modifier,
      -- Fallback de linha completa idêntico a PricingService.pickProductSettings (nunca mistura campos de variante e produto)
      CASE WHEN ps_var.id IS NOT NULL THEN COALESCE(ps_var.packaging_already_in_recipe, false) ELSE COALESCE(ps_prod.packaging_already_in_recipe, false) END AS packaging_already_in_recipe,
      CASE WHEN ps_var.id IS NOT NULL THEN COALESCE(ps_var.extra_packaging_cents, 0) ELSE COALESCE(ps_prod.extra_packaging_cents, 0) END AS extra_packaging_cents,
      CASE WHEN ps_var.id IS NOT NULL THEN COALESCE(ps_var.loss_already_in_yield, false) ELSE COALESCE(ps_prod.loss_already_in_yield, false) END AS loss_already_in_yield,
      CASE WHEN ps_var.id IS NOT NULL THEN COALESCE(ps_var.estimated_loss_bps, 0) ELSE COALESCE(ps_prod.estimated_loss_bps, 0) END AS estimated_loss_bps,
      CASE WHEN ps_var.id IS NOT NULL THEN COALESCE(ps_var.other_variable_unit_cents, 0) ELSE COALESCE(ps_prod.other_variable_unit_cents, 0) END AS other_variable_unit_cents,
      CASE WHEN ps_var.id IS NOT NULL THEN ps_var.target_margin_override_bps ELSE ps_prod.target_margin_override_bps END AS target_margin_override_bps
    FROM public.catalog_products p
    JOIN public.catalog_variants v ON v.tenant_id = p_tenant_id AND v.product_id = p.id
    LEFT JOIN public.catalog_store_variants csv
      ON csv.tenant_id = p_tenant_id AND csv.store_id = p_store_id AND csv.variant_id = v.id
    LEFT JOIN variant_costs vc ON vc.variant_id = v.id
    LEFT JOIN public.pricing_product_settings ps_var
      ON ps_var.tenant_id = p_tenant_id AND ps_var.store_id = p_store_id AND ps_var.product_id = p.id AND ps_var.variant_id = v.id
    LEFT JOIN public.pricing_product_settings ps_prod
      ON ps_prod.tenant_id = p_tenant_id AND ps_prod.store_id = p_store_id AND ps_prod.product_id = p.id AND ps_prod.variant_id IS NULL
    WHERE p.tenant_id = p_tenant_id
      AND p.status = 'active'
      AND p.product_kind = 'simple'
      AND COALESCE(v.active, true) = true
      AND COALESCE(csv.available, true) = true
      AND (v_cursor IS NULL OR v.id > v_cursor)
    ORDER BY v.id ASC
    LIMIT v_limit
  LOOP
    v_processed := v_processed + 1;
    v_last_variant_id := v_rec.variant_id;

    -- Produto com complemento obrigatório sem configuração única determinável: não emite alerta definitivo de margem
    IF v_rec.has_required_modifier THEN
      v_res := public.sync_pricing_margin_alert(
        p_tenant_id, p_store_id, v_rec.product_id, v_rec.variant_id, 'storefront',
        v_rec.product_name, 'cost_coverage_lost', NULL, COALESCE(v_rec.target_margin_override_bps, v_prof.target_contribution_margin_bps), NULL
      );
      IF v_res->>'action' = 'resolved' THEN
        v_resolved := v_resolved + 1;
      END IF;
      CONTINUE;
    END IF;

    v_target_bps := COALESCE(v_rec.target_margin_override_bps, v_prof.target_contribution_margin_bps);

    IF NOT COALESCE(v_rec.cost_complete, false) OR v_rec.direct_cost_cents IS NULL OR COALESCE(v_rec.price_cents, 0) <= 0 THEN
      v_res := public.sync_pricing_margin_alert(
        p_tenant_id, p_store_id, v_rec.product_id, v_rec.variant_id, 'storefront',
        v_rec.product_name, 'cost_coverage_lost', NULL, v_target_bps, NULL
      );
      IF v_res->>'action' = 'resolved' THEN
        v_resolved := v_resolved + 1;
      END IF;
      CONTINUE;
    END IF;

    -- Fórmula unificada com calculateSmartPricing / evaluatePriceExact (packages/contracts/src/pricing.ts)
    v_direct_cost := GREATEST(0, v_rec.direct_cost_cents);
    v_loss_bps := CASE WHEN v_rec.loss_already_in_yield THEN 0 ELSE LEAST(9000, GREATEST(0, COALESCE(v_rec.estimated_loss_bps, 0))) END;
    v_loss_cents := ROUND((v_direct_cost::numeric * v_loss_bps::numeric) / 10000.0)::bigint;
    v_extra_var_unit := (CASE WHEN v_rec.packaging_already_in_recipe THEN 0 ELSE GREATEST(0, COALESCE(v_rec.extra_packaging_cents, 0)) END)
                      + GREATEST(0, COALESCE(v_rec.other_variable_unit_cents, 0));

    v_disc_cents := ROUND((v_rec.price_cents::numeric * COALESCE(v_prof.merchant_discount_bps, 0)::numeric) / 10000.0)::bigint;
    v_eff_rev := v_rec.price_cents - v_disc_cents;

    v_comm_base_val := CASE WHEN v_prof.commission_base = 'net_after_merchant_discount' THEN v_eff_rev ELSE v_rec.price_cents END;
    v_pay_base_val  := CASE WHEN v_prof.payment_fee_base = 'net_after_merchant_discount' THEN v_eff_rev ELSE v_rec.price_cents END;
    v_tax_base_val  := CASE WHEN v_prof.tax_base = 'net_after_merchant_discount' THEN v_eff_rev ELSE v_rec.price_cents END;

    v_comm_cents := CASE WHEN COALESCE(v_prof.commission_bps, 0) > 0 THEN ROUND((v_comm_base_val::numeric * v_prof.commission_bps::numeric) / 10000.0)::bigint ELSE 0 END;
    v_pay_cents  := CASE WHEN COALESCE(v_prof.payment_fee_bps, 0) > 0 THEN ROUND((v_pay_base_val::numeric * v_prof.payment_fee_bps::numeric) / 10000.0)::bigint ELSE 0 END;
    v_tax_cents  := CASE WHEN COALESCE(v_prof.estimated_tax_bps, 0) > 0 THEN ROUND((v_tax_base_val::numeric * v_prof.estimated_tax_bps::numeric) / 10000.0)::bigint ELSE 0 END;
    v_other_var_cents := CASE WHEN COALESCE(v_prof.other_variable_bps, 0) > 0 THEN ROUND((v_eff_rev::numeric * v_prof.other_variable_bps::numeric) / 10000.0)::bigint ELSE 0 END;

    v_fixed_order_cents := COALESCE(v_prof.fixed_fee_per_order_cents, 0)
                         + COALESCE(v_prof.merchant_delivery_subsidy_cents, 0)
                         + COALESCE(v_prof.other_fixed_per_order_cents, 0);

    v_contrib := v_eff_rev - (v_direct_cost + v_loss_cents + v_extra_var_unit + v_comm_cents + v_pay_cents + v_tax_cents + v_other_var_cents + v_fixed_order_cents);
    v_margin_bps := CASE WHEN v_eff_rev > 0 THEN ROUND((v_contrib::numeric * 10000.0) / v_eff_rev::numeric)::integer ELSE NULL END;

    IF v_contrib < 0 THEN
      v_alert_status := 'negative_contribution';
    ELSIF v_margin_bps IS NULL OR v_margin_bps < v_target_bps THEN
      v_alert_status := 'below_target';
    ELSE
      v_alert_status := 'ok';
    END IF;

    v_res := public.sync_pricing_margin_alert(
      p_tenant_id, p_store_id, v_rec.product_id, v_rec.variant_id, 'storefront',
      v_rec.product_name, v_alert_status, v_margin_bps, v_target_bps, v_contrib::integer
    );
    IF v_res->>'action' IN ('opened', 'escalated') THEN
      v_opened := v_opened + 1;
    ELSIF v_res->>'action' = 'resolved' THEN
      v_resolved := v_resolved + 1;
    END IF;
  END LOOP;

  UPDATE public.store_operational_alert_settings
  SET pricing_margin_cursor_variant_id = CASE WHEN v_processed < v_limit THEN NULL ELSE v_last_variant_id END,
      updated_at = now()
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id;

  RETURN pg_catalog.jsonb_build_object(
    'enabled', true,
    'processed', v_processed,
    'opened', v_opened,
    'resolved', v_resolved,
    'nextCursorVariantId', CASE WHEN v_processed < v_limit THEN NULL ELSE v_last_variant_id END
  );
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
    SELECT
      p.*,
      oic.total_cost_cents AS consumption_total_cost_cents,
      oic.cost_coverage AS consumption_cost_coverage
    FROM public.order_financial_projections p
    LEFT JOIN public.order_inventory_consumptions oic
      ON oic.tenant_id = p.tenant_id
     AND oic.order_id = p.order_id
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
      count(*) FILTER (
        WHERE operational_status <> 'canceled'
          AND cmv_state = 'known'
          AND financial_state IN ('known', 'estimated')
          AND COALESCE(calculated_receivable_cents, estimated_receivable_cents) IS NOT NULL
      )::integer AS contribution_covered_count,
      COALESCE(SUM(COALESCE(announced_price_cents, 0)) FILTER (WHERE operational_status <> 'canceled'), 0)::bigint AS announced_total,
      COALESCE(SUM(COALESCE(effective_gross_sale_cents, 0)) FILTER (WHERE operational_status <> 'canceled'), 0)::bigint AS effective_gross_total,
      COALESCE(SUM(COALESCE(effective_gross_sale_cents, 0)) FILTER (WHERE operational_status <> 'canceled' AND cmv_state = 'known'), 0)::bigint AS covered_effective_gross_total,
      COALESCE(SUM(COALESCE(effective_gross_sale_cents, 0)) FILTER (WHERE operational_status <> 'canceled' AND cmv_state <> 'known'), 0)::bigint AS uncovered_effective_gross_total,
      COALESCE(SUM(COALESCE(calculated_receivable_cents, estimated_receivable_cents, 0)), 0)::bigint AS net_receivable_total,
      COALESCE(SUM(COALESCE(calculated_receivable_cents, estimated_receivable_cents, 0)) FILTER (
        WHERE operational_status <> 'canceled'
          AND cmv_state = 'known'
          AND financial_state IN ('known', 'estimated')
          AND COALESCE(calculated_receivable_cents, estimated_receivable_cents) IS NOT NULL
      ), 0)::bigint AS covered_net_receivable_total,
      COALESCE(SUM(COALESCE(confirmed_bank_receipt_cents, 0)), 0)::bigint AS confirmed_bank_total,
      COALESCE(SUM(COALESCE(commission_cents, 0)), 0)::bigint AS commission_total,
      COALESCE(SUM(COALESCE(payment_fees_cents, 0)), 0)::bigint AS payment_fees_total,
      COALESCE(SUM(COALESCE(logistics_costs_cents, 0)), 0)::bigint AS logistics_total,
      COALESCE(SUM(COALESCE(merchant_discounts_cents, 0)), 0)::bigint AS merchant_disc_total,
      COALESCE(SUM(COALESCE(marketplace_subsidies_cents, 0)), 0)::bigint AS subsidies_total,
      COALESCE(SUM(COALESCE(historical_cmv_cents, 0)) FILTER (WHERE operational_status <> 'canceled' AND cmv_state = 'known'), 0)::bigint AS historical_cmv_total,
      COALESCE(SUM(COALESCE(consumption_total_cost_cents, historical_cmv_cents, 0)) FILTER (WHERE operational_status <> 'canceled' AND cmv_state = 'partial'), 0)::bigint AS partial_cmv_known_subtotal,
      COALESCE(SUM(COALESCE(unrecoverable_cancelled_cmv_cents, 0)), 0)::bigint AS unrec_cmv_total,
      COALESCE(SUM(
        CASE
          WHEN operational_status <> 'canceled'
               AND cmv_state = 'known'
               AND financial_state IN ('known', 'estimated')
               AND COALESCE(calculated_receivable_cents, estimated_receivable_cents) IS NOT NULL
            THEN COALESCE(calculated_receivable_cents, estimated_receivable_cents) - COALESCE(historical_cmv_cents, 0)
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
      COALESCE(SUM(COALESCE(calculated_receivable_cents, estimated_receivable_cents, 0)) FILTER (
        WHERE operational_status <> 'canceled'
          AND cmv_state = 'known'
          AND financial_state IN ('known', 'estimated')
          AND COALESCE(calculated_receivable_cents, estimated_receivable_cents) IS NOT NULL
      ), 0)::bigint AS covered_net_receivable_cents,
      COALESCE(SUM(COALESCE(confirmed_bank_receipt_cents, 0)), 0)::bigint AS confirmed_bank_receipt_cents,
      count(*) FILTER (WHERE operational_status <> 'canceled' AND cmv_state = 'known')::integer AS cmv_known_orders_count,
      count(*) FILTER (
        WHERE operational_status <> 'canceled'
          AND cmv_state = 'known'
          AND financial_state IN ('known', 'estimated')
          AND COALESCE(calculated_receivable_cents, estimated_receivable_cents) IS NOT NULL
      )::integer AS contribution_covered_orders_count,
      count(*) FILTER (WHERE operational_status <> 'canceled' AND financial_state = 'known')::integer AS financial_known_orders_count,
      COALESCE(SUM(COALESCE(historical_cmv_cents, 0)) FILTER (WHERE operational_status <> 'canceled' AND cmv_state = 'known'), 0)::bigint AS historical_cmv_cents,
      COALESCE(SUM(COALESCE(calculated_receivable_cents, estimated_receivable_cents) - COALESCE(historical_cmv_cents, 0)) FILTER (
        WHERE operational_status <> 'canceled'
          AND cmv_state = 'known'
          AND financial_state IN ('known', 'estimated')
          AND COALESCE(calculated_receivable_cents, estimated_receivable_cents) IS NOT NULL
      ), 0)::bigint AS contribution_after_cmv_cents
    FROM filtered
    GROUP BY sales_channel
  ),
  mode_agg AS (
    SELECT
      delivery_mode,
      count(*) FILTER (WHERE operational_status <> 'canceled')::integer AS orders_count,
      COALESCE(SUM(COALESCE(effective_gross_sale_cents, 0)) FILTER (WHERE operational_status <> 'canceled'), 0)::bigint AS effective_gross_sale_cents,
      COALESCE(SUM(COALESCE(calculated_receivable_cents, estimated_receivable_cents, 0)), 0)::bigint AS net_receivable_cents,
      COALESCE(SUM(COALESCE(calculated_receivable_cents, estimated_receivable_cents, 0)) FILTER (
        WHERE operational_status <> 'canceled'
          AND cmv_state = 'known'
          AND financial_state IN ('known', 'estimated')
          AND COALESCE(calculated_receivable_cents, estimated_receivable_cents) IS NOT NULL
      ), 0)::bigint AS covered_net_receivable_cents,
      COALESCE(SUM(COALESCE(logistics_costs_cents, 0)), 0)::bigint AS logistics_costs_cents,
      bool_or(operational_status <> 'canceled' AND cmv_state = 'known') AS has_known_cmv,
      bool_or(
        operational_status <> 'canceled'
        AND cmv_state = 'known'
        AND financial_state IN ('known', 'estimated')
        AND COALESCE(calculated_receivable_cents, estimated_receivable_cents) IS NOT NULL
      ) AS has_contribution_coverage,
      COALESCE(SUM(COALESCE(historical_cmv_cents, 0)) FILTER (WHERE operational_status <> 'canceled' AND cmv_state = 'known'), 0)::bigint AS historical_cmv_cents,
      COALESCE(SUM(COALESCE(calculated_receivable_cents, estimated_receivable_cents) - COALESCE(historical_cmv_cents, 0)) FILTER (
        WHERE operational_status <> 'canceled'
          AND cmv_state = 'known'
          AND financial_state IN ('known', 'estimated')
          AND COALESCE(calculated_receivable_cents, estimated_receivable_cents) IS NOT NULL
      ), 0)::bigint AS contribution_after_cmv_cents
    FROM filtered
    GROUP BY delivery_mode
  ),
  order_items_raw AS (
    SELECT
      f.order_id,
      COALESCE(f.calculated_receivable_cents, f.estimated_receivable_cents)::bigint AS order_net,
      (f.cmv_state = 'known' AND f.historical_cmv_cents IS NOT NULL) AS cmv_known,
      (f.financial_state IN ('known', 'estimated') AND COALESCE(f.calculated_receivable_cents, f.estimated_receivable_cents) IS NOT NULL) AS fin_known,
      COALESCE(f.historical_cmv_cents, 0)::bigint AS order_cmv,
      oi.id AS order_item_id,
      oi.product_id,
      oi.product_name,
      oi.quantity,
      oi.total_cents AS item_total_cents,
      pr.category_id,
      cat.name AS category_name,
      count(*) OVER (PARTITION BY f.order_id) AS items_in_order,
      SUM(oi.total_cents) OVER (PARTITION BY f.order_id) AS order_items_sum,
      row_number() OVER (PARTITION BY f.order_id ORDER BY oi.total_cents DESC, oi.id ASC) AS rn
    FROM filtered f
    JOIN public.order_items oi
      ON oi.tenant_id = p_tenant_id
     AND oi.order_id = f.order_id
    LEFT JOIN public.catalog_products pr ON pr.id = oi.product_id
    LEFT JOIN public.catalog_categories cat ON cat.id = pr.category_id
    WHERE f.operational_status <> 'canceled'
  ),
  order_items_floored AS (
    SELECT
      r.*,
      CASE
        WHEN r.order_net IS NULL THEN 0::bigint
        WHEN r.items_in_order = 1 THEN r.order_net
        WHEN r.order_items_sum <= 0 THEN (r.order_net / r.items_in_order)
        ELSE FLOOR((r.order_net::numeric * COALESCE(r.item_total_cents, 0)::numeric) / r.order_items_sum::numeric)::bigint
      END AS net_floor,
      CASE
        WHEN NOT r.cmv_known THEN 0::bigint
        WHEN r.items_in_order = 1 THEN r.order_cmv
        WHEN r.order_items_sum <= 0 THEN (r.order_cmv / r.items_in_order)
        ELSE FLOOR((r.order_cmv::numeric * COALESCE(r.item_total_cents, 0)::numeric) / r.order_items_sum::numeric)::bigint
      END AS cmv_floor
    FROM order_items_raw r
  ),
  order_items_enriched AS (
    SELECT
      f.*,
      -- Distribuição determinística do residual de centavos no maior item (rn = 1) preservando a soma exata do pedido
      CASE
        WHEN f.order_net IS NULL THEN NULL::bigint
        WHEN f.rn = 1 THEN f.net_floor + (f.order_net - SUM(f.net_floor) OVER (PARTITION BY f.order_id))
        ELSE f.net_floor
      END AS alloc_net_cents,
      CASE
        WHEN NOT f.cmv_known THEN 0::bigint
        WHEN f.rn = 1 THEN f.cmv_floor + (f.order_cmv - SUM(f.cmv_floor) OVER (PARTITION BY f.order_id))
        ELSE f.cmv_floor
      END AS alloc_cmv_cents
    FROM order_items_floored f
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
      bool_or(items_in_order > 1) AS is_allocated_by_revenue_share,
      SUM(COALESCE(item_total_cents, 0))::bigint AS effective_gross_sale_cents,
      SUM(CASE WHEN cmv_known THEN COALESCE(item_total_cents, 0) ELSE 0 END)::bigint AS covered_effective_gross_cents,
      SUM(CASE WHEN NOT cmv_known THEN COALESCE(item_total_cents, 0) ELSE 0 END)::bigint AS uncovered_effective_gross_cents,
      SUM(COALESCE(alloc_net_cents, 0))::bigint AS estimated_net_receivable_cents,
      SUM(CASE WHEN cmv_known AND fin_known THEN COALESCE(alloc_net_cents, 0) ELSE 0 END)::bigint AS covered_net_receivable_cents,
      SUM(CASE WHEN cmv_known THEN COALESCE(alloc_cmv_cents, 0) ELSE 0 END)::bigint AS historical_cmv_cents,
      SUM(CASE WHEN cmv_known AND fin_known THEN COALESCE(alloc_net_cents, 0) - COALESCE(alloc_cmv_cents, 0) ELSE 0 END)::bigint AS post_cmv_contribution_cents,
      count(*) FILTER (WHERE cmv_known)::integer AS cmv_known_count,
      count(*) FILTER (WHERE cmv_known AND fin_known)::integer AS contribution_covered_count,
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
      'contributionMarginAfterCmvCents', agg.contribution_total,
      'contributionCoveredOrdersCount', agg.contribution_covered_count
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

REVOKE ALL ON FUNCTION public.apply_catalog_price(uuid, uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_catalog_price(uuid, uuid, uuid, jsonb) TO service_role;

REVOKE ALL ON FUNCTION public.evaluate_store_pricing_margin_alerts(uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.evaluate_store_pricing_margin_alerts(uuid, uuid, integer) TO service_role;

REVOKE ALL ON FUNCTION public.get_profitability_analytics(uuid, uuid, date, date, text, text, text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_profitability_analytics(uuid, uuid, date, date, text, text, text, integer, integer) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;

