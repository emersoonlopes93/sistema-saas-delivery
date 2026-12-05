-- Restore the paginated administrative summaries while excluding combos.
CREATE OR REPLACE FUNCTION public.catalog_search_products(
  p_tenant_id uuid, p_store_id uuid, p_status text, p_category_id uuid,
  p_search text, p_availability text, p_limit integer, p_offset integer
) RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH filtered AS MATERIALIZED (
    SELECT p.* FROM public.catalog_products p
    WHERE p.tenant_id = p_tenant_id
      AND p.product_kind = 'simple'
      AND (p_status IS NULL OR p.status = p_status)
      AND (p_category_id IS NULL OR p.category_id = p_category_id)
      AND (p_search = '' OR pg_catalog.strpos(pg_catalog.lower(p.name), pg_catalog.lower(p_search)) > 0)
      AND (p_availability IS NULL OR (
        EXISTS (
          SELECT 1 FROM public.catalog_store_variants sv
          JOIN public.catalog_variants v ON v.tenant_id = sv.tenant_id AND v.product_id = sv.product_id AND v.id = sv.variant_id
          WHERE sv.tenant_id = p_tenant_id AND sv.store_id = p_store_id AND sv.product_id = p.id AND sv.available AND v.active
        ) = (p_availability = 'available')
      ))
  ), page AS (
    SELECT * FROM filtered ORDER BY position, id LIMIT p_limit OFFSET p_offset
  ), enriched AS (
    SELECT page.*, category.name AS category_name,
      prices.min_price_cents, prices.max_price_cents, COALESCE(prices.available, false) AS available_in_store
    FROM page
    JOIN public.catalog_categories category ON category.tenant_id = page.tenant_id AND category.id = page.category_id
    LEFT JOIN LATERAL (
      SELECT min(COALESCE(sv.price_override_cents, v.price_cents)) FILTER (WHERE v.active) AS min_price_cents,
        max(COALESCE(sv.price_override_cents, v.price_cents)) FILTER (WHERE v.active) AS max_price_cents,
        bool_or(v.active AND COALESCE(sv.available, false)) AS available
      FROM public.catalog_variants v
      LEFT JOIN public.catalog_store_variants sv ON sv.tenant_id = v.tenant_id AND sv.product_id = v.product_id AND sv.variant_id = v.id AND sv.store_id = p_store_id
      WHERE v.tenant_id = page.tenant_id AND v.product_id = page.id
    ) prices ON true
  )
  SELECT pg_catalog.jsonb_build_object('items', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(enriched) ORDER BY position, id) FROM enriched), '[]'::jsonb), 'total', (SELECT pg_catalog.count(*) FROM filtered), 'limit', p_limit, 'offset', p_offset);
$$;

-- Explicit opt-in: existing named options retain their commercial meaning and IDs.
ALTER TABLE public.catalog_products ADD COLUMN sales_mode text NOT NULL DEFAULT 'options'
  CHECK (sales_mode IN ('single', 'options'));

CREATE FUNCTION public.catalog_set_sales_mode(p_tenant_id uuid, p_product_id uuid, p_mode text, p_price integer, p_expected_updated_at timestamptz, p_expected_variant_updated_at timestamptz DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE v_product public.catalog_products%ROWTYPE; v_variant public.catalog_variants%ROWTYPE; v_count integer;
BEGIN
  SELECT * INTO v_product FROM public.catalog_products WHERE tenant_id=p_tenant_id AND id=p_product_id AND product_kind='simple' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'product_not_found'; END IF;
  IF p_expected_updated_at IS NULL OR v_product.updated_at <> p_expected_updated_at THEN RAISE EXCEPTION 'product_revision_conflict'; END IF;
  IF p_mode NOT IN ('single','options') THEN RAISE EXCEPTION 'invalid_sales_mode'; END IF;
  IF p_mode='single' THEN
    SELECT count(*) INTO v_count FROM public.catalog_variants WHERE tenant_id=p_tenant_id AND product_id=p_product_id;
    IF v_count > 1 THEN RAISE EXCEPTION 'single_price_requires_one_option'; END IF;
    IF p_price IS NULL OR p_price < 0 OR p_price > 100000000 THEN RAISE EXCEPTION 'invalid_price'; END IF;
    SELECT * INTO v_variant FROM public.catalog_variants WHERE tenant_id=p_tenant_id AND product_id=p_product_id FOR UPDATE;
    IF FOUND THEN
      IF p_expected_variant_updated_at IS NULL OR v_variant.updated_at <> p_expected_variant_updated_at THEN RAISE EXCEPTION 'product_revision_conflict'; END IF;
      UPDATE public.catalog_variants SET price_cents=p_price WHERE tenant_id=p_tenant_id AND id=v_variant.id;
    ELSE
      INSERT INTO public.catalog_variants(tenant_id,product_id,name,price_cents) VALUES(p_tenant_id,p_product_id,'Único',p_price);
    END IF;
  END IF;
  UPDATE public.catalog_products SET sales_mode=p_mode, updated_at=clock_timestamp() WHERE tenant_id=p_tenant_id AND id=p_product_id RETURNING * INTO v_product;
  RETURN to_jsonb(v_product);
END; $$;
REVOKE ALL ON FUNCTION public.catalog_set_sales_mode(uuid,uuid,text,integer,timestamptz,timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.catalog_set_sales_mode(uuid,uuid,text,integer,timestamptz,timestamptz) TO service_role;

-- New records only. Count ALL active tenant stores, never the employee's accessible list.
CREATE FUNCTION public.catalog_initial_store_availability() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE v_store uuid;
BEGIN
  SELECT (array_agg(id))[1] INTO v_store FROM public.stores WHERE tenant_id=NEW.tenant_id AND status='active' HAVING count(*)=1;
  IF v_store IS NOT NULL THEN
    IF TG_TABLE_NAME='catalog_variants' THEN
      INSERT INTO public.catalog_store_variants(tenant_id,store_id,product_id,variant_id,available)
      VALUES(NEW.tenant_id,v_store,NEW.product_id,NEW.id,true) ON CONFLICT DO NOTHING;
    ELSIF TG_TABLE_NAME='catalog_showcases' THEN
      INSERT INTO public.catalog_showcase_stores(tenant_id,store_id,showcase_id) VALUES(NEW.tenant_id,v_store,NEW.id) ON CONFLICT DO NOTHING;
    END IF;
  END IF;
  RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.catalog_initial_store_availability() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER catalog_variant_initial_store AFTER INSERT ON public.catalog_variants FOR EACH ROW EXECUTE FUNCTION public.catalog_initial_store_availability();
CREATE TRIGGER catalog_showcase_initial_store AFTER INSERT ON public.catalog_showcases FOR EACH ROW EXECUTE FUNCTION public.catalog_initial_store_availability();

CREATE TABLE public.catalog_product_copies (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id), request_id uuid NOT NULL,
  store_id uuid NOT NULL,
  source_id uuid NOT NULL, product_id uuid NOT NULL,
  PRIMARY KEY(tenant_id,request_id),
  FOREIGN KEY(tenant_id,store_id) REFERENCES public.stores(tenant_id,id),
  FOREIGN KEY(tenant_id,source_id) REFERENCES public.catalog_products(tenant_id,id),
  FOREIGN KEY(tenant_id,product_id) REFERENCES public.catalog_products(tenant_id,id)
);
ALTER TABLE public.catalog_product_copies ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.catalog_product_copies FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.catalog_product_copies TO service_role;

CREATE FUNCTION public.catalog_duplicate_product(p_tenant_id uuid,p_store_id uuid,p_source_id uuid,p_request_id uuid,p_product_id uuid,p_image_path text,p_actor_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE v_source public.catalog_products%ROWTYPE; v_copy public.catalog_product_copies%ROWTYPE; v_variant record; v_id uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant_id::text||p_request_id::text,0));
  SELECT * INTO v_copy FROM public.catalog_product_copies WHERE tenant_id=p_tenant_id AND request_id=p_request_id;
  IF FOUND THEN
    IF v_copy.source_id<>p_source_id OR v_copy.store_id<>p_store_id THEN RAISE EXCEPTION 'duplicate_request_conflict'; END IF;
    RETURN jsonb_build_object('id',v_copy.product_id);
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.stores WHERE tenant_id=p_tenant_id AND id=p_store_id AND status='active') THEN RAISE EXCEPTION 'invalid_store'; END IF;
  SELECT * INTO v_source FROM public.catalog_products WHERE tenant_id=p_tenant_id AND id=p_source_id AND product_kind='simple' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'product_not_found'; END IF;
  IF p_image_path IS NOT NULL AND p_image_path NOT LIKE p_tenant_id::text||'/'||p_product_id::text||'/%' THEN RAISE EXCEPTION 'invalid_image_path'; END IF;
  IF v_source.image_path IS NOT NULL AND p_image_path IS NULL THEN RAISE EXCEPTION 'image_copy_required'; END IF;
  INSERT INTO public.catalog_products(id,tenant_id,category_id,name,description,image_path,status,position,sales_mode)
  VALUES(p_product_id,p_tenant_id,v_source.category_id,left(v_source.name,112)||' (cópia)',v_source.description,p_image_path,'draft',v_source.position,v_source.sales_mode);
  FOR v_variant IN SELECT * FROM public.catalog_variants WHERE tenant_id=p_tenant_id AND product_id=p_source_id ORDER BY id FOR SHARE LOOP
    v_id:=gen_random_uuid();
    INSERT INTO public.catalog_variants(id,tenant_id,product_id,name,price_cents,active,position)
    VALUES(v_id,p_tenant_id,p_product_id,v_variant.name,v_variant.price_cents,v_variant.active,v_variant.position);
    INSERT INTO public.catalog_store_variants(tenant_id,store_id,product_id,variant_id,available,price_override_cents)
    SELECT tenant_id,store_id,p_product_id,v_id,available,price_override_cents FROM public.catalog_store_variants
    WHERE tenant_id=p_tenant_id AND store_id=p_store_id AND variant_id=v_variant.id
    ON CONFLICT(tenant_id,store_id,variant_id) DO UPDATE SET available=EXCLUDED.available,price_override_cents=EXCLUDED.price_override_cents;
  END LOOP;
  INSERT INTO public.catalog_product_groups(tenant_id,product_id,group_id,position)
  SELECT tenant_id,p_product_id,group_id,position FROM public.catalog_product_groups WHERE tenant_id=p_tenant_id AND product_id=p_source_id;
  INSERT INTO public.catalog_product_labels(tenant_id,product_id,label_id)
  SELECT tenant_id,p_product_id,label_id FROM public.catalog_product_labels WHERE tenant_id=p_tenant_id AND product_id=p_source_id;
  INSERT INTO public.catalog_product_copies(tenant_id,request_id,store_id,source_id,product_id) VALUES(p_tenant_id,p_request_id,p_store_id,p_source_id,p_product_id);
  INSERT INTO public.audit_logs(tenant_id,user_id,action,entity_type,entity_id,new_values)
  VALUES(p_tenant_id,p_actor_id,'CATALOG_PRODUCT_DUPLICATED','catalog_products',p_product_id,jsonb_build_object('sourceProductId',p_source_id));
  RETURN jsonb_build_object('id',p_product_id);
END; $$;
REVOKE ALL ON FUNCTION public.catalog_duplicate_product(uuid,uuid,uuid,uuid,uuid,text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.catalog_duplicate_product(uuid,uuid,uuid,uuid,uuid,text,uuid) TO service_role;

-- Publish inside a subtransaction solely to run the existing authoritative summary.
-- The deliberate exception rolls back publication, audit, and every temporary change.
CREATE FUNCTION public.catalog_preview_combo(p_tenant_id uuid,p_store_id uuid,p_product_id uuid,p_revision integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE v_result jsonb;
BEGIN
  BEGIN
    PERFORM public.publish_combo(p_tenant_id,p_product_id,p_revision,NULL);
    SELECT value INTO v_result FROM jsonb_array_elements(public.combo_storefront_summary(p_tenant_id,p_store_id)) WHERE value->>'productId'=p_product_id::text;
    RAISE EXCEPTION USING ERRCODE='ZP001', MESSAGE='preview_rollback';
  EXCEPTION WHEN SQLSTATE 'ZP001' THEN NULL;
  END;
  RETURN v_result;
END; $$;
REVOKE ALL ON FUNCTION public.catalog_preview_combo(uuid,uuid,uuid,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.catalog_preview_combo(uuid,uuid,uuid,integer) TO service_role;

ALTER TABLE public.catalog_combo_definitions ADD COLUMN creation_request_id uuid;
CREATE UNIQUE INDEX catalog_combo_creation_once ON public.catalog_combo_definitions(tenant_id,creation_request_id) WHERE creation_request_id IS NOT NULL;
CREATE FUNCTION public.catalog_create_combo_once(p_tenant_id uuid,p_request_id uuid,p_category_id uuid,p_name text,p_description text,p_base_price_cents integer,p_pricing_mode text,p_discount_value integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE v_result jsonb; v_id uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant_id::text||p_request_id::text,0));
  SELECT product_id INTO v_id FROM public.catalog_combo_definitions WHERE tenant_id=p_tenant_id AND creation_request_id=p_request_id;
  IF FOUND THEN RETURN jsonb_build_object('productId',v_id); END IF;
  v_result:=public.create_combo_draft(p_tenant_id,p_category_id,p_name,p_description,p_base_price_cents,p_pricing_mode,p_discount_value);
  UPDATE public.catalog_combo_definitions SET creation_request_id=p_request_id WHERE tenant_id=p_tenant_id AND product_id=(v_result->>'productId')::uuid;
  RETURN v_result;
END; $$;
REVOKE ALL ON FUNCTION public.catalog_create_combo_once(uuid,uuid,uuid,text,text,integer,text,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.catalog_create_combo_once(uuid,uuid,uuid,text,text,integer,text,integer) TO service_role;



CREATE FUNCTION public.catalog_single_option_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE v_mode text;
BEGIN
  SELECT sales_mode INTO v_mode FROM public.catalog_products WHERE tenant_id=NEW.tenant_id AND id=NEW.product_id FOR UPDATE;
  IF v_mode='single' AND EXISTS(SELECT 1 FROM public.catalog_variants WHERE tenant_id=NEW.tenant_id AND product_id=NEW.product_id AND id<>NEW.id) THEN
    RAISE EXCEPTION 'single_price_requires_one_option';
  END IF;
  RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.catalog_single_option_guard() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER catalog_single_option_guard BEFORE INSERT OR UPDATE OF product_id ON public.catalog_variants FOR EACH ROW EXECUTE FUNCTION public.catalog_single_option_guard();

-- Maximum charge among REQUIRED modifier selections only. Optional additions remain
-- charged by resolve_combo_sale, but do not determine advertised price variability.
CREATE FUNCTION public.catalog_max_modifier_cost(p_tenant_id uuid,p_product_id uuid,p_included boolean)
RETURNS bigint LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE g record; o record; capacity integer; paid integer; take integer; total bigint:=0;
BEGIN
  FOR g IN SELECT mg.* FROM public.catalog_product_groups pg JOIN public.catalog_modifier_groups mg ON mg.tenant_id=pg.tenant_id AND mg.id=pg.group_id AND mg.active
    WHERE pg.tenant_id=p_tenant_id AND pg.product_id=p_product_id LOOP
    SELECT coalesce(sum(least(g.max_per_option,coalesce(mo.max_quantity,g.max_per_option))),0) INTO capacity
      FROM public.catalog_modifier_options mo WHERE mo.tenant_id=p_tenant_id AND mo.group_id=g.id AND mo.active;
    IF capacity<g.min_quantity THEN RETURN NULL; END IF;
    paid:=greatest(0,g.min_quantity-g.free_quantity);
    FOR o IN SELECT * FROM public.catalog_modifier_options WHERE tenant_id=p_tenant_id AND group_id=g.id AND active ORDER BY price_cents DESC,id LOOP
      take:=least(paid,g.max_per_option,coalesce(o.max_quantity,g.max_per_option));
      total:=total+take::bigint*o.price_cents; paid:=paid-take;
    END LOOP;
  END LOOP;
  RETURN CASE WHEN p_included THEN 0 ELSE total END;
END; $$;
REVOKE ALL ON FUNCTION public.catalog_max_modifier_cost(uuid,uuid,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.catalog_max_modifier_cost(uuid,uuid,boolean) TO service_role;

-- Maximum feasible total uses the same published snapshot and store eligibility.
-- For fixed discounts max(parts-discount,0)+mods = max(parts+mods-discount,mods).
CREATE FUNCTION public.catalog_combo_max_price(p_tenant_id uuid,p_store_id uuid,p_snapshot jsonb,p_base integer)
RETURNS bigint LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE g jsonb; i record; mode text:=p_snapshot->>'pricingMode'; discount integer:=(p_snapshot->>'discountValue')::integer;
  total_score bigint:=0; total_mods bigint:=0; score bigint; take integer; need integer; mods_need integer; subtotal bigint;
BEGIN
  FOR g IN SELECT value FROM jsonb_array_elements(p_snapshot->'groups') LOOP
    need:=CASE WHEN g->>'kind'='choice' THEN (g->>'maxQuantity')::integer ELSE NULL END;
    mods_need:=need; subtotal:=0;
    FOR i IN
      SELECT q.*, CASE mode WHEN 'fixed' THEN q.mods*100
        WHEN 'fixed_plus_surcharges' THEN (q.sur+q.mods)*100
        WHEN 'sum_discount_percent' THEN (q.price::bigint+q.sur)*(100-discount)+q.mods*100
        ELSE (q.price::bigint+q.sur+q.mods)*100 END AS weight
      FROM (
        SELECT item,public.mvp17_component_price(p_tenant_id,p_store_id,(item->>'componentVariantId')::uuid) AS price,
          (item->>'surchargeCents')::integer AS sur,
          public.catalog_max_modifier_cost(p_tenant_id,(item->>'componentProductId')::uuid,coalesce((item->>'modifiersIncluded')::boolean,false)) AS mods
        FROM jsonb_array_elements(g->'items') item
      ) q WHERE q.price IS NOT NULL AND q.mods IS NOT NULL ORDER BY weight DESC,item->>'id'
    LOOP
      take:=CASE WHEN need IS NULL THEN (i.item->>'quantity')::integer ELSE least(need,coalesce((i.item->>'maxPicks')::integer,(g->>'maxQuantity')::integer)) END;
      total_score:=total_score+take::bigint*i.weight;
      IF need IS NOT NULL THEN need:=need-take; END IF;
    END LOOP;
    -- An independent feasible composition maximizes just modifier charges.
    FOR i IN
      SELECT item,public.catalog_max_modifier_cost(p_tenant_id,(item->>'componentProductId')::uuid,coalesce((item->>'modifiersIncluded')::boolean,false)) AS mods
      FROM jsonb_array_elements(g->'items') item
      WHERE public.mvp17_component_price(p_tenant_id,p_store_id,(item->>'componentVariantId')::uuid) IS NOT NULL
      ORDER BY mods DESC NULLS LAST,item->>'id'
    LOOP
      CONTINUE WHEN i.mods IS NULL;
      take:=CASE WHEN mods_need IS NULL THEN (i.item->>'quantity')::integer ELSE least(mods_need,coalesce((i.item->>'maxPicks')::integer,(g->>'maxQuantity')::integer)) END;
      total_mods:=total_mods+take::bigint*i.mods;
      IF mods_need IS NOT NULL THEN mods_need:=mods_need-take; END IF;
    END LOOP;
  END LOOP;
  RETURN CASE mode WHEN 'fixed' THEN p_base+total_score/100
    WHEN 'fixed_plus_surcharges' THEN p_base+total_score/100
    WHEN 'sum_discount_fixed' THEN greatest(total_mods,total_score/100-discount)
    ELSE (total_score+99)/100 END;
END; $$;
REVOKE ALL ON FUNCTION public.catalog_combo_max_price(uuid,uuid,jsonb,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.catalog_combo_max_price(uuid,uuid,jsonb,integer) TO service_role;

-- Sparse exact DP: states with the same capped eligible subtotal and group count
-- retain the cheapest valid composition. Above the discount all future costs are
-- linear. Original totals are retained for reference/savings from that composition.
-- A bounded work budget fails closed (no advertised summary), never estimates.
CREATE FUNCTION public.catalog_fixed_discount_min(p_tenant_id uuid,p_store_id uuid,p_snapshot jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE states jsonb:='{"0:0":{"sum":0,"sur":0,"mods":0,"ref":0,"count":0,"cost":0}}';
  next_states jsonb; g jsonb; item jsonb; state jsonb; candidate jsonb; existing jsonb;
  discount bigint:=(p_snapshot->>'discountValue')::bigint;
  price bigint; mods bigint; reference_mods bigint; sur bigint;
  need integer; cap integer; n integer; taken integer; sum_value bigint; sur_value bigint; mods_value bigint;
  key text; work integer:=0;
BEGIN
  FOR g IN SELECT value FROM jsonb_array_elements(p_snapshot->'groups') LOOP
    need:=CASE WHEN g->>'kind'='fixed' THEN 0 ELSE (g->>'minQuantity')::integer END;
    FOR item IN SELECT value FROM jsonb_array_elements(g->'items') ORDER BY value->>'id' LOOP
      price:=public.mvp17_component_price(p_tenant_id,p_store_id,(item->>'componentVariantId')::uuid);
      mods:=public.mvp17_min_modifier_cost(p_tenant_id,(item->>'componentProductId')::uuid,coalesce((item->>'modifiersIncluded')::boolean,false));
      reference_mods:=public.mvp17_min_modifier_cost(p_tenant_id,(item->>'componentProductId')::uuid,false);
      sur:=(item->>'surchargeCents')::bigint;
      IF g->>'kind'='fixed' AND (price IS NULL OR mods IS NULL OR reference_mods IS NULL) THEN RETURN NULL; END IF;
      cap:=CASE WHEN g->>'kind'='fixed' THEN (item->>'quantity')::integer
        WHEN price IS NULL OR mods IS NULL OR reference_mods IS NULL THEN 0
        ELSE least(need,coalesce((item->>'maxPicks')::integer,(g->>'maxQuantity')::integer)) END;
      next_states:='{}';
      FOR state IN SELECT value FROM jsonb_each(states) LOOP
        FOR n IN (CASE WHEN g->>'kind'='fixed' THEN cap ELSE 0 END)..cap LOOP
          taken:=CASE WHEN g->>'kind'='fixed' THEN 0 ELSE (state->>'count')::integer+n END;
          CONTINUE WHEN taken>need;
          work:=work+1; IF work>100000 THEN RETURN NULL; END IF;
          sum_value:=(state->>'sum')::bigint+n*coalesce(price,0);
          sur_value:=(state->>'sur')::bigint+n*sur;
          mods_value:=(state->>'mods')::bigint+n*coalesce(mods,0);
          key:=taken::text||':'||least(discount,sum_value+sur_value)::text;
          candidate:=jsonb_build_object('sum',sum_value,'sur',sur_value,'mods',mods_value,
            'ref',(state->>'ref')::bigint+n*coalesce(reference_mods,0),'count',taken,
            'cost',greatest(0,sum_value+sur_value-discount)+mods_value);
          existing:=next_states->key;
          IF existing IS NULL OR (candidate->>'cost')::bigint<(existing->>'cost')::bigint THEN
            next_states:=jsonb_set(next_states,ARRAY[key],candidate);
          END IF;
        END LOOP;
      END LOOP;
      states:=next_states;
    END LOOP;
    SELECT coalesce(jsonb_object_agg('0:'||least(discount,(value->>'sum')::bigint+(value->>'sur')::bigint)::text,
      jsonb_set(value,'{count}','0')), '{}'::jsonb) INTO states FROM jsonb_each(states) WHERE (value->>'count')::integer=need;
    IF states='{}'::jsonb THEN RETURN NULL; END IF;
  END LOOP;
  SELECT e.value INTO candidate FROM jsonb_each(states) e ORDER BY (e.value->>'cost')::bigint,e.key LIMIT 1;
  RETURN candidate;
END; $$;
REVOKE ALL ON FUNCTION public.catalog_fixed_discount_min(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.catalog_fixed_discount_min(uuid,uuid,jsonb) TO service_role;

-- Advertise a minimum reached by one valid composition.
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
                 public.mvp17_component_price(p_tenant_id, p_store_id, (i.value->>'componentVariantId')::uuid) AS price,
                 public.mvp17_min_modifier_cost(p_tenant_id, (i.value->>'componentProductId')::uuid, COALESCE((i.value->>'modifiersIncluded')::boolean, false)) AS modcost,
                 public.mvp17_min_modifier_cost(p_tenant_id, (i.value->>'componentProductId')::uuid, false) AS reference_modcost
          FROM pg_catalog.jsonb_array_elements(v_group->'items') i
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

CREATE FUNCTION public.catalog_public_price_summaries(p_tenant_id uuid,p_store_id uuid,p_product_ids uuid[])
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT coalesce(jsonb_agg(to_jsonb(q)), '[]'::jsonb) FROM (
    SELECT p.id, min(coalesce(sv.price_override_cents,v.price_cents)+m.cost) AS "minPriceCents",
      max(coalesce(sv.price_override_cents,v.price_cents)+public.catalog_max_modifier_cost(p.tenant_id,p.id,false)) > min(coalesce(sv.price_override_cents,v.price_cents)+m.cost) AS "priceFrom"
    FROM public.catalog_products p
    JOIN public.catalog_variants v ON v.tenant_id=p.tenant_id AND v.product_id=p.id AND v.active
    JOIN public.catalog_store_variants sv ON sv.tenant_id=v.tenant_id AND sv.variant_id=v.id AND sv.store_id=p_store_id AND sv.available
    CROSS JOIN LATERAL (SELECT public.mvp17_min_modifier_cost(p.tenant_id,p.id,false) AS cost) m
    WHERE p.tenant_id=p_tenant_id AND p.id=ANY(p_product_ids) AND p.product_kind='simple' AND m.cost IS NOT NULL
    GROUP BY p.tenant_id,p.id
  ) q;
$$;
REVOKE ALL ON FUNCTION public.catalog_public_price_summaries(uuid,uuid,uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.catalog_public_price_summaries(uuid,uuid,uuid[]) TO service_role;
