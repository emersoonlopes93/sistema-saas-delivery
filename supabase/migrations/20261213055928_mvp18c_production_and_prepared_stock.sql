BEGIN;
ALTER TABLE public.inventory_ingredients ADD COLUMN item_kind text NOT NULL DEFAULT 'raw' CHECK(item_kind IN ('raw','packaging','prepared'));
-- Stable tenant-wide identity; store activation remains explicit and independent.
CREATE TABLE public.inventory_preparation_stock_items (
 tenant_id uuid NOT NULL,
 preparation_id uuid NOT NULL,
 ingredient_id uuid NOT NULL,
 PRIMARY KEY(tenant_id,preparation_id), UNIQUE(tenant_id,ingredient_id),
 FOREIGN KEY(tenant_id,preparation_id) REFERENCES public.inventory_preparations(tenant_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,ingredient_id) REFERENCES public.inventory_ingredients(tenant_id,id) ON DELETE RESTRICT
);
CREATE TABLE public.inventory_preparation_store_modes (
 tenant_id uuid NOT NULL, store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE RESTRICT,
 preparation_id uuid NOT NULL, mode text NOT NULL CHECK(mode IN ('virtual','physical')),
 PRIMARY KEY(tenant_id,store_id,preparation_id),
 FOREIGN KEY(tenant_id,preparation_id) REFERENCES public.inventory_preparation_stock_items(tenant_id,preparation_id) ON DELETE RESTRICT
);
CREATE FUNCTION public.inventory_preparation_stock_identity_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
DECLARE recipe public.inventory_preparations%ROWTYPE; item public.inventory_ingredients%ROWTYPE;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'preparation_stock_identity_immutable'; END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(NEW.tenant_id::text,1802));
 SELECT * INTO STRICT recipe FROM public.inventory_preparations WHERE tenant_id=NEW.tenant_id AND id=NEW.preparation_id;
 SELECT * INTO STRICT item FROM public.inventory_ingredients WHERE tenant_id=NEW.tenant_id AND id=NEW.ingredient_id;
 IF recipe.yield_unit IS DISTINCT FROM item.unit THEN
  RAISE EXCEPTION 'preparation_stock_incompatible_unit';
 END IF;
 UPDATE public.inventory_ingredients SET item_kind='prepared' WHERE tenant_id=NEW.tenant_id AND id=NEW.ingredient_id;
 RETURN NEW;
END $$;
CREATE TRIGGER inventory_preparation_stock_identity_guard BEFORE INSERT OR UPDATE OR DELETE ON public.inventory_preparation_stock_items
 FOR EACH ROW EXECUTE FUNCTION public.inventory_preparation_stock_identity_guard();
CREATE FUNCTION public.inventory_preparation_store_scope_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
DECLARE v_item uuid;
BEGIN
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(COALESCE(NEW.tenant_id,OLD.tenant_id)::text,1802));
 IF TG_OP='DELETE' OR (TG_OP='UPDATE' AND (NEW.tenant_id,NEW.store_id,NEW.preparation_id) IS DISTINCT FROM (OLD.tenant_id,OLD.store_id,OLD.preparation_id)) THEN
  RAISE EXCEPTION 'preparation_mode_scope_immutable';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.stores WHERE tenant_id=NEW.tenant_id AND id=NEW.store_id) THEN RAISE EXCEPTION 'preparation_store_not_found'; END IF;
 SELECT ingredient_id INTO STRICT v_item FROM public.inventory_preparation_stock_items WHERE tenant_id=NEW.tenant_id AND preparation_id=NEW.preparation_id;
 INSERT INTO public.inventory_store_balances(tenant_id,store_id,ingredient_id,current_qty_milli,min_qty_milli)
 VALUES(NEW.tenant_id,NEW.store_id,v_item,0,0) ON CONFLICT(store_id,ingredient_id) DO NOTHING;
 PERFORM 1 FROM public.inventory_store_balances WHERE tenant_id=NEW.tenant_id AND store_id=NEW.store_id AND ingredient_id=v_item FOR UPDATE;
 IF NEW.mode='virtual' AND (TG_OP='INSERT' OR NEW.mode IS DISTINCT FROM OLD.mode) AND (
  EXISTS(SELECT 1 FROM public.inventory_preparation_stock_items i JOIN public.inventory_count_items c ON c.tenant_id=i.tenant_id AND c.ingredient_id=i.ingredient_id JOIN public.inventory_count_sessions s ON s.id=c.session_id WHERE i.tenant_id=NEW.tenant_id AND i.preparation_id=NEW.preparation_id AND s.store_id=NEW.store_id AND s.status='open') OR
  EXISTS(SELECT 1 FROM public.inventory_preparation_stock_items i JOIN public.inventory_preparation_components c ON c.tenant_id=i.tenant_id AND c.ingredient_id=i.ingredient_id WHERE i.tenant_id=NEW.tenant_id AND i.preparation_id=NEW.preparation_id) OR
  EXISTS(SELECT 1 FROM public.inventory_preparation_stock_items i JOIN public.inventory_recipe_items c ON c.tenant_id=i.tenant_id AND c.ingredient_id=i.ingredient_id WHERE i.tenant_id=NEW.tenant_id AND i.preparation_id=NEW.preparation_id)
 ) THEN RAISE EXCEPTION 'preparation_mode_pending_references'; END IF;
 IF NEW.mode='virtual' AND (TG_OP='INSERT' OR NEW.mode IS DISTINCT FROM OLD.mode) AND EXISTS(
  SELECT 1 FROM public.inventory_preparation_stock_items i
  JOIN public.inventory_store_balances b ON b.tenant_id=i.tenant_id AND b.ingredient_id=i.ingredient_id
  WHERE i.tenant_id=NEW.tenant_id AND i.preparation_id=NEW.preparation_id AND b.store_id=NEW.store_id AND b.current_qty_milli<>0
 ) THEN RAISE EXCEPTION 'preparation_mode_requires_empty_balance'; END IF;
 IF NEW.mode='virtual' AND (TG_OP='INSERT' OR NEW.mode IS DISTINCT FROM OLD.mode) AND EXISTS(
  SELECT 1 FROM public.order_inventory_consumptions c JOIN public.orders o ON o.id=c.order_id AND o.tenant_id=c.tenant_id AND o.store_id=c.store_id
  CROSS JOIN LATERAL jsonb_array_elements(c.snapshot_json) entry
  WHERE c.tenant_id=NEW.tenant_id AND c.store_id=NEW.store_id AND c.status='consumed'
    AND (o.operational_status IN ('pending','accepted') OR ((o.source IN ('99food','ifood') OR o.external_provider IN ('99food','ifood')) AND o.operational_status<>'canceled'))
    AND entry->>'ingredientId'=v_item::text
 ) THEN RAISE EXCEPTION 'preparation_mode_reversible_orders'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER inventory_preparation_store_scope_guard BEFORE INSERT OR UPDATE OR DELETE ON public.inventory_preparation_store_modes
 FOR EACH ROW EXECUTE FUNCTION public.inventory_preparation_store_scope_guard();
REVOKE ALL ON FUNCTION public.inventory_preparation_store_scope_guard() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.inventory_preparation_store_scope_guard() TO service_role;
-- Resolver overload is additive. Existing callers stay virtual until explicitly migrated.
CREATE FUNCTION public.inventory_expand_preparation(p_tenant uuid,p_store uuid,p_id uuid,p_quantity numeric,p_force_root_virtual boolean DEFAULT false)
RETURNS TABLE(ingredient_id uuid,quantity_milli numeric) LANGUAGE sql STABLE SET search_path='' AS $$
 WITH RECURSIVE expanded AS (
  SELECT p.id,p_quantity quantity,ARRAY[p.id] path,0 depth
  FROM public.inventory_preparations p WHERE p.tenant_id=p_tenant AND p.id=p_id
  UNION ALL
  SELECT child.id,e.quantity/p.yield_milli*c.quantity_milli,e.path||child.id,e.depth+1
  FROM expanded e
  JOIN public.inventory_preparations p ON p.tenant_id=p_tenant AND p.id=e.id
  JOIN public.inventory_preparation_components c ON c.tenant_id=p_tenant AND c.preparation_id=e.id
  JOIN public.inventory_preparations child ON child.tenant_id=p_tenant AND child.id=c.child_preparation_id
  LEFT JOIN public.inventory_preparation_store_modes mode ON mode.tenant_id=p_tenant AND mode.store_id=p_store AND mode.preparation_id=e.id
  WHERE (coalesce(mode.mode,'virtual')='virtual' OR (e.depth=0 AND p_force_root_virtual)) AND e.depth<8 AND NOT child.id=ANY(e.path)
 ), leaves AS (
  SELECT link.ingredient_id,e.quantity quantity
  FROM expanded e
  JOIN public.inventory_preparation_store_modes mode ON mode.tenant_id=p_tenant AND mode.store_id=p_store AND mode.preparation_id=e.id AND mode.mode='physical'
  JOIN public.inventory_preparation_stock_items link ON link.tenant_id=p_tenant AND link.preparation_id=e.id
  WHERE NOT(e.depth=0 AND p_force_root_virtual)
  UNION ALL
  SELECT c.ingredient_id,e.quantity/p.yield_milli*c.quantity_milli
  FROM expanded e
  JOIN public.inventory_preparations p ON p.tenant_id=p_tenant AND p.id=e.id
  JOIN public.inventory_preparation_components c ON c.tenant_id=p_tenant AND c.preparation_id=e.id AND c.ingredient_id IS NOT NULL
  LEFT JOIN public.inventory_preparation_store_modes mode ON mode.tenant_id=p_tenant AND mode.store_id=p_store AND mode.preparation_id=e.id
  WHERE coalesce(mode.mode,'virtual')='virtual' OR (e.depth=0 AND p_force_root_virtual)
 ) SELECT leaves.ingredient_id,sum(leaves.quantity) FROM leaves GROUP BY leaves.ingredient_id
$$;
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['inventory_preparation_stock_items','inventory_preparation_store_modes'] LOOP
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC,anon,authenticated',t);
  EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON public.%I TO service_role',t);
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.inventory_preparation_stock_identity_guard() FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.inventory_expand_preparation(uuid,uuid,uuid,numeric,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.inventory_preparation_stock_identity_guard() TO service_role;
GRANT EXECUTE ON FUNCTION public.inventory_expand_preparation(uuid,uuid,uuid,numeric,boolean) TO service_role;
-- Production reuses the same posting kernel and six-decimal cent valuation.
ALTER TABLE public.inventory_movements DROP CONSTRAINT inventory_movements_movement_type_chk;
ALTER TABLE public.inventory_movements ADD CONSTRAINT inventory_movements_movement_type_chk CHECK(movement_type IN
 ('entry','adjustment','loss','manual_out','order_consumption','order_reversal','opening','physical_count','valuation_correction','production_consumption','production_output','production_correction'));
ALTER TABLE public.inventory_movements DROP CONSTRAINT inventory_movements_source_chk;
ALTER TABLE public.inventory_movements ADD CONSTRAINT inventory_movements_source_chk CHECK(source IS NULL OR source IN ('manual','order','opening','count','valuation','production'));
CREATE TABLE public.inventory_productions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES public.tenants(id),
 store_id uuid NOT NULL REFERENCES public.stores(id), preparation_id uuid NOT NULL,
 idempotency_key uuid NOT NULL, request_hash text NOT NULL,
 snapshot jsonb NOT NULL, movements jsonb NOT NULL, actor_user_id uuid,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(tenant_id,store_id,idempotency_key),
 FOREIGN KEY(tenant_id,preparation_id) REFERENCES public.inventory_preparations(tenant_id,id)
);
CREATE TABLE public.inventory_production_corrections (
 production_id uuid PRIMARY KEY REFERENCES public.inventory_productions(id),
 tenant_id uuid NOT NULL REFERENCES public.tenants(id), reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 5 AND 500),
 actor_user_id uuid, created_at timestamptz NOT NULL DEFAULT now(), movements jsonb NOT NULL
);
CREATE FUNCTION public.inventory_production_immutable() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN RAISE EXCEPTION 'production_snapshot_immutable'; END $$;
CREATE TRIGGER inventory_production_immutable BEFORE UPDATE OR DELETE ON public.inventory_productions FOR EACH ROW EXECUTE FUNCTION public.inventory_production_immutable();
CREATE TRIGGER inventory_production_correction_immutable BEFORE UPDATE OR DELETE ON public.inventory_production_corrections FOR EACH ROW EXECUTE FUNCTION public.inventory_production_immutable();

CREATE FUNCTION public.configure_inventory_preparation_stock(p_tenant uuid,p_store uuid,p_id uuid,p_mode text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE recipe public.inventory_preparations%ROWTYPE; item uuid;
BEGIN
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_tenant::text,1802));
 IF p_mode NOT IN ('virtual','physical') OR p_mode IS NULL THEN RAISE EXCEPTION 'preparation_invalid_mode'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.stores WHERE tenant_id=p_tenant AND id=p_store) THEN RAISE EXCEPTION 'preparation_store_not_found'; END IF;
 SELECT * INTO STRICT recipe FROM public.inventory_preparations WHERE tenant_id=p_tenant AND id=p_id AND active;
 SELECT ingredient_id INTO item FROM public.inventory_preparation_stock_items WHERE tenant_id=p_tenant AND preparation_id=p_id;
 IF item IS NULL AND p_mode='virtual' THEN RETURN NULL; END IF;
 IF item IS NULL THEN
  INSERT INTO public.inventory_ingredients(tenant_id,name,unit,unit_family,item_kind) VALUES(p_tenant,recipe.name,recipe.yield_unit,public.inventory_unit_family(recipe.yield_unit),'prepared') RETURNING id INTO item;
  INSERT INTO public.inventory_preparation_stock_items VALUES(p_tenant,p_id,item);
 END IF;
 INSERT INTO public.inventory_preparation_store_modes VALUES(p_tenant,p_store,p_id,p_mode)
 ON CONFLICT(tenant_id,store_id,preparation_id) DO UPDATE SET mode=EXCLUDED.mode;
 RETURN item;
END $$;

CREATE FUNCTION public.quote_inventory_production(p_tenant uuid,p_store uuid,p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE recipe public.inventory_preparations%ROWTYPE; output uuid; leaf record; bal public.inventory_store_balances%ROWTYPE;
 planned numeric; actual numeric; qty bigint; total numeric:=0; cost numeric; available boolean:=true; covered boolean:=true;
 items jsonb:='[]'; overrides jsonb:=p_payload->'consumption'; seen integer:=0;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.stores WHERE tenant_id=p_tenant AND id=p_store) THEN RAISE EXCEPTION 'preparation_store_not_found'; END IF;
 SELECT * INTO STRICT recipe FROM public.inventory_preparations WHERE tenant_id=p_tenant AND id=(p_payload->>'preparationId')::uuid AND active;
 IF recipe.revision IS DISTINCT FROM (p_payload->>'expectedVersion')::bigint THEN RAISE EXCEPTION 'preparation_version_conflict'; END IF;
 SELECT i.ingredient_id INTO output FROM public.inventory_preparation_stock_items i JOIN public.inventory_preparation_store_modes m USING(tenant_id,preparation_id)
 WHERE i.tenant_id=p_tenant AND i.preparation_id=recipe.id AND m.store_id=p_store AND m.mode='physical';
 IF output IS NULL THEN RAISE EXCEPTION 'preparation_physical_mode_required'; END IF;
 planned:=(p_payload->>'batches')::numeric*recipe.yield_milli;
 actual:=(p_payload->>'actualYield')::numeric*public.inventory_unit_factor_milli(recipe.yield_unit);
 IF planned IS NULL OR planned<=0 OR planned>1000000000000000 OR actual IS NULL OR actual<=0 OR actual>1000000000000000 OR actual<>trunc(actual) THEN RAISE EXCEPTION 'production_invalid_quantity'; END IF;
 IF overrides IS NOT NULL AND (jsonb_typeof(overrides)<>'array' OR jsonb_array_length(overrides)>1024) THEN RAISE EXCEPTION 'production_invalid_components'; END IF;
 IF EXISTS(SELECT 1 FROM public.inventory_store_balances WHERE tenant_id=p_tenant AND store_id=p_store AND ingredient_id=output AND current_qty_milli<0) THEN RAISE EXCEPTION 'production_negative_output_balance'; END IF;
 FOR leaf IN SELECT e.ingredient_id,round(sum(e.quantity_milli)) expected FROM public.inventory_expand_preparation(p_tenant,p_store,recipe.id,planned,true) e GROUP BY e.ingredient_id ORDER BY e.ingredient_id LOOP
  IF leaf.ingredient_id=output THEN RAISE EXCEPTION 'preparation_cycle_or_depth_limit'; END IF;
  qty:=leaf.expected; seen:=seen+1;
  IF overrides IS NOT NULL THEN
   IF (SELECT count(*) FROM jsonb_array_elements(overrides) x WHERE x->>'ingredientId'=leaf.ingredient_id::text)<>1 THEN RAISE EXCEPTION 'production_invalid_components'; END IF;
   SELECT (x->>'quantityMilli')::bigint INTO qty FROM jsonb_array_elements(overrides) x WHERE x->>'ingredientId'=leaf.ingredient_id::text;
  END IF;
  IF qty IS NULL OR qty<=0 OR qty>1000000000000000 THEN RAISE EXCEPTION 'production_invalid_quantity'; END IF;
  IF (qty<>leaf.expected OR actual<>planned) AND length(btrim(coalesce(p_payload->>'justification','')))<5 THEN RAISE EXCEPTION 'production_justification_required'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.inventory_ingredients WHERE tenant_id=p_tenant AND id=leaf.ingredient_id AND active) THEN RAISE EXCEPTION 'production_inactive_component'; END IF;
  SELECT * INTO bal FROM public.inventory_store_balances WHERE tenant_id=p_tenant AND store_id=p_store AND ingredient_id=leaf.ingredient_id;
  available:=available AND coalesce(bal.current_qty_milli,0)>=qty;
  covered:=covered AND coalesce(bal.current_qty_milli,0)>0 AND coalesce(bal.known_cost_qty_milli,0)=bal.current_qty_milli;
  SELECT value_moved INTO cost FROM public.inventory_valuation_step(coalesce(bal.current_qty_milli,0),coalesce(bal.known_cost_qty_milli,0),coalesce(bal.known_value_cents,0),-qty,0,0);
  total:=total+cost;
  items:=items||jsonb_build_array(jsonb_build_object('ingredientId',leaf.ingredient_id,'name',(SELECT name FROM public.inventory_ingredients WHERE id=leaf.ingredient_id),'unit',(SELECT unit FROM public.inventory_ingredients WHERE id=leaf.ingredient_id),'expectedMilli',leaf.expected,'quantityMilli',qty,'availableMilli',coalesce(bal.current_qty_milli,0),'valueCents',cost,'version',bal.version));
 END LOOP;
 IF seen=0 OR (overrides IS NOT NULL AND jsonb_array_length(overrides)<>seen) THEN RAISE EXCEPTION 'production_invalid_components'; END IF;
 RETURN jsonb_build_object('preparationId',recipe.id,'name',recipe.name,'revision',recipe.revision,'yieldUnit',recipe.yield_unit,'outputIngredientId',output,'plannedYieldMilli',planned,'actualYieldMilli',actual,'totalCostCents',total,'unitCostCents',total*public.inventory_unit_factor_milli(recipe.yield_unit)/actual,'available',available,'completeCost',covered,'components',items,'notes',p_payload->>'notes','justification',p_payload->>'justification');
END $$;

CREATE FUNCTION public.confirm_inventory_production(p_tenant uuid,p_store uuid,p_actor uuid,p_key uuid,p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE existing public.inventory_productions%ROWTYPE; quote jsonb; component jsonb; mov jsonb; movements jsonb:='[]'; item uuid; result uuid; hash text:=md5(p_payload::text);
BEGIN
 IF p_key IS NULL THEN RAISE EXCEPTION 'production_idempotency_required'; END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_tenant::text,1802));
 SELECT * INTO existing FROM public.inventory_productions WHERE tenant_id=p_tenant AND store_id=p_store AND idempotency_key=p_key;
 IF FOUND THEN
  IF existing.request_hash<>hash THEN RAISE EXCEPTION 'idempotency_key_reused'; END IF;
  RETURN to_jsonb(existing);
 END IF;
 quote:=public.quote_inventory_production(p_tenant,p_store,p_payload);
 -- Lock every affected balance in a single global order, including the output.
 FOR item IN SELECT x::uuid FROM (
  SELECT value->>'ingredientId' x FROM jsonb_array_elements(quote->'components') UNION SELECT quote->>'outputIngredientId'
 ) ids ORDER BY x LOOP
  INSERT INTO public.inventory_store_balances(tenant_id,store_id,ingredient_id,current_qty_milli,min_qty_milli) VALUES(p_tenant,p_store,item,0,0) ON CONFLICT(store_id,ingredient_id) DO NOTHING;
  PERFORM 1 FROM public.inventory_store_balances WHERE tenant_id=p_tenant AND store_id=p_store AND ingredient_id=item FOR UPDATE;
 END LOOP;
 quote:=public.quote_inventory_production(p_tenant,p_store,p_payload);
 IF NOT (quote->>'available')::boolean THEN RAISE EXCEPTION 'insufficient_inventory'; END IF;
 IF NOT (quote->>'completeCost')::boolean THEN RAISE EXCEPTION 'production_full_valuation_required'; END IF;
 FOR component IN SELECT value FROM jsonb_array_elements(quote->'components') LOOP
  mov:=public.inventory_post_movement(p_tenant,p_store,(component->>'ingredientId')::uuid,'production_consumption',-(component->>'quantityMilli')::bigint,'Consumo de produção',NULL,p_actor,NULL,NULL,NULL,'production',NULL,NULL,NULL,NULL,false,NULL);
  movements:=movements||jsonb_build_array(mov);
 END LOOP;
 mov:=public.inventory_post_movement(p_tenant,p_store,(quote->>'outputIngredientId')::uuid,'production_output',(quote->>'actualYieldMilli')::bigint,'Entrada de preparo produzido',(quote->>'totalCostCents')::numeric,p_actor,NULL,NULL,NULL,'production',NULL,NULL,NULL,NULL,false,NULL);
 movements:=movements||jsonb_build_array(mov);
 INSERT INTO public.inventory_productions(tenant_id,store_id,preparation_id,idempotency_key,request_hash,snapshot,movements,actor_user_id)
 VALUES(p_tenant,p_store,(quote->>'preparationId')::uuid,p_key,hash,quote,movements,p_actor) RETURNING id INTO result;
 RETURN jsonb_build_object('id',result,'snapshot',quote,'movements',movements);
END $$;
DO $$ DECLARE t text; f record; BEGIN
 FOREACH t IN ARRAY ARRAY['inventory_productions','inventory_production_corrections'] LOOP
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC,anon,authenticated',t);
  EXECUTE format('GRANT SELECT,INSERT ON public.%I TO service_role',t);
 END LOOP;
 FOR f IN SELECT p.oid::regprocedure signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN ('inventory_production_immutable','configure_inventory_preparation_stock','quote_inventory_production','confirm_inventory_production') LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated',f.signature);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role',f.signature);
 END LOOP;
END $$;
CREATE FUNCTION public.correct_inventory_production(p_tenant uuid,p_store uuid,p_id uuid,p_actor uuid,p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE production public.inventory_productions%ROWTYPE; m public.inventory_movements%ROWTYPE; bal public.inventory_store_balances%ROWTYPE;
 movements jsonb:='[]'; posted jsonb; existing jsonb;
BEGIN
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_tenant::text,1802));
 SELECT * INTO STRICT production FROM public.inventory_productions WHERE tenant_id=p_tenant AND store_id=p_store AND id=p_id;
 SELECT to_jsonb(c) INTO existing FROM public.inventory_production_corrections c WHERE tenant_id=p_tenant AND production_id=p_id;
 IF FOUND THEN RETURN existing; END IF;
 IF p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 5 AND 500 THEN RAISE EXCEPTION 'production_correction_reason_required'; END IF;
 FOR m IN SELECT mov.* FROM public.inventory_movements mov WHERE mov.id IN(SELECT (value->>'movementId')::uuid FROM jsonb_array_elements(production.movements)) ORDER BY mov.ingredient_id LOOP
  SELECT * INTO STRICT bal FROM public.inventory_store_balances WHERE tenant_id=p_tenant AND store_id=p_store AND ingredient_id=m.ingredient_id FOR UPDATE;
  IF bal.version<>m.balance_version OR (m.movement_type='production_output' AND m.qty_before_milli<>0) THEN RAISE EXCEPTION 'production_correction_incompatible_history'; END IF;
 END LOOP;
 FOR m IN SELECT mov.* FROM public.inventory_movements mov WHERE mov.id IN(SELECT (value->>'movementId')::uuid FROM jsonb_array_elements(production.movements)) ORDER BY mov.ingredient_id LOOP
  posted:=public.inventory_post_movement(p_tenant,p_store,m.ingredient_id,'production_correction',-m.qty_delta_milli,p_reason,
   CASE WHEN m.qty_delta_milli<0 THEN -m.value_delta_cents ELSE NULL END,p_actor,NULL,NULL,NULL,'production',NULL,NULL,NULL,m.id,false,m.balance_version);
  movements:=movements||jsonb_build_array(posted);
 END LOOP;
 INSERT INTO public.inventory_production_corrections(production_id,tenant_id,reason,actor_user_id,movements) VALUES(p_id,p_tenant,p_reason,p_actor,movements);
 RETURN jsonb_build_object('productionId',p_id,'movements',movements);
END $$;
REVOKE ALL ON FUNCTION public.correct_inventory_production(uuid,uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.correct_inventory_production(uuid,uuid,uuid,uuid,text) TO service_role;

-- Resolve stock-item references as graph edges too, regardless of current mode.
CREATE FUNCTION public.inventory_validate_physical_preparation_graph() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
DECLARE invalid boolean;
BEGIN
 WITH RECURSIVE edges AS (
  SELECT c.preparation_id parent,coalesce(c.child_preparation_id,i.preparation_id) child FROM public.inventory_preparation_components c
  LEFT JOIN public.inventory_preparation_stock_items i ON i.tenant_id=c.tenant_id AND i.ingredient_id=c.ingredient_id
  WHERE c.tenant_id=NEW.tenant_id
 ), walk AS (
  SELECT p.id,ARRAY[p.id] path,0 depth,false cycle FROM public.inventory_preparations p WHERE p.tenant_id=NEW.tenant_id
  UNION ALL SELECT e.child,w.path||e.child,w.depth+1,e.child=ANY(w.path) FROM walk w JOIN edges e ON e.parent=w.id WHERE e.child IS NOT NULL AND NOT w.cycle AND w.depth<9
 ), bounded AS (SELECT * FROM walk LIMIT 512001)
 SELECT coalesce(bool_or(cycle OR depth>8),false) OR count(*)>512000 INTO invalid FROM bounded;
 IF invalid THEN RAISE EXCEPTION 'preparation_cycle_or_depth_limit'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER inventory_physical_preparation_graph AFTER INSERT OR UPDATE ON public.inventory_preparation_components DEFERRABLE INITIALLY IMMEDIATE FOR EACH ROW EXECUTE FUNCTION public.inventory_validate_physical_preparation_graph();
CREATE CONSTRAINT TRIGGER inventory_physical_preparation_link_graph AFTER INSERT ON public.inventory_preparation_stock_items DEFERRABLE INITIALLY IMMEDIATE FOR EACH ROW EXECUTE FUNCTION public.inventory_validate_physical_preparation_graph();
REVOKE ALL ON FUNCTION public.inventory_validate_physical_preparation_graph() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.inventory_validate_physical_preparation_graph() TO service_role;
CREATE FUNCTION public.inventory_preparation_linked_unit_guard() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 IF TG_TABLE_NAME='inventory_preparations' THEN
  IF NEW.yield_unit IS DISTINCT FROM OLD.yield_unit AND EXISTS(SELECT 1 FROM public.inventory_preparation_stock_items WHERE tenant_id=OLD.tenant_id AND preparation_id=OLD.id) THEN RAISE EXCEPTION 'preparation_stock_unit_locked'; END IF;
 ELSE
  IF (NEW.unit IS DISTINCT FROM OLD.unit OR NEW.item_kind IS DISTINCT FROM OLD.item_kind OR NOT NEW.active) AND EXISTS(SELECT 1 FROM public.inventory_preparation_stock_items WHERE tenant_id=OLD.tenant_id AND ingredient_id=OLD.id) THEN RAISE EXCEPTION 'preparation_stock_unit_locked'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER inventory_preparation_linked_unit_guard BEFORE UPDATE ON public.inventory_preparations FOR EACH ROW EXECUTE FUNCTION public.inventory_preparation_linked_unit_guard();
CREATE TRIGGER inventory_preparation_item_unit_guard BEFORE UPDATE ON public.inventory_ingredients FOR EACH ROW EXECUTE FUNCTION public.inventory_preparation_linked_unit_guard();
REVOKE ALL ON FUNCTION public.inventory_preparation_linked_unit_guard() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.inventory_preparation_linked_unit_guard() TO service_role;

CREATE FUNCTION public.inventory_expanded_recipe_items(p_tenant uuid,p_store uuid)
RETURNS TABLE(recipe_id uuid,ingredient_id uuid,quantity_milli numeric,unit text,tenant_id uuid) LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT i.recipe_id,i.ingredient_id,i.quantity_milli::numeric,i.unit,i.tenant_id FROM public.inventory_recipe_items i WHERE i.tenant_id=p_tenant
 UNION ALL
 SELECT link.recipe_id,leaf.ingredient_id,leaf.quantity_milli,ing.unit,link.tenant_id
 FROM public.inventory_sheet_preparations link CROSS JOIN LATERAL public.inventory_expand_preparation(p_tenant,p_store,link.preparation_id,link.quantity_milli) leaf
 JOIN public.inventory_ingredients ing ON ing.tenant_id=p_tenant AND ing.id=leaf.ingredient_id WHERE link.tenant_id=p_tenant
$$;
REVOKE ALL ON FUNCTION public.inventory_expanded_recipe_items(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.inventory_expanded_recipe_items(uuid,uuid) TO service_role;
DO $$ DECLARE body text; BEGIN
 SELECT pg_get_functiondef('public.apply_order_inventory_consumption(uuid,uuid,uuid,uuid)'::regprocedure) INTO body;
 IF position('inventory_expanded_recipe_items(p_tenant_id)' IN body)=0 THEN RAISE EXCEPTION 'production_consumption_patch_failed'; END IF;
 body:=replace(body,'inventory_expanded_recipe_items(p_tenant_id)','inventory_expanded_recipe_items(p_tenant_id,p_store_id)');
 EXECUTE body;
 SELECT pg_get_functiondef('public.quote_inventory_components(uuid,uuid,jsonb)'::regprocedure) INTO body;
 body:=replace(body,'inventory_expand_preparation(p_tenant,c.preparation_id,c.quantity_milli)','inventory_expand_preparation(p_tenant,p_store,c.preparation_id,c.quantity_milli)');
 EXECUTE body;
END $$;
CREATE FUNCTION public.inventory_prepared_manual_entry_guard() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 IF NEW.movement_type='entry' AND EXISTS(SELECT 1 FROM public.inventory_preparation_stock_items WHERE tenant_id=NEW.tenant_id AND ingredient_id=NEW.ingredient_id) THEN RAISE EXCEPTION 'prepared_stock_requires_production_or_opening'; END IF;
 IF NEW.movement_type<>'order_reversal' AND EXISTS(
  SELECT 1 FROM public.inventory_preparation_stock_items i LEFT JOIN public.inventory_preparation_store_modes m
  ON m.tenant_id=i.tenant_id AND m.preparation_id=i.preparation_id AND m.store_id=NEW.store_id
  WHERE i.tenant_id=NEW.tenant_id AND i.ingredient_id=NEW.ingredient_id AND coalesce(m.mode,'virtual')<>'physical'
 ) THEN RAISE EXCEPTION 'preparation_physical_mode_required'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER inventory_prepared_manual_entry_guard BEFORE INSERT ON public.inventory_movements FOR EACH ROW EXECUTE FUNCTION public.inventory_prepared_manual_entry_guard();
REVOKE ALL ON FUNCTION public.inventory_prepared_manual_entry_guard() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.inventory_prepared_manual_entry_guard() TO service_role;
CREATE FUNCTION public.inventory_prepared_count_guard() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 PERFORM 1 FROM public.inventory_store_balances WHERE tenant_id=NEW.tenant_id AND store_id=NEW.store_id AND ingredient_id=NEW.ingredient_id FOR UPDATE;
 IF EXISTS(SELECT 1 FROM public.inventory_preparation_stock_items i LEFT JOIN public.inventory_preparation_store_modes m
  ON m.tenant_id=i.tenant_id AND m.preparation_id=i.preparation_id AND m.store_id=NEW.store_id
  WHERE i.tenant_id=NEW.tenant_id AND i.ingredient_id=NEW.ingredient_id AND coalesce(m.mode,'virtual')<>'physical') THEN
  RAISE EXCEPTION 'preparation_physical_mode_required';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER inventory_prepared_count_guard BEFORE INSERT OR UPDATE ON public.inventory_count_items FOR EACH ROW EXECUTE FUNCTION public.inventory_prepared_count_guard();
REVOKE ALL ON FUNCTION public.inventory_prepared_count_guard() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.inventory_prepared_count_guard() TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
