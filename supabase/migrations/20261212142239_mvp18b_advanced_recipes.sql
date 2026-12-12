BEGIN;
-- Virtual preparations: no balances or financial postings are created.
CREATE TABLE public.inventory_preparations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
 name text NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 120), description text, category text, instructions text,
 yield_milli bigint NOT NULL CHECK(yield_milli BETWEEN 1 AND 1000000000000000), yield_unit text NOT NULL CHECK(yield_unit IN ('g','kg','ml','l','unit')),
 active boolean NOT NULL DEFAULT true, revision bigint NOT NULL DEFAULT 1,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE(tenant_id,id)
);
CREATE INDEX inventory_preparations_tenant_name_idx ON public.inventory_preparations(tenant_id, name);
CREATE TABLE public.inventory_preparation_components (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL,
 preparation_id uuid NOT NULL, ingredient_id uuid, child_preparation_id uuid,
 quantity_milli bigint NOT NULL CHECK(quantity_milli BETWEEN 1 AND 1000000000000000), unit text NOT NULL CHECK(unit IN ('g','kg','ml','l','unit')),
 CHECK(num_nonnulls(ingredient_id,child_preparation_id)=1),
 FOREIGN KEY(tenant_id,preparation_id) REFERENCES public.inventory_preparations(tenant_id,id) ON DELETE CASCADE,
 FOREIGN KEY(tenant_id,ingredient_id) REFERENCES public.inventory_ingredients(tenant_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,child_preparation_id) REFERENCES public.inventory_preparations(tenant_id,id) ON DELETE RESTRICT
);
CREATE INDEX inventory_preparation_components_parent_idx ON public.inventory_preparation_components(tenant_id,preparation_id);
CREATE INDEX inventory_preparation_components_child_idx ON public.inventory_preparation_components(tenant_id,child_preparation_id);
CREATE INDEX inventory_preparation_components_ingredient_idx ON public.inventory_preparation_components(tenant_id,ingredient_id);
ALTER TABLE public.inventory_recipes ADD CONSTRAINT inventory_recipes_tenant_id_uidx UNIQUE(tenant_id,id);
CREATE TABLE public.inventory_sheet_preparations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, recipe_id uuid NOT NULL, preparation_id uuid NOT NULL,
 quantity_milli bigint NOT NULL CHECK(quantity_milli BETWEEN 1 AND 1000000000000000), unit text NOT NULL CHECK(unit IN ('g','kg','ml','l','unit')),
 UNIQUE(recipe_id,preparation_id),
 FOREIGN KEY(tenant_id,recipe_id) REFERENCES public.inventory_recipes(tenant_id,id) ON DELETE CASCADE,
 FOREIGN KEY(tenant_id,preparation_id) REFERENCES public.inventory_preparations(tenant_id,id) ON DELETE RESTRICT
);
CREATE INDEX inventory_sheet_preparations_tenant_idx ON public.inventory_sheet_preparations(tenant_id,preparation_id);

CREATE FUNCTION public.inventory_preparation_lock() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(COALESCE(NEW.tenant_id,OLD.tenant_id)::text,1802));
 IF TG_OP='UPDATE' AND NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN RAISE EXCEPTION 'preparation_scope_immutable'; END IF;
 IF TG_TABLE_NAME='inventory_preparations' AND TG_OP='DELETE' AND pg_trigger_depth()=1 THEN RAISE EXCEPTION 'preparation_archive_required'; END IF;
 RETURN COALESCE(NEW,OLD);
END $$;
CREATE TRIGGER inventory_preparations_lock BEFORE INSERT OR UPDATE OR DELETE ON public.inventory_preparations FOR EACH ROW EXECUTE FUNCTION public.inventory_preparation_lock();
CREATE TRIGGER inventory_preparation_components_lock BEFORE INSERT OR UPDATE OR DELETE ON public.inventory_preparation_components FOR EACH ROW EXECUTE FUNCTION public.inventory_preparation_lock();
CREATE TRIGGER inventory_sheet_preparations_lock BEFORE INSERT OR UPDATE OR DELETE ON public.inventory_sheet_preparations FOR EACH ROW EXECUTE FUNCTION public.inventory_preparation_lock();

-- Breadth-first bounded graph walk; LIMIT prevents exponential traversal of a DAG.
CREATE FUNCTION public.inventory_validate_preparation_graph(p_tenant uuid) RETURNS void LANGUAGE plpgsql SET search_path='' AS $$
DECLARE root uuid; nodes integer; invalid boolean;
BEGIN
 IF (SELECT count(*) FROM public.inventory_preparations WHERE tenant_id=p_tenant)>500 THEN RAISE EXCEPTION 'preparation_library_limit'; END IF;
 IF EXISTS(SELECT 1 FROM public.inventory_preparation_components WHERE tenant_id=p_tenant GROUP BY preparation_id HAVING count(*)>60) THEN RAISE EXCEPTION 'preparation_component_limit'; END IF;
 FOR root IN SELECT id FROM public.inventory_preparations WHERE tenant_id=p_tenant LOOP
  WITH RECURSIVE graph AS (
   SELECT root id, ARRAY[root] path,0 depth,false cycle
   UNION ALL
   SELECT c.child_preparation_id,g.path||c.child_preparation_id,g.depth+1,c.child_preparation_id=ANY(g.path)
   FROM graph g JOIN public.inventory_preparation_components c ON c.tenant_id=p_tenant AND c.preparation_id=g.id
   WHERE c.child_preparation_id IS NOT NULL AND NOT g.cycle AND g.depth<9
  ), bounded AS (SELECT * FROM graph LIMIT 1025)
  SELECT count(*),coalesce(bool_or(b.cycle OR b.depth>8),false) INTO nodes,invalid FROM bounded b LEFT JOIN public.inventory_preparation_components c ON c.tenant_id=p_tenant AND c.preparation_id=b.id;
  IF invalid THEN RAISE EXCEPTION 'preparation_cycle_or_depth_limit'; END IF;
  IF nodes>1024 THEN RAISE EXCEPTION 'preparation_expansion_limit'; END IF;
 END LOOP;
END $$;
CREATE FUNCTION public.inventory_preparation_graph_guard() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 PERFORM public.inventory_validate_preparation_graph(COALESCE(NEW.tenant_id,OLD.tenant_id));
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER inventory_preparation_graph_guard AFTER INSERT OR UPDATE OR DELETE ON public.inventory_preparation_components DEFERRABLE INITIALLY IMMEDIATE FOR EACH ROW EXECUTE FUNCTION public.inventory_preparation_graph_guard();

CREATE FUNCTION public.inventory_expand_preparation(p_tenant uuid,p_id uuid,p_quantity numeric)
RETURNS TABLE(ingredient_id uuid,quantity_milli numeric) LANGUAGE sql STABLE SET search_path='' AS $$
 WITH RECURSIVE expanded AS (
  SELECT p.id,p_quantity/p.yield_milli multiplier,ARRAY[p.id] path FROM public.inventory_preparations p WHERE p.tenant_id=p_tenant AND p.id=p_id
  UNION ALL
  SELECT child.id,e.multiplier*c.quantity_milli/child.yield_milli,e.path||child.id
  FROM expanded e JOIN public.inventory_preparation_components c ON c.tenant_id=p_tenant AND c.preparation_id=e.id
  JOIN public.inventory_preparations child ON child.tenant_id=p_tenant AND child.id=c.child_preparation_id
  WHERE cardinality(e.path)<=8 AND NOT child.id=ANY(e.path)
 )
 SELECT c.ingredient_id,sum(e.multiplier*c.quantity_milli)
 FROM expanded e JOIN public.inventory_preparation_components c ON c.tenant_id=p_tenant AND c.preparation_id=e.id
 WHERE c.ingredient_id IS NOT NULL GROUP BY c.ingredient_id
$$;
CREATE FUNCTION public.inventory_expanded_recipe_items(p_tenant uuid)
RETURNS TABLE(recipe_id uuid,ingredient_id uuid,quantity_milli numeric,unit text,tenant_id uuid) LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT i.recipe_id,i.ingredient_id,i.quantity_milli::numeric,i.unit,i.tenant_id FROM public.inventory_recipe_items i WHERE i.tenant_id=p_tenant
 UNION ALL
 SELECT link.recipe_id,leaf.ingredient_id,leaf.quantity_milli,ing.unit,link.tenant_id
 FROM public.inventory_sheet_preparations link
 CROSS JOIN LATERAL public.inventory_expand_preparation(p_tenant,link.preparation_id,link.quantity_milli) leaf
 JOIN public.inventory_ingredients ing ON ing.tenant_id=p_tenant AND ing.id=leaf.ingredient_id WHERE link.tenant_id=p_tenant
$$;
-- Preserve the established order resolver, aggregation, stock locks, costing and snapshots.
DO $$ DECLARE body text; original text; BEGIN
 SELECT pg_get_functiondef('public.apply_order_inventory_consumption(uuid,uuid,uuid,uuid)'::regprocedure) INTO body;
 original:=body;
 body:=replace(body,'JOIN public.inventory_recipe_items ri','JOIN public.inventory_expanded_recipe_items(p_tenant_id) ri');
 -- Expanded quantities can be rational; round only after every order branch is aggregated.
 body:=replace(body,')::bigint AS req_qty_milli',') AS req_qty_milli');
 IF body=original OR position('composition_snapshot' IN body)=0 OR position('inventory_valuation_step' IN body)=0 THEN RAISE EXCEPTION 'preparation_consumption_patch_failed'; END IF;
 EXECUTE body;
END $$;

-- Normalize and validate a component at the authoritative boundary.
DO $$ DECLARE body text; original text; BEGIN
 SELECT pg_get_functiondef('public.inventory_ingredients_guard()'::regprocedure) INTO body;
 original:=body;
 body:=replace(body,'IF EXISTS (SELECT 1 FROM public.inventory_recipe_items WHERE ingredient_id = OLD.id)',
 'IF EXISTS (SELECT 1 FROM public.inventory_preparation_components WHERE tenant_id = OLD.tenant_id AND ingredient_id = OLD.id) OR EXISTS (SELECT 1 FROM public.inventory_recipe_items WHERE ingredient_id = OLD.id)');
 IF body=original THEN RAISE EXCEPTION 'preparation_ingredient_guard_patch_failed'; END IF;
 EXECUTE body;
END $$;
CREATE FUNCTION public.inventory_normalize_component(p_tenant uuid,p_item jsonb)
RETURNS TABLE(ingredient_id uuid,preparation_id uuid,quantity_milli bigint,unit text) LANGUAGE plpgsql SET search_path='' AS $$
DECLARE reference_unit text; amount numeric;
BEGIN
 ingredient_id:=NULLIF(p_item->>'ingredientId','')::uuid; preparation_id:=NULLIF(p_item->>'preparationId','')::uuid;
 IF num_nonnulls(ingredient_id,preparation_id)<>1 THEN RAISE EXCEPTION 'preparation_invalid_reference'; END IF;
 unit:=p_item->>'unit';
 IF ingredient_id IS NOT NULL THEN SELECT i.unit INTO reference_unit FROM public.inventory_ingredients i WHERE i.tenant_id=p_tenant AND i.id=ingredient_id;
 ELSE SELECT p.yield_unit INTO reference_unit FROM public.inventory_preparations p WHERE p.tenant_id=p_tenant AND p.id=preparation_id; END IF;
 IF reference_unit IS NULL OR public.inventory_unit_family(unit) IS DISTINCT FROM public.inventory_unit_family(reference_unit) THEN RAISE EXCEPTION 'preparation_incompatible_reference_or_unit'; END IF;
 amount:=(p_item->>'quantity')::numeric*public.inventory_unit_factor_milli(unit);
 IF amount IS NULL OR amount<=0 OR amount>1000000000000000 OR amount<>trunc(amount) THEN RAISE EXCEPTION 'preparation_invalid_quantity'; END IF;
 quantity_milli:=amount::bigint; RETURN NEXT;
END $$;

CREATE FUNCTION public.save_inventory_preparation(p_tenant uuid,p_payload jsonb) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_preparation_id uuid; item jsonb; component record; y numeric; existing public.inventory_preparations%ROWTYPE;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text,1802));
 v_preparation_id:=NULLIF(p_payload->>'id','')::uuid;
 IF v_preparation_id IS NOT NULL THEN
  SELECT * INTO existing FROM public.inventory_preparations WHERE tenant_id=p_tenant AND id=v_preparation_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'preparation_not_found'; END IF;
  IF existing.revision IS DISTINCT FROM (p_payload->>'expectedVersion')::bigint THEN RAISE EXCEPTION 'preparation_version_conflict'; END IF;
 END IF;
 y:=(p_payload->>'yieldQuantity')::numeric*public.inventory_unit_factor_milli(p_payload->>'yieldUnit');
 IF y IS NULL OR y<>trunc(y) OR y<=0 OR y>1000000000000000 THEN RAISE EXCEPTION 'preparation_invalid_yield'; END IF;
 IF jsonb_typeof(p_payload->'components') IS DISTINCT FROM 'array' OR jsonb_array_length(p_payload->'components') NOT BETWEEN 1 AND 60 THEN RAISE EXCEPTION 'preparation_invalid_components'; END IF;
 IF v_preparation_id IS NULL THEN
  INSERT INTO public.inventory_preparations(tenant_id,name,description,category,instructions,yield_milli,yield_unit)
  VALUES(p_tenant,btrim(p_payload->>'name'),p_payload->>'description',p_payload->>'category',p_payload->>'instructions',y,p_payload->>'yieldUnit') RETURNING id INTO v_preparation_id;
 ELSE
  IF existing.yield_unit IS DISTINCT FROM p_payload->>'yieldUnit' AND public.inventory_unit_family(existing.yield_unit) IS DISTINCT FROM public.inventory_unit_family(p_payload->>'yieldUnit') AND
   (EXISTS(SELECT 1 FROM public.inventory_preparation_components WHERE tenant_id=p_tenant AND child_preparation_id=v_preparation_id) OR EXISTS(SELECT 1 FROM public.inventory_sheet_preparations WHERE tenant_id=p_tenant AND preparation_id=v_preparation_id)) THEN RAISE EXCEPTION 'preparation_yield_family_locked'; END IF;
  UPDATE public.inventory_preparations SET name=btrim(p_payload->>'name'),description=p_payload->>'description',category=p_payload->>'category',instructions=p_payload->>'instructions',yield_milli=y,yield_unit=p_payload->>'yieldUnit',active=coalesce((p_payload->>'active')::boolean,true),revision=revision+1,updated_at=now() WHERE tenant_id=p_tenant AND id=v_preparation_id;
  DELETE FROM public.inventory_preparation_components WHERE tenant_id=p_tenant AND preparation_id=v_preparation_id;
 END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(p_payload->'components') LOOP
  SELECT * INTO component FROM public.inventory_normalize_component(p_tenant,item);
  INSERT INTO public.inventory_preparation_components(tenant_id,preparation_id,ingredient_id,child_preparation_id,quantity_milli,unit) VALUES(p_tenant,v_preparation_id,component.ingredient_id,component.preparation_id,component.quantity_milli,component.unit);
 END LOOP;
 PERFORM public.inventory_validate_preparation_graph(p_tenant);
 RETURN v_preparation_id;
END $$;

CREATE FUNCTION public.save_inventory_advanced_sheet(p_tenant uuid,p_payload jsonb) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE sheet_id uuid; item jsonb; component record; target_kind text:=p_payload->>'targetType'; target uuid;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text,1802));
 IF target_kind='variant' THEN target:=(p_payload->>'variantId')::uuid; PERFORM 1 FROM public.catalog_variants WHERE tenant_id=p_tenant AND id=target;
 ELSIF target_kind='modifier_option' THEN target:=(p_payload->>'modifierOptionId')::uuid; PERFORM 1 FROM public.catalog_modifier_options WHERE tenant_id=p_tenant AND id=target;
 ELSE RAISE EXCEPTION 'preparation_invalid_target'; END IF;
 IF NOT FOUND THEN RAISE EXCEPTION 'preparation_target_not_found'; END IF;
 IF target_kind='variant' AND EXISTS(SELECT 1 FROM public.catalog_variants v JOIN public.catalog_products p ON p.tenant_id=v.tenant_id AND p.id=v.product_id WHERE v.tenant_id=p_tenant AND v.id=target AND p.product_kind='combo') THEN RAISE EXCEPTION 'combo_sheet_uses_component_recipes'; END IF;
 IF jsonb_typeof(p_payload->'items') IS DISTINCT FROM 'array' OR jsonb_array_length(p_payload->'items') NOT BETWEEN 1 AND 60 THEN RAISE EXCEPTION 'preparation_invalid_components'; END IF;
 SELECT id INTO sheet_id FROM public.inventory_recipes WHERE tenant_id=p_tenant AND ((target_kind='variant' AND variant_id=target) OR (target_kind='modifier_option' AND modifier_option_id=target));
 IF sheet_id IS NULL THEN INSERT INTO public.inventory_recipes(tenant_id,target_type,variant_id,modifier_option_id,notes) VALUES(p_tenant,target_kind,CASE WHEN target_kind='variant' THEN target END,CASE WHEN target_kind='modifier_option' THEN target END,p_payload->>'notes') RETURNING id INTO sheet_id;
 ELSE UPDATE public.inventory_recipes SET notes=p_payload->>'notes',updated_at=now() WHERE tenant_id=p_tenant AND id=sheet_id; END IF;
 DELETE FROM public.inventory_recipe_items WHERE tenant_id=p_tenant AND recipe_id=sheet_id;
 DELETE FROM public.inventory_sheet_preparations WHERE tenant_id=p_tenant AND recipe_id=sheet_id;
 FOR item IN SELECT value FROM jsonb_array_elements(p_payload->'items') LOOP
  SELECT * INTO component FROM public.inventory_normalize_component(p_tenant,item);
  IF component.ingredient_id IS NOT NULL THEN INSERT INTO public.inventory_recipe_items(tenant_id,recipe_id,ingredient_id,quantity_milli,unit) VALUES(p_tenant,sheet_id,component.ingredient_id,component.quantity_milli,component.unit);
  ELSE INSERT INTO public.inventory_sheet_preparations(tenant_id,recipe_id,preparation_id,quantity_milli,unit) VALUES(p_tenant,sheet_id,component.preparation_id,component.quantity_milli,component.unit); END IF;
 END LOOP;
 RETURN sheet_id;
END $$;

-- Legacy clients cannot represent preparation links. Serialize the check and
-- replacement with the same tenant lock used by the advanced editor.
CREATE FUNCTION public.save_inventory_legacy_sheet(p_tenant uuid,p_payload jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE sheet_id uuid;
BEGIN
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_tenant::text,1802));
 SELECT r.id INTO sheet_id FROM public.inventory_recipes r WHERE r.tenant_id=p_tenant AND
  ((p_payload->>'targetType'='variant' AND r.variant_id=NULLIF(p_payload->>'variantId','')::uuid) OR
   (p_payload->>'targetType'='modifier_option' AND r.modifier_option_id=NULLIF(p_payload->>'modifierOptionId','')::uuid));
 IF EXISTS(SELECT 1 FROM public.inventory_sheet_preparations WHERE tenant_id=p_tenant AND recipe_id=sheet_id) THEN
  RAISE EXCEPTION 'legacy_sheet_requires_advanced_editor';
 END IF;
 RETURN public.save_inventory_advanced_sheet(p_tenant,p_payload);
END $$;
REVOKE ALL ON FUNCTION public.save_inventory_legacy_sheet(uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.save_inventory_legacy_sheet(uuid,jsonb) TO service_role;

DO $$ DECLARE t text; f record; BEGIN
 FOREACH t IN ARRAY ARRAY['inventory_preparations','inventory_preparation_components','inventory_sheet_preparations'] LOOP
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC,anon,authenticated',t);
  EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON public.%I TO service_role',t);
 END LOOP;
 FOR f IN SELECT p.oid::regprocedure signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN ('inventory_preparation_lock','inventory_validate_preparation_graph','inventory_preparation_graph_guard','inventory_expand_preparation','inventory_expanded_recipe_items','inventory_normalize_component','save_inventory_preparation','save_inventory_advanced_sheet') LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated',f.signature);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role',f.signature);
 END LOOP;
END $$;
CREATE FUNCTION public.quote_inventory_components(p_tenant uuid,p_store uuid,p_components jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE item jsonb; c record; leaves jsonb; row record; component_cost numeric; known_total numeric:=0; incomplete boolean:=false; any_known boolean:=false; any_unknown boolean:=false; component_unknown boolean; result jsonb:='[]';
BEGIN
 PERFORM 1 FROM public.stores WHERE tenant_id=p_tenant AND id=p_store;
 IF NOT FOUND THEN RAISE EXCEPTION 'preparation_store_not_found'; END IF;
 IF jsonb_typeof(p_components) IS DISTINCT FROM 'array' OR jsonb_array_length(p_components)>60 THEN RAISE EXCEPTION 'preparation_invalid_components'; END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(p_components) LOOP
  SELECT * INTO c FROM public.inventory_normalize_component(p_tenant,item);
  component_cost:=0; component_unknown:=false;
  IF c.ingredient_id IS NOT NULL THEN leaves:=jsonb_build_array(jsonb_build_object('ingredient_id',c.ingredient_id,'quantity_milli',c.quantity_milli));
  ELSE SELECT coalesce(jsonb_agg(to_jsonb(e)),'[]') INTO leaves FROM public.inventory_expand_preparation(p_tenant,c.preparation_id,c.quantity_milli) e; END IF;
  IF jsonb_array_length(leaves)=0 THEN component_unknown:=true; any_unknown:=true; END IF;
  FOR row IN SELECT x.ingredient_id,x.quantity_milli,b.current_qty_milli,b.known_cost_qty_milli,b.known_value_cents
   FROM jsonb_to_recordset(leaves) x(ingredient_id uuid,quantity_milli numeric)
   LEFT JOIN public.inventory_store_balances b ON b.tenant_id=p_tenant AND b.store_id=p_store AND b.ingredient_id=x.ingredient_id LOOP
   IF coalesce(row.current_qty_milli,0)>0 AND coalesce(row.known_cost_qty_milli,0)>0 THEN
    component_cost:=component_cost+row.quantity_milli*row.known_value_cents/row.current_qty_milli;
    any_known:=true;
   END IF;
   IF coalesce(row.current_qty_milli,0)<=0 OR coalesce(row.known_cost_qty_milli,0)<row.current_qty_milli THEN component_unknown:=true; any_unknown:=true; END IF;
  END LOOP;
  known_total:=known_total+component_cost;
  incomplete:=incomplete OR component_unknown;
  result:=result||jsonb_build_array(item||jsonb_build_object('knownCostCents',component_cost::text,'totalCostCents',CASE WHEN NOT component_unknown THEN component_cost::text END,'incomplete',component_unknown));
 END LOOP;
 RETURN jsonb_build_object('knownCostCents',known_total::text,'totalCostCents',CASE WHEN NOT incomplete THEN round(known_total)::bigint END,'coverage',CASE WHEN NOT any_unknown THEN 'complete' WHEN any_known THEN 'partial' ELSE 'unavailable' END,'components',result);
END $$;
REVOKE ALL ON FUNCTION public.quote_inventory_components(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.quote_inventory_components(uuid,uuid,jsonb) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
