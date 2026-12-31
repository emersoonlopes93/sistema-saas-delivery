-- ============================================================================
-- Edição completa de pedidos próprios (PedeHub) — migration ADITIVA (#98).
--  * orders.commercial_version: controle de concorrência otimista (status, pagamento, totais, itens).
--  * order_revisions + find_order_edit_replay: histórico append-only e replay idempotente seguro.
--  * order_item_inventory_consumptions + retained_snapshot_json: proveniência histórica congelada
--    por item consumido (imune a mudanças posteriores de ficha técnica nos itens mantidos) e
--    separação estrita entre consumo ativo reversível e consumo retido em preparo/pronto (CMV).
--  * payment_charges_guard_order_snapshot: lock FOR UPDATE na mesma ordem + CAS de commercial_version
--    e conferência de valor antes de qualquer chamada externa ao provedor Pix.
--  * edit_order: operação atômica, autoritativa e idempotente (service_role).
-- Nenhum dado existente é reescrito. Não altera pedidos de marketplace nem ativa flags.
-- ============================================================================

-- 1. Versão comercial do pedido ------------------------------------------------
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS commercial_version bigint NOT NULL DEFAULT 1;

CREATE OR REPLACE FUNCTION public.orders_bump_commercial_version()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.commercial_version = OLD.commercial_version AND (
       NEW.operational_status IS DISTINCT FROM OLD.operational_status
    OR NEW.payment_status IS DISTINCT FROM OLD.payment_status
    OR NEW.payment_method IS DISTINCT FROM OLD.payment_method
    OR NEW.subtotal_cents IS DISTINCT FROM OLD.subtotal_cents
    OR NEW.delivery_fee_cents IS DISTINCT FROM OLD.delivery_fee_cents
    OR NEW.discount_cents IS DISTINCT FROM OLD.discount_cents
    OR NEW.total_cents IS DISTINCT FROM OLD.total_cents
    OR NEW.fulfillment_type IS DISTINCT FROM OLD.fulfillment_type
  ) THEN
    NEW.commercial_version := OLD.commercial_version + 1;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.orders_bump_commercial_version() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.orders_bump_commercial_version() TO service_role;

DROP TRIGGER IF EXISTS orders_bump_commercial_version ON public.orders;
CREATE TRIGGER orders_bump_commercial_version
  BEFORE UPDATE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.orders_bump_commercial_version();

-- 2. Impressão: gatilho próprio para pedido alterado ----------------------------
ALTER TABLE public.print_jobs DROP CONSTRAINT IF EXISTS print_jobs_trigger_source_check;
ALTER TABLE public.print_jobs ADD CONSTRAINT print_jobs_trigger_source_check
  CHECK (trigger_source = ANY (ARRAY['manual','auto_order_created','auto_order_accepted','auto_order_ready','auto_pos_order','auto_cash_close','reprint','order_edit']));

-- 3. Histórico de revisões (append-only) e replay idempotente -------------------
CREATE TABLE IF NOT EXISTS public.order_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  order_id uuid NOT NULL,
  revision_number integer NOT NULL CHECK (revision_number >= 1),
  idempotency_key uuid NOT NULL,
  request_hash text NOT NULL CHECK (length(request_hash) = 64),
  actor_user_id uuid,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  status_at_edit text NOT NULL,
  payment_status_at_edit text NOT NULL,
  version_before bigint NOT NULL,
  version_after bigint NOT NULL,
  previous_subtotal_cents integer NOT NULL,
  new_subtotal_cents integer NOT NULL,
  previous_total_cents integer NOT NULL,
  new_total_cents integer NOT NULL,
  difference_cents integer NOT NULL,
  previous_items jsonb NOT NULL,
  new_items jsonb NOT NULL,
  item_changes jsonb NOT NULL,
  inventory_adjustment jsonb NOT NULL DEFAULT '[]'::jsonb,
  payment_adjustment jsonb NOT NULL DEFAULT '{}'::jsonb,
  removed_attributions jsonb NOT NULL DEFAULT '[]'::jsonb,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, order_id, revision_number),
  UNIQUE (tenant_id, order_id, idempotency_key),
  FOREIGN KEY (tenant_id, store_id, order_id) REFERENCES public.orders(tenant_id, store_id, id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS order_revisions_order_idx ON public.order_revisions (tenant_id, store_id, order_id, revision_number DESC);

ALTER TABLE public.order_revisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.order_revisions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.order_revisions TO service_role;

CREATE OR REPLACE FUNCTION public.order_revisions_append_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'order_revisions_append_only' USING ERRCODE = 'P0001';
END;
$$;
REVOKE ALL ON FUNCTION public.order_revisions_append_only() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.order_revisions_append_only() TO service_role;

DROP TRIGGER IF EXISTS order_revisions_no_update ON public.order_revisions;
CREATE TRIGGER order_revisions_no_update BEFORE UPDATE OR DELETE ON public.order_revisions
  FOR EACH ROW EXECUTE FUNCTION public.order_revisions_append_only();

CREATE OR REPLACE FUNCTION public.find_order_edit_replay(
  p_tenant_id uuid,
  p_store_id uuid,
  p_order_id uuid,
  p_idempotency_key uuid,
  p_request_hash text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_rev public.order_revisions%ROWTYPE;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.orders
    WHERE id = p_order_id AND tenant_id = p_tenant_id AND store_id = p_store_id
  ) THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_rev
  FROM public.order_revisions
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND order_id = p_order_id
    AND idempotency_key = p_idempotency_key;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF v_rev.request_hash <> p_request_hash THEN
    RAISE EXCEPTION 'idempotency_key_reused' USING ERRCODE = 'P0001';
  END IF;

  RETURN v_rev.result || jsonb_build_object('replayed', true);
END;
$$;
REVOKE ALL ON FUNCTION public.find_order_edit_replay(uuid, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.find_order_edit_replay(uuid, uuid, uuid, uuid, text) TO service_role;

-- 4. Snapshot canônico dos itens (com complementos, combos e pizzas) ------------
CREATE OR REPLACE FUNCTION public.order_items_snapshot(p_tenant_id uuid, p_order_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', oi.id,
    'productId', oi.product_id,
    'productName', oi.product_name,
    'variantId', oi.variant_id,
    'variantName', oi.variant_name,
    'quantity', oi.quantity,
    'unitPriceCents', oi.unit_price_cents,
    'extrasCents', oi.extras_cents,
    'totalCents', oi.total_cents,
    'itemKind', oi.item_kind,
    'comboVersion', oi.combo_version,
    'pizzaVersion', oi.pizza_version,
    'notes', oi.notes,
    'composition', oi.composition_snapshot,
    'modifiers', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'groupId', m.group_id, 'groupName', m.group_name, 'optionId', m.option_id, 'optionName', m.option_name,
        'quantity', m.quantity, 'unitPriceCents', m.unit_price_cents, 'totalCents', m.total_cents
      ) ORDER BY m.created_at, m.id)
      FROM public.order_item_modifiers m
      WHERE m.tenant_id = oi.tenant_id AND m.order_item_id = oi.id
    ), '[]'::jsonb)
  ) ORDER BY oi.checkout_line_index NULLS LAST, oi.created_at, oi.id), '[]'::jsonb)
  FROM public.order_items oi
  WHERE oi.tenant_id = p_tenant_id AND oi.order_id = p_order_id;
$$;
REVOKE ALL ON FUNCTION public.order_items_snapshot(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.order_items_snapshot(uuid, uuid) TO service_role;

-- 5. Proteção transacional contra corrida entre edit_order e cobrança Pix -------
CREATE OR REPLACE FUNCTION public.payment_charges_guard_order_snapshot()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_payrec public.payment_records%ROWTYPE;
BEGIN
  SELECT * INTO v_order
  FROM public.orders
  WHERE tenant_id = NEW.tenant_id
    AND store_id = NEW.store_id
    AND id = NEW.order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'order_not_found' USING ERRCODE = 'P0001';
  END IF;

  IF NEW.status IN ('created', 'unknown') THEN
    IF v_order.operational_status = 'canceled'
       OR v_order.payment_status IN ('paid', 'canceled', 'refunded') THEN
      RAISE SQLSTATE 'PT409' USING MESSAGE = 'order_not_payable_for_charge';
    END IF;

    IF NEW.provider_request IS NOT NULL
       AND jsonb_typeof(NEW.provider_request) = 'object'
       AND (NEW.provider_request ? 'expectedOrderVersion')
       AND NULLIF(btrim(COALESCE(NEW.provider_request->>'expectedOrderVersion', '')), '') IS NOT NULL THEN
      IF (NEW.provider_request->>'expectedOrderVersion')::bigint <> v_order.commercial_version THEN
        RAISE SQLSTATE 'PT409' USING MESSAGE = 'stale_order_version_for_charge';
      END IF;
    END IF;

    IF NEW.gross_cents <> v_order.total_cents THEN
      RAISE SQLSTATE 'PT409' USING MESSAGE = 'order_amount_changed_before_charge';
    END IF;

    IF NEW.payment_record_id IS NOT NULL THEN
      SELECT * INTO v_payrec
      FROM public.payment_records
      WHERE tenant_id = NEW.tenant_id AND id = NEW.payment_record_id
      FOR UPDATE;
      IF FOUND AND (v_payrec.status <> 'pending' OR v_payrec.amount_cents <> v_order.total_cents) THEN
        RAISE SQLSTATE 'PT409' USING MESSAGE = 'payment_record_stale_for_charge';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.payment_charges_guard_order_snapshot() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.payment_charges_guard_order_snapshot() TO service_role;

DROP TRIGGER IF EXISTS payment_charges_guard_order_snapshot ON public.payment_charges;
CREATE TRIGGER payment_charges_guard_order_snapshot
  BEFORE INSERT ON public.payment_charges
  FOR EACH ROW EXECUTE FUNCTION public.payment_charges_guard_order_snapshot();
-- 6. Proveniência histórica de insumos por item e separação ativo vs retido -----
ALTER TABLE public.order_inventory_consumptions
  ADD COLUMN IF NOT EXISTS retained_snapshot_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS retained_cost_cents bigint NOT NULL DEFAULT 0 CHECK (retained_cost_cents >= 0);

CREATE TABLE IF NOT EXISTS public.order_item_inventory_consumptions (
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  order_id uuid NOT NULL,
  order_item_id uuid NOT NULL,
  quantity integer NOT NULL CHECK (quantity >= 1),
  consumed_quantity integer NOT NULL DEFAULT 0 CHECK (consumed_quantity >= 0),
  provenance_status text NOT NULL DEFAULT 'recorded' CHECK (provenance_status IN ('recorded', 'none', 'unknown')),
  requirements_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, order_id, order_item_id),
  FOREIGN KEY (tenant_id, store_id, order_id) REFERENCES public.orders(tenant_id, store_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS order_item_inventory_consumptions_order_idx
  ON public.order_item_inventory_consumptions (tenant_id, store_id, order_id);

ALTER TABLE public.order_item_inventory_consumptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.order_item_inventory_consumptions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.order_item_inventory_consumptions TO service_role;

CREATE OR REPLACE FUNCTION public.order_single_item_inventory_requirements(
  p_tenant_id uuid,
  p_store_id uuid,
  p_order_item_id uuid,
  p_override_qty integer DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_result jsonb;
BEGIN
  WITH target_item AS (
    SELECT oi.*, COALESCE(p_override_qty, oi.quantity)::bigint AS eff_qty
    FROM public.order_items oi
    WHERE oi.tenant_id = p_tenant_id AND oi.id = p_order_item_id
  ),
  required AS (
    SELECT ri.ingredient_id, SUM(oi.eff_qty * ri.quantity_milli) AS req_qty_milli
    FROM target_item oi
    JOIN public.inventory_recipes r ON r.tenant_id = p_tenant_id AND r.target_type = 'variant' AND r.variant_id = oi.variant_id
    JOIN public.inventory_expanded_recipe_items(p_tenant_id, p_store_id) ri ON ri.recipe_id = r.id
    WHERE oi.item_kind IN ('simple', 'pizza') AND oi.variant_id IS NOT NULL
    GROUP BY ri.ingredient_id
    UNION ALL
    SELECT ri.ingredient_id, SUM(oi.eff_qty * COALESCE(oim.quantity, 1)::bigint * ri.quantity_milli)
    FROM target_item oi
    JOIN public.order_item_modifiers oim ON oim.order_item_id = oi.id AND oim.tenant_id = p_tenant_id
    JOIN public.inventory_recipes r ON r.tenant_id = p_tenant_id AND r.target_type = 'modifier_option' AND r.modifier_option_id = oim.option_id
    JOIN public.inventory_expanded_recipe_items(p_tenant_id, p_store_id) ri ON ri.recipe_id = r.id
    WHERE oi.item_kind IN ('simple', 'pizza') AND oim.option_id IS NOT NULL
    GROUP BY ri.ingredient_id
    UNION ALL
    SELECT ri.ingredient_id, SUM(oi.eff_qty * ri.quantity_milli)
    FROM target_item oi
    CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(COALESCE(oi.composition_snapshot->'components', '[]'::jsonb)) AS comp
    JOIN public.inventory_recipes r ON r.tenant_id = p_tenant_id AND r.target_type = 'variant'
      AND public.mvp17_is_uuid(comp.value->>'variantId') AND r.variant_id = (comp.value->>'variantId')::uuid
    JOIN public.inventory_expanded_recipe_items(p_tenant_id, p_store_id) ri ON ri.recipe_id = r.id
    WHERE oi.item_kind = 'combo'
    GROUP BY ri.ingredient_id
    UNION ALL
    SELECT ri.ingredient_id, SUM(oi.eff_qty * COALESCE((m.value->>'quantity')::bigint, 1) * ri.quantity_milli)
    FROM target_item oi
    CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(COALESCE(oi.composition_snapshot->'components', '[]'::jsonb)) AS comp
    CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(COALESCE(comp.value->'modifiers', '[]'::jsonb)) AS m
    JOIN public.inventory_recipes r ON r.tenant_id = p_tenant_id AND r.target_type = 'modifier_option'
      AND public.mvp17_is_uuid(m.value->>'optionId') AND r.modifier_option_id = (m.value->>'optionId')::uuid
    JOIN public.inventory_expanded_recipe_items(p_tenant_id, p_store_id) ri ON ri.recipe_id = r.id
    WHERE oi.item_kind = 'combo'
    GROUP BY ri.ingredient_id
    UNION ALL
    SELECT ri.ingredient_id,
      SUM(oi.eff_qty::numeric * ri.quantity_milli * (flavor.value->>'numerator')::integer * (12 / (flavor.value->>'denominator')::integer)) / 12
    FROM target_item oi
    CROSS JOIN LATERAL jsonb_array_elements(oi.composition_snapshot->'flavors') flavor
    JOIN public.inventory_recipes r ON r.tenant_id = p_tenant_id AND r.target_type = 'variant'
      AND r.variant_id = (flavor.value->>'recipeVariantId')::uuid
    JOIN public.inventory_expanded_recipe_items(p_tenant_id, p_store_id) ri ON ri.recipe_id = r.id
    WHERE oi.item_kind = 'pizza'
    GROUP BY ri.ingredient_id
  ),
  grouped AS (
    SELECT req.ingredient_id,
           ROUND(SUM(req.req_qty_milli))::bigint AS total_qty_milli,
           ing.name AS ingredient_name,
           ing.unit AS ingredient_unit
    FROM required req
    JOIN public.inventory_ingredients ing ON ing.id = req.ingredient_id AND ing.tenant_id = p_tenant_id
    GROUP BY req.ingredient_id, ing.name, ing.unit
    HAVING ROUND(SUM(req.req_qty_milli)) > 0
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'ingredientId', g.ingredient_id,
    'ingredientName', g.ingredient_name,
    'unit', g.ingredient_unit,
    'quantityMilli', g.total_qty_milli
  ) ORDER BY g.ingredient_id), '[]'::jsonb)
  INTO v_result
  FROM grouped g;

  RETURN COALESCE(v_result, '[]'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION public.order_single_item_inventory_requirements(uuid, uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.order_single_item_inventory_requirements(uuid, uuid, uuid, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.capture_order_item_inventory_provenance()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_reconcile_mismatch boolean := false;
BEGIN
  IF current_setting('pedehub.skip_item_provenance_trigger', true) = 'true' THEN
    RETURN NEW;
  END IF;
  IF NEW.status <> 'consumed' THEN
    RETURN NEW;
  END IF;

  -- Calcula demanda racional exata (sem arredondamento prematuro por item) e concilia contra NEW.snapshot_json
  -- usando distribuição determinística de restos (Largest Remainder Method: rem_frac DESC, order_item_id ASC).
  WITH items AS (
    SELECT oi.*
    FROM public.order_items oi
    WHERE oi.tenant_id = NEW.tenant_id AND oi.order_id = NEW.order_id
  ),
  raw_demands AS (
    SELECT oi.id AS order_item_id, ri.ingredient_id, SUM(oi.quantity::numeric * ri.quantity_milli) AS exact_milli
    FROM items oi
    JOIN public.inventory_recipes r ON r.tenant_id = NEW.tenant_id AND r.target_type = 'variant' AND r.variant_id = oi.variant_id
    JOIN public.inventory_expanded_recipe_items(NEW.tenant_id, NEW.store_id) ri ON ri.recipe_id = r.id
    WHERE oi.item_kind IN ('simple', 'pizza') AND oi.variant_id IS NOT NULL
    GROUP BY oi.id, ri.ingredient_id
    UNION ALL
    SELECT oi.id AS order_item_id, ri.ingredient_id, SUM(oi.quantity::numeric * COALESCE(oim.quantity, 1)::numeric * ri.quantity_milli) AS exact_milli
    FROM items oi
    JOIN public.order_item_modifiers oim ON oim.order_item_id = oi.id AND oim.tenant_id = NEW.tenant_id
    JOIN public.inventory_recipes r ON r.tenant_id = NEW.tenant_id AND r.target_type = 'modifier_option' AND r.modifier_option_id = oim.option_id
    JOIN public.inventory_expanded_recipe_items(NEW.tenant_id, NEW.store_id) ri ON ri.recipe_id = r.id
    WHERE oi.item_kind IN ('simple', 'pizza') AND oim.option_id IS NOT NULL
    GROUP BY oi.id, ri.ingredient_id
    UNION ALL
    SELECT oi.id AS order_item_id, ri.ingredient_id, SUM(oi.quantity::numeric * ri.quantity_milli) AS exact_milli
    FROM items oi
    CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(COALESCE(oi.composition_snapshot->'components', '[]'::jsonb)) AS comp
    JOIN public.inventory_recipes r ON r.tenant_id = NEW.tenant_id AND r.target_type = 'variant'
      AND public.mvp17_is_uuid(comp.value->>'variantId') AND r.variant_id = (comp.value->>'variantId')::uuid
    JOIN public.inventory_expanded_recipe_items(NEW.tenant_id, NEW.store_id) ri ON ri.recipe_id = r.id
    WHERE oi.item_kind = 'combo'
    GROUP BY oi.id, ri.ingredient_id
    UNION ALL
    SELECT oi.id AS order_item_id, ri.ingredient_id, SUM(oi.quantity::numeric * COALESCE((m.value->>'quantity')::numeric, 1) * ri.quantity_milli) AS exact_milli
    FROM items oi
    CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(COALESCE(oi.composition_snapshot->'components', '[]'::jsonb)) AS comp
    CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(COALESCE(comp.value->'modifiers', '[]'::jsonb)) AS m
    JOIN public.inventory_recipes r ON r.tenant_id = NEW.tenant_id AND r.target_type = 'modifier_option'
      AND public.mvp17_is_uuid(m.value->>'optionId') AND r.modifier_option_id = (m.value->>'optionId')::uuid
    JOIN public.inventory_expanded_recipe_items(NEW.tenant_id, NEW.store_id) ri ON ri.recipe_id = r.id
    WHERE oi.item_kind = 'combo'
    GROUP BY oi.id, ri.ingredient_id
    UNION ALL
    SELECT oi.id AS order_item_id, ri.ingredient_id,
      SUM(oi.quantity::numeric * ri.quantity_milli * (flavor.value->>'numerator')::numeric * (12.0 / (flavor.value->>'denominator')::numeric)) / 12.0 AS exact_milli
    FROM items oi
    CROSS JOIN LATERAL jsonb_array_elements(oi.composition_snapshot->'flavors') flavor
    JOIN public.inventory_recipes r ON r.tenant_id = NEW.tenant_id AND r.target_type = 'variant'
      AND r.variant_id = (flavor.value->>'recipeVariantId')::uuid
    JOIN public.inventory_expanded_recipe_items(NEW.tenant_id, NEW.store_id) ri ON ri.recipe_id = r.id
    WHERE oi.item_kind = 'pizza'
    GROUP BY oi.id, ri.ingredient_id
  ),
  per_item_exact AS (
    SELECT rd.order_item_id, rd.ingredient_id, SUM(rd.exact_milli) AS exact_milli
    FROM raw_demands rd
    GROUP BY rd.order_item_id, rd.ingredient_id
    HAVING SUM(rd.exact_milli) > 0
  ),
  calc_sum AS (
    SELECT pie.ingredient_id,
           ROUND(SUM(pie.exact_milli))::bigint AS rounded_sum
    FROM per_item_exact pie
    GROUP BY pie.ingredient_id
    HAVING ROUND(SUM(pie.exact_milli)) > 0
  ),
  snap_sum AS (
    SELECT (e->>'ingredientId')::uuid AS ingredient_id,
           (e->>'quantityMilli')::bigint AS target_milli
    FROM jsonb_array_elements(COALESCE(NEW.snapshot_json, '[]'::jsonb)) e
  )
  SELECT EXISTS (
    SELECT 1 FROM calc_sum c FULL JOIN snap_sum s USING (ingredient_id)
    WHERE COALESCE(c.rounded_sum, 0) <> COALESCE(s.target_milli, 0)
  ) INTO v_reconcile_mismatch;

  IF v_reconcile_mismatch THEN
    -- Se não for possível provar a conservação exata contra o snapshot baixado, marca como 'unknown'
    -- para bloquear devolução/alteração insegura sem jamais fabricar histórico.
    INSERT INTO public.order_item_inventory_consumptions (
      tenant_id, store_id, order_id, order_item_id, quantity, consumed_quantity, provenance_status, requirements_json
    )
    SELECT NEW.tenant_id, NEW.store_id, NEW.order_id, oi.id, oi.quantity, 0, 'unknown', '[]'::jsonb
    FROM public.order_items oi
    WHERE oi.tenant_id = NEW.tenant_id AND oi.order_id = NEW.order_id
    ON CONFLICT (tenant_id, order_id, order_item_id) DO NOTHING;
    RETURN NEW;
  END IF;

  WITH items AS (
    SELECT oi.*
    FROM public.order_items oi
    WHERE oi.tenant_id = NEW.tenant_id AND oi.order_id = NEW.order_id
  ),
  raw_demands AS (
    SELECT oi.id AS order_item_id, ri.ingredient_id, SUM(oi.quantity::numeric * ri.quantity_milli) AS exact_milli
    FROM items oi
    JOIN public.inventory_recipes r ON r.tenant_id = NEW.tenant_id AND r.target_type = 'variant' AND r.variant_id = oi.variant_id
    JOIN public.inventory_expanded_recipe_items(NEW.tenant_id, NEW.store_id) ri ON ri.recipe_id = r.id
    WHERE oi.item_kind IN ('simple', 'pizza') AND oi.variant_id IS NOT NULL
    GROUP BY oi.id, ri.ingredient_id
    UNION ALL
    SELECT oi.id AS order_item_id, ri.ingredient_id, SUM(oi.quantity::numeric * COALESCE(oim.quantity, 1)::numeric * ri.quantity_milli) AS exact_milli
    FROM items oi
    JOIN public.order_item_modifiers oim ON oim.order_item_id = oi.id AND oim.tenant_id = NEW.tenant_id
    JOIN public.inventory_recipes r ON r.tenant_id = NEW.tenant_id AND r.target_type = 'modifier_option' AND r.modifier_option_id = oim.option_id
    JOIN public.inventory_expanded_recipe_items(NEW.tenant_id, NEW.store_id) ri ON ri.recipe_id = r.id
    WHERE oi.item_kind IN ('simple', 'pizza') AND oim.option_id IS NOT NULL
    GROUP BY oi.id, ri.ingredient_id
    UNION ALL
    SELECT oi.id AS order_item_id, ri.ingredient_id, SUM(oi.quantity::numeric * ri.quantity_milli) AS exact_milli
    FROM items oi
    CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(COALESCE(oi.composition_snapshot->'components', '[]'::jsonb)) AS comp
    JOIN public.inventory_recipes r ON r.tenant_id = NEW.tenant_id AND r.target_type = 'variant'
      AND public.mvp17_is_uuid(comp.value->>'variantId') AND r.variant_id = (comp.value->>'variantId')::uuid
    JOIN public.inventory_expanded_recipe_items(NEW.tenant_id, NEW.store_id) ri ON ri.recipe_id = r.id
    WHERE oi.item_kind = 'combo'
    GROUP BY oi.id, ri.ingredient_id
    UNION ALL
    SELECT oi.id AS order_item_id, ri.ingredient_id, SUM(oi.quantity::numeric * COALESCE((m.value->>'quantity')::numeric, 1) * ri.quantity_milli) AS exact_milli
    FROM items oi
    CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(COALESCE(oi.composition_snapshot->'components', '[]'::jsonb)) AS comp
    CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(COALESCE(comp.value->'modifiers', '[]'::jsonb)) AS m
    JOIN public.inventory_recipes r ON r.tenant_id = NEW.tenant_id AND r.target_type = 'modifier_option'
      AND public.mvp17_is_uuid(m.value->>'optionId') AND r.modifier_option_id = (m.value->>'optionId')::uuid
    JOIN public.inventory_expanded_recipe_items(NEW.tenant_id, NEW.store_id) ri ON ri.recipe_id = r.id
    WHERE oi.item_kind = 'combo'
    GROUP BY oi.id, ri.ingredient_id
    UNION ALL
    SELECT oi.id AS order_item_id, ri.ingredient_id,
      SUM(oi.quantity::numeric * ri.quantity_milli * (flavor.value->>'numerator')::numeric * (12.0 / (flavor.value->>'denominator')::numeric)) / 12.0 AS exact_milli
    FROM items oi
    CROSS JOIN LATERAL jsonb_array_elements(oi.composition_snapshot->'flavors') flavor
    JOIN public.inventory_recipes r ON r.tenant_id = NEW.tenant_id AND r.target_type = 'variant'
      AND r.variant_id = (flavor.value->>'recipeVariantId')::uuid
    JOIN public.inventory_expanded_recipe_items(NEW.tenant_id, NEW.store_id) ri ON ri.recipe_id = r.id
    WHERE oi.item_kind = 'pizza'
    GROUP BY oi.id, ri.ingredient_id
  ),
  per_item_exact AS (
    SELECT rd.order_item_id,
           rd.ingredient_id,
           SUM(rd.exact_milli) AS exact_milli,
           FLOOR(SUM(rd.exact_milli))::bigint AS floor_milli,
           SUM(rd.exact_milli) - FLOOR(SUM(rd.exact_milli)) AS rem_frac
    FROM raw_demands rd
    GROUP BY rd.order_item_id, rd.ingredient_id
    HAVING SUM(rd.exact_milli) > 0
  ),
  snap_sum AS (
    SELECT (e->>'ingredientId')::uuid AS ingredient_id,
           (e->>'quantityMilli')::bigint AS target_milli
    FROM jsonb_array_elements(COALESCE(NEW.snapshot_json, '[]'::jsonb)) e
  ),
  ranked AS (
    SELECT pie.order_item_id,
           pie.ingredient_id,
           pie.floor_milli,
           COALESCE(ss.target_milli, 0) - SUM(pie.floor_milli) OVER (PARTITION BY pie.ingredient_id) AS residual,
           ROW_NUMBER() OVER (PARTITION BY pie.ingredient_id ORDER BY pie.rem_frac DESC, pie.order_item_id ASC) AS rn
    FROM per_item_exact pie
    JOIN snap_sum ss ON ss.ingredient_id = pie.ingredient_id
  ),
  allocated AS (
    SELECT r.order_item_id,
           r.ingredient_id,
           ing.name AS ingredient_name,
           ing.unit AS ingredient_unit,
           (r.floor_milli + CASE WHEN r.rn <= GREATEST(r.residual, 0) THEN 1 ELSE 0 END)::bigint AS alloc_milli
    FROM ranked r
    JOIN public.inventory_ingredients ing ON ing.id = r.ingredient_id AND ing.tenant_id = NEW.tenant_id
    WHERE (r.floor_milli + CASE WHEN r.rn <= GREATEST(r.residual, 0) THEN 1 ELSE 0 END) > 0
  ),
  per_item_json AS (
    SELECT a.order_item_id,
           jsonb_agg(jsonb_build_object(
             'ingredientId', a.ingredient_id,
             'ingredientName', a.ingredient_name,
             'unit', a.ingredient_unit,
             'quantityMilli', a.alloc_milli
           ) ORDER BY a.ingredient_id) AS reqs
    FROM allocated a
    GROUP BY a.order_item_id
  )
  INSERT INTO public.order_item_inventory_consumptions (
    tenant_id, store_id, order_id, order_item_id, quantity, consumed_quantity, provenance_status, requirements_json
  )
  SELECT
    NEW.tenant_id,
    NEW.store_id,
    NEW.order_id,
    oi.id,
    oi.quantity,
    CASE WHEN pij.reqs IS NULL THEN 0 ELSE oi.quantity END,
    CASE WHEN pij.reqs IS NULL THEN 'none' ELSE 'recorded' END,
    COALESCE(pij.reqs, '[]'::jsonb)
  FROM public.order_items oi
  LEFT JOIN per_item_json pij ON pij.order_item_id = oi.id
  WHERE oi.tenant_id = NEW.tenant_id AND oi.order_id = NEW.order_id
  ON CONFLICT (tenant_id, order_id, order_item_id) DO NOTHING;

  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.capture_order_item_inventory_provenance() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.capture_order_item_inventory_provenance() TO service_role;

DROP TRIGGER IF EXISTS capture_order_item_inventory_provenance ON public.order_inventory_consumptions;
CREATE TRIGGER capture_order_item_inventory_provenance
  AFTER INSERT ON public.order_inventory_consumptions
  FOR EACH ROW EXECUTE FUNCTION public.capture_order_item_inventory_provenance();

CREATE OR REPLACE FUNCTION public.preserve_retained_cmv_on_reversal()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF OLD.status = 'consumed'
     AND NEW.status = 'reversed'
     AND jsonb_array_length(COALESCE(NEW.retained_snapshot_json, '[]'::jsonb)) > 0 THEN
    NEW.unrecoverable_on_cancel := true;
    NEW.total_cost_cents := COALESCE(NEW.retained_cost_cents, 0);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.preserve_retained_cmv_on_reversal() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.preserve_retained_cmv_on_reversal() TO service_role;

DROP TRIGGER IF EXISTS preserve_retained_cmv_on_reversal ON public.order_inventory_consumptions;
CREATE TRIGGER preserve_retained_cmv_on_reversal
  BEFORE UPDATE OF status ON public.order_inventory_consumptions
  FOR EACH ROW EXECUTE FUNCTION public.preserve_retained_cmv_on_reversal();

CREATE OR REPLACE FUNCTION public.order_edit_adjust_inventory_delta(
  p_tenant_id uuid,
  p_store_id uuid,
  p_order_id uuid,
  p_actor_id uuid,
  p_order_status text,
  p_revision integer,
  p_releases jsonb,
  p_additions jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cons public.order_inventory_consumptions%ROWTYPE;
  v_has_cons boolean := false;
  v_block boolean := false;
  v_row record;
  v_bal public.inventory_store_balances%ROWTYPE;
  v_step record;
  v_ver bigint;
  v_unit_factor bigint;
  v_act_qty bigint;
  v_act_cov bigint;
  v_act_val numeric;
  v_ret_qty bigint;
  v_ret_cov bigint;
  v_ret_val numeric;
  v_rel_qty bigint;
  v_add_qty bigint;
  v_net bigint;
  v_eff_rel bigint;
  v_move_cov bigint;
  v_move_val numeric;
  v_item_cost bigint;
  v_status text;
  v_active_snap jsonb := '[]'::jsonb;
  v_retained_snap jsonb := '[]'::jsonb;
  v_log jsonb := '[]'::jsonb;
  v_active_cost bigint := 0;
  v_retained_cost bigint := 0;
  v_known integer := 0;
  v_partial integer := 0;
  v_unknown integer := 0;
  v_elem jsonb;
  v_reason text := 'Ajuste por edição do pedido (revisão ' || p_revision || ')';
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('inv_order:' || p_order_id::text, 0));

  SELECT * INTO v_cons
  FROM public.order_inventory_consumptions
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND order_id = p_order_id
  FOR UPDATE;
  v_has_cons := FOUND;
  IF v_has_cons AND v_cons.status = 'reversed' THEN
    RETURN '[]'::jsonb;
  END IF;

  SELECT COALESCE(sos.inventory_block_on_insufficient, false) INTO v_block
  FROM public.store_order_settings sos
  WHERE sos.tenant_id = p_tenant_id AND sos.store_id = p_store_id;
  v_block := COALESCE(v_block, false);

  FOR v_row IN
    WITH rel AS (
      SELECT (e->>'ingredientId')::uuid AS ingredient_id,
             SUM((e->>'quantityMilli')::bigint)::bigint AS qty_milli,
             MAX(e->>'ingredientName') AS ingredient_name,
             MAX(e->>'unit') AS unit
      FROM jsonb_array_elements(COALESCE(p_releases, '[]'::jsonb)) e
      GROUP BY (e->>'ingredientId')::uuid
    ),
    add_req AS (
      SELECT (e->>'ingredientId')::uuid AS ingredient_id,
             SUM((e->>'quantityMilli')::bigint)::bigint AS qty_milli,
             MAX(e->>'ingredientName') AS ingredient_name,
             MAX(e->>'unit') AS unit
      FROM jsonb_array_elements(COALESCE(p_additions, '[]'::jsonb)) e
      GROUP BY (e->>'ingredientId')::uuid
    ),
    act AS (
      SELECT (e->>'ingredientId')::uuid AS ingredient_id, e AS elem
      FROM jsonb_array_elements(CASE WHEN v_has_cons THEN v_cons.snapshot_json ELSE '[]'::jsonb END) e
    ),
    ret AS (
      SELECT (e->>'ingredientId')::uuid AS ingredient_id, e AS elem
      FROM jsonb_array_elements(CASE WHEN v_has_cons THEN COALESCE(v_cons.retained_snapshot_json, '[]'::jsonb) ELSE '[]'::jsonb END) e
    ),
    all_ids AS (
      SELECT ingredient_id FROM rel
      UNION SELECT ingredient_id FROM add_req
      UNION SELECT ingredient_id FROM act
      UNION SELECT ingredient_id FROM ret
    )
    SELECT ids.ingredient_id,
           COALESCE(rel.qty_milli, 0) AS rel_qty,
           COALESCE(add_req.qty_milli, 0) AS add_qty,
           act.elem AS act_elem,
           ret.elem AS ret_elem,
           COALESCE(add_req.ingredient_name, rel.ingredient_name, act.elem->>'ingredientName', ret.elem->>'ingredientName', ing.name) AS ingredient_name,
           COALESCE(add_req.unit, rel.unit, act.elem->>'unit', ret.elem->>'unit', ing.unit) AS ingredient_unit
    FROM all_ids ids
    LEFT JOIN rel ON rel.ingredient_id = ids.ingredient_id
    LEFT JOIN add_req ON add_req.ingredient_id = ids.ingredient_id
    LEFT JOIN act ON act.ingredient_id = ids.ingredient_id
    LEFT JOIN ret ON ret.ingredient_id = ids.ingredient_id
    LEFT JOIN public.inventory_ingredients ing ON ing.tenant_id = p_tenant_id AND ing.id = ids.ingredient_id
    ORDER BY ids.ingredient_id
  LOOP
    v_act_qty := COALESCE((v_row.act_elem->>'quantityMilli')::bigint, 0);
    v_act_cov := COALESCE(NULLIF(v_row.act_elem->>'coveredQuantityMilli', '')::bigint, 0);
    v_act_val := COALESCE(NULLIF(v_row.act_elem->>'knownValueCents', '')::numeric, 0);

    v_ret_qty := COALESCE((v_row.ret_elem->>'quantityMilli')::bigint, 0);
    v_ret_cov := COALESCE(NULLIF(v_row.ret_elem->>'coveredQuantityMilli', '')::bigint, 0);
    v_ret_val := COALESCE(NULLIF(v_row.ret_elem->>'knownValueCents', '')::numeric, 0);

    v_rel_qty := v_row.rel_qty;
    v_add_qty := v_row.add_qty;
    v_unit_factor := public.inventory_unit_factor_milli(v_row.ingredient_unit);

    IF p_order_status = 'accepted' THEN
      v_net := v_add_qty - v_rel_qty;
      IF v_net > 0 THEN
        INSERT INTO public.inventory_store_balances (tenant_id, store_id, ingredient_id, current_qty_milli, min_qty_milli)
        VALUES (p_tenant_id, p_store_id, v_row.ingredient_id, 0, 0)
        ON CONFLICT (store_id, ingredient_id) DO NOTHING;
        SELECT * INTO v_bal FROM public.inventory_store_balances
        WHERE store_id = p_store_id AND ingredient_id = v_row.ingredient_id FOR UPDATE;

        IF v_block AND v_bal.current_qty_milli < v_net THEN
          RAISE EXCEPTION 'insufficient_inventory:%', v_row.ingredient_name USING ERRCODE = 'P0001';
        END IF;
        SELECT * INTO v_step FROM public.inventory_valuation_step(
          v_bal.current_qty_milli, v_bal.known_cost_qty_milli, v_bal.known_value_cents, -v_net, 0, 0);
        UPDATE public.inventory_store_balances
        SET current_qty_milli = v_step.new_qty, known_cost_qty_milli = v_step.new_known, known_value_cents = v_step.new_value,
            valuation_updated_at = now(), updated_at = now()
        WHERE id = v_bal.id RETURNING version INTO v_ver;

        v_item_cost := CASE WHEN v_step.covered_qty = 0 THEN NULL ELSE ROUND(v_step.value_moved)::bigint END;
        INSERT INTO public.inventory_movements (
          tenant_id, store_id, ingredient_id, movement_type, qty_delta_milli, balance_after_milli, unit_cost_cents, total_cost_cents,
          reason, order_id, actor_user_id, qty_before_milli, cost_status, value_delta_cents, value_after_cents, known_qty_after_milli,
          covered_qty_milli, source, balance_version
        ) VALUES (
          p_tenant_id, p_store_id, v_row.ingredient_id, 'order_consumption', -v_net, v_step.new_qty,
          CASE WHEN v_step.covered_qty = 0 THEN NULL ELSE ROUND(v_step.value_moved * v_unit_factor::numeric / v_step.covered_qty::numeric)::bigint END,
          v_item_cost, v_reason, p_order_id, p_actor_id, v_bal.current_qty_milli,
          CASE WHEN v_step.covered_qty = 0 THEN 'unknown' WHEN v_step.covered_qty < v_net OR v_bal.known_cost_qty_milli < v_bal.current_qty_milli THEN 'partial' ELSE 'known' END,
          -v_step.value_moved, v_step.new_value, v_step.new_known, v_step.covered_qty, 'order', v_ver
        );
        v_act_qty := v_act_qty + v_net;
        v_act_cov := v_act_cov + v_step.covered_qty;
        v_act_val := v_act_val + v_step.value_moved;
        v_log := v_log || jsonb_build_array(jsonb_build_object('ingredientId', v_row.ingredient_id, 'ingredientName', v_row.ingredient_name,
          'action', 'consume_extra', 'quantityMilli', v_net));
      ELSIF v_net < 0 THEN
        v_eff_rel := LEAST(v_act_qty, -v_net);
        IF v_eff_rel > 0 THEN
          INSERT INTO public.inventory_store_balances (tenant_id, store_id, ingredient_id, current_qty_milli, min_qty_milli)
          VALUES (p_tenant_id, p_store_id, v_row.ingredient_id, 0, 0)
          ON CONFLICT (store_id, ingredient_id) DO NOTHING;
          SELECT * INTO v_bal FROM public.inventory_store_balances
          WHERE store_id = p_store_id AND ingredient_id = v_row.ingredient_id FOR UPDATE;

          v_move_cov := CASE WHEN v_act_qty = 0 THEN 0 ELSE LEAST(v_act_cov, ROUND(v_act_cov::numeric * v_eff_rel / v_act_qty)::bigint) END;
          v_move_val := CASE WHEN v_act_qty = 0 OR v_move_cov = 0 THEN 0 ELSE v_act_val * v_eff_rel / v_act_qty END;

          SELECT * INTO v_step FROM public.inventory_valuation_step(
            v_bal.current_qty_milli, v_bal.known_cost_qty_milli, v_bal.known_value_cents, v_eff_rel, v_move_cov, v_move_val);
          UPDATE public.inventory_store_balances
          SET current_qty_milli = v_step.new_qty, known_cost_qty_milli = v_step.new_known, known_value_cents = v_step.new_value,
              valuation_updated_at = now(), updated_at = now()
          WHERE id = v_bal.id RETURNING version INTO v_ver;

          INSERT INTO public.inventory_movements (
            tenant_id, store_id, ingredient_id, movement_type, qty_delta_milli, balance_after_milli, unit_cost_cents, total_cost_cents,
            reason, order_id, actor_user_id, qty_before_milli, cost_status, value_delta_cents, value_after_cents, known_qty_after_milli,
            covered_qty_milli, source, balance_version
          ) VALUES (
            p_tenant_id, p_store_id, v_row.ingredient_id, 'order_reversal', v_eff_rel, v_step.new_qty,
            CASE WHEN v_move_cov = 0 THEN NULL ELSE ROUND(v_move_val * v_unit_factor::numeric / v_move_cov::numeric)::bigint END,
            CASE WHEN v_move_cov = 0 THEN NULL ELSE ROUND(v_move_val)::bigint END,
            v_reason, p_order_id, p_actor_id, v_bal.current_qty_milli,
            CASE WHEN v_move_cov = 0 THEN 'unknown' WHEN v_move_cov < v_eff_rel THEN 'partial' ELSE 'known' END,
            v_step.value_moved, v_step.new_value, v_step.new_known, v_step.covered_qty, 'order', v_ver
          );
          v_act_qty := GREATEST(v_act_qty - v_eff_rel, 0);
          v_act_cov := GREATEST(v_act_cov - v_move_cov, 0);
          v_act_val := GREATEST(v_act_val - v_move_val, 0);
          v_log := v_log || jsonb_build_array(jsonb_build_object('ingredientId', v_row.ingredient_id, 'ingredientName', v_row.ingredient_name,
            'action', 'return', 'quantityMilli', v_eff_rel));
        END IF;
      END IF;
    ELSE
      -- Produção já iniciada (preparing/ready):
      -- 1) reduções/remoções movem de ativo -> retido (NUNCA devolvem nem viram crédito);
      -- 2) adições/aumentos SEMPRE consomem estoque novo do saldo da loja.
      IF v_rel_qty > 0 THEN
        v_eff_rel := LEAST(v_act_qty, v_rel_qty);
        IF v_eff_rel > 0 THEN
          v_move_cov := CASE WHEN v_act_qty = 0 THEN 0 ELSE LEAST(v_act_cov, ROUND(v_act_cov::numeric * v_eff_rel / v_act_qty)::bigint) END;
          v_move_val := CASE WHEN v_act_qty = 0 OR v_move_cov = 0 THEN 0 ELSE v_act_val * v_eff_rel / v_act_qty END;
          v_act_qty := GREATEST(v_act_qty - v_eff_rel, 0);
          v_act_cov := GREATEST(v_act_cov - v_move_cov, 0);
          v_act_val := GREATEST(v_act_val - v_move_val, 0);
          v_ret_qty := v_ret_qty + v_eff_rel;
          v_ret_cov := v_ret_cov + v_move_cov;
          v_ret_val := v_ret_val + v_move_val;
          v_log := v_log || jsonb_build_array(jsonb_build_object('ingredientId', v_row.ingredient_id, 'ingredientName', v_row.ingredient_name,
            'action', 'retained_no_return', 'quantityMilli', v_eff_rel));
        END IF;
      END IF;

      IF v_add_qty > 0 THEN
        INSERT INTO public.inventory_store_balances (tenant_id, store_id, ingredient_id, current_qty_milli, min_qty_milli)
        VALUES (p_tenant_id, p_store_id, v_row.ingredient_id, 0, 0)
        ON CONFLICT (store_id, ingredient_id) DO NOTHING;
        SELECT * INTO v_bal FROM public.inventory_store_balances
        WHERE store_id = p_store_id AND ingredient_id = v_row.ingredient_id FOR UPDATE;

        IF v_block AND v_bal.current_qty_milli < v_add_qty THEN
          RAISE EXCEPTION 'insufficient_inventory:%', v_row.ingredient_name USING ERRCODE = 'P0001';
        END IF;
        SELECT * INTO v_step FROM public.inventory_valuation_step(
          v_bal.current_qty_milli, v_bal.known_cost_qty_milli, v_bal.known_value_cents, -v_add_qty, 0, 0);
        UPDATE public.inventory_store_balances
        SET current_qty_milli = v_step.new_qty, known_cost_qty_milli = v_step.new_known, known_value_cents = v_step.new_value,
            valuation_updated_at = now(), updated_at = now()
        WHERE id = v_bal.id RETURNING version INTO v_ver;

        v_item_cost := CASE WHEN v_step.covered_qty = 0 THEN NULL ELSE ROUND(v_step.value_moved)::bigint END;
        INSERT INTO public.inventory_movements (
          tenant_id, store_id, ingredient_id, movement_type, qty_delta_milli, balance_after_milli, unit_cost_cents, total_cost_cents,
          reason, order_id, actor_user_id, qty_before_milli, cost_status, value_delta_cents, value_after_cents, known_qty_after_milli,
          covered_qty_milli, source, balance_version
        ) VALUES (
          p_tenant_id, p_store_id, v_row.ingredient_id, 'order_consumption', -v_add_qty, v_step.new_qty,
          CASE WHEN v_step.covered_qty = 0 THEN NULL ELSE ROUND(v_step.value_moved * v_unit_factor::numeric / v_step.covered_qty::numeric)::bigint END,
          v_item_cost, v_reason, p_order_id, p_actor_id, v_bal.current_qty_milli,
          CASE WHEN v_step.covered_qty = 0 THEN 'unknown' WHEN v_step.covered_qty < v_add_qty OR v_bal.known_cost_qty_milli < v_bal.current_qty_milli THEN 'partial' ELSE 'known' END,
          -v_step.value_moved, v_step.new_value, v_step.new_known, v_step.covered_qty, 'order', v_ver
        );
        v_act_qty := v_act_qty + v_add_qty;
        v_act_cov := v_act_cov + v_step.covered_qty;
        v_act_val := v_act_val + v_step.value_moved;
        v_log := v_log || jsonb_build_array(jsonb_build_object('ingredientId', v_row.ingredient_id, 'ingredientName', v_row.ingredient_name,
          'action', 'consume_extra', 'quantityMilli', v_add_qty));
      END IF;
    END IF;

    IF v_act_qty > 0 THEN
      v_status := CASE WHEN v_act_cov = 0 THEN 'unknown' WHEN v_act_cov < v_act_qty THEN 'partial' ELSE 'known' END;
      v_active_snap := v_active_snap || jsonb_build_array(jsonb_build_object(
        'ingredientId', v_row.ingredient_id,
        'ingredientName', v_row.ingredient_name,
        'unit', v_row.ingredient_unit,
        'quantityMilli', v_act_qty,
        'unitCostCents', CASE WHEN v_act_cov = 0 THEN NULL ELSE ROUND(v_act_val * v_unit_factor::numeric / v_act_cov::numeric)::bigint END,
        'totalCostCents', CASE WHEN v_act_cov = 0 THEN NULL ELSE ROUND(v_act_val)::bigint END,
        'costStatus', v_status,
        'coveredQuantityMilli', v_act_cov,
        'knownValueCents', ROUND(v_act_val, 6)::text
      ));
      v_active_cost := v_active_cost + CASE WHEN v_act_cov = 0 THEN 0 ELSE ROUND(v_act_val)::bigint END;
    END IF;

    IF v_ret_qty > 0 THEN
      v_status := CASE WHEN v_ret_cov = 0 THEN 'unknown' WHEN v_ret_cov < v_ret_qty THEN 'partial' ELSE 'known' END;
      v_retained_snap := v_retained_snap || jsonb_build_array(jsonb_build_object(
        'ingredientId', v_row.ingredient_id,
        'ingredientName', v_row.ingredient_name,
        'unit', v_row.ingredient_unit,
        'quantityMilli', v_ret_qty,
        'unitCostCents', CASE WHEN v_ret_cov = 0 THEN NULL ELSE ROUND(v_ret_val * v_unit_factor::numeric / v_ret_cov::numeric)::bigint END,
        'totalCostCents', CASE WHEN v_ret_cov = 0 THEN NULL ELSE ROUND(v_ret_val)::bigint END,
        'costStatus', v_status,
        'coveredQuantityMilli', v_ret_cov,
        'knownValueCents', ROUND(v_ret_val, 6)::text
      ));
      v_retained_cost := v_retained_cost + CASE WHEN v_ret_cov = 0 THEN 0 ELSE ROUND(v_ret_val)::bigint END;
    END IF;

    IF (v_act_qty + v_ret_qty) > 0 THEN
      IF (v_act_cov + v_ret_cov) = 0 THEN
        v_unknown := v_unknown + 1;
      ELSIF (v_act_cov + v_ret_cov) < (v_act_qty + v_ret_qty) THEN
        v_partial := v_partial + 1;
      ELSE
        v_known := v_known + 1;
      END IF;
    END IF;
  END LOOP;

  IF v_has_cons THEN
    UPDATE public.order_inventory_consumptions
    SET snapshot_json = v_active_snap,
        retained_snapshot_json = v_retained_snap,
        retained_cost_cents = v_retained_cost,
        total_cost_cents = v_active_cost + v_retained_cost,
        cost_coverage = CASE
          WHEN (v_known + v_partial + v_unknown) = 0 THEN 'complete'
          WHEN v_unknown = 0 AND v_partial = 0 THEN 'complete'
          WHEN v_known = 0 AND v_partial = 0 THEN 'unavailable'
          ELSE 'partial'
        END,
        unknown_cost_items = v_unknown + v_partial
    WHERE id = v_cons.id;
  ELSIF (jsonb_array_length(v_active_snap) + jsonb_array_length(v_retained_snap)) > 0 THEN
    PERFORM set_config('pedehub.skip_item_provenance_trigger', 'true', true);
    INSERT INTO public.order_inventory_consumptions (
      tenant_id, store_id, order_id, status, consumed_at,
      snapshot_json, retained_snapshot_json, retained_cost_cents,
      total_cost_cents, cost_coverage, unknown_cost_items
    ) VALUES (
      p_tenant_id, p_store_id, p_order_id, 'consumed', now(),
      v_active_snap, v_retained_snap, v_retained_cost,
      v_active_cost + v_retained_cost,
      CASE
        WHEN v_unknown = 0 AND v_partial = 0 THEN 'complete'
        WHEN v_known = 0 AND v_partial = 0 THEN 'unavailable'
        ELSE 'partial'
      END,
      v_unknown + v_partial
    );
    PERFORM set_config('pedehub.skip_item_provenance_trigger', 'false', true);
  END IF;

  RETURN v_log;
END;
$$;
REVOKE ALL ON FUNCTION public.order_edit_adjust_inventory_delta(uuid, uuid, uuid, uuid, text, integer, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.order_edit_adjust_inventory_delta(uuid, uuid, uuid, uuid, text, integer, jsonb, jsonb) TO service_role;
-- 7. Operação central atômica de edição de pedidos -------------------------------
CREATE OR REPLACE FUNCTION public.edit_order(
  p_tenant_id uuid,
  p_store_id uuid,
  p_order_id uuid,
  p_actor_id uuid,
  p_idempotency_key uuid,
  p_request_hash text,
  p_expected_version bigint,
  p_expected_status text,
  p_reason text,
  p_payload jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_existing public.order_revisions%ROWTYPE;
  v_cons public.order_inventory_consumptions%ROWTYPE;
  v_oiic public.order_item_inventory_consumptions%ROWTYPE;
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_entries jsonb := COALESCE(p_payload->'items', '[]'::jsonb);
  v_entry jsonb;
  v_oi public.order_items%ROWTYPE;
  v_qty integer;
  v_notes text;
  v_keep_ids uuid[] := '{}';
  v_keeps jsonb := '[]'::jsonb;
  v_new_snaps jsonb := '[]'::jsonb;
  v_new_meta jsonb := '[]'::jsonb;
  v_resolved jsonb;
  v_item jsonb;
  v_idx integer;
  v_subtotal integer := 0;
  v_total integer;
  v_delta integer;
  v_prev_items jsonb;
  v_new_items jsonb;
  v_changes jsonb := '[]'::jsonb;
  v_removed_attr jsonb := '[]'::jsonb;
  v_payment_adj jsonb := '{}'::jsonb;
  v_inventory jsonb := '[]'::jsonb;
  v_releases jsonb := '[]'::jsonb;
  v_additions jsonb := '[]'::jsonb;
  v_inc_reqs jsonb;
  v_merged_reqs jsonb;
  v_inserted_ids uuid[] := '{}';
  v_revision integer;
  v_item_id uuid;
  v_modifier jsonb;
  v_line integer;
  v_old_json jsonb;
  v_replaced uuid;
  v_replaced_ids uuid[] := '{}';
  v_removed_ids uuid[];
  v_has_item_mutation boolean := false;
  v_has_any_cons boolean := false;
  v_cons_non_empty boolean := false;
  v_release_exceeds boolean := false;
  v_change_for integer;
  v_change_reset boolean := false;
  v_pending_alloc integer;
  v_version_after bigint;
  v_result jsonb;
  v_prev_total integer;
  v_prev_subtotal integer;
BEGIN
  -- 1. Serializa com transition_order_status, cancelamentos, confirm_order_payment, Pix e outras edições.
  SELECT * INTO v_order FROM public.orders
  WHERE id = p_order_id AND tenant_id = p_tenant_id AND store_id = p_store_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order_not_found' USING ERRCODE = 'P0001'; END IF;

  -- 2. Idempotência antes de validações mutáveis.
  SELECT * INTO v_existing FROM public.order_revisions
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND order_id = p_order_id AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.request_hash <> p_request_hash THEN
      RAISE EXCEPTION 'idempotency_key_reused' USING ERRCODE = 'P0001';
    END IF;
    RETURN v_existing.result || jsonb_build_object('replayed', true);
  END IF;

  IF v_reason IS NULL OR length(v_reason) < 3 OR length(v_reason) > 500 THEN
    RAISE EXCEPTION 'edit_reason_required' USING ERRCODE = 'P0001';
  END IF;
  IF jsonb_typeof(v_entries) <> 'array' OR jsonb_array_length(v_entries) NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'order_requires_items' USING ERRCODE = 'P0001';
  END IF;

  IF v_order.commercial_version <> p_expected_version OR v_order.operational_status <> p_expected_status THEN
    RAISE SQLSTATE 'PT409' USING MESSAGE = 'stale_order_version';
  END IF;

  -- 3. Elegibilidade operacional, logística e financeira.
  IF v_order.source NOT IN ('storefront', 'pos') OR v_order.external_provider IS NOT NULL OR v_order.external_order_id IS NOT NULL THEN
    RAISE EXCEPTION 'marketplace_order_not_editable' USING ERRCODE = 'P0001';
  END IF;
  IF v_order.operational_status NOT IN ('pending', 'accepted', 'preparing', 'ready') THEN
    RAISE EXCEPTION 'order_status_not_editable' USING ERRCODE = 'P0001';
  END IF;
  IF v_order.payment_status NOT IN ('pending', 'paid') THEN
    RAISE EXCEPTION 'order_payment_state_not_editable' USING ERRCODE = 'P0001';
  END IF;
  IF v_order.discount_cents > 0 OR v_order.coupon_id IS NOT NULL OR v_order.cashback_redeemed_cents > 0 OR v_order.points_redeemed > 0 THEN
    RAISE EXCEPTION 'discount_recalculation_unsupported' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.order_delivery_runs r
    WHERE r.tenant_id = p_tenant_id AND r.order_id = p_order_id
      AND r.state IN ('picked_up', 'en_route', 'at_destination', 'exception', 'delivered')
  ) THEN
    RAISE EXCEPTION 'delivery_already_in_progress' USING ERRCODE = 'P0001';
  END IF;

  -- Bloqueia qualquer edição enquanto uma criação de cobrança Pix estiver em trânsito (created/unknown).
  IF EXISTS (
    SELECT 1 FROM public.payment_charges c
    WHERE c.tenant_id = p_tenant_id AND c.order_id = p_order_id
      AND c.status IN ('created', 'unknown')
  ) THEN
    RAISE EXCEPTION 'payment_charge_active' USING ERRCODE = 'P0001';
  END IF;

  v_prev_total := v_order.total_cents;
  v_prev_subtotal := v_order.subtotal_cents;

  -- 4. Interpreta lista final desejada.
  FOR v_entry IN SELECT value FROM jsonb_array_elements(v_entries) LOOP
    IF v_entry->>'kind' = 'keep' THEN
      IF NOT public.mvp17_is_uuid(v_entry->>'orderItemId') THEN RAISE EXCEPTION 'invalid_edit_item' USING ERRCODE = 'P0001'; END IF;
      SELECT * INTO v_oi FROM public.order_items
      WHERE id = (v_entry->>'orderItemId')::uuid AND order_id = p_order_id AND tenant_id = p_tenant_id;
      IF NOT FOUND THEN RAISE EXCEPTION 'order_item_not_found' USING ERRCODE = 'P0001'; END IF;
      IF v_oi.id = ANY(v_keep_ids) THEN RAISE EXCEPTION 'duplicate_order_item' USING ERRCODE = 'P0001'; END IF;
      IF v_oi.is_unmapped OR v_oi.external_item_id IS NOT NULL OR v_oi.product_id IS NULL THEN
        RAISE EXCEPTION 'marketplace_order_not_editable' USING ERRCODE = 'P0001';
      END IF;
      v_qty := COALESCE((v_entry->>'quantity')::integer, 0);
      IF v_qty NOT BETWEEN 1 AND 50 THEN RAISE EXCEPTION 'invalid_item_quantity' USING ERRCODE = 'P0001'; END IF;
      IF v_qty <> v_oi.quantity THEN v_has_item_mutation := true; END IF;
      v_notes := CASE WHEN v_entry ? 'notes' THEN NULLIF(btrim(COALESCE(v_entry->>'notes', '')), '') ELSE v_oi.notes END;
      IF v_notes IS NOT NULL AND length(v_notes) > 500 THEN RAISE EXCEPTION 'invalid_item_notes' USING ERRCODE = 'P0001'; END IF;
      v_keep_ids := v_keep_ids || v_oi.id;
      v_keeps := v_keeps || jsonb_build_array(jsonb_build_object(
        'id', v_oi.id, 'oldQuantity', v_oi.quantity, 'quantity', v_qty, 'notes', v_notes
      ));
    ELSIF v_entry->>'kind' = 'new' THEN
      IF jsonb_typeof(v_entry->'snapshot') <> 'object' THEN RAISE EXCEPTION 'invalid_edit_item' USING ERRCODE = 'P0001'; END IF;
      v_has_item_mutation := true;
      v_replaced := NULL;
      IF NULLIF(v_entry->>'replacesOrderItemId', '') IS NOT NULL THEN
        IF NOT public.mvp17_is_uuid(v_entry->>'replacesOrderItemId') THEN RAISE EXCEPTION 'invalid_edit_item' USING ERRCODE = 'P0001'; END IF;
        v_replaced := (v_entry->>'replacesOrderItemId')::uuid;
        IF NOT EXISTS (SELECT 1 FROM public.order_items WHERE id = v_replaced AND order_id = p_order_id AND tenant_id = p_tenant_id) THEN
          RAISE EXCEPTION 'order_item_not_found' USING ERRCODE = 'P0001';
        END IF;
      END IF;
      v_new_snaps := v_new_snaps || jsonb_build_array(v_entry->'snapshot');
      v_new_meta := v_new_meta || jsonb_build_array(jsonb_build_object(
        'replaces', v_replaced,
        'notes', NULLIF(btrim(COALESCE(v_entry->'snapshot'->>'notes', '')), '')
      ));
    ELSE
      RAISE EXCEPTION 'invalid_edit_item' USING ERRCODE = 'P0001';
    END IF;
  END LOOP;

  FOR v_entry IN SELECT value FROM jsonb_array_elements(v_new_meta) LOOP
    IF v_entry->>'replaces' IS NOT NULL THEN
      IF (v_entry->>'replaces')::uuid = ANY(v_keep_ids) THEN RAISE EXCEPTION 'invalid_edit_item' USING ERRCODE = 'P0001'; END IF;
      v_replaced_ids := v_replaced_ids || (v_entry->>'replaces')::uuid;
    END IF;
  END LOOP;

  SELECT COALESCE(array_agg(id), '{}') INTO v_removed_ids
  FROM public.order_items
  WHERE order_id = p_order_id AND tenant_id = p_tenant_id AND NOT (id = ANY(v_keep_ids));
  IF cardinality(v_removed_ids) > 0 THEN v_has_item_mutation := true; END IF;

  -- 5. Itens novos: revalidação transacional autoritativa (inclusive combos e pizzas fracionadas).
  IF jsonb_array_length(v_new_snaps) > 0 THEN
    PERFORM public.lock_combo_rows(p_tenant_id, p_store_id, v_new_snaps);
    v_resolved := public.resolve_combo_order_items(p_tenant_id, p_store_id, v_new_snaps);
    IF jsonb_array_length(v_resolved) <> jsonb_array_length(v_new_snaps) THEN
      RAISE EXCEPTION 'invalid_item_snapshot' USING ERRCODE = 'P0001';
    END IF;
    FOR v_item IN SELECT value FROM jsonb_array_elements(v_resolved) LOOP
      IF COALESCE((v_item->>'quantity')::integer, 0) NOT BETWEEN 1 AND 50
         OR COALESCE((v_item->>'unitPriceCents')::integer, -1) < 0
         OR COALESCE((v_item->>'extrasCents')::integer, -1) < 0
         OR COALESCE((v_item->>'totalCents')::integer, -1) <> (v_item->>'quantity')::integer * ((v_item->>'unitPriceCents')::integer + (v_item->>'extrasCents')::integer) THEN
        RAISE EXCEPTION 'invalid_item_snapshot' USING ERRCODE = 'P0001';
      END IF;
      v_subtotal := v_subtotal + (v_item->>'totalCents')::integer;
    END LOOP;
  ELSE
    v_resolved := '[]'::jsonb;
  END IF;

  FOR v_entry IN SELECT value FROM jsonb_array_elements(v_keeps) LOOP
    SELECT * INTO v_oi FROM public.order_items WHERE id = (v_entry->>'id')::uuid AND tenant_id = p_tenant_id;
    v_subtotal := v_subtotal + (v_entry->>'quantity')::integer * (v_oi.unit_price_cents + v_oi.extras_cents);
  END LOOP;

  v_total := v_subtotal + v_order.delivery_fee_cents - v_order.discount_cents;
  IF v_total < 0 OR v_total > 100000000 THEN RAISE EXCEPTION 'price_overflow' USING ERRCODE = 'P0001'; END IF;
  IF (p_payload->>'expectedTotalCents') IS NULL OR (p_payload->>'expectedTotalCents')::integer <> v_total THEN
    RAISE EXCEPTION 'order_edit_price_changed' USING ERRCODE = 'P0001';
  END IF;
  v_delta := v_total - v_prev_total;

  -- 6. Proteções financeiras e cobranças online ativas.
  IF v_has_item_mutation AND EXISTS (
    SELECT 1 FROM public.payment_charges c
    WHERE c.tenant_id = p_tenant_id AND c.order_id = p_order_id
      AND c.status IN ('pending', 'confirmed', 'partially_refunded', 'quarantined')
  ) THEN
    RAISE EXCEPTION 'payment_charge_active' USING ERRCODE = 'P0001';
  END IF;

  IF v_delta <> 0 THEN
    IF v_total <= 0 THEN RAISE EXCEPTION 'order_total_must_be_positive' USING ERRCODE = 'P0001'; END IF;
    IF v_order.payment_status = 'paid' THEN
      RAISE EXCEPTION 'paid_order_difference_unsupported' USING ERRCODE = 'P0001';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.order_payment_allocations a
      WHERE a.tenant_id = p_tenant_id AND a.order_id = p_order_id AND a.status NOT IN ('pending', 'canceled')
    ) THEN
      RAISE EXCEPTION 'payment_allocation_settled' USING ERRCODE = 'P0001';
    END IF;
    SELECT count(*) INTO v_pending_alloc FROM public.order_payment_allocations a
    WHERE a.tenant_id = p_tenant_id AND a.order_id = p_order_id AND a.status = 'pending';
    IF v_pending_alloc > 1 THEN RAISE EXCEPTION 'payment_allocation_split' USING ERRCODE = 'P0001'; END IF;
    IF v_pending_alloc = 1 THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.order_payment_allocations a
        WHERE a.tenant_id = p_tenant_id AND a.order_id = p_order_id AND a.status = 'pending' AND a.amount_cents = v_prev_total
      ) THEN
        RAISE EXCEPTION 'payment_allocation_mismatch' USING ERRCODE = 'P0001';
      END IF;
      UPDATE public.order_payment_allocations SET amount_cents = v_total, updated_at = now()
      WHERE tenant_id = p_tenant_id AND order_id = p_order_id AND status = 'pending';
      v_payment_adj := v_payment_adj || jsonb_build_object('allocationUpdated', true);
    END IF;
    UPDATE public.payment_records SET amount_cents = v_total, updated_at = now()
    WHERE tenant_id = p_tenant_id AND order_id = p_order_id AND status = 'pending';
    v_payment_adj := v_payment_adj || jsonb_build_object('pendingAmountUpdatedTo', v_total);
  END IF;

  v_change_for := v_order.change_for_cents;
  IF v_order.payment_method = 'cash' AND v_change_for IS NOT NULL AND v_change_for < v_total THEN
    v_change_for := NULL;
    v_change_reset := true;
    v_payment_adj := v_payment_adj || jsonb_build_object('changeForReset', true, 'previousChangeForCents', v_order.change_for_cents);
  END IF;

  -- 7. Preparação de proveniência histórica de estoque ANTES de alterar order_items.
  -- Nunca fabrica histórico a partir de receitas atuais nem de igualdade de agregados.
  IF v_has_item_mutation AND v_order.operational_status IN ('accepted', 'preparing', 'ready') THEN
    SELECT * INTO v_cons FROM public.order_inventory_consumptions
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND order_id = p_order_id AND status = 'consumed';
    v_has_any_cons := FOUND;
    v_cons_non_empty := v_has_any_cons AND (
      jsonb_array_length(COALESCE(v_cons.snapshot_json, '[]'::jsonb)) > 0
      OR jsonb_array_length(COALESCE(v_cons.retained_snapshot_json, '[]'::jsonb)) > 0
    );

    IF NOT v_has_any_cons THEN
      -- Pedido aceito sem nenhuma baixa prévia: registra explicitamente 'none' para os itens existentes
      -- antes de qualquer possível INSERT em order_inventory_consumptions.
      INSERT INTO public.order_item_inventory_consumptions (
        tenant_id, store_id, order_id, order_item_id, quantity, consumed_quantity, provenance_status, requirements_json
      )
      SELECT p_tenant_id, p_store_id, p_order_id, oi.id, oi.quantity, 0, 'none', '[]'::jsonb
      FROM public.order_items oi
      WHERE oi.tenant_id = p_tenant_id AND oi.order_id = p_order_id
      ON CONFLICT (tenant_id, order_id, order_item_id) DO NOTHING;
    ELSIF v_cons_non_empty THEN
      -- Pedido com baixa prévia: nunca reconstrói por igualdade de agregado.
      -- Bloqueia remoção/substituição ou alteração de quantidade de qualquer item sem proveniência comprovável.
      IF cardinality(v_removed_ids) > 0 AND EXISTS (
        SELECT 1 FROM unnest(v_removed_ids) rid
        WHERE NOT EXISTS (
          SELECT 1 FROM public.order_item_inventory_consumptions oiic
          WHERE oiic.tenant_id = p_tenant_id AND oiic.order_id = p_order_id
            AND oiic.order_item_id = rid AND oiic.provenance_status IN ('recorded', 'none')
        )
      ) THEN
        RAISE EXCEPTION 'inventory_provenance_unavailable' USING ERRCODE = 'P0001';
      END IF;

      FOR v_entry IN SELECT value FROM jsonb_array_elements(v_keeps) LOOP
        IF (v_entry->>'quantity')::integer <> (v_entry->>'oldQuantity')::integer THEN
          IF NOT EXISTS (
            SELECT 1 FROM public.order_item_inventory_consumptions oiic
            WHERE oiic.tenant_id = p_tenant_id AND oiic.order_id = p_order_id
              AND oiic.order_item_id = (v_entry->>'id')::uuid AND oiic.provenance_status IN ('recorded', 'none')
          ) THEN
            RAISE EXCEPTION 'inventory_provenance_unavailable' USING ERRCODE = 'P0001';
          END IF;
        END IF;
      END LOOP;
    END IF;

    -- Liberações a partir da proveniência comprovada dos itens removidos/substituídos.
    IF cardinality(v_removed_ids) > 0 THEN
      SELECT COALESCE(jsonb_agg(e), '[]'::jsonb) INTO v_inc_reqs
      FROM public.order_item_inventory_consumptions oiic,
           LATERAL jsonb_array_elements(oiic.requirements_json) e
      WHERE oiic.tenant_id = p_tenant_id AND oiic.order_id = p_order_id
        AND oiic.order_item_id = ANY(v_removed_ids)
        AND oiic.provenance_status = 'recorded';
      v_releases := v_releases || COALESCE(v_inc_reqs, '[]'::jsonb);

      DELETE FROM public.order_item_inventory_consumptions
      WHERE tenant_id = p_tenant_id AND order_id = p_order_id AND order_item_id = ANY(v_removed_ids);
    END IF;

    -- Liberações proporcionais da proveniência congelada nos itens mantidos que reduziram quantidade.
    FOR v_entry IN SELECT value FROM jsonb_array_elements(v_keeps) LOOP
      IF (v_entry->>'quantity')::integer < (v_entry->>'oldQuantity')::integer THEN
        SELECT * INTO v_oiic FROM public.order_item_inventory_consumptions
        WHERE tenant_id = p_tenant_id AND order_id = p_order_id AND order_item_id = (v_entry->>'id')::uuid
        FOR UPDATE;
        IF FOUND THEN
          IF v_oiic.provenance_status = 'unknown' THEN
            RAISE EXCEPTION 'inventory_provenance_unavailable' USING ERRCODE = 'P0001';
          ELSIF v_oiic.provenance_status = 'recorded' AND v_oiic.consumed_quantity > 0 THEN
            IF v_oiic.consumed_quantity < v_oiic.quantity THEN
              RAISE EXCEPTION 'inventory_provenance_unavailable' USING ERRCODE = 'P0001';
            END IF;
            WITH split AS (
              SELECT e->>'ingredientId' AS ing_id,
                     e->>'ingredientName' AS ing_name,
                     e->>'unit' AS ing_unit,
                     (e->>'quantityMilli')::bigint AS old_milli,
                     ROUND((e->>'quantityMilli')::numeric * ((v_entry->>'oldQuantity')::integer - (v_entry->>'quantity')::integer) / (v_entry->>'oldQuantity')::integer)::bigint AS rel_milli
              FROM jsonb_array_elements(v_oiic.requirements_json) e
            )
            SELECT
              COALESCE(jsonb_agg(jsonb_build_object('ingredientId', ing_id, 'ingredientName', ing_name, 'unit', ing_unit, 'quantityMilli', rel_milli)) FILTER (WHERE rel_milli > 0), '[]'::jsonb),
              COALESCE(jsonb_agg(jsonb_build_object('ingredientId', ing_id, 'ingredientName', ing_name, 'unit', ing_unit, 'quantityMilli', GREATEST(old_milli - rel_milli, 0))) FILTER (WHERE old_milli - rel_milli > 0), '[]'::jsonb)
            INTO v_inc_reqs, v_merged_reqs
            FROM split;

            v_releases := v_releases || COALESCE(v_inc_reqs, '[]'::jsonb);
            UPDATE public.order_item_inventory_consumptions
            SET quantity = (v_entry->>'quantity')::integer,
                consumed_quantity = (v_entry->>'quantity')::integer,
                requirements_json = COALESCE(v_merged_reqs, '[]'::jsonb),
                updated_at = now()
            WHERE tenant_id = p_tenant_id AND order_id = p_order_id AND order_item_id = v_oiic.order_item_id;
          ELSE
            UPDATE public.order_item_inventory_consumptions
            SET quantity = (v_entry->>'quantity')::integer,
                updated_at = now()
            WHERE tenant_id = p_tenant_id AND order_id = p_order_id AND order_item_id = v_oiic.order_item_id;
          END IF;
        END IF;
      END IF;
    END LOOP;

    -- Invariante: devolução solicitada jamais pode exceder o consumo ativo registrado no snapshot.
    IF v_has_any_cons AND jsonb_array_length(v_releases) > 0 THEN
      WITH rel_sum AS (
        SELECT (e->>'ingredientId')::uuid AS ingredient_id, SUM((e->>'quantityMilli')::bigint)::bigint AS qty_milli
        FROM jsonb_array_elements(v_releases) e
        GROUP BY (e->>'ingredientId')::uuid
      ),
      act_sum AS (
        SELECT (e->>'ingredientId')::uuid AS ingredient_id, (e->>'quantityMilli')::bigint AS qty_milli
        FROM jsonb_array_elements(COALESCE(v_cons.snapshot_json, '[]'::jsonb)) e
      )
      SELECT EXISTS (
        SELECT 1 FROM rel_sum r LEFT JOIN act_sum a USING (ingredient_id)
        WHERE r.qty_milli > COALESCE(a.qty_milli, 0)
      ) INTO v_release_exceeds;
      IF v_release_exceeds THEN
        RAISE EXCEPTION 'inventory_provenance_unavailable' USING ERRCODE = 'P0001';
      END IF;
    END IF;
  END IF;

  v_prev_items := public.order_items_snapshot(p_tenant_id, p_order_id);
  SELECT COALESCE(max(revision_number), 0) + 1 INTO v_revision FROM public.order_revisions
  WHERE tenant_id = p_tenant_id AND order_id = p_order_id;

  -- 8. Registro estruturado das mudanças.
  FOR v_entry IN SELECT value FROM jsonb_array_elements(v_keeps) LOOP
    SELECT e INTO v_old_json FROM jsonb_array_elements(v_prev_items) e WHERE e->>'id' = v_entry->>'id';
    IF (v_old_json->>'quantity')::integer <> (v_entry->>'quantity')::integer
       OR COALESCE(v_old_json->>'notes', '') <> COALESCE(v_entry->>'notes', '') THEN
      v_changes := v_changes || jsonb_build_array(jsonb_build_object(
        'type', CASE WHEN (v_old_json->>'quantity')::integer <> (v_entry->>'quantity')::integer THEN 'quantity_changed' ELSE 'notes_changed' END,
        'orderItemId', v_entry->>'id', 'productName', v_old_json->>'productName', 'variantName', v_old_json->>'variantName',
        'fromQuantity', (v_old_json->>'quantity')::integer, 'toQuantity', (v_entry->>'quantity')::integer,
        'fromNotes', v_old_json->>'notes', 'toNotes', v_entry->>'notes'));
    END IF;
  END LOOP;
  FOR v_old_json IN SELECT e FROM jsonb_array_elements(v_prev_items) e LOOP
    IF NOT ((v_old_json->>'id')::uuid = ANY(v_keep_ids)) AND NOT ((v_old_json->>'id')::uuid = ANY(v_replaced_ids)) THEN
      v_changes := v_changes || jsonb_build_array(jsonb_build_object('type', 'removed', 'orderItemId', v_old_json->>'id',
        'productName', v_old_json->>'productName', 'variantName', v_old_json->>'variantName',
        'quantity', (v_old_json->>'quantity')::integer, 'totalCents', (v_old_json->>'totalCents')::integer));
    END IF;
  END LOOP;
  v_idx := 0;
  FOR v_item IN SELECT value FROM jsonb_array_elements(v_resolved) LOOP
    v_entry := v_new_meta->v_idx;
    IF v_entry->>'replaces' IS NOT NULL THEN
      SELECT e INTO v_old_json FROM jsonb_array_elements(v_prev_items) e WHERE e->>'id' = v_entry->>'replaces';
      v_changes := v_changes || jsonb_build_array(jsonb_build_object('type', 'replaced', 'orderItemId', v_entry->>'replaces',
        'fromProductName', v_old_json->>'productName', 'fromVariantName', v_old_json->>'variantName',
        'fromQuantity', (v_old_json->>'quantity')::integer, 'fromTotalCents', (v_old_json->>'totalCents')::integer,
        'toProductName', v_item->>'productName', 'toVariantName', v_item->>'variantName',
        'toQuantity', (v_item->>'quantity')::integer, 'toTotalCents', (v_item->>'totalCents')::integer));
    ELSE
      v_changes := v_changes || jsonb_build_array(jsonb_build_object('type', 'added', 'productName', v_item->>'productName',
        'variantName', v_item->>'variantName', 'quantity', (v_item->>'quantity')::integer, 'totalCents', (v_item->>'totalCents')::integer));
    END IF;
    v_idx := v_idx + 1;
  END LOOP;

  -- 9. Mutação dos itens.
  IF cardinality(v_removed_ids) > 0 THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(a)), '[]'::jsonb) INTO v_removed_attr
    FROM public.conversion_order_attributions a WHERE a.tenant_id = p_tenant_id AND a.order_item_id = ANY(v_removed_ids);
    DELETE FROM public.conversion_order_attributions WHERE tenant_id = p_tenant_id AND order_item_id = ANY(v_removed_ids);
    DELETE FROM public.order_item_modifiers WHERE tenant_id = p_tenant_id AND order_item_id = ANY(v_removed_ids);
    DELETE FROM public.order_items WHERE tenant_id = p_tenant_id AND id = ANY(v_removed_ids);
  END IF;

  FOR v_entry IN SELECT value FROM jsonb_array_elements(v_keeps) LOOP
    UPDATE public.order_items oi
    SET quantity = (v_entry->>'quantity')::integer,
        total_cents = (v_entry->>'quantity')::integer * (oi.unit_price_cents + oi.extras_cents),
        notes = v_entry->>'notes'
    WHERE oi.id = (v_entry->>'id')::uuid AND oi.tenant_id = p_tenant_id
      AND (oi.quantity <> (v_entry->>'quantity')::integer OR COALESCE(oi.notes, '') <> COALESCE(v_entry->>'notes', ''));
  END LOOP;

  SELECT COALESCE(max(checkout_line_index), -1) + 1 INTO v_line FROM public.order_items WHERE order_id = p_order_id AND tenant_id = p_tenant_id;
  v_idx := 0;
  FOR v_item IN SELECT value FROM jsonb_array_elements(v_resolved) LOOP
    v_entry := v_new_meta->v_idx;
    INSERT INTO public.order_items (tenant_id, order_id, product_id, product_name, variant_id, variant_name, quantity, unit_price_cents, extras_cents, total_cents,
      item_kind, combo_version, composition_snapshot, composition_hash, checkout_line_index, pizza_version, notes)
    VALUES (
      p_tenant_id, p_order_id, (v_item->>'productId')::uuid, v_item->>'productName',
      (v_item->>'variantId')::uuid, v_item->>'variantName', (v_item->>'quantity')::integer,
      (v_item->>'unitPriceCents')::integer, (v_item->>'extrasCents')::integer, (v_item->>'totalCents')::integer,
      COALESCE(v_item->>'itemKind', 'simple'), (v_item->>'comboVersion')::integer, v_item->'composition', v_item->>'compositionHash',
      v_line, (v_item->>'pizzaVersion')::integer,
      COALESCE(NULLIF(btrim(COALESCE(v_item->>'notes', '')), ''), NULLIF(btrim(COALESCE(v_entry->>'notes', '')), ''))
    ) RETURNING id INTO v_item_id;
    v_inserted_ids := v_inserted_ids || v_item_id;
    v_line := v_line + 1;
    v_idx := v_idx + 1;
    FOR v_modifier IN SELECT value FROM jsonb_array_elements(COALESCE(v_item->'modifiers', '[]'::jsonb)) LOOP
      INSERT INTO public.order_item_modifiers (tenant_id, order_item_id, group_id, group_name, option_id, option_name, quantity, unit_price_cents, total_cents)
      VALUES (p_tenant_id, v_item_id, (v_modifier->>'groupId')::uuid, v_modifier->>'groupName', (v_modifier->>'optionId')::uuid,
        v_modifier->>'optionName', (v_modifier->>'quantity')::integer, (v_modifier->>'unitPriceCents')::integer, (v_modifier->>'totalCents')::integer);
    END LOOP;
  END LOOP;

  UPDATE public.orders
  SET subtotal_cents = v_subtotal, total_cents = v_total, change_for_cents = v_change_for,
      commercial_version = commercial_version + 1, updated_at = now()
  WHERE id = p_order_id AND tenant_id = p_tenant_id
  RETURNING commercial_version INTO v_version_after;

  -- 10. Cálculo das adições e aplicação do delta de estoque (somente quando houve mutação real de itens).
  IF v_has_item_mutation AND v_order.operational_status IN ('accepted', 'preparing', 'ready') THEN
    -- Itens mantidos que AUMENTARAM quantidade: preserva receita histórica das unidades antigas e explode só o incremento.
    FOR v_entry IN SELECT value FROM jsonb_array_elements(v_keeps) LOOP
      IF (v_entry->>'quantity')::integer > (v_entry->>'oldQuantity')::integer THEN
        v_inc_reqs := public.order_single_item_inventory_requirements(
          p_tenant_id, p_store_id, (v_entry->>'id')::uuid,
          (v_entry->>'quantity')::integer - (v_entry->>'oldQuantity')::integer
        );
        v_additions := v_additions || COALESCE(v_inc_reqs, '[]'::jsonb);

        SELECT * INTO v_oiic FROM public.order_item_inventory_consumptions
        WHERE tenant_id = p_tenant_id AND order_id = p_order_id AND order_item_id = (v_entry->>'id')::uuid
        FOR UPDATE;
        IF FOUND THEN
          WITH combined AS (
            SELECT e->>'ingredientId' AS ing_id,
                   MAX(e->>'ingredientName') AS ing_name,
                   MAX(e->>'unit') AS ing_unit,
                   SUM((e->>'quantityMilli')::bigint)::bigint AS qty_milli
            FROM (
              SELECT e FROM jsonb_array_elements(v_oiic.requirements_json) e
              UNION ALL
              SELECT e FROM jsonb_array_elements(COALESCE(v_inc_reqs, '[]'::jsonb)) e
            ) u
            GROUP BY e->>'ingredientId'
          )
          SELECT COALESCE(jsonb_agg(jsonb_build_object(
            'ingredientId', ing_id, 'ingredientName', ing_name, 'unit', ing_unit, 'quantityMilli', qty_milli
          ) ORDER BY ing_id), '[]'::jsonb)
          INTO v_merged_reqs
          FROM combined;

          UPDATE public.order_item_inventory_consumptions
          SET quantity = (v_entry->>'quantity')::integer,
              consumed_quantity = v_oiic.consumed_quantity + ((v_entry->>'quantity')::integer - (v_entry->>'oldQuantity')::integer),
              provenance_status = CASE WHEN jsonb_array_length(v_merged_reqs) > 0 THEN 'recorded' ELSE v_oiic.provenance_status END,
              requirements_json = v_merged_reqs,
              updated_at = now()
          WHERE tenant_id = p_tenant_id AND order_id = p_order_id AND order_item_id = v_oiic.order_item_id;
        ELSE
          INSERT INTO public.order_item_inventory_consumptions (
            tenant_id, store_id, order_id, order_item_id, quantity, consumed_quantity, provenance_status, requirements_json
          ) VALUES (
            p_tenant_id, p_store_id, p_order_id, (v_entry->>'id')::uuid, (v_entry->>'quantity')::integer,
            (v_entry->>'quantity')::integer - (v_entry->>'oldQuantity')::integer,
            CASE WHEN jsonb_array_length(COALESCE(v_inc_reqs, '[]'::jsonb)) > 0 THEN 'recorded' ELSE 'none' END,
            COALESCE(v_inc_reqs, '[]'::jsonb)
          );
        END IF;
      END IF;
    END LOOP;

    -- Itens recém-inseridos (novos ou substitutos).
    FOREACH v_item_id IN ARRAY v_inserted_ids LOOP
      SELECT * INTO v_oi FROM public.order_items WHERE id = v_item_id AND tenant_id = p_tenant_id;
      v_inc_reqs := public.order_single_item_inventory_requirements(p_tenant_id, p_store_id, v_item_id, v_oi.quantity);
      v_additions := v_additions || COALESCE(v_inc_reqs, '[]'::jsonb);
      INSERT INTO public.order_item_inventory_consumptions (
        tenant_id, store_id, order_id, order_item_id, quantity, consumed_quantity, provenance_status, requirements_json
      ) VALUES (
        p_tenant_id, p_store_id, p_order_id, v_item_id, v_oi.quantity, v_oi.quantity,
        CASE WHEN jsonb_array_length(COALESCE(v_inc_reqs, '[]'::jsonb)) > 0 THEN 'recorded' ELSE 'none' END,
        COALESCE(v_inc_reqs, '[]'::jsonb)
      )
      ON CONFLICT (tenant_id, order_id, order_item_id) DO UPDATE
      SET quantity = EXCLUDED.quantity,
          consumed_quantity = EXCLUDED.consumed_quantity,
          provenance_status = EXCLUDED.provenance_status,
          requirements_json = EXCLUDED.requirements_json,
          updated_at = now();
    END LOOP;

    IF jsonb_array_length(v_releases) > 0 OR jsonb_array_length(v_additions) > 0 THEN
      v_inventory := public.order_edit_adjust_inventory_delta(
        p_tenant_id, p_store_id, p_order_id, p_actor_id, v_order.operational_status, v_revision, v_releases, v_additions
      );
    END IF;
  END IF;

  v_new_items := public.order_items_snapshot(p_tenant_id, p_order_id);
  v_result := jsonb_build_object(
    'orderId', p_order_id, 'orderNumber', v_order.order_number, 'revisionNumber', v_revision,
    'version', v_version_after, 'operationalStatus', v_order.operational_status, 'paymentStatus', v_order.payment_status,
    'previousSubtotalCents', v_prev_subtotal, 'newSubtotalCents', v_subtotal,
    'previousTotalCents', v_prev_total, 'newTotalCents', v_total, 'differenceCents', v_delta,
    'itemChanges', v_changes, 'inventoryAdjustment', v_inventory, 'paymentAdjustment', v_payment_adj,
    'changeForReset', v_change_reset, 'replayed', false);

  INSERT INTO public.order_revisions (
    tenant_id, store_id, order_id, revision_number, idempotency_key, request_hash, actor_user_id, reason,
    status_at_edit, payment_status_at_edit, version_before, version_after,
    previous_subtotal_cents, new_subtotal_cents, previous_total_cents, new_total_cents, difference_cents,
    previous_items, new_items, item_changes, inventory_adjustment, payment_adjustment, removed_attributions, result
  ) VALUES (
    p_tenant_id, p_store_id, p_order_id, v_revision, p_idempotency_key, p_request_hash, p_actor_id, v_reason,
    v_order.operational_status, v_order.payment_status, p_expected_version, v_version_after,
    v_prev_subtotal, v_subtotal, v_prev_total, v_total, v_delta,
    v_prev_items, v_new_items, v_changes, v_inventory, v_payment_adj, v_removed_attr, v_result
  );

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_values, new_values)
  VALUES (p_tenant_id, (SELECT id FROM public.profiles WHERE id = p_actor_id), 'order.edit', 'order', p_order_id,
    jsonb_build_object('totalCents', v_prev_total, 'subtotalCents', v_prev_subtotal, 'status', v_order.operational_status),
    jsonb_build_object('totalCents', v_total, 'subtotalCents', v_subtotal, 'differenceCents', v_delta,
      'revisionNumber', v_revision, 'reason', v_reason, 'storeId', p_store_id));

  RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION public.edit_order(uuid, uuid, uuid, uuid, uuid, text, bigint, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.edit_order(uuid, uuid, uuid, uuid, uuid, text, bigint, text, text, jsonb) TO service_role;