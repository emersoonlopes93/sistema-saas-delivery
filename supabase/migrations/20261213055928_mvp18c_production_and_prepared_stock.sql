BEGIN;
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
 IF public.inventory_unit_family(recipe.yield_unit) IS DISTINCT FROM public.inventory_unit_family(item.unit) THEN
  RAISE EXCEPTION 'preparation_stock_incompatible_unit';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER inventory_preparation_stock_identity_guard BEFORE INSERT OR UPDATE OR DELETE ON public.inventory_preparation_stock_items
 FOR EACH ROW EXECUTE FUNCTION public.inventory_preparation_stock_identity_guard();
CREATE FUNCTION public.inventory_preparation_store_scope_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $
BEGIN
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(COALESCE(NEW.tenant_id,OLD.tenant_id)::text,1802));
 IF TG_OP='DELETE' OR (TG_OP='UPDATE' AND (NEW.tenant_id,NEW.store_id,NEW.preparation_id) IS DISTINCT FROM (OLD.tenant_id,OLD.store_id,OLD.preparation_id)) THEN
  RAISE EXCEPTION 'preparation_mode_scope_immutable';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.stores WHERE tenant_id=NEW.tenant_id AND id=NEW.store_id) THEN RAISE EXCEPTION 'preparation_store_not_found'; END IF;
 IF TG_OP='UPDATE' AND NEW.mode IS DISTINCT FROM OLD.mode AND EXISTS(
  SELECT 1 FROM public.inventory_preparation_stock_items i
  JOIN public.inventory_store_balances b ON b.tenant_id=i.tenant_id AND b.ingredient_id=i.ingredient_id
  WHERE i.tenant_id=NEW.tenant_id AND i.preparation_id=NEW.preparation_id AND b.store_id=NEW.store_id AND b.current_qty_milli<>0
 ) THEN RAISE EXCEPTION 'preparation_mode_requires_empty_balance'; END IF;
 RETURN NEW;
END $;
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
COMMIT;
