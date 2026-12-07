-- MVP-17.2. Local validation required before promotion. Independent of print-agent #58.
BEGIN;

ALTER TABLE public.catalog_products DROP CONSTRAINT catalog_products_product_kind_check;
ALTER TABLE public.catalog_products ADD CONSTRAINT catalog_products_product_kind_check
  CHECK (product_kind IN ('simple','combo','pizza'));
CREATE FUNCTION public.catalog_products_pizza_guard() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF NEW.product_kind='pizza' AND NEW.status='active' THEN RAISE EXCEPTION 'pizza_requires_specialized_publication'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER catalog_products_pizza_guard BEFORE INSERT OR UPDATE ON public.catalog_products FOR EACH ROW EXECUTE FUNCTION public.catalog_products_pizza_guard();
REVOKE ALL ON FUNCTION public.catalog_products_pizza_guard() FROM PUBLIC,anon,authenticated;

-- Add a group filter to the existing engine. Legacy signatures delegate to this same
-- implementation with a NULL filter; limits, free quotas and charging stay centralized.
DO $$ DECLARE body text; BEGIN
  SELECT pg_get_functiondef('public.price_component_modifiers(uuid,uuid,jsonb,boolean)'::regprocedure) INTO body;
  body:=replace(body,'p_waive boolean DEFAULT false','p_waive boolean, p_group_ids uuid[]');
  body:=replace(body,'pg.product_id = p_product_id','pg.product_id = p_product_id AND (p_group_ids IS NULL OR pg.group_id = ANY(p_group_ids))');
  IF position('pg.group_id = ANY(p_group_ids)' IN body)=0 THEN RAISE EXCEPTION 'pizza_modifier_engine_patch_failed'; END IF;
  EXECUTE body;
  SELECT pg_get_functiondef('public.mvp17_min_modifier_cost(uuid,uuid,boolean)'::regprocedure) INTO body;
  body:=replace(body,'p_waive boolean)','p_waive boolean, p_group_ids uuid[])');
  body:=replace(body,'pg.product_id = p_product_id','pg.product_id = p_product_id AND (p_group_ids IS NULL OR pg.group_id = ANY(p_group_ids))');
  IF position('pg.group_id = ANY(p_group_ids)' IN body)=0 THEN RAISE EXCEPTION 'pizza_min_modifier_engine_patch_failed'; END IF;
  EXECUTE body;
  SELECT pg_get_functiondef('public.catalog_max_modifier_cost(uuid,uuid,boolean)'::regprocedure) INTO body;
  body:=replace(body,'p_included boolean)','p_included boolean, p_group_ids uuid[])');
  body:=replace(body,'pg.product_id=p_product_id','pg.product_id=p_product_id AND (p_group_ids IS NULL OR pg.group_id = ANY(p_group_ids))');
  IF position('pg.group_id = ANY(p_group_ids)' IN body)=0 THEN RAISE EXCEPTION 'pizza_max_modifier_engine_patch_failed'; END IF;
  EXECUTE body;
END $$;
CREATE OR REPLACE FUNCTION public.price_component_modifiers(p_tenant_id uuid,p_product_id uuid,p_selections jsonb,p_waive boolean DEFAULT false) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$ SELECT public.price_component_modifiers(p_tenant_id,p_product_id,p_selections,p_waive,NULL::uuid[]) $$;
CREATE OR REPLACE FUNCTION public.mvp17_min_modifier_cost(p_tenant_id uuid,p_product_id uuid,p_waive boolean) RETURNS integer
LANGUAGE sql STABLE SET search_path='' AS $$ SELECT public.mvp17_min_modifier_cost(p_tenant_id,p_product_id,p_waive,NULL::uuid[]) $$;
REVOKE ALL ON FUNCTION public.price_component_modifiers(uuid,uuid,jsonb,boolean,uuid[]),public.mvp17_min_modifier_cost(uuid,uuid,boolean,uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.price_component_modifiers(uuid,uuid,jsonb,boolean,uuid[]),public.mvp17_min_modifier_cost(uuid,uuid,boolean,uuid[]) TO service_role;
REVOKE ALL ON FUNCTION public.catalog_max_modifier_cost(uuid,uuid,boolean,uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.catalog_max_modifier_cost(uuid,uuid,boolean,uuid[]) TO service_role;

CREATE TABLE public.catalog_pizza_flavors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 120),
  description text CHECK (length(description) <= 2000),
  active boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(tenant_id,id)
);
CREATE TABLE public.catalog_pizza_definitions (
  tenant_id uuid NOT NULL,
  product_id uuid PRIMARY KEY,
  revision integer NOT NULL DEFAULT 0 CHECK(revision >= 0),
  published_version integer NOT NULL DEFAULT 0 CHECK(published_version >= 0),
  published_revision integer,
  draft jsonb NOT NULL DEFAULT '{"sizes":[]}' CHECK(jsonb_typeof(draft)='object'),
  published_snapshot jsonb CHECK(jsonb_typeof(published_snapshot)='object'),
  status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published','paused','archived')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  creation_request_id uuid,
  creation_hash text CHECK(creation_hash IS NULL OR creation_hash~'^[0-9a-f]{64}$'),
  FOREIGN KEY(tenant_id,product_id) REFERENCES public.catalog_products(tenant_id,id),
  UNIQUE(tenant_id,product_id),
  UNIQUE(tenant_id,creation_request_id),
  CHECK((published_version=0 AND published_snapshot IS NULL) OR (published_version>0 AND published_snapshot IS NOT NULL))
);
-- Explicit, FK-protected relationships for both editable and published configurations.
CREATE TABLE public.catalog_pizza_sizes (
  tenant_id uuid NOT NULL, product_id uuid NOT NULL, state text NOT NULL CHECK(state IN ('draft','published')),
  id uuid NOT NULL, variant_id uuid NOT NULL, modifier_product_id uuid,
  PRIMARY KEY(tenant_id,product_id,state,id),
  FOREIGN KEY(tenant_id,product_id) REFERENCES public.catalog_pizza_definitions(tenant_id,product_id),
  FOREIGN KEY(tenant_id,product_id,variant_id) REFERENCES public.catalog_variants(tenant_id,product_id,id),
  FOREIGN KEY(tenant_id,modifier_product_id) REFERENCES public.catalog_products(tenant_id,id)
);
CREATE TABLE public.catalog_pizza_size_flavors (
  tenant_id uuid NOT NULL, product_id uuid NOT NULL, state text NOT NULL, size_id uuid NOT NULL,
  flavor_id uuid NOT NULL, price_cents integer NOT NULL CHECK(price_cents BETWEEN 0 AND 100000000), recipe_variant_id uuid,
  PRIMARY KEY(tenant_id,product_id,state,size_id,flavor_id),
  FOREIGN KEY(tenant_id,product_id,state,size_id) REFERENCES public.catalog_pizza_sizes(tenant_id,product_id,state,id) ON DELETE CASCADE,
  FOREIGN KEY(tenant_id,flavor_id) REFERENCES public.catalog_pizza_flavors(tenant_id,id),
  FOREIGN KEY(tenant_id,recipe_variant_id) REFERENCES public.catalog_variants(tenant_id,id)
);
CREATE TABLE public.catalog_pizza_size_groups (
  tenant_id uuid NOT NULL,product_id uuid NOT NULL,state text NOT NULL,size_id uuid NOT NULL,group_id uuid NOT NULL,
  PRIMARY KEY(tenant_id,product_id,state,size_id,group_id),
  FOREIGN KEY(tenant_id,product_id,state,size_id) REFERENCES public.catalog_pizza_sizes(tenant_id,product_id,state,id) ON DELETE CASCADE,
  FOREIGN KEY(tenant_id,group_id) REFERENCES public.catalog_modifier_groups(tenant_id,id),
  FOREIGN KEY(tenant_id,product_id,group_id) REFERENCES public.catalog_product_groups(tenant_id,product_id,group_id)
);
ALTER TABLE public.catalog_pizza_size_groups ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.catalog_pizza_size_groups FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.catalog_pizza_size_groups TO service_role;
ALTER TABLE public.catalog_pizza_sizes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.catalog_pizza_size_flavors ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.catalog_pizza_sizes,public.catalog_pizza_size_flavors FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.catalog_pizza_sizes,public.catalog_pizza_size_flavors TO service_role;
CREATE FUNCTION public.pizza_sync_relations() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE state_name text; definition jsonb; s jsonb; f jsonb; gid text;
BEGIN
  FOREACH state_name IN ARRAY ARRAY['draft','published'] LOOP
    IF TG_OP='UPDATE' THEN
      IF state_name='draft' AND NEW.draft IS NOT DISTINCT FROM OLD.draft THEN CONTINUE; END IF;
      IF state_name='published' AND NEW.published_snapshot IS NOT DISTINCT FROM OLD.published_snapshot THEN CONTINUE; END IF;
    END IF;
    definition:=CASE WHEN state_name='draft' THEN NEW.draft ELSE NEW.published_snapshot END;
    DELETE FROM public.catalog_pizza_sizes WHERE tenant_id=NEW.tenant_id AND product_id=NEW.product_id AND state=state_name;
    FOR s IN SELECT value FROM jsonb_array_elements(definition->'sizes') LOOP
      INSERT INTO public.catalog_pizza_sizes(tenant_id,product_id,state,id,variant_id,modifier_product_id)
        VALUES(NEW.tenant_id,NEW.product_id,state_name,(s->>'id')::uuid,(s->>'variantId')::uuid,(s->>'modifierProductId')::uuid);
      FOR gid IN SELECT value FROM jsonb_array_elements_text(COALESCE(s->'modifierGroupIds','[]')) LOOP
        INSERT INTO public.catalog_pizza_size_groups(tenant_id,product_id,state,size_id,group_id) VALUES(NEW.tenant_id,NEW.product_id,state_name,(s->>'id')::uuid,gid::uuid);
      END LOOP;
      FOR f IN SELECT value FROM jsonb_array_elements(s->'flavors') LOOP
        INSERT INTO public.catalog_pizza_size_flavors(tenant_id,product_id,state,size_id,flavor_id,price_cents,recipe_variant_id)
          VALUES(NEW.tenant_id,NEW.product_id,state_name,(s->>'id')::uuid,(f->>'flavorId')::uuid,(f->>'priceCents')::integer,(f->>'recipeVariantId')::uuid);
      END LOOP;
    END LOOP;
  END LOOP;
  RETURN NEW;
END $$;
CREATE TRIGGER pizza_sync_relations AFTER INSERT OR UPDATE ON public.catalog_pizza_definitions FOR EACH ROW EXECUTE FUNCTION public.pizza_sync_relations();
REVOKE ALL ON FUNCTION public.pizza_sync_relations() FROM PUBLIC,anon,authenticated,service_role;

CREATE TABLE public.catalog_pizza_stores (
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  product_id uuid NOT NULL,
  available boolean NOT NULL DEFAULT false,
  pricing_policy text NOT NULL DEFAULT 'highest' CHECK(pricing_policy IN ('highest','proportional')),
  revision integer NOT NULL DEFAULT 1 CHECK(revision>=1),
  config jsonb NOT NULL DEFAULT '{"unavailableSizeIds":[],"unavailableFlavorIds":[],"prices":[]}' CHECK(jsonb_typeof(config)='object'),
  PRIMARY KEY(tenant_id,store_id,product_id),
  FOREIGN KEY(tenant_id,product_id) REFERENCES public.catalog_pizza_definitions(tenant_id,product_id),
  FOREIGN KEY(tenant_id,store_id) REFERENCES public.stores(tenant_id,id)
);
CREATE TABLE public.catalog_pizza_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id), product_id uuid,
  actor_id uuid NOT NULL REFERENCES auth.users(id),
  action text NOT NULL, revision integer, details jsonb, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.catalog_pizza_publications (
  tenant_id uuid NOT NULL,product_id uuid NOT NULL,version integer NOT NULL CHECK(version>0),
  snapshot jsonb NOT NULL CHECK(jsonb_typeof(snapshot)='object'),
  published_by uuid NOT NULL REFERENCES auth.users(id),published_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,product_id,version),
  FOREIGN KEY(tenant_id,product_id) REFERENCES public.catalog_pizza_definitions(tenant_id,product_id)
);
ALTER TABLE public.catalog_pizza_publications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.catalog_pizza_publications FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.catalog_pizza_publications TO service_role;
CREATE INDEX catalog_pizza_flavors_tenant ON public.catalog_pizza_flavors(tenant_id,name,id);
CREATE INDEX catalog_pizza_definitions_tenant ON public.catalog_pizza_definitions(tenant_id,updated_at DESC,product_id);

ALTER TABLE public.catalog_pizza_flavors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.catalog_pizza_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.catalog_pizza_stores ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.catalog_pizza_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.catalog_pizza_flavors,public.catalog_pizza_definitions,public.catalog_pizza_stores,public.catalog_pizza_audit FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.catalog_pizza_flavors,public.catalog_pizza_definitions,public.catalog_pizza_stores,public.catalog_pizza_audit TO service_role;
REVOKE ALL ON SEQUENCE public.catalog_pizza_audit_id_seq FROM PUBLIC,anon,authenticated,service_role;

-- One shared tenant lock protects publication, relation phantoms and live availability.
-- Existing product/modifier locks protect the reused catalog engine separately.
CREATE FUNCTION public.pizza_write_lock() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF TG_OP='UPDATE' AND NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN RAISE EXCEPTION 'pizza_tenant_immutable'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('pizza:'||COALESCE(NEW.tenant_id,OLD.tenant_id)::text,0));
  RETURN COALESCE(NEW,OLD);
END $$;
CREATE TRIGGER pizza_flavors_lock BEFORE INSERT OR UPDATE OR DELETE ON public.catalog_pizza_flavors FOR EACH ROW EXECUTE FUNCTION public.pizza_write_lock();
CREATE TRIGGER pizza_definitions_lock BEFORE INSERT OR UPDATE OR DELETE ON public.catalog_pizza_definitions FOR EACH ROW EXECUTE FUNCTION public.pizza_write_lock();
CREATE TRIGGER pizza_stores_lock BEFORE INSERT OR UPDATE OR DELETE ON public.catalog_pizza_stores FOR EACH ROW EXECUTE FUNCTION public.pizza_write_lock();

CREATE FUNCTION public.pizza_validate_definition(p_tenant_id uuid,p_product_id uuid,p_definition jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE s jsonb; f jsonb; d jsonb; seen text[]:='{}'; variants text[]:='{}'; flavors text[]; gid text;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.catalog_products WHERE tenant_id=p_tenant_id AND id=p_product_id AND product_kind='pizza') THEN RAISE EXCEPTION 'pizza_invalid_product'; END IF;
  IF jsonb_typeof(p_definition->'sizes') IS DISTINCT FROM 'array' OR jsonb_array_length(p_definition->'sizes') NOT BETWEEN 1 AND 20 THEN RAISE EXCEPTION 'pizza_invalid_sizes'; END IF;
  FOR s IN SELECT value FROM jsonb_array_elements(p_definition->'sizes') LOOP
    IF NOT public.mvp17_is_uuid(s->>'id') OR NOT public.mvp17_is_uuid(s->>'variantId')
      OR length(btrim(COALESCE(s->>'name',''))) NOT BETWEEN 1 AND 80
      OR (s->>'id')=ANY(seen) OR (s->>'variantId')=ANY(variants)
      OR NOT EXISTS(SELECT 1 FROM public.catalog_variants v WHERE v.tenant_id=p_tenant_id AND v.product_id=p_product_id AND v.id=(s->>'variantId')::uuid AND v.active)
      THEN RAISE EXCEPTION 'pizza_invalid_size'; END IF;
    seen:=array_append(seen,s->>'id'); variants:=array_append(variants,s->>'variantId');
    IF jsonb_typeof(s->'divisions') IS DISTINCT FROM 'array' OR jsonb_array_length(s->'divisions') NOT BETWEEN 1 AND 4
      OR (SELECT count(DISTINCT value) FROM jsonb_array_elements(s->'divisions'))<>jsonb_array_length(s->'divisions') THEN RAISE EXCEPTION 'pizza_invalid_divisions'; END IF;
    FOR d IN SELECT value FROM jsonb_array_elements(s->'divisions') LOOP
      IF d::text NOT IN ('1','2','3','4') THEN RAISE EXCEPTION 'pizza_invalid_divisions'; END IF;
    END LOOP;
    IF s->>'modifierProductId' IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.catalog_products p WHERE p.tenant_id=p_tenant_id AND p.id=(s->>'modifierProductId')::uuid AND p.product_kind='simple') THEN RAISE EXCEPTION 'pizza_invalid_modifier_product'; END IF;
    IF s->>'modifierProductId' IS NOT NULL AND jsonb_array_length(COALESCE(s->'modifierGroupIds','[]'))>0 THEN RAISE EXCEPTION 'pizza_invalid_modifier_groups'; END IF;
    FOR gid IN SELECT value FROM jsonb_array_elements_text(COALESCE(s->'modifierGroupIds','[]')) LOOP
      IF NOT EXISTS(SELECT 1 FROM public.catalog_modifier_groups WHERE tenant_id=p_tenant_id AND id=gid::uuid AND active) THEN RAISE EXCEPTION 'pizza_invalid_modifier_groups'; END IF;
    END LOOP;
    IF jsonb_typeof(s->'flavors') IS DISTINCT FROM 'array' OR jsonb_array_length(s->'flavors') NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'pizza_invalid_flavors'; END IF;
    flavors:='{}';
    FOR f IN SELECT value FROM jsonb_array_elements(s->'flavors') LOOP
      IF NOT public.mvp17_is_uuid(f->>'flavorId') OR (f->>'flavorId')=ANY(flavors)
        OR COALESCE(f->>'priceCents','')!~'^[0-9]{1,9}$' OR (f->>'priceCents')::bigint>100000000
        OR NOT EXISTS(SELECT 1 FROM public.catalog_pizza_flavors pf WHERE pf.tenant_id=p_tenant_id AND pf.id=(f->>'flavorId')::uuid AND pf.active)
        THEN RAISE EXCEPTION 'pizza_invalid_flavor'; END IF;
      flavors:=array_append(flavors,f->>'flavorId');
      IF f->>'recipeVariantId' IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.catalog_variants v JOIN public.catalog_products p ON p.tenant_id=v.tenant_id AND p.id=v.product_id WHERE v.tenant_id=p_tenant_id AND v.id=(f->>'recipeVariantId')::uuid AND p.product_kind='simple') THEN RAISE EXCEPTION 'pizza_invalid_recipe'; END IF;
    END LOOP;
  END LOOP;
END $$;

-- Remove retired references; future reintroductions must not resurrect old overrides.
CREATE FUNCTION public.pizza_reconcile_store_config(p_definition jsonb,p_config jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path='' AS $$
  SELECT (p_config-'prices'-'unavailableSizeIds'-'unavailableFlavorIds')||jsonb_build_object(
    'prices',COALESCE((SELECT jsonb_agg(v ORDER BY v->>'sizeId',v->>'flavorId') FROM jsonb_array_elements(COALESCE(p_config->'prices','[]')) v
      WHERE EXISTS(SELECT 1 FROM jsonb_array_elements(p_definition->'sizes') s CROSS JOIN LATERAL jsonb_array_elements(s->'flavors') f WHERE s->>'id'=v->>'sizeId' AND f->>'flavorId'=v->>'flavorId')),'[]'),
    'unavailableSizeIds',COALESCE((SELECT jsonb_agg(DISTINCT v ORDER BY v) FROM jsonb_array_elements(COALESCE(p_config->'unavailableSizeIds','[]')) v
      WHERE EXISTS(SELECT 1 FROM jsonb_array_elements(p_definition->'sizes') s WHERE s->'id'=v)),'[]'),
    'unavailableFlavorIds',COALESCE((SELECT jsonb_agg(DISTINCT v ORDER BY v) FROM jsonb_array_elements(COALESCE(p_config->'unavailableFlavorIds','[]')) v
      WHERE EXISTS(SELECT 1 FROM jsonb_array_elements(p_definition->'sizes') s CROSS JOIN LATERAL jsonb_array_elements(s->'flavors') f WHERE f->'flavorId'=v)),'[]'))
$$;
REVOKE ALL ON FUNCTION public.pizza_reconcile_store_config(jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.pizza_save_definition(p_tenant_id uuid,p_product_id uuid,p_expected_revision integer,p_definition jsonb,p_actor_id uuid,p_publish boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE def public.catalog_pizza_definitions%ROWTYPE; size jsonb;
  previous_snapshot jsonb; store_row public.catalog_pizza_stores%ROWTYPE; reconciled jsonb; new_sizes jsonb; new_flavors jsonb;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('pizza:'||p_tenant_id::text,0));
  SELECT * INTO def FROM public.catalog_pizza_definitions WHERE tenant_id=p_tenant_id AND product_id=p_product_id FOR UPDATE;
  IF NOT FOUND OR def.status='archived' THEN RAISE EXCEPTION 'pizza_not_found'; END IF;
  IF def.revision IS DISTINCT FROM p_expected_revision THEN RAISE EXCEPTION 'pizza_revision_changed'; END IF;
  previous_snapshot:=def.published_snapshot;
  p_definition:=(def.draft-'sizes')||p_definition;
  FOR size IN SELECT value FROM jsonb_array_elements(p_definition->'sizes') LOOP
    INSERT INTO public.catalog_variants(id,tenant_id,product_id,name,price_cents,active)
      VALUES((size->>'variantId')::uuid,p_tenant_id,p_product_id,size->>'name',0,true) ON CONFLICT(id) DO NOTHING;
  END LOOP;
  PERFORM public.pizza_validate_definition(p_tenant_id,p_product_id,p_definition);
  INSERT INTO public.catalog_product_groups(tenant_id,product_id,group_id)
    SELECT DISTINCT p_tenant_id,p_product_id,gid.value::uuid FROM jsonb_array_elements(p_definition->'sizes') s
    CROSS JOIN LATERAL jsonb_array_elements_text(COALESCE(s.value->'modifierGroupIds','[]')) gid WHERE true ON CONFLICT DO NOTHING;
  IF p_definition ? 'name' THEN
    IF length(btrim(p_definition->>'name')) NOT BETWEEN 2 AND 120 THEN RAISE EXCEPTION 'pizza_invalid_name'; END IF;
  END IF;
  IF p_definition ? 'categoryId' THEN
    IF NOT EXISTS(SELECT 1 FROM public.catalog_categories WHERE tenant_id=p_tenant_id AND id=(p_definition->>'categoryId')::uuid) THEN RAISE EXCEPTION 'pizza_invalid_category'; END IF;
  END IF;
  IF p_publish THEN
    UPDATE public.catalog_products SET name=p_definition->>'name',description=p_definition->>'description',category_id=(p_definition->>'categoryId')::uuid
      WHERE tenant_id=p_tenant_id AND id=p_product_id;
    -- New/reintroduced choices are paused in existing stores pending operator review.
    SELECT COALESCE(jsonb_agg(s->'id'),'[]') INTO new_sizes FROM jsonb_array_elements(p_definition->'sizes') s
      WHERE previous_snapshot IS NOT NULL AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(previous_snapshot->'sizes') old WHERE old->'id'=s->'id');
    SELECT COALESCE(jsonb_agg(DISTINCT f->'flavorId'),'[]') INTO new_flavors FROM jsonb_array_elements(p_definition->'sizes') s CROSS JOIN LATERAL jsonb_array_elements(s->'flavors') f
      WHERE previous_snapshot IS NOT NULL AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(previous_snapshot->'sizes') old CROSS JOIN LATERAL jsonb_array_elements(old->'flavors') ofl WHERE ofl->'flavorId'=f->'flavorId');
    FOR store_row IN SELECT * FROM public.catalog_pizza_stores WHERE tenant_id=p_tenant_id AND product_id=p_product_id FOR UPDATE LOOP
      reconciled:=public.pizza_reconcile_store_config(p_definition,store_row.config);
      reconciled:=jsonb_set(reconciled,'{unavailableSizeIds}',(SELECT COALESCE(jsonb_agg(DISTINCT v ORDER BY v),'[]') FROM jsonb_array_elements((reconciled->'unavailableSizeIds')||new_sizes) v));
      reconciled:=jsonb_set(reconciled,'{unavailableFlavorIds}',(SELECT COALESCE(jsonb_agg(DISTINCT v ORDER BY v),'[]') FROM jsonb_array_elements((reconciled->'unavailableFlavorIds')||new_flavors) v));
      IF reconciled IS DISTINCT FROM store_row.config THEN
        UPDATE public.catalog_pizza_stores SET config=reconciled,revision=revision+1 WHERE tenant_id=p_tenant_id AND store_id=store_row.store_id AND product_id=p_product_id;
        INSERT INTO public.catalog_pizza_audit(tenant_id,product_id,actor_id,action,revision,details)
          VALUES(p_tenant_id,p_product_id,p_actor_id,'store.reconcile',store_row.revision+1,jsonb_build_object('storeId',store_row.store_id,'before',store_row.config,'after',reconciled));
      END IF;
    END LOOP;
  END IF;
  UPDATE public.catalog_pizza_definitions SET draft=p_definition,revision=revision+1,
    published_snapshot=CASE WHEN p_publish THEN p_definition ELSE published_snapshot END,
    published_version=published_version+CASE WHEN p_publish THEN 1 ELSE 0 END,
    published_revision=CASE WHEN p_publish THEN revision+1 ELSE published_revision END,
    status=CASE WHEN p_publish THEN 'published' ELSE status END,updated_at=now()
    WHERE product_id=p_product_id RETURNING * INTO def;
  INSERT INTO public.catalog_pizza_audit(tenant_id,product_id,actor_id,action,revision)
    VALUES(p_tenant_id,p_product_id,p_actor_id,CASE WHEN p_publish THEN 'publish' ELSE 'save' END,def.revision);
  IF p_publish THEN
    INSERT INTO public.catalog_pizza_publications(tenant_id,product_id,version,snapshot,published_by)
      VALUES(p_tenant_id,p_product_id,def.published_version,def.published_snapshot,p_actor_id);
  END IF;
  RETURN to_jsonb(def);
END $$;

CREATE FUNCTION public.pizza_create_draft(p_tenant_id uuid,p_category_id uuid,p_name text,p_description text,p_actor_id uuid,p_request_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE pid uuid; previous public.catalog_pizza_definitions%ROWTYPE; request_hash text;
BEGIN
  request_hash:=encode(extensions.digest(convert_to(jsonb_build_object('categoryId',p_category_id,'name',p_name,'description',p_description)::text,'UTF8'),'sha256'),'hex');
  IF p_request_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('pizza-create:'||p_tenant_id::text||p_request_id::text,0));
    SELECT * INTO previous FROM public.catalog_pizza_definitions WHERE tenant_id=p_tenant_id AND creation_request_id=p_request_id;
    IF FOUND THEN
      IF previous.creation_hash IS DISTINCT FROM request_hash THEN RAISE EXCEPTION 'pizza_creation_conflict'; END IF;
      RETURN jsonb_build_object('productId',previous.product_id,'revision',previous.revision,'replayed',true);
    END IF;
  END IF;
  IF length(btrim(p_name)) NOT BETWEEN 2 AND 120 OR NOT EXISTS(SELECT 1 FROM public.catalog_categories WHERE tenant_id=p_tenant_id AND id=p_category_id) THEN RAISE EXCEPTION 'pizza_invalid_product'; END IF;
  INSERT INTO public.catalog_products(tenant_id,category_id,name,description,status,product_kind) VALUES(p_tenant_id,p_category_id,p_name,p_description,'draft','pizza') RETURNING id INTO pid;
  INSERT INTO public.catalog_pizza_definitions(tenant_id,product_id,creation_request_id,creation_hash,draft) VALUES(p_tenant_id,pid,p_request_id,request_hash,jsonb_build_object('name',p_name,'description',p_description,'categoryId',p_category_id,'sizes','[]'::jsonb));
  INSERT INTO public.catalog_pizza_audit(tenant_id,product_id,actor_id,action,revision) VALUES(p_tenant_id,pid,p_actor_id,'create',0);
  RETURN jsonb_build_object('productId',pid,'revision',0);
END $$;

CREATE FUNCTION public.pizza_set_store(p_tenant_id uuid,p_store_id uuid,p_product_id uuid,p_config jsonb,p_actor_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE definition jsonb; price jsonb; result public.catalog_pizza_stores%ROWTYPE; expected integer; config jsonb; previous public.catalog_pizza_stores%ROWTYPE;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('pizza:'||p_tenant_id::text,0));
  IF COALESCE(p_config->>'expectedRevision','') !~ '^[0-9]+$' THEN RAISE EXCEPTION 'pizza_invalid_store_revision'; END IF;
  expected:=(p_config->>'expectedRevision')::integer;
  SELECT COALESCE(published_snapshot,draft) INTO definition FROM public.catalog_pizza_definitions WHERE tenant_id=p_tenant_id AND product_id=p_product_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'pizza_not_found'; END IF;
  config:=public.pizza_reconcile_store_config(definition,p_config-'available'-'pricingPolicy'-'expectedRevision');
  IF (p_config->>'available')::boolean AND jsonb_array_length(config->'prices')<>jsonb_array_length(COALESCE(p_config->'prices','[]')) THEN RAISE EXCEPTION 'pizza_invalid_store_price'; END IF;
  SELECT * INTO previous FROM public.catalog_pizza_stores WHERE tenant_id=p_tenant_id AND store_id=p_store_id AND product_id=p_product_id FOR UPDATE;
  IF FOUND AND expected<=previous.revision AND previous.available=(p_config->>'available')::boolean AND previous.pricing_policy=p_config->>'pricingPolicy' AND previous.config=config THEN
    RETURN to_jsonb(previous)||jsonb_build_object('replayed',true);
  END IF;
  IF COALESCE(previous.revision,0) IS DISTINCT FROM expected THEN RAISE EXCEPTION 'pizza_store_changed'; END IF;
  IF p_config->>'pricingPolicy' NOT IN ('highest','proportional') THEN RAISE EXCEPTION 'pizza_invalid_policy'; END IF;
  -- Retired hidden prices cannot prevent pausing; active writes reject them.
  FOR price IN SELECT value FROM jsonb_array_elements(COALESCE(config->'prices','[]')) LOOP
    IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(definition->'sizes') s CROSS JOIN LATERAL jsonb_array_elements(s.value->'flavors') f WHERE s.value->>'id'=price->>'sizeId' AND f.value->>'flavorId'=price->>'flavorId')
      OR (price->>'priceCents')::bigint NOT BETWEEN 0 AND 100000000 THEN RAISE EXCEPTION 'pizza_invalid_store_price'; END IF;
  END LOOP;
  IF (SELECT count(*) FROM jsonb_array_elements(COALESCE(config->'prices','[]')))<>(SELECT count(DISTINCT (value->>'sizeId',value->>'flavorId')) FROM jsonb_array_elements(COALESCE(config->'prices','[]'))) THEN RAISE EXCEPTION 'pizza_invalid_store_price'; END IF;
  INSERT INTO public.catalog_pizza_stores(tenant_id,store_id,product_id,available,pricing_policy,config,revision)
    VALUES(p_tenant_id,p_store_id,p_product_id,(p_config->>'available')::boolean,p_config->>'pricingPolicy',config,1)
    ON CONFLICT(tenant_id,store_id,product_id) DO UPDATE SET available=excluded.available,pricing_policy=excluded.pricing_policy,config=excluded.config,revision=public.catalog_pizza_stores.revision+1 RETURNING * INTO result;
  INSERT INTO public.catalog_pizza_audit(tenant_id,product_id,actor_id,action,revision,details) VALUES(p_tenant_id,p_product_id,p_actor_id,'store.update',result.revision,jsonb_build_object('storeId',p_store_id,'before',to_jsonb(previous),'after',to_jsonb(result)));
  RETURN to_jsonb(result);
END $$;
REVOKE ALL ON FUNCTION public.pizza_set_store(uuid,uuid,uuid,jsonb,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pizza_set_store(uuid,uuid,uuid,jsonb,uuid) TO service_role;

CREATE FUNCTION public.pizza_save_flavor(p_tenant_id uuid,p_flavor_id uuid,p_input jsonb,p_actor_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE result public.catalog_pizza_flavors%ROWTYPE;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('pizza:'||p_tenant_id::text,0));
  SELECT * INTO result FROM public.catalog_pizza_flavors WHERE tenant_id=p_tenant_id AND id=p_flavor_id;
  IF FOUND AND result.name=p_input->>'name' AND result.description IS NOT DISTINCT FROM p_input->>'description' AND result.active=(p_input->>'active')::boolean THEN RETURN to_jsonb(result)||jsonb_build_object('replayed',true); END IF;
  IF p_input ? 'expectedUpdatedAt' AND NOT EXISTS(SELECT 1 FROM public.catalog_pizza_flavors WHERE tenant_id=p_tenant_id AND id=p_flavor_id AND updated_at=(p_input->>'expectedUpdatedAt')::timestamptz) THEN RAISE EXCEPTION 'pizza_flavor_changed'; END IF;
  INSERT INTO public.catalog_pizza_flavors(tenant_id,id,name,description,active,updated_at)
    VALUES(p_tenant_id,p_flavor_id,p_input->>'name',p_input->>'description',(p_input->>'active')::boolean,clock_timestamp())
    ON CONFLICT(tenant_id,id) DO UPDATE SET name=excluded.name,description=excluded.description,active=excluded.active,updated_at=excluded.updated_at RETURNING * INTO result;
  INSERT INTO public.catalog_pizza_audit(tenant_id,actor_id,action) VALUES(p_tenant_id,p_actor_id,'flavor.save');
  RETURN to_jsonb(result);
END $$;
REVOKE ALL ON FUNCTION public.pizza_save_flavor(uuid,uuid,jsonb,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pizza_save_flavor(uuid,uuid,jsonb,uuid) TO service_role;

CREATE FUNCTION public.pizza_set_status(p_tenant_id uuid,p_product_id uuid,p_expected_revision integer,p_status text,p_actor_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE def public.catalog_pizza_definitions%ROWTYPE;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('pizza:'||p_tenant_id::text,0));
  SELECT * INTO def FROM public.catalog_pizza_definitions WHERE tenant_id=p_tenant_id AND product_id=p_product_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'pizza_not_found'; END IF;
  IF p_status NOT IN ('published','paused','archived') THEN RAISE EXCEPTION 'pizza_invalid_status'; END IF;
  IF def.status=p_status THEN RETURN to_jsonb(def); END IF;
  IF def.revision IS DISTINCT FROM p_expected_revision THEN RAISE EXCEPTION 'pizza_revision_changed'; END IF;
  IF def.status='archived' OR (p_status='published' AND def.published_snapshot IS NULL) THEN RAISE EXCEPTION 'pizza_invalid_status'; END IF;
  UPDATE public.catalog_pizza_definitions SET status=p_status,revision=revision+1,
    published_revision=CASE WHEN published_revision=revision THEN revision+1 ELSE published_revision END,updated_at=now()
    WHERE product_id=p_product_id RETURNING * INTO def;
  IF p_status='archived' THEN UPDATE public.catalog_products SET status='archived' WHERE tenant_id=p_tenant_id AND id=p_product_id; END IF;
  INSERT INTO public.catalog_pizza_audit(tenant_id,product_id,actor_id,action,revision) VALUES(p_tenant_id,p_product_id,p_actor_id,'status.'||p_status,def.revision);
  RETURN to_jsonb(def);
END $$;
REVOKE ALL ON FUNCTION public.pizza_set_status(uuid,uuid,integer,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pizza_set_status(uuid,uuid,integer,text,uuid) TO service_role;

CREATE FUNCTION public.resolve_pizza_sale(p_tenant_id uuid,p_store_id uuid,p_product_id uuid,p_selection jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE def public.catalog_pizza_definitions%ROWTYPE; cfg public.catalog_pizza_stores%ROWTYPE;
  product public.catalog_products%ROWTYPE; size jsonb; chosen record; flavor jsonb; fname text;
  parts integer; price bigint; weighted bigint:=0; highest bigint:=0; base bigint; numerator integer; denominator integer; divisor integer;
  flavors jsonb:='[]'; mods jsonb:='{"extrasCents":0,"lines":[]}'; result jsonb;
  pid uuid; gid uuid; modifier_pid uuid; group_ids uuid[];
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtextextended('pizza:'||p_tenant_id::text,0));
  SELECT * INTO def FROM public.catalog_pizza_definitions WHERE tenant_id=p_tenant_id AND product_id=p_product_id;
  IF NOT FOUND OR def.status<>'published' THEN RAISE EXCEPTION 'pizza_unavailable'; END IF;
  IF (p_selection->>'pizzaVersion')::integer IS DISTINCT FROM def.published_version THEN RAISE EXCEPTION 'pizza_version_changed'; END IF;
  SELECT * INTO cfg FROM public.catalog_pizza_stores WHERE tenant_id=p_tenant_id AND store_id=p_store_id AND product_id=p_product_id;
  IF NOT FOUND OR NOT cfg.available THEN RAISE EXCEPTION 'pizza_unavailable_in_store'; END IF;
  SELECT * INTO product FROM public.catalog_products p WHERE p.tenant_id=p_tenant_id AND p.id=p_product_id AND p.product_kind='pizza' AND p.status<>'archived' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'pizza_unavailable'; END IF;
  PERFORM 1 FROM public.catalog_categories WHERE tenant_id=p_tenant_id AND id=product.category_id AND active FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'pizza_unavailable'; END IF;
  SELECT value INTO size FROM jsonb_array_elements(def.published_snapshot->'sizes') WHERE value->>'id'=p_selection->>'sizeId';
  IF size IS NULL OR cfg.config->'unavailableSizeIds' ? (size->>'id') THEN RAISE EXCEPTION 'pizza_size_unavailable'; END IF;
  IF COALESCE(p_selection->>'parts','') NOT IN ('1','2','3','4') OR jsonb_typeof(p_selection->'flavorIds') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'pizza_invalid_fractions'; END IF;
  parts:=(p_selection->>'parts')::integer;
  IF jsonb_array_length(p_selection->'flavorIds')<>parts OR NOT(size->'divisions' @> to_jsonb(parts)) THEN RAISE EXCEPTION 'pizza_invalid_fractions'; END IF;
  modifier_pid:=COALESCE((size->>'modifierProductId')::uuid,p_product_id);
  group_ids:=CASE WHEN size->>'modifierProductId' IS NULL THEN ARRAY(SELECT value::uuid FROM jsonb_array_elements_text(COALESCE(size->'modifierGroupIds','[]'))) ELSE NULL END;
  -- Lock all involved products in stable order before reading their relations.
  FOR pid IN SELECT DISTINCT x FROM unnest(ARRAY[p_product_id,modifier_pid]) x ORDER BY x LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtextextended('mvp17_prod:'||p_tenant_id::text||':'||pid::text,0));
  END LOOP;
  PERFORM 1 FROM public.catalog_variants WHERE tenant_id=p_tenant_id AND product_id=p_product_id AND id=(size->>'variantId')::uuid AND active FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'pizza_size_unavailable'; END IF;
  FOR gid IN SELECT group_id FROM public.catalog_product_groups WHERE tenant_id=p_tenant_id AND product_id=modifier_pid ORDER BY group_id LOOP
    PERFORM 1 FROM public.catalog_modifier_groups WHERE tenant_id=p_tenant_id AND id=gid FOR SHARE;
    PERFORM pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtextextended('mvp17_mgrp:'||p_tenant_id::text||':'||gid::text,0));
  END LOOP;
  PERFORM 1 FROM public.catalog_product_groups WHERE tenant_id=p_tenant_id AND product_id=modifier_pid ORDER BY group_id FOR SHARE;
  PERFORM 1 FROM public.catalog_modifier_options WHERE tenant_id=p_tenant_id AND group_id IN (SELECT group_id FROM public.catalog_product_groups WHERE tenant_id=p_tenant_id AND product_id=modifier_pid) ORDER BY id FOR SHARE;
  FOR chosen IN SELECT value #>> '{}' AS id,count(*)::integer AS quantity FROM jsonb_array_elements(p_selection->'flavorIds') GROUP BY value ORDER BY value LOOP
    SELECT value INTO flavor FROM jsonb_array_elements(size->'flavors') WHERE value->>'flavorId'=chosen.id;
    IF flavor IS NULL OR cfg.config->'unavailableFlavorIds' ? chosen.id THEN RAISE EXCEPTION 'pizza_flavor_unavailable'; END IF;
    SELECT name INTO fname FROM public.catalog_pizza_flavors WHERE tenant_id=p_tenant_id AND id=(flavor->>'flavorId')::uuid AND active;
    IF NOT FOUND THEN RAISE EXCEPTION 'pizza_flavor_unavailable'; END IF;
    SELECT (value->>'priceCents')::bigint INTO price FROM jsonb_array_elements(COALESCE(cfg.config->'prices','[]')) WHERE value->>'sizeId'=size->>'id' AND value->>'flavorId'=chosen.id;
    price:=COALESCE(price,(flavor->>'priceCents')::bigint);
    IF price<0 OR price>100000000 THEN RAISE EXCEPTION 'pizza_invalid_price'; END IF;
    weighted:=weighted+price*chosen.quantity; highest:=greatest(highest,price);
    divisor:=pg_catalog.gcd(chosen.quantity,parts); numerator:=chosen.quantity/divisor; denominator:=parts/divisor;
    flavors:=flavors||jsonb_build_array(jsonb_build_object('flavorId',chosen.id,'name',fname,'numerator',numerator,'denominator',denominator,'priceCents',price,'recipeVariantId',flavor->'recipeVariantId'));
  END LOOP;
  base:=CASE WHEN cfg.pricing_policy='highest' THEN highest ELSE (weighted*2+parts)/(parts*2) END;
  IF EXISTS(SELECT 1 FROM public.catalog_product_groups pg JOIN public.catalog_modifier_groups g ON g.tenant_id=pg.tenant_id AND g.id=pg.group_id
    WHERE pg.tenant_id=p_tenant_id AND pg.product_id=modifier_pid AND (group_ids IS NULL OR g.id=ANY(group_ids)) AND NOT g.active AND g.min_quantity>0) THEN RAISE EXCEPTION 'pizza_modifier_group_unavailable'; END IF;
  mods:=public.price_component_modifiers(p_tenant_id,modifier_pid,COALESCE(p_selection->'selections','[]'),false,group_ids);
  IF base+(mods->>'extrasCents')::bigint>100000000 THEN RAISE EXCEPTION 'price_overflow'; END IF;
  result:=jsonb_build_object('pizzaProductId',p_product_id,'pizzaName',product.name,'pizzaVersion',def.published_version,
    'sizeId',size->>'id','sizeName',size->>'name','variantId',size->>'variantId','parts',parts,
    'pricingPolicy',cfg.pricing_policy,'flavors',flavors,'modifiers',mods->'lines',
    'baseCents',base,'extrasCents',(mods->>'extrasCents')::integer,'unitTotalCents',base+(mods->>'extrasCents')::integer);
  RETURN result||jsonb_build_object('compositionHash',encode(extensions.digest(convert_to(result::text,'UTF8'),'sha256'),'hex'));
END $$;

DO $$ DECLARE sig text; BEGIN
  FOREACH sig IN ARRAY ARRAY['pizza_write_lock()','pizza_validate_definition(uuid,uuid,jsonb)','pizza_save_definition(uuid,uuid,integer,jsonb,uuid,boolean)','pizza_create_draft(uuid,uuid,text,text,uuid,uuid)','resolve_pizza_sale(uuid,uuid,uuid,jsonb)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION public.'||sig||' FROM PUBLIC,anon,authenticated';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.'||sig||' TO service_role';
  END LOOP;
END $$;
ALTER TABLE public.order_items ADD COLUMN pizza_version integer;
ALTER TABLE public.order_items DROP CONSTRAINT order_items_item_kind_check;
ALTER TABLE public.order_items ADD CONSTRAINT order_items_item_kind_check CHECK (
  (item_kind='simple' AND combo_version IS NULL AND pizza_version IS NULL AND composition_snapshot IS NULL AND composition_hash IS NULL)
  OR (item_kind='combo' AND combo_version>=1 AND pizza_version IS NULL AND composition_snapshot IS NOT NULL AND composition_hash~'^[0-9a-f]{64}$' AND jsonb_typeof(composition_snapshot)='object')
  OR (item_kind='pizza' AND pizza_version IS NOT NULL AND pizza_version>=1 AND combo_version IS NULL AND composition_snapshot IS NOT NULL AND composition_hash IS NOT NULL AND composition_hash~'^[0-9a-f]{64}$' AND jsonb_typeof(composition_snapshot)='object')
);
CREATE FUNCTION public.order_items_pizza_guard() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
DECLARE kind text;
BEGIN
  IF TG_OP='UPDATE' THEN
    IF NEW.pizza_version IS DISTINCT FROM OLD.pizza_version OR (OLD.item_kind='pizza' AND (NEW.product_id IS DISTINCT FROM OLD.product_id OR NEW.variant_id IS DISTINCT FROM OLD.variant_id)) THEN RAISE EXCEPTION 'composition_snapshot_immutable'; END IF;
    RETURN NEW;
  END IF;
  SELECT product_kind INTO kind FROM public.catalog_products WHERE tenant_id=NEW.tenant_id AND id=NEW.product_id;
  IF NEW.item_kind='pizza' THEN
    IF kind IS DISTINCT FROM 'pizza' OR NEW.composition_snapshot->>'pizzaProductId' IS DISTINCT FROM NEW.product_id::text
      OR NEW.composition_snapshot->>'variantId' IS DISTINCT FROM NEW.variant_id::text THEN RAISE EXCEPTION 'pizza_kind_mismatch'; END IF;
  ELSIF kind='pizza' THEN
    IF NEW.external_item_id IS NOT NULL OR COALESCE(NEW.is_unmapped,false) THEN
      NEW.product_id:=NULL; NEW.variant_id:=NULL; NEW.is_unmapped:=true;
      UPDATE public.orders SET has_unmapped_items=true WHERE id=NEW.order_id AND NOT has_unmapped_items;
    ELSE RAISE EXCEPTION 'pizza_requires_composition'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER order_items_pizza_guard BEFORE INSERT OR UPDATE ON public.order_items FOR EACH ROW EXECUTE FUNCTION public.order_items_pizza_guard();

-- Preserve the legacy combo resolver byte-for-byte under an internal name.
ALTER FUNCTION public.resolve_combo_order_items(uuid,uuid,jsonb) RENAME TO resolve_legacy_combo_order_items;
REVOKE ALL ON FUNCTION public.resolve_legacy_combo_order_items(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.resolve_combo_order_items(p_tenant_id uuid,p_store_id uuid,p_items jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE item jsonb; resolved jsonb; output jsonb:='[]'; qty integer; mods jsonb;
BEGIN
  FOR item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    IF item->>'itemKind'='pizza' THEN
      qty:=(item->>'quantity')::integer;
      IF qty NOT BETWEEN 1 AND 50 THEN RAISE EXCEPTION 'invalid_item_snapshot'; END IF;
      resolved:=public.resolve_pizza_sale(p_tenant_id,p_store_id,(item->>'productId')::uuid,item->'pizza');
      IF qty*(resolved->>'unitTotalCents')::bigint>100000000 THEN RAISE EXCEPTION 'price_overflow'; END IF;
      IF item->>'variantId' IS DISTINCT FROM resolved->>'variantId' THEN RAISE EXCEPTION 'pizza_invalid_variant'; END IF;
      IF (item->>'unitPriceCents')::integer IS DISTINCT FROM (resolved->>'baseCents')::integer
        OR (item->>'extrasCents')::integer IS DISTINCT FROM (resolved->>'extrasCents')::integer THEN RAISE EXCEPTION 'pizza_price_changed'; END IF;
      SELECT COALESCE(jsonb_agg(value||jsonb_build_object('totalCents',(value->>'chargedCents')::integer)),'[]') INTO mods FROM jsonb_array_elements(resolved->'modifiers');
      output:=output||jsonb_build_array(jsonb_build_object('itemKind','pizza','productId',item->>'productId',
        'productName',resolved->>'pizzaName','variantId',resolved->>'variantId','variantName',(resolved->>'sizeName')||' — '||
          (SELECT string_agg((f.value->>'numerator')||'/'||(f.value->>'denominator')||' '||(f.value->>'name'),' · ' ORDER BY f.value->>'flavorId') FROM jsonb_array_elements(resolved->'flavors') f),
        'quantity',qty,'unitPriceCents',resolved->'baseCents','extrasCents',resolved->'extrasCents',
        'totalCents',qty*(resolved->>'unitTotalCents')::bigint,'notes',item->>'notes','modifiers',mods,
        'pizzaVersion',resolved->'pizzaVersion','composition',resolved-'compositionHash','compositionHash',resolved->>'compositionHash'));
    ELSE
      IF public.mvp17_is_uuid(item->>'productId') AND EXISTS(SELECT 1 FROM public.catalog_products WHERE tenant_id=p_tenant_id AND id=(item->>'productId')::uuid AND product_kind='pizza') THEN RAISE EXCEPTION 'pizza_requires_composition'; END IF;
      output:=output||public.resolve_legacy_combo_order_items(p_tenant_id,p_store_id,jsonb_build_array(item));
    END IF;
  END LOOP;
  RETURN output;
END $$;
REVOKE ALL ON FUNCTION public.resolve_combo_order_items(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_combo_order_items(uuid,uuid,jsonb) TO service_role;

-- Small asserted edits to consolidated checkout RPCs keep replay/hash and promotion rules.
DO $$ DECLARE body text; original text; BEGIN
  SELECT pg_get_functiondef('public.create_public_order(uuid,uuid,uuid,text,jsonb)'::regprocedure) INTO body;
  body:=replace(body,chr(13),'');
  original:=body;
  body:=replace(body,'item_kind, combo_version, composition_snapshot, composition_hash, checkout_line_index)',
    'item_kind, combo_version, composition_snapshot, composition_hash, checkout_line_index, pizza_version, notes)');
  body:=replace(body,'v_checkout_line_index'||chr(10)||'    ) RETURNING',
    'v_checkout_line_index, (v_item->>''pizzaVersion'')::integer, v_item->>''notes'''||chr(10)||'    ) RETURNING');
  IF body=original OR position('pizza_version, notes)' IN body)=0 THEN RAISE EXCEPTION 'pizza_public_rpc_patch_failed'; END IF;
  EXECUTE body;
  SELECT pg_get_functiondef('public.create_pos_order(uuid,uuid,uuid,uuid,text,jsonb)'::regprocedure) INTO body;
  body:=replace(body,chr(13),'');
  original:=body;
  body:=replace(body,'  v_payment_method := p_payload->>''paymentMethod'';',
    '  IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_payload->''items'') WHERE value->>''itemKind''=''combo'') THEN RAISE EXCEPTION ''combo_not_supported_pos''; END IF;'||chr(10)||'  p_payload := jsonb_set(p_payload, ''{items}'', public.resolve_combo_order_items(p_tenant_id,p_store_id,p_payload->''items''));'||chr(10)||'  v_payment_method := p_payload->>''paymentMethod'';');
  body:=replace(body,'quantity, unit_price_cents, extras_cents, total_cents, notes'||chr(10),
    'quantity, unit_price_cents, extras_cents, total_cents, notes, item_kind, pizza_version, composition_snapshot, composition_hash'||chr(10));
  body:=replace(body,'NULLIF(pg_catalog.btrim(COALESCE(v_item->>''notes'', '''')), '''')'||chr(10)||'    ) RETURNING',
    'NULLIF(pg_catalog.btrim(COALESCE(v_item->>''notes'', '''')), ''''), COALESCE(v_item->>''itemKind'',''simple''), (v_item->>''pizzaVersion'')::integer, v_item->''composition'', v_item->>''compositionHash'''||chr(10)||'    ) RETURNING');
  IF body=original OR position('notes, item_kind, pizza_version' IN body)=0 THEN RAISE EXCEPTION 'pizza_pos_rpc_patch_failed'; END IF;
  EXECUTE body;
  SELECT pg_get_functiondef('public.integration_mappings_combo_guard()'::regprocedure) INTO body;
  body:=replace(body,chr(13),'');
  EXECUTE replace(body,'p.product_kind = ''combo''','p.product_kind IN (''combo'',''pizza'')');
END $$;

-- Stock: keep integer milli-units; sum rational flavor demand before rounding per ingredient.
DO $$ DECLARE body text; original text; BEGIN
  SELECT pg_get_functiondef('public.apply_order_inventory_consumption(uuid,uuid,uuid,uuid)'::regprocedure) INTO body;
  body:=replace(body,chr(13),'');
  original:=body;
  body:=replace(body,'oi.item_kind = ''simple''','oi.item_kind IN (''simple'',''pizza'')');
  body:=replace(body,'    )'||chr(10)||'    SELECT'||chr(10)||'      req.ingredient_id,', $pizza$
      UNION ALL
      SELECT ri.ingredient_id,
        SUM(oi.quantity::numeric * ri.quantity_milli * (flavor.value->>'numerator')::integer * (12 / (flavor.value->>'denominator')::integer)) / 12
      FROM public.order_items oi
      CROSS JOIN LATERAL jsonb_array_elements(oi.composition_snapshot->'flavors') flavor
      JOIN public.inventory_recipes r ON r.tenant_id=p_tenant_id AND r.target_type='variant'
        AND r.variant_id=(flavor.value->>'recipeVariantId')::uuid
      JOIN public.inventory_recipe_items ri ON ri.recipe_id=r.id
      WHERE oi.order_id=p_order_id AND oi.tenant_id=p_tenant_id AND oi.item_kind='pizza'
      GROUP BY ri.ingredient_id
    )
    SELECT
      req.ingredient_id,$pizza$);
  IF body=original OR position('rational' IN body)>0 OR position('flavor.value->>''denominator''' IN body)=0 THEN RAISE EXCEPTION 'pizza_inventory_patch_failed'; END IF;
  EXECUTE body;
END $$;
REVOKE ALL ON FUNCTION public.order_items_pizza_guard() FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.pizza_public_menu(p_tenant_id uuid,p_store_id uuid,p_product_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE row record; s jsonb; f jsonb; flavor record; price integer; extra integer; largest_extra bigint; largest bigint; smallest integer; smallest_variant uuid; sizes jsonb; flavors jsonb; groups jsonb; output jsonb:='[]'; group_ids uuid[]; modifier_pid uuid;
BEGIN
  FOR row IN SELECT d.*,p.name,p.description,p.category_id,ps.config,ps.pricing_policy FROM public.catalog_pizza_definitions d
    JOIN public.catalog_pizza_stores ps ON ps.tenant_id=d.tenant_id AND ps.product_id=d.product_id AND ps.store_id=p_store_id AND ps.available
    JOIN public.catalog_products p ON p.tenant_id=d.tenant_id AND p.id=d.product_id AND p.status<>'archived'
    JOIN public.catalog_categories c ON c.tenant_id=p.tenant_id AND c.id=p.category_id AND c.active
    JOIN public.stores st ON st.tenant_id=d.tenant_id AND st.id=ps.store_id AND st.status='active'
    JOIN public.tenants t ON t.id=d.tenant_id AND t.status='active'
    WHERE d.tenant_id=p_tenant_id AND d.status='published' AND (p_product_id IS NULL OR d.product_id=p_product_id)
    ORDER BY p.position,p.id LIMIT 100
  LOOP
    sizes:='[]'; smallest:=NULL;smallest_variant:=NULL;largest:=NULL;
    FOR s IN SELECT value FROM jsonb_array_elements(row.published_snapshot->'sizes') LOOP
      IF row.config->'unavailableSizeIds' ? (s->>'id') OR NOT EXISTS(SELECT 1 FROM public.catalog_variants WHERE tenant_id=p_tenant_id AND product_id=row.product_id AND id=(s->>'variantId')::uuid AND active) THEN CONTINUE; END IF;
      modifier_pid:=COALESCE((s->>'modifierProductId')::uuid,row.product_id);
      group_ids:=CASE WHEN s->>'modifierProductId' IS NULL THEN ARRAY(SELECT value::uuid FROM jsonb_array_elements_text(COALESCE(s->'modifierGroupIds','[]'))) ELSE NULL END;
      IF EXISTS(SELECT 1 FROM public.catalog_product_groups pg JOIN public.catalog_modifier_groups g ON g.tenant_id=pg.tenant_id AND g.id=pg.group_id
        WHERE pg.tenant_id=p_tenant_id AND pg.product_id=modifier_pid AND (group_ids IS NULL OR g.id=ANY(group_ids)) AND NOT g.active AND g.min_quantity>0) THEN CONTINUE; END IF;
      extra:=public.mvp17_min_modifier_cost(p_tenant_id,modifier_pid,false,group_ids);
      IF extra IS NULL THEN CONTINUE; END IF;
      largest_extra:=public.catalog_max_modifier_cost(p_tenant_id,modifier_pid,false,group_ids);
      flavors:='[]';
      FOR f IN SELECT value FROM jsonb_array_elements(s->'flavors') LOOP
        IF row.config->'unavailableFlavorIds' ? (f->>'flavorId') THEN CONTINUE; END IF;
        SELECT name,description INTO flavor FROM public.catalog_pizza_flavors WHERE tenant_id=p_tenant_id AND id=(f->>'flavorId')::uuid AND active;
        IF NOT FOUND THEN CONTINUE; END IF;
        SELECT (value->>'priceCents')::integer INTO price FROM jsonb_array_elements(COALESCE(row.config->'prices','[]')) WHERE value->>'sizeId'=s->>'id' AND value->>'flavorId'=f->>'flavorId';
        price:=COALESCE(price,(f->>'priceCents')::integer);
        IF price+extra>100000000 THEN CONTINUE; END IF;
        IF smallest IS NULL OR price+extra<smallest THEN smallest_variant:=(s->>'variantId')::uuid; END IF;
        smallest:=least(smallest,price+extra);
        largest:=greatest(largest,price+largest_extra);
        flavors:=flavors||jsonb_build_array(jsonb_build_object('id',f->>'flavorId','name',flavor.name,'description',flavor.description,'priceCents',price));
      END LOOP;
      IF jsonb_array_length(flavors)=0 THEN CONTINUE; END IF;
      IF p_product_id IS NOT NULL THEN
        SELECT COALESCE(jsonb_agg(jsonb_build_object('id',g.id,'name',g.name,'min',g.min_quantity,'max',g.max_quantity,'free',g.free_quantity,'maxPerOption',g.max_per_option,
          'options',(SELECT COALESCE(jsonb_agg(jsonb_build_object('id',o.id,'name',o.name,'priceCents',o.price_cents,'max',o.max_quantity) ORDER BY o.position,o.id),'[]') FROM public.catalog_modifier_options o WHERE o.tenant_id=p_tenant_id AND o.group_id=g.id AND o.active)) ORDER BY pg.position,g.id),'[]') INTO groups
        FROM public.catalog_product_groups pg JOIN public.catalog_modifier_groups g ON g.tenant_id=pg.tenant_id AND g.id=pg.group_id AND g.active
        WHERE pg.tenant_id=p_tenant_id AND pg.product_id=modifier_pid AND (group_ids IS NULL OR g.id=ANY(group_ids));
        sizes:=sizes||jsonb_build_array(jsonb_build_object('id',s->>'id','variantId',s->>'variantId','name',s->>'name','divisions',s->'divisions','flavors',flavors,'modifierGroups',groups));
      END IF;
    END LOOP;
    IF smallest IS NULL THEN CONTINUE; END IF;
    output:=output||jsonb_build_array(jsonb_build_object('id',row.product_id,'name',row.name,'description',row.description,'categoryId',row.category_id,
      'version',row.published_version,'pricingPolicy',row.pricing_policy,'minPriceCents',smallest,'priceFrom',largest>smallest,'variantId',smallest_variant,'sizes',sizes));
  END LOOP;
  RETURN output;
END $$;
REVOKE ALL ON FUNCTION public.pizza_public_menu(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pizza_public_menu(uuid,uuid,uuid) TO service_role;
ALTER TABLE public.conversion_events DROP CONSTRAINT conversion_events_item_kind_check;
ALTER TABLE public.conversion_events ADD CONSTRAINT conversion_events_item_kind_check CHECK(item_kind IS NULL OR item_kind IN ('simple','combo','pizza'));
ALTER TABLE public.conversion_order_attributions DROP CONSTRAINT conversion_order_attributions_item_kind_check;
ALTER TABLE public.conversion_order_attributions ADD CONSTRAINT conversion_order_attributions_item_kind_check CHECK(item_kind IN ('simple','combo','pizza'));
DO $$ DECLARE body text; marker text; BEGIN
  SELECT pg_get_functiondef('public.conversion_co_purchase_candidates(uuid,uuid,uuid[],uuid[],integer)'::regprocedure) INTO body;
  marker:='OR (p.product_kind = ''combo'' AND EXISTS (SELECT 1 FROM sellable_combos sc WHERE sc.combo_product_id = p.id))';
  IF position(marker IN body)=0 THEN RAISE EXCEPTION 'pizza_co_purchase_patch_failed'; END IF;
  EXECUTE replace(body,marker,marker||' OR (p.product_kind = ''pizza'' AND p.id IN (SELECT (value->>''id'')::uuid FROM jsonb_array_elements(public.pizza_public_menu(p_tenant_id,p_store_id))))');
END $$;
COMMIT;
