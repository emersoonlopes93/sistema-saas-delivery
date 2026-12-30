-- ============================================================================
-- Edição completa de pedidos próprios (PedeHub) — migration ADITIVA.
--  * orders.commercial_version: controle de concorrência otimista (status, pagamento, totais, itens).
--  * order_revisions: histórico append-only com itens anteriores/posteriores, auditoria e idempotência.
--  * order_inventory_requirements / order_edit_adjust_inventory: ajuste de estoque apenas pela diferença.
--  * edit_order: operação atômica, autoritativa e idempotente (service_role). Reutilizável por agentes de IA.
-- Nenhum dado existente é reescrito. Não altera pedidos de marketplace.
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

DROP TRIGGER IF EXISTS orders_bump_commercial_version ON public.orders;
CREATE TRIGGER orders_bump_commercial_version
  BEFORE UPDATE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.orders_bump_commercial_version();

-- 2. Impressão: gatilho próprio para pedido alterado ----------------------------
ALTER TABLE public.print_jobs DROP CONSTRAINT IF EXISTS print_jobs_trigger_source_check;
ALTER TABLE public.print_jobs ADD CONSTRAINT print_jobs_trigger_source_check
  CHECK (trigger_source = ANY (ARRAY['manual','auto_order_created','auto_order_accepted','auto_order_ready','auto_pos_order','auto_cash_close','reprint','order_edit']));

-- 3. Histórico de revisões (append-only) -----------------------------------------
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
DROP TRIGGER IF EXISTS order_revisions_no_update ON public.order_revisions;
CREATE TRIGGER order_revisions_no_update BEFORE UPDATE OR DELETE ON public.order_revisions
  FOR EACH ROW EXECUTE FUNCTION public.order_revisions_append_only();

-- 4. Snapshot canônico dos itens (com complementos) --------------------------------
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
-- 5. Requisitos de insumos do pedido (mesma regra de apply_order_inventory_consumption) ----------
-- Somente leitura. Um teste PostgreSQL garante paridade com o snapshot gerado pela baixa original.
CREATE OR REPLACE FUNCTION public.order_inventory_requirements(p_tenant_id uuid, p_store_id uuid, p_order_id uuid)
RETURNS TABLE (ingredient_id uuid, qty_milli bigint, ingredient_name text, ingredient_unit text, unit_cost_cents bigint)
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
BEGIN
  RETURN QUERY
  WITH required AS (
    SELECT ri.ingredient_id, SUM(oi.quantity::bigint * ri.quantity_milli) AS req_qty_milli
    FROM public.order_items oi
    JOIN public.inventory_recipes r ON r.tenant_id = p_tenant_id AND r.target_type = 'variant' AND r.variant_id = oi.variant_id
    JOIN public.inventory_expanded_recipe_items(p_tenant_id, p_store_id) ri ON ri.recipe_id = r.id
    WHERE oi.order_id = p_order_id AND oi.tenant_id = p_tenant_id AND oi.item_kind IN ('simple','pizza') AND oi.variant_id IS NOT NULL
    GROUP BY ri.ingredient_id
    UNION ALL
    SELECT ri.ingredient_id, SUM(oi.quantity::bigint * COALESCE(oim.quantity, 1)::bigint * ri.quantity_milli)
    FROM public.order_items oi
    JOIN public.order_item_modifiers oim ON oim.order_item_id = oi.id AND oim.tenant_id = p_tenant_id
    JOIN public.inventory_recipes r ON r.tenant_id = p_tenant_id AND r.target_type = 'modifier_option' AND r.modifier_option_id = oim.option_id
    JOIN public.inventory_expanded_recipe_items(p_tenant_id, p_store_id) ri ON ri.recipe_id = r.id
    WHERE oi.order_id = p_order_id AND oi.tenant_id = p_tenant_id AND oi.item_kind IN ('simple','pizza') AND oim.option_id IS NOT NULL
    GROUP BY ri.ingredient_id
    UNION ALL
    SELECT ri.ingredient_id, SUM(oi.quantity::bigint * ri.quantity_milli)
    FROM public.order_items oi
    CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(COALESCE(oi.composition_snapshot->'components', '[]'::jsonb)) AS comp
    JOIN public.inventory_recipes r ON r.tenant_id = p_tenant_id AND r.target_type = 'variant'
      AND public.mvp17_is_uuid(comp.value->>'variantId') AND r.variant_id = (comp.value->>'variantId')::uuid
    JOIN public.inventory_expanded_recipe_items(p_tenant_id, p_store_id) ri ON ri.recipe_id = r.id
    WHERE oi.order_id = p_order_id AND oi.tenant_id = p_tenant_id AND oi.item_kind = 'combo'
    GROUP BY ri.ingredient_id
    UNION ALL
    SELECT ri.ingredient_id, SUM(oi.quantity::bigint * COALESCE((m.value->>'quantity')::bigint, 1) * ri.quantity_milli)
    FROM public.order_items oi
    CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(COALESCE(oi.composition_snapshot->'components', '[]'::jsonb)) AS comp
    CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(COALESCE(comp.value->'modifiers', '[]'::jsonb)) AS m
    JOIN public.inventory_recipes r ON r.tenant_id = p_tenant_id AND r.target_type = 'modifier_option'
      AND public.mvp17_is_uuid(m.value->>'optionId') AND r.modifier_option_id = (m.value->>'optionId')::uuid
    JOIN public.inventory_expanded_recipe_items(p_tenant_id, p_store_id) ri ON ri.recipe_id = r.id
    WHERE oi.order_id = p_order_id AND oi.tenant_id = p_tenant_id AND oi.item_kind = 'combo'
    GROUP BY ri.ingredient_id
    UNION ALL
    SELECT ri.ingredient_id,
      SUM(oi.quantity::numeric * ri.quantity_milli * (flavor.value->>'numerator')::integer * (12 / (flavor.value->>'denominator')::integer)) / 12
    FROM public.order_items oi
    CROSS JOIN LATERAL jsonb_array_elements(oi.composition_snapshot->'flavors') flavor
    JOIN public.inventory_recipes r ON r.tenant_id = p_tenant_id AND r.target_type = 'variant'
      AND r.variant_id = (flavor.value->>'recipeVariantId')::uuid
    JOIN public.inventory_expanded_recipe_items(p_tenant_id, p_store_id) ri ON ri.recipe_id = r.id
    WHERE oi.order_id = p_order_id AND oi.tenant_id = p_tenant_id AND oi.item_kind = 'pizza'
    GROUP BY ri.ingredient_id
  )
  SELECT req.ingredient_id, SUM(req.req_qty_milli)::bigint, ing.name, ing.unit, ing.unit_cost_cents::bigint
  FROM required req
  JOIN public.inventory_ingredients ing ON ing.id = req.ingredient_id AND ing.tenant_id = p_tenant_id
  GROUP BY req.ingredient_id, ing.name, ing.unit, ing.unit_cost_cents
  HAVING SUM(req.req_qty_milli) > 0
  ORDER BY req.ingredient_id;
END;
$$;
REVOKE ALL ON FUNCTION public.order_inventory_requirements(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.order_inventory_requirements(uuid, uuid, uuid) TO service_role;

-- 6. Ajuste de estoque pela diferença efetiva ----------------------------------------------------
--  * aumento de necessidade  -> baixa adicional (respeita inventory_block_on_insufficient);
--  * redução com pedido 'accepted' (ainda sem produção) -> devolução da diferença;
--  * redução com pedido 'preparing'/'ready' -> NÃO devolve (insumo já consumido); registrado como 'retained_no_return'.
CREATE OR REPLACE FUNCTION public.order_edit_adjust_inventory(
  p_tenant_id uuid, p_store_id uuid, p_order_id uuid, p_actor_id uuid, p_order_status text, p_revision integer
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
  v_old jsonb;
  v_old_qty bigint;
  v_old_cov bigint;
  v_old_val numeric;
  v_old_total bigint;
  v_delta bigint;
  v_ret bigint;
  v_cov bigint;
  v_val numeric;
  v_new_qty bigint;
  v_new_cov bigint;
  v_new_val numeric;
  v_new_total bigint;
  v_status text;
  v_unit_factor bigint;
  v_item_cost bigint;
  v_snapshot jsonb := '[]'::jsonb;
  v_log jsonb := '[]'::jsonb;
  v_total_cost bigint := 0;
  v_known integer := 0;
  v_partial integer := 0;
  v_unknown integer := 0;
  v_reason text := 'Ajuste por edição do pedido (revisão ' || p_revision || ')';
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('inv_order:' || p_order_id::text, 0));

  SELECT * INTO v_cons FROM public.order_inventory_consumptions
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND order_id = p_order_id FOR UPDATE;
  v_has_cons := FOUND;
  IF v_has_cons AND v_cons.status = 'reversed' THEN
    RETURN '[]'::jsonb;
  END IF;

  SELECT COALESCE(sos.inventory_block_on_insufficient, false) INTO v_block
  FROM public.store_order_settings sos WHERE sos.tenant_id = p_tenant_id AND sos.store_id = p_store_id;
  v_block := COALESCE(v_block, false);

  FOR v_row IN
    SELECT COALESCE(n.ingredient_id, (o.elem->>'ingredientId')::uuid) AS ingredient_id,
           COALESCE(n.qty_milli, 0) AS new_qty,
           COALESCE((o.elem->>'quantityMilli')::bigint, 0) AS old_qty,
           COALESCE(n.ingredient_name, o.elem->>'ingredientName') AS ingredient_name,
           COALESCE(n.ingredient_unit, o.elem->>'unit') AS ingredient_unit,
           n.unit_cost_cents AS unit_cost_cents,
           o.elem AS old_elem
    FROM public.order_inventory_requirements(p_tenant_id, p_store_id, p_order_id) n
    FULL JOIN (
      SELECT elem FROM jsonb_array_elements(CASE WHEN v_has_cons THEN v_cons.snapshot_json ELSE '[]'::jsonb END) elem
    ) o ON n.ingredient_id = (o.elem->>'ingredientId')::uuid
    ORDER BY 1
  LOOP
    v_old := v_row.old_elem;
    v_delta := v_row.new_qty - v_row.old_qty;

    IF v_delta = 0 THEN
      IF v_old IS NOT NULL THEN v_snapshot := v_snapshot || jsonb_build_array(v_old); END IF;
      CONTINUE;
    END IF;

    INSERT INTO public.inventory_store_balances (tenant_id, store_id, ingredient_id, current_qty_milli, min_qty_milli)
    VALUES (p_tenant_id, p_store_id, v_row.ingredient_id, 0, 0)
    ON CONFLICT (store_id, ingredient_id) DO NOTHING;
    SELECT * INTO v_bal FROM public.inventory_store_balances
    WHERE store_id = p_store_id AND ingredient_id = v_row.ingredient_id FOR UPDATE;

    v_old_cov := COALESCE(NULLIF(v_old->>'coveredQuantityMilli', '')::bigint, 0);
    v_old_val := COALESCE(NULLIF(v_old->>'knownValueCents', '')::numeric, 0);
    v_old_total := COALESCE(NULLIF(v_old->>'totalCostCents', '')::bigint, 0);
    v_unit_factor := public.inventory_unit_factor_milli(v_row.ingredient_unit);

    IF v_delta > 0 THEN
      IF v_block AND v_bal.current_qty_milli < v_delta THEN
        RAISE EXCEPTION 'insufficient_inventory:%', v_row.ingredient_name USING ERRCODE = 'P0001';
      END IF;
      SELECT * INTO v_step FROM public.inventory_valuation_step(
        v_bal.current_qty_milli, v_bal.known_cost_qty_milli, v_bal.known_value_cents, -v_delta, 0, 0);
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
        p_tenant_id, p_store_id, v_row.ingredient_id, 'order_consumption', -v_delta, v_step.new_qty,
        CASE WHEN v_step.covered_qty = 0 THEN NULL ELSE ROUND(v_step.value_moved * v_unit_factor::numeric / v_step.covered_qty::numeric)::bigint END,
        v_item_cost, v_reason, p_order_id, p_actor_id, v_bal.current_qty_milli,
        CASE WHEN v_step.covered_qty = 0 THEN 'unknown' WHEN v_step.covered_qty < v_delta THEN 'partial' ELSE 'known' END,
        -v_step.value_moved, v_step.new_value, v_step.new_known, v_step.covered_qty, 'order', v_ver
      );
      v_new_qty := v_row.new_qty;
      v_new_cov := v_old_cov + v_step.covered_qty;
      v_new_val := v_old_val + v_step.value_moved;
      v_new_total := v_old_total + COALESCE(v_item_cost, 0);
      v_log := v_log || jsonb_build_array(jsonb_build_object('ingredientId', v_row.ingredient_id, 'ingredientName', v_row.ingredient_name,
        'action', 'consume_extra', 'quantityMilli', v_delta));
    ELSIF p_order_status = 'accepted' THEN
      v_ret := -v_delta;
      v_cov := CASE WHEN v_row.old_qty = 0 THEN 0 ELSE LEAST(v_old_cov, ROUND(v_old_cov::numeric * v_ret / v_row.old_qty)::bigint) END;
      v_val := CASE WHEN v_row.old_qty = 0 OR v_cov = 0 THEN 0 ELSE v_old_val * v_ret / v_row.old_qty END;
      SELECT * INTO v_step FROM public.inventory_valuation_step(
        v_bal.current_qty_milli, v_bal.known_cost_qty_milli, v_bal.known_value_cents, v_ret, v_cov, v_val);
      UPDATE public.inventory_store_balances
      SET current_qty_milli = v_step.new_qty, known_cost_qty_milli = v_step.new_known, known_value_cents = v_step.new_value,
          valuation_updated_at = now(), updated_at = now()
      WHERE id = v_bal.id RETURNING version INTO v_ver;
      INSERT INTO public.inventory_movements (
        tenant_id, store_id, ingredient_id, movement_type, qty_delta_milli, balance_after_milli, unit_cost_cents, total_cost_cents,
        reason, order_id, actor_user_id, qty_before_milli, cost_status, value_delta_cents, value_after_cents, known_qty_after_milli,
        covered_qty_milli, source, balance_version
      ) VALUES (
        p_tenant_id, p_store_id, v_row.ingredient_id, 'order_reversal', v_ret, v_step.new_qty,
        NULLIF(v_old->>'unitCostCents', '')::bigint, ROUND(v_val)::bigint, v_reason, p_order_id, p_actor_id,
        v_bal.current_qty_milli, NULLIF(v_old->>'costStatus', ''), v_step.value_moved, v_step.new_value, v_step.new_known,
        v_step.covered_qty, 'order', v_ver
      );
      v_new_qty := v_row.new_qty;
      v_new_cov := GREATEST(v_old_cov - v_cov, 0);
      v_new_val := GREATEST(v_old_val - v_val, 0);
      v_new_total := GREATEST(v_old_total - ROUND(v_val)::bigint, 0);
      v_log := v_log || jsonb_build_array(jsonb_build_object('ingredientId', v_row.ingredient_id, 'ingredientName', v_row.ingredient_name,
        'action', 'return', 'quantityMilli', v_ret));
    ELSE
      -- Produção já iniciada: insumo consumido não retorna ao estoque; snapshot permanece com a baixa original.
      v_snapshot := v_snapshot || jsonb_build_array(v_old);
      v_log := v_log || jsonb_build_array(jsonb_build_object('ingredientId', v_row.ingredient_id, 'ingredientName', v_row.ingredient_name,
        'action', 'retained_no_return', 'quantityMilli', -v_delta));
      CONTINUE;
    END IF;

    IF v_new_qty > 0 THEN
      v_status := CASE WHEN v_new_cov = 0 THEN 'unknown' WHEN v_new_cov < v_new_qty THEN 'partial' ELSE 'known' END;
      v_snapshot := v_snapshot || jsonb_build_array(jsonb_build_object(
        'ingredientId', v_row.ingredient_id, 'ingredientName', v_row.ingredient_name, 'unit', v_row.ingredient_unit,
        'quantityMilli', v_new_qty,
        'unitCostCents', CASE WHEN v_new_cov = 0 THEN NULL ELSE ROUND(v_new_val * v_unit_factor::numeric / v_new_cov::numeric)::bigint END,
        'totalCostCents', CASE WHEN v_new_cov = 0 THEN NULL ELSE v_new_total END,
        'costStatus', v_status, 'coveredQuantityMilli', v_new_cov, 'knownValueCents', ROUND(v_new_val, 6)::text));
    END IF;
  END LOOP;

  FOR v_old IN SELECT elem FROM jsonb_array_elements(v_snapshot) elem LOOP
    v_total_cost := v_total_cost + COALESCE(NULLIF(v_old->>'totalCostCents', '')::bigint, 0);
    CASE v_old->>'costStatus'
      WHEN 'known' THEN v_known := v_known + 1;
      WHEN 'partial' THEN v_partial := v_partial + 1;
      ELSE v_unknown := v_unknown + 1;
    END CASE;
  END LOOP;

  IF v_has_cons THEN
    UPDATE public.order_inventory_consumptions
    SET snapshot_json = v_snapshot, total_cost_cents = v_total_cost,
        cost_coverage = CASE WHEN v_unknown = 0 AND v_partial = 0 THEN 'complete' WHEN v_known = 0 AND v_partial = 0 THEN 'unavailable' ELSE 'partial' END,
        unknown_cost_items = v_unknown + v_partial
    WHERE id = v_cons.id;
  ELSIF jsonb_array_length(v_snapshot) > 0 THEN
    INSERT INTO public.order_inventory_consumptions (tenant_id, store_id, order_id, status, consumed_at, snapshot_json, total_cost_cents, cost_coverage, unknown_cost_items)
    VALUES (p_tenant_id, p_store_id, p_order_id, 'consumed', now(), v_snapshot, v_total_cost,
      CASE WHEN v_unknown = 0 AND v_partial = 0 THEN 'complete' WHEN v_known = 0 AND v_partial = 0 THEN 'unavailable' ELSE 'partial' END,
      v_unknown + v_partial);
  END IF;
  RETURN v_log;
END;
$$;
REVOKE ALL ON FUNCTION public.order_edit_adjust_inventory(uuid, uuid, uuid, uuid, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.order_edit_adjust_inventory(uuid, uuid, uuid, uuid, text, integer) TO service_role;
-- 7. Operação central de edição de pedidos --------------------------------------------------------
-- Payload: { "expectedTotalCents": int, "items": [
--   {"kind":"keep","orderItemId":uuid,"quantity":int,"notes":text?},
--   {"kind":"new","replacesOrderItemId":uuid?,"snapshot":{...mesmo formato de create_public_order...}} ] }
-- Os preços dos itens novos são precificados/validados pela API e revalidados aqui (combos e pizzas via
-- resolve_combo_order_items). Itens mantidos preservam o preço registrado.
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
  v_revision integer;
  v_item_id uuid;
  v_modifier jsonb;
  v_line integer;
  v_old_json jsonb;
  v_replaced uuid;
  v_replaced_ids uuid[] := '{}';
  v_removed_ids uuid[];
  v_change_for integer;
  v_change_reset boolean := false;
  v_pending_alloc integer;
  v_version_after bigint;
  v_result jsonb;
  v_prev_total integer;
  v_prev_subtotal integer;
BEGIN

  -- Serializa com transition_order_status, cancelamentos, pagamentos e outras edições.
  SELECT * INTO v_order FROM public.orders
  WHERE id = p_order_id AND tenant_id = p_tenant_id AND store_id = p_store_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order_not_found' USING ERRCODE = 'P0001'; END IF;

  -- Idempotência: replay devolve o resultado original; chave reutilizada com outro conteúdo é conflito.
  SELECT * INTO v_existing FROM public.order_revisions
  WHERE tenant_id = p_tenant_id AND order_id = p_order_id AND idempotency_key = p_idempotency_key;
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

  -- Elegibilidade operacional, logística e financeira (nunca delegada ao cliente).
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

  v_prev_total := v_order.total_cents;
  v_prev_subtotal := v_order.subtotal_cents;

  -- Interpreta a lista final desejada.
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
      v_notes := CASE WHEN v_entry ? 'notes' THEN NULLIF(btrim(COALESCE(v_entry->>'notes', '')), '') ELSE v_oi.notes END;
      IF v_notes IS NOT NULL AND length(v_notes) > 500 THEN RAISE EXCEPTION 'invalid_item_notes' USING ERRCODE = 'P0001'; END IF;
      v_keep_ids := v_keep_ids || v_oi.id;
      v_keeps := v_keeps || jsonb_build_array(jsonb_build_object('id', v_oi.id, 'quantity', v_qty, 'notes', v_notes));
    ELSIF v_entry->>'kind' = 'new' THEN
      IF jsonb_typeof(v_entry->'snapshot') <> 'object' THEN RAISE EXCEPTION 'invalid_edit_item' USING ERRCODE = 'P0001'; END IF;
      v_replaced := NULL;
      IF NULLIF(v_entry->>'replacesOrderItemId', '') IS NOT NULL THEN
        IF NOT public.mvp17_is_uuid(v_entry->>'replacesOrderItemId') THEN RAISE EXCEPTION 'invalid_edit_item' USING ERRCODE = 'P0001'; END IF;
        v_replaced := (v_entry->>'replacesOrderItemId')::uuid;
        IF NOT EXISTS (SELECT 1 FROM public.order_items WHERE id = v_replaced AND order_id = p_order_id AND tenant_id = p_tenant_id) THEN
          RAISE EXCEPTION 'order_item_not_found' USING ERRCODE = 'P0001';
        END IF;
      END IF;
      v_new_snaps := v_new_snaps || jsonb_build_array(v_entry->'snapshot');
      v_new_meta := v_new_meta || jsonb_build_array(jsonb_build_object('replaces', v_replaced));
    ELSE
      RAISE EXCEPTION 'invalid_edit_item' USING ERRCODE = 'P0001';
    END IF;
  END LOOP;

  -- Um item substituído não pode permanecer na lista final.
  FOR v_entry IN SELECT value FROM jsonb_array_elements(v_new_meta) LOOP
    IF v_entry->>'replaces' IS NOT NULL THEN
      IF (v_entry->>'replaces')::uuid = ANY(v_keep_ids) THEN RAISE EXCEPTION 'invalid_edit_item' USING ERRCODE = 'P0001'; END IF;
      v_replaced_ids := v_replaced_ids || (v_entry->>'replaces')::uuid;
    END IF;
  END LOOP;

  -- Itens novos: revalidação transacional de combos e pizzas.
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
    SELECT * INTO v_oi FROM public.order_items WHERE id = (v_entry->>'id')::uuid;
    v_subtotal := v_subtotal + (v_entry->>'quantity')::integer * (v_oi.unit_price_cents + v_oi.extras_cents);
  END LOOP;

  v_total := v_subtotal + v_order.delivery_fee_cents - v_order.discount_cents;
  IF v_total < 0 OR v_total > 100000000 THEN RAISE EXCEPTION 'price_overflow' USING ERRCODE = 'P0001'; END IF;
  IF (p_payload->>'expectedTotalCents') IS NULL OR (p_payload->>'expectedTotalCents')::integer <> v_total THEN
    RAISE EXCEPTION 'order_edit_price_changed' USING ERRCODE = 'P0001';
  END IF;
  v_delta := v_total - v_prev_total;

  -- Regras financeiras: nada é simulado. Diferenças em pedido pago/cobrança ativa exigem fluxo próprio.
  IF v_delta <> 0 THEN
    IF v_total <= 0 THEN RAISE EXCEPTION 'order_total_must_be_positive' USING ERRCODE = 'P0001'; END IF;
    IF v_order.payment_status = 'paid' THEN
      RAISE EXCEPTION 'paid_order_difference_unsupported' USING ERRCODE = 'P0001';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.payment_charges c
      WHERE c.tenant_id = p_tenant_id AND c.order_id = p_order_id
        AND c.status IN ('created', 'unknown', 'pending', 'confirmed', 'partially_refunded', 'quarantined')
    ) THEN
      RAISE EXCEPTION 'payment_charge_active' USING ERRCODE = 'P0001';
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

  v_prev_items := public.order_items_snapshot(p_tenant_id, p_order_id);
  SELECT COALESCE(max(revision_number), 0) + 1 INTO v_revision FROM public.order_revisions
  WHERE tenant_id = p_tenant_id AND order_id = p_order_id;

  -- Registro das mudanças (antes de mutar).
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

  -- Mutação dos itens.
  SELECT COALESCE(array_agg(id), '{}') INTO v_removed_ids FROM public.order_items
  WHERE order_id = p_order_id AND tenant_id = p_tenant_id AND NOT (id = ANY(v_keep_ids));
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
  FOR v_item IN SELECT value FROM jsonb_array_elements(v_resolved) LOOP
    INSERT INTO public.order_items (tenant_id, order_id, product_id, product_name, variant_id, variant_name, quantity, unit_price_cents, extras_cents, total_cents,
      item_kind, combo_version, composition_snapshot, composition_hash, checkout_line_index, pizza_version, notes)
    VALUES (
      p_tenant_id, p_order_id, (v_item->>'productId')::uuid, v_item->>'productName',
      (v_item->>'variantId')::uuid, v_item->>'variantName', (v_item->>'quantity')::integer,
      (v_item->>'unitPriceCents')::integer, (v_item->>'extrasCents')::integer, (v_item->>'totalCents')::integer,
      COALESCE(v_item->>'itemKind', 'simple'), (v_item->>'comboVersion')::integer, v_item->'composition', v_item->>'compositionHash',
      v_line, (v_item->>'pizzaVersion')::integer, NULLIF(btrim(COALESCE(v_item->>'notes', '')), '')
    ) RETURNING id INTO v_item_id;
    v_line := v_line + 1;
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

  IF v_order.operational_status IN ('accepted', 'preparing', 'ready') THEN
    v_inventory := public.order_edit_adjust_inventory(p_tenant_id, p_store_id, p_order_id, p_actor_id, v_order.operational_status, v_revision);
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
  VALUES (p_tenant_id, p_actor_id, 'order.edit', 'order', p_order_id,
    jsonb_build_object('totalCents', v_prev_total, 'subtotalCents', v_prev_subtotal, 'status', v_order.operational_status),
    jsonb_build_object('totalCents', v_total, 'subtotalCents', v_subtotal, 'differenceCents', v_delta,
      'revisionNumber', v_revision, 'reason', v_reason, 'storeId', p_store_id));

  RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION public.edit_order(uuid, uuid, uuid, uuid, uuid, text, bigint, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.edit_order(uuid, uuid, uuid, uuid, uuid, text, bigint, text, text, jsonb) TO service_role;