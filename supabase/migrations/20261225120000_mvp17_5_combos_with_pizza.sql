-- ============================================================================
-- Migration #89 — MVP-17.5: Combos com Pizza (aditivo e retrocompatível)
-- ============================================================================
-- Permite que etapas de combo referenciem pizzas (por tamanho/variant_id),
-- reutilizando o motor oficial de pizzas (`resolve_pizza_sale`) dentro de
-- `resolve_combo_sale`, preservando combos simples existentes e bloqueando
-- combos aninhados.
-- ============================================================================

-- 1. Colunas aditivas em catalog_combo_group_items
ALTER TABLE public.catalog_combo_group_items
  ADD COLUMN IF NOT EXISTS component_kind text NOT NULL DEFAULT 'simple',
  ADD COLUMN IF NOT EXISTS pizza_size_id uuid,
  ADD COLUMN IF NOT EXISTS pizza_max_parts smallint,
  ADD COLUMN IF NOT EXISTS pizza_allowed_flavor_ids uuid[];

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'catalog_combo_group_items_component_kind_chk'
  ) THEN
    ALTER TABLE public.catalog_combo_group_items
      ADD CONSTRAINT catalog_combo_group_items_component_kind_chk
      CHECK (component_kind IN ('simple', 'pizza'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'catalog_combo_group_items_pizza_max_parts_chk'
  ) THEN
    ALTER TABLE public.catalog_combo_group_items
      ADD CONSTRAINT catalog_combo_group_items_pizza_max_parts_chk
      CHECK (pizza_max_parts IS NULL OR pizza_max_parts BETWEEN 1 AND 4);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'catalog_combo_group_items_pizza_fields_chk'
  ) THEN
    ALTER TABLE public.catalog_combo_group_items
      ADD CONSTRAINT catalog_combo_group_items_pizza_fields_chk
      CHECK (
        (component_kind = 'simple' AND pizza_size_id IS NULL AND pizza_max_parts IS NULL AND pizza_allowed_flavor_ids IS NULL)
        OR (component_kind = 'pizza' AND pizza_size_id IS NOT NULL)
      );
  END IF;
END $$;

-- 2. Atualizar trigger combo_group_items_guard: permite 'simple' e 'pizza', bloqueia 'combo'
CREATE OR REPLACE FUNCTION public.combo_group_items_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_kind text;
  v_group_kind text;
BEGIN
  SELECT p.product_kind INTO v_kind
  FROM public.catalog_products p
  WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.component_product_id;

  IF v_kind IS NULL OR v_kind NOT IN ('simple', 'pizza') THEN
    RAISE EXCEPTION 'combo_nested_not_allowed' USING ERRCODE = 'P0001';
  END IF;

  IF NEW.component_kind IS DISTINCT FROM v_kind THEN
    RAISE EXCEPTION 'combo_component_kind_mismatch' USING ERRCODE = 'P0001';
  END IF;

  IF v_kind = 'pizza' THEN
    IF NEW.pizza_size_id IS NULL THEN
      RAISE EXCEPTION 'combo_pizza_size_required' USING ERRCODE = 'P0001';
    END IF;
    -- Valida que o tamanho pertence à pizza (draft ou published) com o mesmo variant_id
    IF NOT EXISTS (
      SELECT 1 FROM public.catalog_pizza_sizes ps
      WHERE ps.tenant_id = NEW.tenant_id
        AND ps.product_id = NEW.component_product_id
        AND ps.id = NEW.pizza_size_id
        AND ps.variant_id = NEW.component_variant_id
    ) THEN
      RAISE EXCEPTION 'combo_pizza_size_invalid' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  SELECT kind INTO v_group_kind
  FROM public.catalog_combo_groups
  WHERE tenant_id = NEW.tenant_id AND id = NEW.group_id;

  IF v_group_kind = 'choice' AND NEW.quantity <> 1 THEN
    RAISE EXCEPTION 'combo_choice_item_quantity' USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

-- 3. Atualizar save_combo_draft para persistir campos de pizza
CREATE OR REPLACE FUNCTION public.save_combo_draft(
  p_tenant_id uuid, p_product_id uuid, p_expected_revision integer, p_definition jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_def public.catalog_combo_definitions%ROWTYPE;
  v_group jsonb;
  v_item jsonb;
  v_group_id uuid;
  v_gpos integer := 0;
  v_ipos integer;
  v_mode text;
  v_discount integer;
  v_comp_kind text;
  v_allowed_flavors uuid[];
BEGIN
  SELECT * INTO v_def FROM public.catalog_combo_definitions WHERE tenant_id = p_tenant_id AND product_id = p_product_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'combo_not_found' USING ERRCODE = 'P0001'; END IF;
  IF v_def.status = 'archived' THEN RAISE EXCEPTION 'combo_archived' USING ERRCODE = 'P0001'; END IF;
  IF v_def.draft_revision <> p_expected_revision THEN RAISE EXCEPTION 'combo_revision_conflict' USING ERRCODE = 'P0001'; END IF;
  IF pg_catalog.jsonb_typeof(p_definition->'groups') <> 'array' OR pg_catalog.jsonb_array_length(p_definition->'groups') > 20 THEN
    RAISE EXCEPTION 'combo_invalid_definition' USING ERRCODE = 'P0001';
  END IF;
  v_mode := COALESCE(p_definition->>'pricingMode', v_def.pricing_mode);
  v_discount := COALESCE((p_definition->>'discountValue')::integer, v_def.discount_value);

  DELETE FROM public.catalog_combo_group_items WHERE tenant_id = p_tenant_id AND group_id IN (
    SELECT id FROM public.catalog_combo_groups WHERE tenant_id = p_tenant_id AND combo_product_id = p_product_id);
  DELETE FROM public.catalog_combo_groups WHERE tenant_id = p_tenant_id AND combo_product_id = p_product_id;

  FOR v_group IN SELECT value FROM pg_catalog.jsonb_array_elements(p_definition->'groups') LOOP
    IF pg_catalog.jsonb_typeof(v_group->'items') <> 'array' OR pg_catalog.jsonb_array_length(v_group->'items') > 50 THEN
      RAISE EXCEPTION 'combo_invalid_definition' USING ERRCODE = 'P0001';
    END IF;
    INSERT INTO public.catalog_combo_groups (tenant_id, combo_product_id, name, kind, min_quantity, max_quantity, position)
    VALUES (p_tenant_id, p_product_id, v_group->>'name', v_group->>'kind',
            COALESCE((v_group->>'minQuantity')::integer, 0), COALESCE((v_group->>'maxQuantity')::integer, 1), v_gpos)
    RETURNING id INTO v_group_id;
    v_gpos := v_gpos + 1;
    v_ipos := 0;
    FOR v_item IN SELECT value FROM pg_catalog.jsonb_array_elements(v_group->'items') LOOP
      v_comp_kind := COALESCE(v_item->>'componentKind', 'simple');
      v_allowed_flavors := NULL;
      IF v_comp_kind = 'pizza' AND v_item ? 'pizzaAllowedFlavorIds' AND pg_catalog.jsonb_typeof(v_item->'pizzaAllowedFlavorIds') = 'array' AND pg_catalog.jsonb_array_length(v_item->'pizzaAllowedFlavorIds') > 0 THEN
        SELECT pg_catalog.array_agg(x::uuid) INTO v_allowed_flavors
        FROM pg_catalog.jsonb_array_elements_text(v_item->'pizzaAllowedFlavorIds') x;
      END IF;

      INSERT INTO public.catalog_combo_group_items (
        tenant_id, group_id, component_product_id, component_variant_id,
        component_kind, pizza_size_id, pizza_max_parts, pizza_allowed_flavor_ids,
        quantity, surcharge_cents, max_picks, is_default, modifiers_included, position
      ) VALUES (
        p_tenant_id, v_group_id, (v_item->>'componentProductId')::uuid, (v_item->>'componentVariantId')::uuid,
        v_comp_kind,
        CASE WHEN v_comp_kind = 'pizza' THEN (v_item->>'pizzaSizeId')::uuid ELSE NULL END,
        CASE WHEN v_comp_kind = 'pizza' AND v_item->>'pizzaMaxParts' IS NOT NULL THEN (v_item->>'pizzaMaxParts')::smallint ELSE NULL END,
        v_allowed_flavors,
        COALESCE((v_item->>'quantity')::integer, 1), COALESCE((v_item->>'surchargeCents')::integer, 0),
        (v_item->>'maxPicks')::integer, COALESCE((v_item->>'isDefault')::boolean, false),
        COALESCE((v_item->>'modifiersIncluded')::boolean, false), v_ipos
      );
      v_ipos := v_ipos + 1;
    END LOOP;
  END LOOP;

  UPDATE public.catalog_combo_definitions
  SET pricing_mode = v_mode, discount_value = v_discount, draft_revision = draft_revision + 1
  WHERE tenant_id = p_tenant_id AND product_id = p_product_id
  RETURNING * INTO v_def;
  RETURN pg_catalog.jsonb_build_object('draftRevision', v_def.draft_revision);
END;
$$;

-- 4. Atualizar mvp17_combo_draft_snapshot para incluir campos de pizza
CREATE OR REPLACE FUNCTION public.mvp17_combo_draft_snapshot(p_tenant_id uuid, p_product_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT pg_catalog.jsonb_build_object(
    'pricingMode', d.pricing_mode,
    'discountValue', d.discount_value,
    'comboVariantId', d.combo_variant_id,
    'groups', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', g.id, 'name', g.name, 'kind', g.kind, 'minQuantity', g.min_quantity, 'maxQuantity', g.max_quantity,
        'position', g.position,
        'items', COALESCE((
          SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
            'id', i.id,
            'componentProductId', i.component_product_id,
            'componentVariantId', i.component_variant_id,
            'componentKind', i.component_kind,
            'pizzaSizeId', i.pizza_size_id,
            'pizzaMaxParts', i.pizza_max_parts,
            'pizzaAllowedFlavorIds', CASE WHEN i.pizza_allowed_flavor_ids IS NULL THEN NULL ELSE pg_catalog.to_jsonb(i.pizza_allowed_flavor_ids) END,
            'quantity', i.quantity,
            'surchargeCents', i.surcharge_cents,
            'maxPicks', i.max_picks,
            'isDefault', i.is_default,
            'modifiersIncluded', i.modifiers_included,
            'position', i.position
          ) ORDER BY i.position, i.id)
          FROM public.catalog_combo_group_items i WHERE i.tenant_id = g.tenant_id AND i.group_id = g.id
        ), '[]'::jsonb)
      ) ORDER BY g.position, g.id)
      FROM public.catalog_combo_groups g WHERE g.tenant_id = d.tenant_id AND g.combo_product_id = d.product_id
    ), '[]'::jsonb)
  )
  FROM public.catalog_combo_definitions d WHERE d.tenant_id = p_tenant_id AND d.product_id = p_product_id;
$$;

-- 5. Atualizar publish_combo: valida componentes 'simple' e 'pizza'
CREATE OR REPLACE FUNCTION public.publish_combo(
  p_tenant_id uuid, p_product_id uuid, p_expected_revision integer, p_actor_id uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_def public.catalog_combo_definitions%ROWTYPE;
  v_snap jsonb;
  v_group jsonb;
  v_item jsonb;
  v_version integer;
  v_capacity integer;
  v_fixed_total integer;
  v_has_required boolean := false;
  v_comp_kind text;
  v_pdef public.catalog_pizza_definitions%ROWTYPE;
  v_psize jsonb;
  v_eligible_flavors integer;
BEGIN
  SELECT * INTO v_def FROM public.catalog_combo_definitions WHERE tenant_id = p_tenant_id AND product_id = p_product_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'combo_not_found' USING ERRCODE = 'P0001'; END IF;
  IF v_def.status = 'archived' THEN RAISE EXCEPTION 'combo_archived' USING ERRCODE = 'P0001'; END IF;
  IF v_def.draft_revision <> p_expected_revision THEN RAISE EXCEPTION 'combo_revision_conflict' USING ERRCODE = 'P0001'; END IF;

  v_snap := public.mvp17_combo_draft_snapshot(p_tenant_id, p_product_id);
  IF pg_catalog.jsonb_array_length(v_snap->'groups') = 0 THEN
    RAISE EXCEPTION 'combo_not_publishable:no_groups' USING ERRCODE = 'P0001';
  END IF;

  FOR v_group IN SELECT value FROM pg_catalog.jsonb_array_elements(v_snap->'groups') LOOP
    IF pg_catalog.jsonb_array_length(v_group->'items') = 0 THEN
      RAISE EXCEPTION 'combo_not_publishable:empty_group' USING ERRCODE = 'P0001';
    END IF;
    v_capacity := 0;
    v_fixed_total := 0;
    FOR v_item IN SELECT value FROM pg_catalog.jsonb_array_elements(v_group->'items') LOOP
      v_comp_kind := COALESCE(v_item->>'componentKind', 'simple');
      IF v_comp_kind = 'pizza' THEN
        SELECT * INTO v_pdef
        FROM public.catalog_pizza_definitions pd
        JOIN public.catalog_products p ON p.tenant_id = pd.tenant_id AND p.id = pd.product_id
        WHERE pd.tenant_id = p_tenant_id
          AND pd.product_id = (v_item->>'componentProductId')::uuid
          AND pd.status = 'published'
          AND pd.published_snapshot IS NOT NULL
          AND p.product_kind = 'pizza'
          AND p.status <> 'archived';
        IF NOT FOUND THEN
          RAISE EXCEPTION 'combo_not_publishable:component_not_active' USING ERRCODE = 'P0001';
        END IF;

        SELECT s.value INTO v_psize
        FROM pg_catalog.jsonb_array_elements(v_pdef.published_snapshot->'sizes') s
        WHERE s.value->>'id' = v_item->>'pizzaSizeId'
          AND s.value->>'variantId' = v_item->>'componentVariantId';
        IF v_psize IS NULL THEN
          RAISE EXCEPTION 'combo_not_publishable:component_not_active' USING ERRCODE = 'P0001';
        END IF;

        SELECT count(*) INTO v_eligible_flavors
        FROM pg_catalog.jsonb_array_elements(v_psize->'flavors') fl
        JOIN public.catalog_pizza_flavors f
          ON f.tenant_id = p_tenant_id AND f.id = (fl.value->>'flavorId')::uuid AND f.active
        WHERE (
          v_item->'pizzaAllowedFlavorIds' IS NULL
          OR pg_catalog.jsonb_typeof(v_item->'pizzaAllowedFlavorIds') <> 'array'
          OR pg_catalog.jsonb_array_length(v_item->'pizzaAllowedFlavorIds') = 0
          OR fl.value->>'flavorId' IN (SELECT pg_catalog.jsonb_array_elements_text(v_item->'pizzaAllowedFlavorIds'))
        );
        IF COALESCE(v_eligible_flavors, 0) < 1 THEN
          RAISE EXCEPTION 'combo_not_publishable:component_not_active' USING ERRCODE = 'P0001';
        END IF;
      ELSE
        IF NOT EXISTS (
          SELECT 1 FROM public.catalog_variants v JOIN public.catalog_products p ON p.tenant_id = v.tenant_id AND p.id = v.product_id
          WHERE v.tenant_id = p_tenant_id AND v.id = (v_item->>'componentVariantId')::uuid AND v.active
            AND p.status = 'active' AND p.product_kind = 'simple'
        ) THEN
          RAISE EXCEPTION 'combo_not_publishable:component_not_active' USING ERRCODE = 'P0001';
        END IF;
      END IF;

      IF v_def.pricing_mode = 'fixed' AND (v_item->>'surchargeCents')::integer <> 0 THEN
        RAISE EXCEPTION 'combo_not_publishable:surcharge_in_fixed_mode' USING ERRCODE = 'P0001';
      END IF;
      v_fixed_total := v_fixed_total + (v_item->>'quantity')::integer;
      v_capacity := v_capacity + LEAST(COALESCE((v_item->>'maxPicks')::integer, (v_group->>'maxQuantity')::integer), (v_group->>'maxQuantity')::integer);
    END LOOP;
    IF v_group->>'kind' = 'choice' THEN
      IF v_capacity < (v_group->>'minQuantity')::integer THEN
        RAISE EXCEPTION 'combo_not_publishable:group_unsatisfiable' USING ERRCODE = 'P0001';
      END IF;
      IF (v_group->>'minQuantity')::integer > 0 THEN v_has_required := true; END IF;
    ELSE
      v_has_required := true;
    END IF;
  END LOOP;
  IF NOT v_has_required THEN
    RAISE EXCEPTION 'combo_not_publishable:no_required_component' USING ERRCODE = 'P0001';
  END IF;

  v_version := v_def.published_version + 1;
  v_snap := v_snap || pg_catalog.jsonb_build_object('version', v_version);
  INSERT INTO public.catalog_combo_publications (tenant_id, product_id, version, snapshot, published_by)
  VALUES (p_tenant_id, p_product_id, v_version, v_snap, p_actor_id);
  UPDATE public.catalog_combo_definitions
  SET status = CASE WHEN status = 'paused' THEN 'paused' ELSE 'published' END,
      published_version = v_version, published_revision = p_expected_revision,
      published_snapshot = v_snap, published_at = pg_catalog.now()
  WHERE tenant_id = p_tenant_id AND product_id = p_product_id;
  RETURN pg_catalog.jsonb_build_object('version', v_version, 'draftRevision', p_expected_revision);
END;
$$;

-- 6. Helper unificado de preço mínimo/máximo e custo mínimo/máximo de complementos para item de combo (simples OU pizza)
CREATE OR REPLACE FUNCTION public.mvp17_combo_item_price_bounds(
  p_tenant_id uuid, p_store_id uuid, p_item jsonb
) RETURNS TABLE(
  min_price integer,
  max_price integer,
  min_mods bigint,
  max_mods bigint,
  ref_min_mods bigint
)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_kind text := COALESCE(p_item->>'componentKind', 'simple');
  v_included boolean := COALESCE((p_item->>'modifiersIncluded')::boolean, false);
  v_prod_id uuid := (p_item->>'componentProductId')::uuid;
  v_var_id uuid := (p_item->>'componentVariantId')::uuid;
  v_pdef public.catalog_pizza_definitions%ROWTYPE;
  v_pcfg public.catalog_pizza_stores%ROWTYPE;
  v_psize jsonb;
  v_min_fl integer;
  v_max_fl integer;
  v_mod_pid uuid;
  v_m_min bigint := 0;
  v_m_max bigint := 0;
  v_m_ref bigint := 0;
  v_gid uuid;
  v_g record;
  v_o record;
  v_cap integer;
  v_paid integer;
  v_take integer;
  v_gmin bigint;
  v_gmax bigint;
BEGIN
  IF v_kind <> 'pizza' THEN
    min_price := public.mvp17_component_price(p_tenant_id, p_store_id, v_var_id);
    max_price := min_price;
    min_mods := public.mvp17_min_modifier_cost(p_tenant_id, v_prod_id, v_included);
    max_mods := public.catalog_max_modifier_cost(p_tenant_id, v_prod_id, v_included);
    ref_min_mods := public.mvp17_min_modifier_cost(p_tenant_id, v_prod_id, false);
    RETURN NEXT;
    RETURN;
  END IF;

  -- Pizza: valida definição publicada, produto, categoria ativa e configuração da loja
  SELECT pd.* INTO v_pdef
  FROM public.catalog_pizza_definitions pd
  JOIN public.catalog_products p ON p.tenant_id = pd.tenant_id AND p.id = pd.product_id
  JOIN public.catalog_categories c ON c.tenant_id = p.tenant_id AND c.id = p.category_id AND c.active
  WHERE pd.tenant_id = p_tenant_id AND pd.product_id = v_prod_id
    AND pd.status = 'published' AND pd.published_snapshot IS NOT NULL
    AND p.product_kind = 'pizza' AND p.status <> 'archived';
  IF NOT FOUND THEN
    RETURN NEXT;
    RETURN;
  END IF;

  SELECT * INTO v_pcfg
  FROM public.catalog_pizza_stores
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND product_id = v_prod_id AND available;
  IF NOT FOUND THEN
    RETURN NEXT;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_catalog.jsonb_array_elements_text(COALESCE(v_pcfg.config->'unavailableSizeIds', '[]'::jsonb)) u
    WHERE pg_catalog.lower(u) = pg_catalog.lower(p_item->>'pizzaSizeId')
  ) THEN
    RETURN NEXT;
    RETURN;
  END IF;

  SELECT s.value INTO v_psize
  FROM pg_catalog.jsonb_array_elements(v_pdef.published_snapshot->'sizes') s
  WHERE s.value->>'id' = p_item->>'pizzaSizeId'
    AND s.value->>'variantId' = p_item->>'componentVariantId';
  IF v_psize IS NULL THEN
    RETURN NEXT;
    RETURN;
  END IF;

  -- Menor e maior preço entre sabores ativos elegíveis na loja
  SELECT MIN(eff_price), MAX(eff_price) INTO v_min_fl, v_max_fl
  FROM (
    SELECT COALESCE(
      (SELECT (ov.value->>'priceCents')::integer
       FROM pg_catalog.jsonb_array_elements(COALESCE(v_pcfg.config->'prices', '[]'::jsonb)) ov
       WHERE ov.value->>'sizeId' = v_psize->>'id' AND ov.value->>'flavorId' = fl.value->>'flavorId'
       LIMIT 1),
      (fl.value->>'priceCents')::integer
    ) AS eff_price
    FROM pg_catalog.jsonb_array_elements(v_psize->'flavors') fl
    JOIN public.catalog_pizza_flavors f
      ON f.tenant_id = p_tenant_id AND f.id = (fl.value->>'flavorId')::uuid AND f.active
    WHERE NOT EXISTS (
        SELECT 1 FROM pg_catalog.jsonb_array_elements_text(COALESCE(v_pcfg.config->'unavailableFlavorIds', '[]'::jsonb)) uf
        WHERE pg_catalog.lower(uf) = pg_catalog.lower(fl.value->>'flavorId')
      )
      AND (
        p_item->'pizzaAllowedFlavorIds' IS NULL
        OR pg_catalog.jsonb_typeof(p_item->'pizzaAllowedFlavorIds') <> 'array'
        OR pg_catalog.jsonb_array_length(p_item->'pizzaAllowedFlavorIds') = 0
        OR fl.value->>'flavorId' IN (SELECT pg_catalog.jsonb_array_elements_text(p_item->'pizzaAllowedFlavorIds'))
      )
  ) prices_q;

  IF v_min_fl IS NULL THEN
    RETURN NEXT;
    RETURN;
  END IF;

  -- Custos mínimo/máximo de complementos/bordas obrigatórios do tamanho
  IF v_psize->>'modifierProductId' IS NOT NULL AND v_psize->>'modifierProductId' <> '' THEN
    v_mod_pid := (v_psize->>'modifierProductId')::uuid;
    v_m_min := public.mvp17_min_modifier_cost(p_tenant_id, v_mod_pid, v_included);
    v_m_max := public.catalog_max_modifier_cost(p_tenant_id, v_mod_pid, v_included);
    v_m_ref := public.mvp17_min_modifier_cost(p_tenant_id, v_mod_pid, false);
  ELSIF v_psize->'modifierGroupIds' IS NOT NULL AND pg_catalog.jsonb_typeof(v_psize->'modifierGroupIds') = 'array' THEN
    FOR v_gid IN SELECT x::uuid FROM pg_catalog.jsonb_array_elements_text(v_psize->'modifierGroupIds') x LOOP
      SELECT * INTO v_g FROM public.catalog_modifier_groups WHERE tenant_id = p_tenant_id AND id = v_gid AND active;
      CONTINUE WHEN NOT FOUND;
      SELECT COALESCE(sum(LEAST(v_g.max_per_option, COALESCE(mo.max_quantity, v_g.max_per_option))), 0) INTO v_cap
      FROM public.catalog_modifier_options mo
      WHERE mo.tenant_id = p_tenant_id AND mo.group_id = v_g.id AND mo.active;
      IF v_cap < v_g.min_quantity THEN
        v_m_min := NULL; v_m_max := NULL; v_m_ref := NULL;
        EXIT;
      END IF;
      v_paid := GREATEST(0, v_g.min_quantity - v_g.free_quantity);
      v_gmin := 0;
      FOR v_o IN SELECT * FROM public.catalog_modifier_options WHERE tenant_id = p_tenant_id AND group_id = v_g.id AND active ORDER BY price_cents ASC, id LOOP
        v_take := LEAST(v_paid, v_g.max_per_option, COALESCE(v_o.max_quantity, v_g.max_per_option));
        v_gmin := v_gmin + v_take::bigint * v_o.price_cents;
        v_paid := v_paid - v_take;
      END LOOP;
      v_paid := GREATEST(0, v_g.min_quantity - v_g.free_quantity);
      v_gmax := 0;
      FOR v_o IN SELECT * FROM public.catalog_modifier_options WHERE tenant_id = p_tenant_id AND group_id = v_g.id AND active ORDER BY price_cents DESC, id LOOP
        v_take := LEAST(v_paid, v_g.max_per_option, COALESCE(v_o.max_quantity, v_g.max_per_option));
        v_gmax := v_gmax + v_take::bigint * v_o.price_cents;
        v_paid := v_paid - v_take;
      END LOOP;
      v_m_ref := v_m_ref + v_gmin;
      IF NOT v_included THEN
        v_m_min := v_m_min + v_gmin;
        v_m_max := v_m_max + v_gmax;
      END IF;
    END LOOP;
  END IF;

  min_price := v_min_fl;
  max_price := v_max_fl;
  min_mods := v_m_min;
  max_mods := v_m_max;
  ref_min_mods := v_m_ref;
  RETURN NEXT;
END;
$$;
REVOKE ALL ON FUNCTION public.mvp17_combo_item_price_bounds(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mvp17_combo_item_price_bounds(uuid, uuid, jsonb) TO service_role;

-- 7. Atualizar catalog_combo_max_price para usar mvp17_combo_item_price_bounds
CREATE OR REPLACE FUNCTION public.catalog_combo_max_price(p_tenant_id uuid,p_store_id uuid,p_snapshot jsonb,p_base integer)
RETURNS bigint LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE g jsonb; i record; mode text:=p_snapshot->>'pricingMode'; discount integer:=(p_snapshot->>'discountValue')::integer;
  total_score bigint:=0; total_mods bigint:=0; take integer; need integer; mods_need integer;
BEGIN
  FOR g IN SELECT value FROM pg_catalog.jsonb_array_elements(p_snapshot->'groups') LOOP
    need:=CASE WHEN g->>'kind'='choice' THEN (g->>'maxQuantity')::integer ELSE NULL END;
    mods_need:=need;
    FOR i IN
      SELECT q.*, CASE mode WHEN 'fixed' THEN q.mods*100
        WHEN 'fixed_plus_surcharges' THEN (q.sur+q.mods)*100
        WHEN 'sum_discount_percent' THEN (q.price::bigint+q.sur)*(100-discount)+q.mods*100
        ELSE (q.price::bigint+q.sur+q.mods)*100 END AS weight
      FROM (
        SELECT item, b.max_price AS price,
          (item->>'surchargeCents')::integer AS sur,
          b.max_mods AS mods
        FROM pg_catalog.jsonb_array_elements(g->'items') item
        CROSS JOIN LATERAL public.mvp17_combo_item_price_bounds(p_tenant_id, p_store_id, item) b
      ) q WHERE q.price IS NOT NULL AND q.mods IS NOT NULL ORDER BY weight DESC, item->>'id'
    LOOP
      take:=CASE WHEN need IS NULL THEN (i.item->>'quantity')::integer ELSE LEAST(need, COALESCE((i.item->>'maxPicks')::integer,(g->>'maxQuantity')::integer)) END;
      total_score:=total_score+take::bigint*i.weight;
      IF need IS NOT NULL THEN need:=need-take; END IF;
    END LOOP;
    FOR i IN
      SELECT item, b.max_mods AS mods
      FROM pg_catalog.jsonb_array_elements(g->'items') item
      CROSS JOIN LATERAL public.mvp17_combo_item_price_bounds(p_tenant_id, p_store_id, item) b
      WHERE b.max_price IS NOT NULL
      ORDER BY b.max_mods DESC NULLS LAST, item->>'id'
    LOOP
      CONTINUE WHEN i.mods IS NULL;
      take:=CASE WHEN mods_need IS NULL THEN (i.item->>'quantity')::integer ELSE LEAST(mods_need, COALESCE((i.item->>'maxPicks')::integer,(g->>'maxQuantity')::integer)) END;
      total_mods:=total_mods+take::bigint*i.mods;
      IF mods_need IS NOT NULL THEN mods_need:=mods_need-take; END IF;
    END LOOP;
  END LOOP;
  RETURN CASE mode WHEN 'fixed' THEN p_base+total_score/100
    WHEN 'fixed_plus_surcharges' THEN p_base+total_score/100
    WHEN 'sum_discount_fixed' THEN GREATEST(total_mods,total_score/100-discount)
    ELSE (total_score+99)/100 END;
END; $$;

-- 8. Atualizar catalog_fixed_discount_min para usar mvp17_combo_item_price_bounds
CREATE OR REPLACE FUNCTION public.catalog_fixed_discount_min(p_tenant_id uuid,p_store_id uuid,p_snapshot jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE states jsonb:='{"0:0":{"sum":0,"sur":0,"mods":0,"ref":0,"count":0,"cost":0}}';
  next_states jsonb; g jsonb; item jsonb; state jsonb; candidate jsonb; existing jsonb;
  discount bigint:=(p_snapshot->>'discountValue')::bigint;
  b record;
  price bigint; mods bigint; reference_mods bigint; sur bigint;
  need integer; cap integer; n integer; taken integer; sum_value bigint; sur_value bigint; mods_value bigint;
  key text; work integer:=0;
BEGIN
  FOR g IN SELECT value FROM pg_catalog.jsonb_array_elements(p_snapshot->'groups') LOOP
    need:=CASE WHEN g->>'kind'='fixed' THEN 0 ELSE (g->>'minQuantity')::integer END;
    FOR item IN SELECT value FROM pg_catalog.jsonb_array_elements(g->'items') ORDER BY value->>'id' LOOP
      SELECT * INTO b FROM public.mvp17_combo_item_price_bounds(p_tenant_id, p_store_id, item);
      price:=b.min_price;
      mods:=b.min_mods;
      reference_mods:=b.ref_min_mods;
      sur:=(item->>'surchargeCents')::bigint;
      IF g->>'kind'='fixed' AND (price IS NULL OR mods IS NULL OR reference_mods IS NULL) THEN RETURN NULL; END IF;
      cap:=CASE WHEN g->>'kind'='fixed' THEN (item->>'quantity')::integer
        WHEN price IS NULL OR mods IS NULL OR reference_mods IS NULL THEN 0
        ELSE LEAST(need, COALESCE((item->>'maxPicks')::integer,(g->>'maxQuantity')::integer)) END;
      next_states:='{}';
      FOR state IN SELECT value FROM pg_catalog.jsonb_each(states) LOOP
        FOR n IN (CASE WHEN g->>'kind'='fixed' THEN cap ELSE 0 END)..cap LOOP
          taken:=CASE WHEN g->>'kind'='fixed' THEN 0 ELSE (state->>'count')::integer+n END;
          CONTINUE WHEN taken>need;
          work:=work+1; IF work>100000 THEN RETURN NULL; END IF;
          sum_value:=(state->>'sum')::bigint+n*COALESCE(price,0);
          sur_value:=(state->>'sur')::bigint+n*sur;
          mods_value:=(state->>'mods')::bigint+n*COALESCE(mods,0);
          key:=taken::text||':'||LEAST(discount,sum_value+sur_value)::text;
          candidate:=pg_catalog.jsonb_build_object('sum',sum_value,'sur',sur_value,'mods',mods_value,
            'ref',(state->>'ref')::bigint+n*COALESCE(reference_mods,0),'count',taken,
            'cost',GREATEST(0,sum_value+sur_value-discount)+mods_value);
          existing:=next_states->key;
          IF existing IS NULL OR (candidate->>'cost')::bigint<(existing->>'cost')::bigint THEN
            next_states:=pg_catalog.jsonb_set(next_states,ARRAY[key],candidate);
          END IF;
        END LOOP;
      END LOOP;
      states:=next_states;
    END LOOP;
    SELECT COALESCE(pg_catalog.jsonb_object_agg('0:'||LEAST(discount,(value->>'sum')::bigint+(value->>'sur')::bigint)::text,
      pg_catalog.jsonb_set(value,'{count}','0')), '{}'::jsonb) INTO states FROM pg_catalog.jsonb_each(states) WHERE (value->>'count')::integer=need;
    IF states='{}'::jsonb THEN RETURN NULL; END IF;
  END LOOP;
  SELECT e.value INTO candidate FROM pg_catalog.jsonb_each(states) e ORDER BY (e.value->>'cost')::bigint,e.key LIMIT 1;
  RETURN candidate;
END; $$;

-- 9. Atualizar combo_storefront_summary para usar mvp17_combo_item_price_bounds
CREATE OR REPLACE FUNCTION public.combo_storefront_summary(
  p_tenant_id uuid, p_store_id uuid, p_at timestamptz DEFAULT pg_catalog.clock_timestamp()
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_def record;
  v_group jsonb;
  v_item record;
  v_tz text := public.mvp17_store_timezone(p_tenant_id, p_store_id);
  v_out jsonb := '[]'::jsonb;
  v_base integer;
  v_ok boolean;
  v_sum bigint;
  v_sur bigint;
  v_mods bigint;
  v_reference_mods bigint;
  v_need integer;
  v_cap integer;
  v_take integer;
  v_mode text;
  v_discount integer;
  v_unit bigint;
  v_mod_cost integer;
  v_price integer;
  v_surcharge integer;
  v_minimum jsonb;
BEGIN
  FOR v_def IN
    SELECT d.* FROM public.catalog_combo_definitions d
    JOIN public.catalog_products p ON p.tenant_id = d.tenant_id AND p.id = d.product_id AND p.status <> 'archived'
    JOIN public.catalog_categories c ON c.tenant_id = p.tenant_id AND c.id = p.category_id AND c.active
    WHERE d.tenant_id = p_tenant_id AND d.status = 'published' AND d.published_snapshot IS NOT NULL
    ORDER BY p.position, d.product_id
  LOOP
    CONTINUE WHEN NOT public.mvp17_schedule_ok(v_def.valid_from, v_def.valid_until, v_def.days_of_week, v_def.time_start, v_def.time_end, v_tz, p_at);
    SELECT COALESCE(sv.price_override_cents, v.price_cents) INTO v_base
    FROM public.catalog_variants v
    JOIN public.catalog_store_variants sv ON sv.tenant_id = v.tenant_id AND sv.store_id = p_store_id AND sv.variant_id = v.id AND sv.available
    WHERE v.tenant_id = p_tenant_id AND v.id = v_def.combo_variant_id AND v.active;
    CONTINUE WHEN v_base IS NULL;

    v_mode := v_def.published_snapshot->>'pricingMode';
    v_discount := (v_def.published_snapshot->>'discountValue')::integer;
    v_ok := true; v_sum := 0; v_sur := 0; v_mods := 0; v_reference_mods := 0;
    IF v_mode='sum_discount_fixed' THEN
      v_minimum:=public.catalog_fixed_discount_min(p_tenant_id,p_store_id,v_def.published_snapshot);
      CONTINUE WHEN v_minimum IS NULL;
      v_sum:=(v_minimum->>'sum')::bigint; v_sur:=(v_minimum->>'sur')::bigint;
      v_mods:=(v_minimum->>'mods')::bigint; v_reference_mods:=(v_minimum->>'ref')::bigint;
    ELSE
    FOR v_group IN SELECT value FROM pg_catalog.jsonb_array_elements(v_def.published_snapshot->'groups') LOOP
      v_need := CASE WHEN v_group->>'kind' = 'fixed' THEN NULL ELSE (v_group->>'minQuantity')::integer END;
      FOR v_item IN
        SELECT q.item, q.price, q.modcost, q.reference_modcost
        FROM (
          SELECT i.value AS item,
                 b.min_price AS price,
                 b.min_mods AS modcost,
                 b.ref_min_mods AS reference_modcost
          FROM pg_catalog.jsonb_array_elements(v_group->'items') i
          CROSS JOIN LATERAL public.mvp17_combo_item_price_bounds(p_tenant_id, p_store_id, i.value) b
        ) q
        ORDER BY
          CASE v_mode
            WHEN 'fixed' THEN COALESCE(q.modcost, 0)::bigint
            WHEN 'fixed_plus_surcharges' THEN (COALESCE((q.item->>'surchargeCents')::bigint, 0) + COALESCE(q.modcost, 0)::bigint)
            WHEN 'sum_discount_fixed' THEN (COALESCE(q.price, 0)::bigint + COALESCE((q.item->>'surchargeCents')::bigint, 0) + COALESCE(q.modcost, 0)::bigint)
            ELSE ((COALESCE(q.price, 0)::bigint + COALESCE((q.item->>'surchargeCents')::bigint, 0)) * (100 - v_discount) + COALESCE(q.modcost, 0)::bigint * 100)
          END,
          q.item->>'id'
      LOOP
        v_price := v_item.price;
        v_mod_cost := v_item.modcost;
        v_surcharge := CASE WHEN v_mode = 'fixed' THEN 0 ELSE (v_item.item->>'surchargeCents')::integer END;
        IF v_group->>'kind' = 'fixed' THEN
          IF v_price IS NULL OR v_mod_cost IS NULL OR v_item.reference_modcost IS NULL THEN v_ok := false; EXIT; END IF;
          v_take := (v_item.item->>'quantity')::integer;
        ELSE
          CONTINUE WHEN v_price IS NULL OR v_mod_cost IS NULL OR v_item.reference_modcost IS NULL OR v_need <= 0;
          v_cap := LEAST(COALESCE((v_item.item->>'maxPicks')::integer, (v_group->>'maxQuantity')::integer), (v_group->>'maxQuantity')::integer);
          v_take := LEAST(v_need, v_cap);
          v_need := v_need - v_take;
        END IF;
        v_sum := v_sum + v_take::bigint * v_price;
        v_sur := v_sur + v_take::bigint * v_surcharge;
        v_mods := v_mods + v_take::bigint * v_mod_cost;
        v_reference_mods := v_reference_mods + v_take::bigint * v_item.reference_modcost;
      END LOOP;
      IF NOT v_ok OR (v_group->>'kind' = 'choice' AND v_need > 0) THEN v_ok := false; EXIT; END IF;
    END LOOP;
    END IF;
    CONTINUE WHEN NOT v_ok;

    v_unit := CASE v_mode
      WHEN 'fixed' THEN v_base
      WHEN 'fixed_plus_surcharges' THEN v_base + v_sur
      WHEN 'sum_discount_fixed' THEN GREATEST(0, v_sum + v_sur - v_discount)
      ELSE (v_sum + v_sur) - ((v_sum + v_sur) * v_discount) / 100
    END;
    v_out := v_out || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'productId', v_def.product_id, 'variantId', v_def.combo_variant_id, 'version', v_def.published_version,
      'minPriceCents', v_unit + v_mods, 'referenceCents', v_sum + v_reference_mods,
      'minSurchargesCents', v_sur, 'minModifiersCents', v_mods,
      'savingsCents', GREATEST(0, v_sum + v_reference_mods - v_unit - v_mods),
      'priceFrom', public.catalog_combo_max_price(p_tenant_id,p_store_id,v_def.published_snapshot,v_base) > v_unit + v_mods
    ));
  END LOOP;
  RETURN v_out;
END;
$$;

-- 10. Atualizar resolve_combo_sale: delega picks de pizza para resolve_pizza_sale
CREATE OR REPLACE FUNCTION public.resolve_combo_sale(
  p_tenant_id uuid, p_store_id uuid, p_selection jsonb, p_at timestamptz DEFAULT pg_catalog.clock_timestamp()
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_def public.catalog_combo_definitions%ROWTYPE;
  v_product public.catalog_products%ROWTYPE;
  v_picks jsonb;
  v_pick jsonb;
  v_gpicks jsonb;
  v_group jsonb;
  v_item jsonb;
  v_snap jsonb;
  v_combo_id uuid;
  v_tz text;
  v_base integer;
  v_variant_name text;
  v_count integer;
  v_expected integer;
  v_matched integer := 0;
  v_comp_kind text;
  v_comp_price integer;
  v_surcharge integer;
  v_mods jsonb;
  v_pizza_sel jsonb;
  v_pizza_snap jsonb;
  v_pizza_extras bigint;
  v_pizza_waived bigint;
  v_mods_included boolean;
  v_fl_id text;
  v_components jsonb := '[]'::jsonb;
  v_sum_prices bigint := 0;
  v_sum_surcharges bigint := 0;
  v_extras bigint := 0;
  v_waived bigint := 0;
  v_mode text;
  v_discount integer;
  v_unit bigint;
  v_result jsonb;
  v_prod_name text;
  v_var_name text;
BEGIN
  IF pg_catalog.jsonb_typeof(p_selection) <> 'object' OR NOT public.mvp17_is_uuid(p_selection->>'comboProductId')
     OR COALESCE(p_selection->>'comboVersion', '') !~ '^[0-9]{1,9}$' THEN
    RAISE EXCEPTION 'combo_invalid_selection' USING ERRCODE = 'P0001';
  END IF;
  v_picks := COALESCE(p_selection->'picks', '[]'::jsonb);
  IF pg_catalog.jsonb_typeof(v_picks) <> 'array' OR pg_catalog.jsonb_array_length(v_picks) > 60 THEN
    RAISE EXCEPTION 'combo_invalid_selection' USING ERRCODE = 'P0001';
  END IF;
  FOR v_pick IN SELECT value FROM pg_catalog.jsonb_array_elements(v_picks) LOOP
    IF pg_catalog.jsonb_typeof(v_pick) <> 'object' OR NOT public.mvp17_is_uuid(v_pick->>'groupId') OR NOT public.mvp17_is_uuid(v_pick->>'itemId')
       OR (v_pick ? 'selections' AND pg_catalog.jsonb_typeof(v_pick->'selections') <> 'array') THEN
      RAISE EXCEPTION 'combo_invalid_selection' USING ERRCODE = 'P0001';
    END IF;
  END LOOP;

  v_combo_id := (p_selection->>'comboProductId')::uuid;
  SELECT * INTO v_def FROM public.catalog_combo_definitions WHERE tenant_id = p_tenant_id AND product_id = v_combo_id;
  IF NOT FOUND OR v_def.status <> 'published' OR v_def.published_snapshot IS NULL THEN
    RAISE EXCEPTION 'combo_unavailable' USING ERRCODE = 'P0001';
  END IF;
  IF v_def.published_version <> (p_selection->>'comboVersion')::integer THEN
    RAISE EXCEPTION 'combo_version_changed' USING ERRCODE = 'P0001';
  END IF;
  v_tz := public.mvp17_store_timezone(p_tenant_id, p_store_id);
  IF NOT public.mvp17_schedule_ok(v_def.valid_from, v_def.valid_until, v_def.days_of_week, v_def.time_start, v_def.time_end, v_tz, p_at) THEN
    RAISE EXCEPTION 'combo_outside_schedule' USING ERRCODE = 'P0001';
  END IF;
  SELECT p.* INTO v_product FROM public.catalog_products p
  JOIN public.catalog_categories c ON c.tenant_id = p.tenant_id AND c.id = p.category_id AND c.active
  WHERE p.tenant_id = p_tenant_id AND p.id = v_combo_id AND p.product_kind = 'combo' AND p.status <> 'archived';
  IF NOT FOUND THEN RAISE EXCEPTION 'combo_unavailable' USING ERRCODE = 'P0001'; END IF;
  SELECT COALESCE(sv.price_override_cents, v.price_cents), v.name INTO v_base, v_variant_name
  FROM public.catalog_variants v
  JOIN public.catalog_store_variants sv ON sv.tenant_id = v.tenant_id AND sv.store_id = p_store_id AND sv.variant_id = v.id AND sv.available
  WHERE v.tenant_id = p_tenant_id AND v.id = v_def.combo_variant_id AND v.active;
  IF NOT FOUND THEN RAISE EXCEPTION 'combo_unavailable_in_store' USING ERRCODE = 'P0001'; END IF;

  v_snap := v_def.published_snapshot;
  v_mode := v_snap->>'pricingMode';
  v_discount := (v_snap->>'discountValue')::integer;

  FOR v_group IN SELECT value FROM pg_catalog.jsonb_array_elements(v_snap->'groups') ORDER BY (value->>'position')::integer, value->>'id' LOOP
    SELECT COALESCE(pg_catalog.jsonb_agg(t.pk ORDER BY t.ord), '[]'::jsonb) INTO v_gpicks
    FROM pg_catalog.jsonb_array_elements(v_picks) WITH ORDINALITY t(pk, ord)
    WHERE pg_catalog.lower(t.pk->>'groupId') = v_group->>'id';
    v_count := pg_catalog.jsonb_array_length(v_gpicks);
    v_matched := v_matched + v_count;

    IF v_group->>'kind' = 'fixed' THEN
      SELECT COALESCE(sum((i.value->>'quantity')::integer), 0) INTO v_expected FROM pg_catalog.jsonb_array_elements(v_group->'items') i;
      IF v_count <> v_expected THEN RAISE EXCEPTION 'combo_group_cardinality' USING ERRCODE = 'P0001'; END IF;
      FOR v_item IN SELECT value FROM pg_catalog.jsonb_array_elements(v_group->'items') LOOP
        IF (SELECT count(*) FROM pg_catalog.jsonb_array_elements(v_gpicks) x WHERE pg_catalog.lower(x->>'itemId') = v_item->>'id') <> (v_item->>'quantity')::integer THEN
          RAISE EXCEPTION 'combo_group_cardinality' USING ERRCODE = 'P0001';
        END IF;
      END LOOP;
    ELSE
      IF v_count < (v_group->>'minQuantity')::integer OR v_count > (v_group->>'maxQuantity')::integer THEN
        RAISE EXCEPTION 'combo_group_cardinality' USING ERRCODE = 'P0001';
      END IF;
      FOR v_item IN SELECT value FROM pg_catalog.jsonb_array_elements(v_group->'items') LOOP
        IF (SELECT count(*) FROM pg_catalog.jsonb_array_elements(v_gpicks) x WHERE pg_catalog.lower(x->>'itemId') = v_item->>'id')
           > COALESCE((v_item->>'maxPicks')::integer, (v_group->>'maxQuantity')::integer) THEN
          RAISE EXCEPTION 'combo_item_limit' USING ERRCODE = 'P0001';
        END IF;
      END LOOP;
    END IF;

    FOR v_pick IN SELECT value FROM pg_catalog.jsonb_array_elements(v_gpicks) LOOP
      SELECT i.value INTO v_item FROM pg_catalog.jsonb_array_elements(v_group->'items') i WHERE i.value->>'id' = pg_catalog.lower(v_pick->>'itemId');
      IF v_item IS NULL THEN RAISE EXCEPTION 'combo_invalid_pick' USING ERRCODE = 'P0001'; END IF;
      v_comp_kind := COALESCE(v_item->>'componentKind', 'simple');
      v_surcharge := CASE WHEN v_mode = 'fixed' THEN 0 ELSE (v_item->>'surchargeCents')::integer END;
      v_mods_included := COALESCE((v_item->>'modifiersIncluded')::boolean, false);

      IF v_comp_kind = 'pizza' THEN
        v_pizza_sel := v_pick->'pizza';
        IF v_pizza_sel IS NULL OR pg_catalog.jsonb_typeof(v_pizza_sel) <> 'object' THEN
          RAISE EXCEPTION 'combo_pizza_selection_required' USING ERRCODE = 'P0001';
        END IF;
        IF pg_catalog.lower(COALESCE(v_pizza_sel->>'sizeId', '')) <> pg_catalog.lower(COALESCE(v_item->>'pizzaSizeId', '')) THEN
          RAISE EXCEPTION 'combo_pizza_size_mismatch' USING ERRCODE = 'P0001';
        END IF;
        IF v_item->>'pizzaMaxParts' IS NOT NULL AND (v_pizza_sel->>'parts')::integer > (v_item->>'pizzaMaxParts')::integer THEN
          RAISE EXCEPTION 'combo_pizza_parts_exceeded' USING ERRCODE = 'P0001';
        END IF;
        IF v_item->'pizzaAllowedFlavorIds' IS NOT NULL
           AND pg_catalog.jsonb_typeof(v_item->'pizzaAllowedFlavorIds') = 'array'
           AND pg_catalog.jsonb_array_length(v_item->'pizzaAllowedFlavorIds') > 0 THEN
          FOR v_fl_id IN SELECT pg_catalog.lower(x) FROM pg_catalog.jsonb_array_elements_text(v_pizza_sel->'flavorIds') x LOOP
            IF NOT EXISTS (
              SELECT 1 FROM pg_catalog.jsonb_array_elements_text(v_item->'pizzaAllowedFlavorIds') a
              WHERE pg_catalog.lower(a) = v_fl_id
            ) THEN
              RAISE EXCEPTION 'combo_pizza_flavor_not_allowed' USING ERRCODE = 'P0001';
            END IF;
          END LOOP;
        END IF;

        v_pizza_snap := public.resolve_pizza_sale(
          p_tenant_id, p_store_id, (v_item->>'componentProductId')::uuid, v_pizza_sel
        );
        v_comp_price := (v_pizza_snap->>'baseCents')::integer;
        IF v_mods_included THEN
          v_pizza_extras := 0;
          v_pizza_waived := COALESCE((v_pizza_snap->>'extrasCents')::bigint, 0);
        ELSE
          v_pizza_extras := COALESCE((v_pizza_snap->>'extrasCents')::bigint, 0);
          v_pizza_waived := 0;
        END IF;

        v_sum_prices := v_sum_prices + v_comp_price;
        v_sum_surcharges := v_sum_surcharges + v_surcharge;
        v_extras := v_extras + v_pizza_extras;
        v_waived := v_waived + v_pizza_waived;

        v_components := v_components || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
          'groupId', v_group->>'id', 'groupName', v_group->>'name', 'itemId', v_item->>'id',
          'componentKind', 'pizza',
          'productId', v_item->>'componentProductId', 'productName', v_pizza_snap->>'pizzaName',
          'variantId', v_item->>'componentVariantId', 'variantName', v_pizza_snap->>'sizeName',
          'unitPriceCents', v_comp_price, 'surchargeCents', v_surcharge,
          'modifiersIncluded', v_mods_included,
          'modifiers', COALESCE(v_pizza_snap->'modifiers', '[]'::jsonb),
          'extrasCents', v_pizza_extras, 'waivedCents', v_pizza_waived,
          'pizza', v_pizza_snap
        ));
      ELSE
        v_comp_price := public.mvp17_component_price(p_tenant_id, p_store_id, (v_item->>'componentVariantId')::uuid);
        IF v_comp_price IS NULL THEN RAISE EXCEPTION 'combo_component_unavailable' USING ERRCODE = 'P0001'; END IF;
        v_mods := public.price_component_modifiers(
          p_tenant_id, (v_item->>'componentProductId')::uuid, COALESCE(v_pick->'selections', '[]'::jsonb),
          v_mods_included);
        SELECT p.name INTO v_prod_name FROM public.catalog_products p WHERE p.tenant_id = p_tenant_id AND p.id = (v_item->>'componentProductId')::uuid;
        SELECT v.name INTO v_var_name FROM public.catalog_variants v WHERE v.tenant_id = p_tenant_id AND v.id = (v_item->>'componentVariantId')::uuid;
        v_sum_prices := v_sum_prices + v_comp_price;
        v_sum_surcharges := v_sum_surcharges + v_surcharge;
        v_extras := v_extras + (v_mods->>'extrasCents')::bigint;
        v_waived := v_waived + (v_mods->>'waivedCents')::bigint;
        v_components := v_components || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
          'groupId', v_group->>'id', 'groupName', v_group->>'name', 'itemId', v_item->>'id',
          'componentKind', 'simple',
          'productId', v_item->>'componentProductId', 'productName', v_prod_name,
          'variantId', v_item->>'componentVariantId', 'variantName', v_var_name,
          'unitPriceCents', v_comp_price, 'surchargeCents', v_surcharge,
          'modifiersIncluded', v_mods_included,
          'modifiers', v_mods->'lines', 'extrasCents', (v_mods->>'extrasCents')::bigint, 'waivedCents', (v_mods->>'waivedCents')::bigint
        ));
      END IF;
    END LOOP;
  END LOOP;
  IF v_matched <> pg_catalog.jsonb_array_length(v_picks) THEN
    RAISE EXCEPTION 'combo_invalid_pick' USING ERRCODE = 'P0001';
  END IF;

  v_unit := CASE v_mode
    WHEN 'fixed' THEN v_base
    WHEN 'fixed_plus_surcharges' THEN v_base + v_sum_surcharges
    WHEN 'sum_discount_fixed' THEN GREATEST(0, v_sum_prices + v_sum_surcharges - v_discount)
    WHEN 'sum_discount_percent' THEN (v_sum_prices + v_sum_surcharges) - ((v_sum_prices + v_sum_surcharges) * v_discount) / 100
  END;
  IF v_unit IS NULL OR v_unit + v_extras > 100000000 THEN RAISE EXCEPTION 'price_overflow' USING ERRCODE = 'P0001'; END IF;

  v_result := pg_catalog.jsonb_build_object(
    'schemaVersion', 1, 'comboProductId', v_combo_id, 'comboVersion', v_def.published_version,
    'comboVariantId', v_def.combo_variant_id, 'comboName', v_product.name, 'comboVariantName', v_variant_name,
    'storeId', p_store_id, 'pricingMode', v_mode, 'discountValue', v_discount,
    'baseCents', v_unit, 'extrasCents', v_extras, 'unitTotalCents', v_unit + v_extras,
    'referenceCents', v_sum_prices, 'savingsCents', GREATEST(0, v_sum_prices - v_unit),
    'waivedModifiersCents', v_waived, 'components', v_components
  );
  RETURN v_result || pg_catalog.jsonb_build_object(
    'compositionHash', pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_result::text, 'UTF8')), 'hex'));
END;
$$;

-- Garantir ACLs estritas (service_role only) em todas as funções atualizadas
REVOKE ALL ON FUNCTION public.save_combo_draft(uuid, uuid, integer, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_combo_draft(uuid, uuid, integer, jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.mvp17_combo_draft_snapshot(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mvp17_combo_draft_snapshot(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.publish_combo(uuid, uuid, integer, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.publish_combo(uuid, uuid, integer, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.catalog_combo_max_price(uuid, uuid, jsonb, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.catalog_combo_max_price(uuid, uuid, jsonb, integer) TO service_role;
REVOKE ALL ON FUNCTION public.catalog_fixed_discount_min(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.catalog_fixed_discount_min(uuid, uuid, jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.combo_storefront_summary(uuid, uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.combo_storefront_summary(uuid, uuid, timestamptz) TO service_role;
REVOKE ALL ON FUNCTION public.resolve_combo_sale(uuid, uuid, jsonb, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_combo_sale(uuid, uuid, jsonb, timestamptz) TO service_role;
