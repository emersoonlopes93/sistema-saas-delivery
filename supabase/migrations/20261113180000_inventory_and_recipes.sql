BEGIN;

-- 1. Configuração opcional por loja para bloqueio quando saldo for insuficiente (padrão false para compatibilidade)
ALTER TABLE public.store_order_settings
  ADD COLUMN IF NOT EXISTS inventory_block_on_insufficient boolean NOT NULL DEFAULT false;

-- 2. Catálogo de ingredientes/insumos por empresa (tenant)
CREATE TABLE IF NOT EXISTS public.inventory_ingredients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(trim(name)) > 0),
  internal_code text NULL,
  unit text NOT NULL CHECK (unit IN ('g', 'kg', 'ml', 'l', 'unit')),
  unit_family text NOT NULL CHECK (unit_family IN ('mass', 'volume', 'unit')),
  unit_cost_cents bigint NOT NULL DEFAULT 0 CHECK (unit_cost_cents >= 0),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT inventory_ingredients_unit_family_chk CHECK (
    (unit IN ('g', 'kg') AND unit_family = 'mass')
    OR (unit IN ('ml', 'l') AND unit_family = 'volume')
    OR (unit = 'unit' AND unit_family = 'unit')
  )
);

CREATE INDEX IF NOT EXISTS inventory_ingredients_tenant_active_idx
  ON public.inventory_ingredients (tenant_id, active, name);

CREATE UNIQUE INDEX IF NOT EXISTS inventory_ingredients_tenant_code_uidx
  ON public.inventory_ingredients (tenant_id, lower(trim(internal_code)))
  WHERE internal_code IS NOT NULL AND char_length(trim(internal_code)) > 0;

-- 3. Saldos e estoque mínimo por unidade (store)
CREATE TABLE IF NOT EXISTS public.inventory_store_balances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  ingredient_id uuid NOT NULL REFERENCES public.inventory_ingredients(id) ON DELETE CASCADE,
  current_qty_milli bigint NOT NULL DEFAULT 0,
  min_qty_milli bigint NOT NULL DEFAULT 0 CHECK (min_qty_milli >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT inventory_store_balances_store_ingredient_uidx UNIQUE (store_id, ingredient_id)
);

CREATE INDEX IF NOT EXISTS inventory_store_balances_tenant_store_idx
  ON public.inventory_store_balances (tenant_id, store_id);

-- 4. Fichas técnicas vinculadas a variações de produto ou opções de adicionais
CREATE TABLE IF NOT EXISTS public.inventory_recipes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  target_type text NOT NULL CHECK (target_type IN ('variant', 'modifier_option')),
  variant_id uuid NULL REFERENCES public.catalog_variants(id) ON DELETE CASCADE,
  modifier_option_id uuid NULL REFERENCES public.catalog_modifier_options(id) ON DELETE CASCADE,
  notes text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT inventory_recipes_target_chk CHECK (
    (target_type = 'variant' AND variant_id IS NOT NULL AND modifier_option_id IS NULL)
    OR (target_type = 'modifier_option' AND modifier_option_id IS NOT NULL AND variant_id IS NULL)
  ),
  CONSTRAINT inventory_recipes_tenant_variant_uidx UNIQUE (tenant_id, variant_id),
  CONSTRAINT inventory_recipes_tenant_option_uidx UNIQUE (tenant_id, modifier_option_id)
);

CREATE TABLE IF NOT EXISTS public.inventory_recipe_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  recipe_id uuid NOT NULL REFERENCES public.inventory_recipes(id) ON DELETE CASCADE,
  ingredient_id uuid NOT NULL REFERENCES public.inventory_ingredients(id) ON DELETE RESTRICT,
  quantity_milli bigint NOT NULL CHECK (quantity_milli > 0),
  unit text NOT NULL CHECK (unit IN ('g', 'kg', 'ml', 'l', 'unit')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT inventory_recipe_items_recipe_ingredient_uidx UNIQUE (recipe_id, ingredient_id)
);

CREATE INDEX IF NOT EXISTS inventory_recipe_items_ingredient_idx
  ON public.inventory_recipe_items (tenant_id, ingredient_id);

-- 5. Histórico auditável de movimentações de estoque
CREATE TABLE IF NOT EXISTS public.inventory_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  ingredient_id uuid NOT NULL REFERENCES public.inventory_ingredients(id) ON DELETE RESTRICT,
  movement_type text NOT NULL CHECK (
    movement_type IN ('entry', 'adjustment', 'loss', 'manual_out', 'order_consumption', 'order_reversal')
  ),
  qty_delta_milli bigint NOT NULL,
  balance_after_milli bigint NOT NULL,
  unit_cost_cents bigint NULL CHECK (unit_cost_cents IS NULL OR unit_cost_cents >= 0),
  total_cost_cents bigint NULL CHECK (total_cost_cents IS NULL OR total_cost_cents >= 0),
  reason text NULL,
  order_id uuid NULL REFERENCES public.orders(id) ON DELETE SET NULL,
  actor_user_id uuid NULL,
  idempotency_key uuid NULL,
  request_hash text NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS inventory_movements_store_created_idx
  ON public.inventory_movements (tenant_id, store_id, created_at DESC);

CREATE INDEX IF NOT EXISTS inventory_movements_ingredient_created_idx
  ON public.inventory_movements (tenant_id, store_id, ingredient_id, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS inventory_movements_idempotency_uidx
  ON public.inventory_movements (tenant_id, store_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- 6. Registro idempotente de consumo por pedido (snapshot e garantia de baixa única)
CREATE TABLE IF NOT EXISTS public.order_inventory_consumptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('consumed', 'reversed')),
  consumed_at timestamptz NOT NULL DEFAULT now(),
  reversed_at timestamptz NULL,
  snapshot_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  total_cost_cents bigint NOT NULL DEFAULT 0 CHECK (total_cost_cents >= 0),
  CONSTRAINT order_inventory_consumptions_order_uidx UNIQUE (order_id)
);

CREATE INDEX IF NOT EXISTS order_inventory_consumptions_store_idx
  ON public.order_inventory_consumptions (tenant_id, store_id, consumed_at DESC);

-- 7. RLS multi-tenant
ALTER TABLE public.inventory_ingredients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_store_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_recipes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_recipe_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_inventory_consumptions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS inventory_ingredients_tenant_isolation ON public.inventory_ingredients;
CREATE POLICY inventory_ingredients_tenant_isolation ON public.inventory_ingredients
  USING (
    EXISTS (
      SELECT 1 FROM public.tenant_memberships tm
      WHERE tm.tenant_id = inventory_ingredients.tenant_id
        AND tm.user_id = auth.uid()
        AND tm.status = 'active'
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.tenant_memberships tm
      WHERE tm.tenant_id = inventory_ingredients.tenant_id
        AND tm.user_id = auth.uid()
        AND tm.status = 'active'
    )
  );

DROP POLICY IF EXISTS inventory_store_balances_tenant_isolation ON public.inventory_store_balances;
CREATE POLICY inventory_store_balances_tenant_isolation ON public.inventory_store_balances
  USING (
    EXISTS (
      SELECT 1 FROM public.tenant_memberships tm
      WHERE tm.tenant_id = inventory_store_balances.tenant_id
        AND tm.user_id = auth.uid()
        AND tm.status = 'active'
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.tenant_memberships tm
      WHERE tm.tenant_id = inventory_store_balances.tenant_id
        AND tm.user_id = auth.uid()
        AND tm.status = 'active'
    )
  );

DROP POLICY IF EXISTS inventory_recipes_tenant_isolation ON public.inventory_recipes;
CREATE POLICY inventory_recipes_tenant_isolation ON public.inventory_recipes
  USING (
    EXISTS (
      SELECT 1 FROM public.tenant_memberships tm
      WHERE tm.tenant_id = inventory_recipes.tenant_id
        AND tm.user_id = auth.uid()
        AND tm.status = 'active'
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.tenant_memberships tm
      WHERE tm.tenant_id = inventory_recipes.tenant_id
        AND tm.user_id = auth.uid()
        AND tm.status = 'active'
    )
  );

DROP POLICY IF EXISTS inventory_recipe_items_tenant_isolation ON public.inventory_recipe_items;
CREATE POLICY inventory_recipe_items_tenant_isolation ON public.inventory_recipe_items
  USING (
    EXISTS (
      SELECT 1 FROM public.tenant_memberships tm
      WHERE tm.tenant_id = inventory_recipe_items.tenant_id
        AND tm.user_id = auth.uid()
        AND tm.status = 'active'
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.tenant_memberships tm
      WHERE tm.tenant_id = inventory_recipe_items.tenant_id
        AND tm.user_id = auth.uid()
        AND tm.status = 'active'
    )
  );

DROP POLICY IF EXISTS inventory_movements_tenant_isolation ON public.inventory_movements;
CREATE POLICY inventory_movements_tenant_isolation ON public.inventory_movements
  USING (
    EXISTS (
      SELECT 1 FROM public.tenant_memberships tm
      WHERE tm.tenant_id = inventory_movements.tenant_id
        AND tm.user_id = auth.uid()
        AND tm.status = 'active'
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.tenant_memberships tm
      WHERE tm.tenant_id = inventory_movements.tenant_id
        AND tm.user_id = auth.uid()
        AND tm.status = 'active'
    )
  );

DROP POLICY IF EXISTS order_inventory_consumptions_tenant_isolation ON public.order_inventory_consumptions;
CREATE POLICY order_inventory_consumptions_tenant_isolation ON public.order_inventory_consumptions
  USING (
    EXISTS (
      SELECT 1 FROM public.tenant_memberships tm
      WHERE tm.tenant_id = order_inventory_consumptions.tenant_id
        AND tm.user_id = auth.uid()
        AND tm.status = 'active'
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.tenant_memberships tm
      WHERE tm.tenant_id = order_inventory_consumptions.tenant_id
        AND tm.user_id = auth.uid()
        AND tm.status = 'active'
    )
  );

-- 8. Helper de fator de unidade (em milésimos da unidade base canônica: mg, ul, milli-unit)
CREATE OR REPLACE FUNCTION public.inventory_unit_factor_milli(p_unit text)
RETURNS bigint
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
BEGIN
  CASE p_unit
    WHEN 'g' THEN RETURN 1000;
    WHEN 'kg' THEN RETURN 1000000;
    WHEN 'ml' THEN RETURN 1000;
    WHEN 'l' THEN RETURN 1000000;
    WHEN 'unit' THEN RETURN 1000;
    ELSE RAISE EXCEPTION 'invalid_inventory_unit' USING ERRCODE = 'P0001';
  END CASE;
END;
$$;

REVOKE ALL ON FUNCTION public.inventory_unit_factor_milli(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.inventory_unit_factor_milli(text) TO service_role;

-- 9. RPC transacional de movimentação manual de estoque (entrada, ajuste, perda, saída manual)
CREATE OR REPLACE FUNCTION public.record_inventory_movement(
  p_tenant_id uuid,
  p_store_id uuid,
  p_ingredient_id uuid,
  p_movement_type text,
  p_qty_delta_milli bigint,
  p_reason text DEFAULT NULL,
  p_unit_cost_cents bigint DEFAULT NULL,
  p_total_cost_cents bigint DEFAULT NULL,
  p_actor_user_id uuid DEFAULT NULL,
  p_idempotency_key uuid DEFAULT NULL,
  p_request_hash text DEFAULT NULL,
  p_min_qty_milli bigint DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ing public.inventory_ingredients%ROWTYPE;
  v_bal public.inventory_store_balances%ROWTYPE;
  v_existing public.inventory_movements%ROWTYPE;
  v_new_qty bigint;
  v_new_min_qty bigint;
  v_unit_factor bigint;
  v_eff_unit_cost bigint;
  v_eff_total_cost bigint;
  v_existing_value numeric;
  v_incoming_value numeric;
  v_total_qty_units numeric;
  v_new_avg_cost bigint;
  v_movement_id uuid;
  v_reason text := NULLIF(trim(COALESCE(p_reason, '')), '');
BEGIN
  IF p_movement_type NOT IN ('entry', 'adjustment', 'loss', 'manual_out') THEN
    RAISE EXCEPTION 'invalid_movement_type' USING ERRCODE = 'P0001';
  END IF;

  IF p_qty_delta_milli IS NULL OR p_qty_delta_milli = 0 THEN
    RAISE EXCEPTION 'invalid_movement_quantity' USING ERRCODE = 'P0001';
  END IF;

  IF p_movement_type = 'entry' AND p_qty_delta_milli <= 0 THEN
    RAISE EXCEPTION 'invalid_entry_quantity' USING ERRCODE = 'P0001';
  END IF;

  IF p_movement_type IN ('loss', 'manual_out') AND p_qty_delta_milli >= 0 THEN
    RAISE EXCEPTION 'invalid_outbound_quantity' USING ERRCODE = 'P0001';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(
      hashtext('inv_mov:' || p_tenant_id::text || ':' || p_store_id::text || ':' || p_idempotency_key::text)
    );

    SELECT * INTO v_existing
    FROM public.inventory_movements
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND idempotency_key = p_idempotency_key;

    IF FOUND THEN
      IF p_request_hash IS NOT NULL AND v_existing.request_hash IS NOT NULL AND v_existing.request_hash <> p_request_hash THEN
        RAISE EXCEPTION 'idempotency_key_reused' USING ERRCODE = 'P0001';
      END IF;

      RETURN jsonb_build_object(
        'movementId', v_existing.id,
        'ingredientId', v_existing.ingredient_id,
        'movementType', v_existing.movement_type,
        'qtyDeltaMilli', v_existing.qty_delta_milli,
        'balanceAfterMilli', v_existing.balance_after_milli,
        'unitCostCents', v_existing.unit_cost_cents,
        'totalCostCents', v_existing.total_cost_cents,
        'replayed', true
      );
    END IF;
  END IF;

  SELECT * INTO v_ing
  FROM public.inventory_ingredients
  WHERE id = p_ingredient_id
    AND tenant_id = p_tenant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ingredient_not_found' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.inventory_store_balances (
    tenant_id, store_id, ingredient_id, current_qty_milli, min_qty_milli
  ) VALUES (
    p_tenant_id, p_store_id, p_ingredient_id, 0, COALESCE(p_min_qty_milli, 0)
  )
  ON CONFLICT (store_id, ingredient_id) DO NOTHING;

  SELECT * INTO v_bal
  FROM public.inventory_store_balances
  WHERE store_id = p_store_id
    AND ingredient_id = p_ingredient_id
  FOR UPDATE;

  v_new_qty := v_bal.current_qty_milli + p_qty_delta_milli;
  v_new_min_qty := COALESCE(p_min_qty_milli, v_bal.min_qty_milli);

  v_unit_factor := public.inventory_unit_factor_milli(v_ing.unit);
  v_eff_unit_cost := p_unit_cost_cents;
  v_eff_total_cost := p_total_cost_cents;

  IF p_movement_type = 'entry' THEN
    IF v_eff_total_cost IS NULL AND v_eff_unit_cost IS NOT NULL THEN
      v_eff_total_cost := ROUND((p_qty_delta_milli::numeric * v_eff_unit_cost::numeric) / v_unit_factor::numeric)::bigint;
    ELSIF v_eff_unit_cost IS NULL AND v_eff_total_cost IS NOT NULL THEN
      v_eff_unit_cost := ROUND((v_eff_total_cost::numeric * v_unit_factor::numeric) / p_qty_delta_milli::numeric)::bigint;
    END IF;

    IF v_eff_unit_cost IS NOT NULL THEN
      IF v_bal.current_qty_milli > 0 THEN
        v_existing_value := (v_bal.current_qty_milli::numeric / v_unit_factor::numeric) * v_ing.unit_cost_cents::numeric;
        v_incoming_value := COALESCE(
          v_eff_total_cost::numeric,
          (p_qty_delta_milli::numeric / v_unit_factor::numeric) * v_eff_unit_cost::numeric
        );
        v_total_qty_units := (v_bal.current_qty_milli + p_qty_delta_milli)::numeric / v_unit_factor::numeric;
        v_new_avg_cost := GREATEST(0, ROUND((v_existing_value + v_incoming_value) / v_total_qty_units)::bigint);
      ELSE
        v_new_avg_cost := v_eff_unit_cost;
      END IF;

      UPDATE public.inventory_ingredients
      SET unit_cost_cents = v_new_avg_cost, updated_at = now()
      WHERE id = v_ing.id;
    END IF;
  END IF;

  UPDATE public.inventory_store_balances
  SET current_qty_milli = v_new_qty,
      min_qty_milli = v_new_min_qty,
      updated_at = now()
  WHERE id = v_bal.id;

  INSERT INTO public.inventory_movements (
    tenant_id, store_id, ingredient_id, movement_type,
    qty_delta_milli, balance_after_milli, unit_cost_cents, total_cost_cents,
    reason, actor_user_id, idempotency_key, request_hash
  ) VALUES (
    p_tenant_id, p_store_id, p_ingredient_id, p_movement_type,
    p_qty_delta_milli, v_new_qty, v_eff_unit_cost, v_eff_total_cost,
    v_reason, p_actor_user_id, p_idempotency_key, p_request_hash
  )
  RETURNING id INTO v_movement_id;

  RETURN jsonb_build_object(
    'movementId', v_movement_id,
    'ingredientId', p_ingredient_id,
    'movementType', p_movement_type,
    'qtyDeltaMilli', p_qty_delta_milli,
    'balanceAfterMilli', v_new_qty,
    'minQtyMilli', v_new_min_qty,
    'unitCostCents', v_eff_unit_cost,
    'totalCostCents', v_eff_total_cost,
    'replayed', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.record_inventory_movement(uuid, uuid, uuid, text, bigint, text, bigint, bigint, uuid, uuid, text, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_inventory_movement(uuid, uuid, uuid, text, bigint, text, bigint, bigint, uuid, uuid, text, bigint) TO service_role;

-- 10. Baixa automática e idempotente de estoque por pedido aceito/lançado
CREATE OR REPLACE FUNCTION public.apply_order_inventory_consumption(
  p_tenant_id uuid,
  p_store_id uuid,
  p_order_id uuid,
  p_actor_id uuid DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_block_on_insufficient boolean := false;
  v_row record;
  v_bal public.inventory_store_balances%ROWTYPE;
  v_new_qty bigint;
  v_unit_factor bigint;
  v_item_cost_cents bigint;
  v_total_cost_cents bigint := 0;
  v_snapshot jsonb := '[]'::jsonb;
  v_has_items boolean := false;
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.order_inventory_consumptions
    WHERE order_id = p_order_id
  ) THEN
    RETURN;
  END IF;

  SELECT COALESCE(sos.inventory_block_on_insufficient, false)
  INTO v_block_on_insufficient
  FROM public.store_order_settings sos
  WHERE sos.tenant_id = p_tenant_id
    AND sos.store_id = p_store_id;

  v_block_on_insufficient := COALESCE(v_block_on_insufficient, false);

  FOR v_row IN
    WITH required AS (
      SELECT
        ri.ingredient_id,
        SUM(oi.quantity::bigint * ri.quantity_milli)::bigint AS req_qty_milli
      FROM public.order_items oi
      JOIN public.inventory_recipes r
        ON r.tenant_id = p_tenant_id
       AND r.target_type = 'variant'
       AND r.variant_id = oi.variant_id
      JOIN public.inventory_recipe_items ri
        ON ri.recipe_id = r.id
      WHERE oi.order_id = p_order_id
        AND oi.tenant_id = p_tenant_id
        AND oi.variant_id IS NOT NULL
      GROUP BY ri.ingredient_id

      UNION ALL

      SELECT
        ri.ingredient_id,
        SUM(oi.quantity::bigint * COALESCE(oim.quantity, 1)::bigint * ri.quantity_milli)::bigint AS req_qty_milli
      FROM public.order_items oi
      JOIN public.order_item_modifiers oim
        ON oim.order_item_id = oi.id
       AND oim.tenant_id = p_tenant_id
      JOIN public.inventory_recipes r
        ON r.tenant_id = p_tenant_id
       AND r.target_type = 'modifier_option'
       AND r.modifier_option_id = oim.option_id
      JOIN public.inventory_recipe_items ri
        ON ri.recipe_id = r.id
      WHERE oi.order_id = p_order_id
        AND oi.tenant_id = p_tenant_id
        AND oim.option_id IS NOT NULL
      GROUP BY ri.ingredient_id
    )
    SELECT
      req.ingredient_id,
      SUM(req.req_qty_milli)::bigint AS total_qty_milli,
      ing.name AS ingredient_name,
      ing.unit AS ingredient_unit,
      ing.unit_cost_cents
    FROM required req
    JOIN public.inventory_ingredients ing
      ON ing.id = req.ingredient_id
     AND ing.tenant_id = p_tenant_id
    GROUP BY req.ingredient_id, ing.name, ing.unit, ing.unit_cost_cents
    HAVING SUM(req.req_qty_milli) > 0
    ORDER BY req.ingredient_id
  LOOP
    v_has_items := true;

    INSERT INTO public.inventory_store_balances (
      tenant_id, store_id, ingredient_id, current_qty_milli, min_qty_milli
    ) VALUES (
      p_tenant_id, p_store_id, v_row.ingredient_id, 0, 0
    )
    ON CONFLICT (store_id, ingredient_id) DO NOTHING;

    SELECT * INTO v_bal
    FROM public.inventory_store_balances
    WHERE store_id = p_store_id
      AND ingredient_id = v_row.ingredient_id
    FOR UPDATE;

    IF v_block_on_insufficient AND v_bal.current_qty_milli < v_row.total_qty_milli THEN
      RAISE EXCEPTION 'insufficient_inventory:%', v_row.ingredient_name USING ERRCODE = 'P0001';
    END IF;

    v_new_qty := v_bal.current_qty_milli - v_row.total_qty_milli;
    v_unit_factor := public.inventory_unit_factor_milli(v_row.ingredient_unit);
    v_item_cost_cents := ROUND((v_row.total_qty_milli::numeric * v_row.unit_cost_cents::numeric) / v_unit_factor::numeric)::bigint;
    v_total_cost_cents := v_total_cost_cents + v_item_cost_cents;

    UPDATE public.inventory_store_balances
    SET current_qty_milli = v_new_qty, updated_at = now()
    WHERE id = v_bal.id;

    INSERT INTO public.inventory_movements (
      tenant_id, store_id, ingredient_id, movement_type,
      qty_delta_milli, balance_after_milli, unit_cost_cents, total_cost_cents,
      reason, order_id, actor_user_id
    ) VALUES (
      p_tenant_id, p_store_id, v_row.ingredient_id, 'order_consumption',
      -v_row.total_qty_milli, v_new_qty, v_row.unit_cost_cents, v_item_cost_cents,
      'Baixa automática por confirmação do pedido', p_order_id, p_actor_id
    );

    v_snapshot := v_snapshot || jsonb_build_array(
      jsonb_build_object(
        'ingredientId', v_row.ingredient_id,
        'ingredientName', v_row.ingredient_name,
        'unit', v_row.ingredient_unit,
        'quantityMilli', v_row.total_qty_milli,
        'unitCostCents', v_row.unit_cost_cents,
        'totalCostCents', v_item_cost_cents
      )
    );
  END LOOP;

  IF v_has_items THEN
    INSERT INTO public.order_inventory_consumptions (
      tenant_id, store_id, order_id, status, consumed_at, snapshot_json, total_cost_cents
    ) VALUES (
      p_tenant_id, p_store_id, p_order_id, 'consumed', now(), v_snapshot, v_total_cost_cents
    );
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_order_inventory_consumption(uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_order_inventory_consumption(uuid, uuid, uuid, uuid) TO service_role;

-- 11. Estorno automático em cancelamento antes do preparo (status = accepted)
CREATE OR REPLACE FUNCTION public.reverse_order_inventory_consumption(
  p_tenant_id uuid,
  p_store_id uuid,
  p_order_id uuid,
  p_actor_id uuid DEFAULT NULL,
  p_reason text DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cons public.order_inventory_consumptions%ROWTYPE;
  v_item jsonb;
  v_ing_id uuid;
  v_qty_milli bigint;
  v_bal public.inventory_store_balances%ROWTYPE;
  v_new_qty bigint;
BEGIN
  SELECT * INTO v_cons
  FROM public.order_inventory_consumptions
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND order_id = p_order_id
  FOR UPDATE;

  IF NOT FOUND OR v_cons.status = 'reversed' THEN
    RETURN;
  END IF;

  FOR v_item IN
    SELECT elem
    FROM jsonb_array_elements(v_cons.snapshot_json) AS elem
    ORDER BY (elem->>'ingredientId')::uuid
  LOOP
    v_ing_id := (v_item->>'ingredientId')::uuid;
    v_qty_milli := (v_item->>'quantityMilli')::bigint;

    INSERT INTO public.inventory_store_balances (
      tenant_id, store_id, ingredient_id, current_qty_milli, min_qty_milli
    ) VALUES (
      p_tenant_id, p_store_id, v_ing_id, 0, 0
    )
    ON CONFLICT (store_id, ingredient_id) DO NOTHING;

    SELECT * INTO v_bal
    FROM public.inventory_store_balances
    WHERE store_id = p_store_id
      AND ingredient_id = v_ing_id
    FOR UPDATE;

    v_new_qty := v_bal.current_qty_milli + v_qty_milli;

    UPDATE public.inventory_store_balances
    SET current_qty_milli = v_new_qty, updated_at = now()
    WHERE id = v_bal.id;

    INSERT INTO public.inventory_movements (
      tenant_id, store_id, ingredient_id, movement_type,
      qty_delta_milli, balance_after_milli, unit_cost_cents, total_cost_cents,
      reason, order_id, actor_user_id
    ) VALUES (
      p_tenant_id, p_store_id, v_ing_id, 'order_reversal',
      v_qty_milli, v_new_qty, (v_item->>'unitCostCents')::bigint, (v_item->>'totalCostCents')::bigint,
      COALESCE(NULLIF(trim(COALESCE(p_reason, '')), ''), 'Estorno automático por cancelamento antes do preparo'),
      p_order_id, p_actor_id
    );
  END LOOP;

  UPDATE public.order_inventory_consumptions
  SET status = 'reversed', reversed_at = now()
  WHERE id = v_cons.id;
END;
$$;

REVOKE ALL ON FUNCTION public.reverse_order_inventory_consumption(uuid, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reverse_order_inventory_consumption(uuid, uuid, uuid, uuid, text) TO service_role;

-- 12. Integração atômica em transition_order_status (baixa ao aceitar, estorno ao cancelar de accepted)
CREATE OR REPLACE FUNCTION public.transition_order_status(
  p_tenant_id uuid,
  p_store_id uuid,
  p_order_id uuid,
  p_expected_status text,
  p_next_status text,
  p_actor_id uuid,
  p_reason text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_reason text := NULLIF(trim(p_reason), '');
BEGIN
  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id AND tenant_id = p_tenant_id AND store_id = p_store_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'order_not_found' USING ERRCODE = 'P0001';
  END IF;
  IF v_order.operational_status <> p_expected_status THEN
    RAISE SQLSTATE 'PT409' USING MESSAGE = 'stale_order_status';
  END IF;

  IF p_next_status = 'accepted' AND v_order.operational_status = 'pending' THEN NULL;
  ELSIF p_next_status = 'preparing' AND v_order.operational_status = 'accepted' THEN NULL;
  ELSIF p_next_status = 'ready' AND v_order.operational_status = 'preparing' THEN NULL;
  ELSIF p_next_status = 'dispatched' AND v_order.operational_status = 'ready' AND v_order.fulfillment_type = 'delivery' THEN NULL;
  ELSIF p_next_status = 'delivered' AND ((v_order.operational_status = 'ready' AND v_order.fulfillment_type = 'pickup') OR (v_order.operational_status = 'dispatched' AND v_order.fulfillment_type = 'delivery')) THEN NULL;
  ELSIF p_next_status = 'canceled' AND v_order.operational_status IN ('pending', 'accepted') AND v_reason IS NOT NULL THEN NULL;
  ELSE
    RAISE EXCEPTION 'invalid_order_transition' USING ERRCODE = 'P0001';
  END IF;

  IF p_next_status = 'accepted' AND v_order.operational_status = 'pending' THEN
    PERFORM public.apply_order_inventory_consumption(p_tenant_id, p_store_id, v_order.id, p_actor_id);
  END IF;

  IF p_next_status = 'canceled' THEN
    IF v_order.operational_status = 'accepted' THEN
      PERFORM public.reverse_order_inventory_consumption(p_tenant_id, p_store_id, v_order.id, p_actor_id, v_reason);
    END IF;

    IF v_order.payment_status = 'pending' THEN
      UPDATE public.orders
      SET operational_status = 'canceled', payment_status = 'canceled', updated_at = now()
      WHERE id = v_order.id AND operational_status = p_expected_status;

      INSERT INTO public.payment_records (
        tenant_id, order_id, method, status, amount_cents, created_at, updated_at
      ) VALUES (
        p_tenant_id, v_order.id, v_order.payment_method, 'canceled', v_order.total_cents, now(), now()
      )
      ON CONFLICT (tenant_id, order_id)
      DO UPDATE SET status = 'canceled', updated_at = now()
      WHERE public.payment_records.status = 'pending';

      INSERT INTO public.payment_events (
        tenant_id, store_id, order_id, action, method, amount_cents, performed_by_user_id, reason, created_at
      ) VALUES (
        p_tenant_id, p_store_id, v_order.id, 'cancel', v_order.payment_method, v_order.total_cents, p_actor_id, v_reason, now()
      );
    ELSE
      UPDATE public.orders
      SET operational_status = 'canceled', updated_at = now()
      WHERE id = v_order.id AND operational_status = p_expected_status;
    END IF;
  ELSE
    UPDATE public.orders SET operational_status = p_next_status, updated_at = now()
    WHERE id = v_order.id AND operational_status = p_expected_status;
  END IF;

  INSERT INTO public.order_status_history (tenant_id, order_id, previous_status, new_status, changed_by_user_id, source, reason)
  VALUES (p_tenant_id, v_order.id, v_order.operational_status, p_next_status, p_actor_id, 'store', v_reason);

  RETURN jsonb_build_object(
    'id', v_order.id,
    'operationalStatus', p_next_status,
    'previousStatus', v_order.operational_status,
    'updatedAt', now()
  );
END;
$$;

REVOKE ALL ON FUNCTION public.transition_order_status(uuid, uuid, uuid, text, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.transition_order_status(uuid, uuid, uuid, text, text, uuid, text) TO service_role;

-- 13. Integração atômica em create_pos_order (pedido já nasce accepted -> baixa imediata)
CREATE OR REPLACE FUNCTION public.create_pos_order(
  p_tenant_id uuid,
  p_store_id uuid,
  p_actor_id uuid,
  p_idempotency_key uuid,
  p_request_hash text,
  p_payload jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_existing public.orders%ROWTYPE;
  v_existing_event public.payment_events%ROWTYPE;
  v_settings public.store_order_settings%ROWTYPE;
  v_customer public.customers%ROWTYPE;
  v_cash_session public.cash_sessions%ROWTYPE;
  v_customer_id uuid := NULL;
  v_customer_name text;
  v_customer_phone text := NULL;
  v_order_id uuid;
  v_item_id uuid;
  v_number integer;
  v_item jsonb;
  v_modifier jsonb;
  v_subtotal integer := 0;
  v_total integer;
  v_payment_method text;
  v_payment_status text := 'pending';
  v_confirm_payment boolean := false;
  v_change_for_cents integer := NULL;
  v_change_cents integer := 0;
  v_cash_session_id uuid := NULL;
  v_proof_reference text;
  v_notes text;
  v_customer_id_raw text;
BEGIN
  IF p_tenant_id IS NULL OR p_store_id IS NULL OR p_actor_id IS NULL OR p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'invalid_pos_context' USING ERRCODE = 'P0001';
  END IF;

  IF p_request_hash !~ '^[0-9a-f]{64}$'
     OR jsonb_typeof(p_payload) <> 'object'
     OR jsonb_typeof(p_payload->'items') <> 'array'
     OR jsonb_array_length(p_payload->'items') NOT BETWEEN 1 AND 30 THEN
    RAISE EXCEPTION 'invalid_order_payload' USING ERRCODE = 'P0001';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtext('pos_order:' || p_tenant_id::text || ':' || p_store_id::text || ':' || p_idempotency_key::text)
  );

  SELECT * INTO v_existing
  FROM public.orders
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND idempotency_key = p_idempotency_key;

  IF FOUND THEN
    IF v_existing.request_hash <> p_request_hash THEN
      RAISE EXCEPTION 'idempotency_key_reused' USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO v_existing_event
    FROM public.payment_events
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND order_id = v_existing.id
      AND action = 'confirm'
    ORDER BY created_at DESC
    LIMIT 1;

    RETURN jsonb_build_object(
      'id', v_existing.id,
      'publicToken', v_existing.public_token,
      'orderNumber', v_existing.order_number,
      'source', v_existing.source,
      'fulfillmentType', v_existing.fulfillment_type,
      'customerId', v_existing.customer_id,
      'customerName', v_existing.customer_name,
      'subtotalCents', v_existing.subtotal_cents,
      'totalCents', v_existing.total_cents,
      'operationalStatus', v_existing.operational_status,
      'paymentMethod', v_existing.payment_method,
      'paymentStatus', v_existing.payment_status,
      'changeForCents', v_existing.change_for_cents,
      'changeCents', COALESCE(v_existing_event.change_cents, 0),
      'cashSessionId', v_existing_event.cash_session_id,
      'replayed', true
    );
  END IF;

  SELECT * INTO v_settings
  FROM public.store_order_settings
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'checkout_not_configured' USING ERRCODE = 'P0001';
  END IF;

  v_payment_method := p_payload->>'paymentMethod';
  IF v_payment_method NOT IN ('cash', 'card', 'pix') THEN
    RAISE EXCEPTION 'invalid_payment_method' USING ERRCODE = 'P0001';
  END IF;

  IF (v_payment_method = 'cash' AND NOT v_settings.cash_enabled)
     OR (v_payment_method = 'card' AND NOT v_settings.card_enabled)
     OR (v_payment_method = 'pix' AND NOT v_settings.pix_enabled) THEN
    RAISE EXCEPTION 'payment_method_not_available' USING ERRCODE = 'P0001';
  END IF;

  v_customer_id_raw := NULLIF(trim(COALESCE(p_payload->>'customerId', '')), '');
  IF v_customer_id_raw IS NOT NULL THEN
    SELECT * INTO v_customer
    FROM public.customers
    WHERE id = v_customer_id_raw::uuid
      AND tenant_id = p_tenant_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'customer_not_found' USING ERRCODE = 'P0001';
    END IF;

    v_customer_id := v_customer.id;
    v_customer_name := v_customer.name;
    v_customer_phone := v_customer.phone;
  ELSE
    v_customer_id := NULL;
    v_customer_name := COALESCE(NULLIF(trim(COALESCE(p_payload->>'customerName', '')), ''), 'Cliente Balcão');
    v_customer_phone := NULLIF(regexp_replace(COALESCE(p_payload->>'customerPhone', ''), '\D', '', 'g'), '');
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_payload->'items') LOOP
    IF COALESCE((v_item->>'quantity')::integer, 0) NOT BETWEEN 1 AND 50
       OR COALESCE((v_item->>'unitPriceCents')::integer, -1) < 0
       OR COALESCE((v_item->>'extrasCents')::integer, -1) < 0
       OR COALESCE((v_item->>'totalCents')::integer, -1) <> (v_item->>'quantity')::integer * ((v_item->>'unitPriceCents')::integer + (v_item->>'extrasCents')::integer) THEN
      RAISE EXCEPTION 'invalid_item_snapshot' USING ERRCODE = 'P0001';
    END IF;
    v_subtotal := v_subtotal + (v_item->>'totalCents')::integer;
  END LOOP;

  v_total := v_subtotal;
  v_confirm_payment := COALESCE((p_payload->>'confirmPayment')::boolean, false);
  v_proof_reference := NULLIF(trim(COALESCE(p_payload->>'proofReference', '')), '');
  v_notes := NULLIF(trim(COALESCE(p_payload->>'notes', '')), '');

  IF p_payload ? 'changeForCents' AND p_payload->>'changeForCents' IS NOT NULL THEN
    IF v_payment_method <> 'cash' THEN
      RAISE EXCEPTION 'invalid_change_payment_method' USING ERRCODE = 'P0001';
    END IF;
    v_change_for_cents := (p_payload->>'changeForCents')::integer;
    IF v_change_for_cents < v_total THEN
      RAISE EXCEPTION 'invalid_change_amount' USING ERRCODE = 'P0001';
    END IF;
    IF v_change_for_cents > v_total THEN
      v_change_cents := v_change_for_cents - v_total;
    END IF;
  END IF;

  IF v_confirm_payment THEN
    SELECT * INTO v_cash_session
    FROM public.cash_sessions
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND status = 'open'
    FOR UPDATE;

    IF FOUND THEN
      v_cash_session_id := v_cash_session.id;
    END IF;

    IF v_payment_method = 'cash' AND v_cash_session_id IS NULL THEN
      RAISE EXCEPTION 'cash_session_required' USING ERRCODE = 'P0001';
    END IF;

    v_payment_status := 'paid';
  ELSE
    v_payment_status := 'pending';
  END IF;

  INSERT INTO public.store_order_counters (tenant_id, store_id, next_number)
  VALUES (p_tenant_id, p_store_id, 1)
  ON CONFLICT (tenant_id, store_id)
  DO UPDATE SET next_number = public.store_order_counters.next_number + 1
  RETURNING next_number INTO v_number;

  INSERT INTO public.orders (
    tenant_id,
    store_id,
    customer_id,
    order_number,
    idempotency_key,
    request_hash,
    source,
    fulfillment_type,
    customer_name,
    customer_phone,
    subtotal_cents,
    delivery_fee_cents,
    discount_cents,
    total_cents,
    payment_method,
    payment_status,
    operational_status,
    change_for_cents,
    notes,
    created_by_user_id
  ) VALUES (
    p_tenant_id,
    p_store_id,
    v_customer_id,
    v_number,
    p_idempotency_key,
    p_request_hash,
    'pos',
    'pickup',
    v_customer_name,
    v_customer_phone,
    v_subtotal,
    0,
    0,
    v_total,
    v_payment_method,
    v_payment_status,
    'accepted',
    v_change_for_cents,
    v_notes,
    p_actor_id
  )
  RETURNING id INTO v_order_id;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_payload->'items') LOOP
    INSERT INTO public.order_items (
      tenant_id,
      order_id,
      product_id,
      product_name,
      variant_id,
      variant_name,
      quantity,
      unit_price_cents,
      extras_cents,
      total_cents,
      notes
    ) VALUES (
      p_tenant_id,
      v_order_id,
      (v_item->>'productId')::uuid,
      v_item->>'productName',
      (v_item->>'variantId')::uuid,
      v_item->>'variantName',
      (v_item->>'quantity')::integer,
      (v_item->>'unitPriceCents')::integer,
      (v_item->>'extrasCents')::integer,
      (v_item->>'totalCents')::integer,
      NULLIF(trim(COALESCE(v_item->>'notes', '')), '')
    )
    RETURNING id INTO v_item_id;

    FOR v_modifier IN SELECT value FROM jsonb_array_elements(COALESCE(v_item->'modifiers', '[]'::jsonb)) LOOP
      INSERT INTO public.order_item_modifiers (
        tenant_id,
        order_item_id,
        group_id,
        group_name,
        option_id,
        option_name,
        quantity,
        unit_price_cents,
        total_cents
      ) VALUES (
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

  -- Baixa automática atômica de estoque para pedido PDV (nasce accepted)
  PERFORM public.apply_order_inventory_consumption(p_tenant_id, p_store_id, v_order_id, p_actor_id);

  INSERT INTO public.order_status_history (
    tenant_id, order_id, previous_status, new_status, changed_by_user_id, source, reason
  ) VALUES (
    p_tenant_id, v_order_id, NULL, 'accepted', p_actor_id, 'store', 'Pedido lançado no PDV de balcão'
  );

  INSERT INTO public.payment_records (
    tenant_id, order_id, method, status, amount_cents
  ) VALUES (
    p_tenant_id, v_order_id, v_payment_method, v_payment_status, v_total
  );

  IF v_confirm_payment THEN
    INSERT INTO public.payment_events (
      tenant_id, store_id, order_id, cash_session_id,
      action, method, amount_cents, change_cents,
      performed_by_user_id, proof_reference, idempotency_key, created_at
    ) VALUES (
      p_tenant_id, p_store_id, v_order_id, v_cash_session_id,
      'confirm', v_payment_method, v_total, v_change_cents,
      p_actor_id, v_proof_reference, p_idempotency_key, now()
    );
  END IF;

  RETURN (
    SELECT jsonb_build_object(
      'id', id,
      'publicToken', public_token,
      'orderNumber', order_number,
      'source', source,
      'fulfillmentType', fulfillment_type,
      'customerId', customer_id,
      'customerName', customer_name,
      'subtotalCents', subtotal_cents,
      'totalCents', total_cents,
      'operationalStatus', operational_status,
      'paymentMethod', payment_method,
      'paymentStatus', payment_status,
      'changeForCents', change_for_cents,
      'changeCents', v_change_cents,
      'cashSessionId', v_cash_session_id,
      'replayed', false
    )
    FROM public.orders
    WHERE id = v_order_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_pos_order(uuid, uuid, uuid, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_pos_order(uuid, uuid, uuid, uuid, text, jsonb) TO service_role;

COMMIT;

