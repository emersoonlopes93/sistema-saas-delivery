-- LOCAL ISOLATED DATABASE ONLY. Never run on shared DEV.
-- Requires baseline Supabase schema and the proposed 03C.4 migration already applied locally.
-- Run with psql -v ON_ERROR_STOP=1 -f scripts/validate-geographic-postgis.sql
-- Connected concurrency/HTTP/EXPLAIN tests are separate gates and not claimed by this script.
\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'saas_delivery_geo_test' THEN RAISE EXCEPTION 'Requires isolated saas_delivery_geo_test database'; END IF;
END $$;
DO $$
DECLARE tenant_a uuid:=gen_random_uuid(); tenant_b uuid:=gen_random_uuid(); store_a uuid:=gen_random_uuid(); store_b uuid:=gen_random_uuid(); actor uuid:=gen_random_uuid();
  area_a uuid; area_b uuid; exclusion uuid; result jsonb; before_count bigint; after_count bigint;
BEGIN
  INSERT INTO auth.users(id,email) VALUES(actor,actor::text||'@example.invalid');
  INSERT INTO public.tenants(id,name,slug) VALUES(tenant_a,'Geo isolated A',tenant_a::text),(tenant_b,'Geo isolated B',tenant_b::text);
  INSERT INTO public.stores(id,tenant_id,name,slug) VALUES(store_a,tenant_a,'Geo isolated A',store_a::text),(store_b,tenant_b,'Geo isolated B',store_b::text);
  INSERT INTO public.delivery_area_modes(tenant_id,store_id,mode) VALUES(tenant_a,store_a,'SHADOW');
  INSERT INTO public.delivery_areas(tenant_id,store_id,name,effect,kind,geometry,priority,fee_cents,active,created_by,updated_by)
    VALUES(tenant_a,store_a,'Polygon','allow','polygon',extensions.ST_GeomFromText('POLYGON((0 0,0.01 0,0.01 0.01,0 0.01,0 0))',4326),10,500,true,actor,actor) RETURNING id INTO area_a;
  result:=public.test_delivery_coverage(tenant_a,store_a,0.005,0.005);
  IF result->>'areaId' <> area_a::text THEN RAISE EXCEPTION 'Internal point failed'; END IF;
  result:=public.test_delivery_coverage(tenant_a,store_a,0,0);
  IF result->>'decision' <> 'allowed' THEN RAISE EXCEPTION 'Boundary failed'; END IF;
  result:=public.test_delivery_coverage(tenant_a,store_a,20,20);
  IF result->>'decision' <> 'outside' THEN RAISE EXCEPTION 'Outside failed'; END IF;
  INSERT INTO public.delivery_areas(tenant_id,store_id,name,effect,kind,center,radius_meters,priority,fee_cents,active,created_by,updated_by)
    VALUES(tenant_a,store_a,'Radius','allow','radius',extensions.ST_SetSRID(extensions.ST_MakePoint(0,0),4326),5000,10,400,true,actor,actor) RETURNING id INTO area_b;
  result:=public.test_delivery_coverage(tenant_a,store_a,0,0);
  IF result->>'areaId' <> area_b::text THEN RAISE EXCEPTION 'Fee tie-break failed'; END IF;
  UPDATE public.delivery_areas SET priority=11,updated_by=actor WHERE id=area_a AND tenant_id=tenant_a AND store_id=store_a AND version=1;
  result:=public.test_delivery_coverage(tenant_a,store_a,0,0);
  IF result->>'areaId' <> area_a::text OR (result->>'ruleVersion')::bigint<>2 THEN RAISE EXCEPTION 'Priority or version failed'; END IF;
  SELECT count(*) INTO before_count FROM public.delivery_area_audit WHERE area_id=area_a;
  UPDATE public.delivery_areas SET fee_cents=1 WHERE id=area_a AND version=1;
  IF FOUND THEN RAISE EXCEPTION 'Stale update overwrote area'; END IF;
  SELECT count(*) INTO after_count FROM public.delivery_area_audit WHERE area_id=area_a;
  IF before_count<>after_count THEN RAISE EXCEPTION 'Stale update audited'; END IF;
  INSERT INTO public.delivery_areas(tenant_id,store_id,name,effect,kind,center,radius_meters,priority,fee_cents,active,created_by,updated_by)
    VALUES(tenant_a,store_a,'Exclusion','exclude','radius',extensions.ST_SetSRID(extensions.ST_MakePoint(0,0),4326),1000,-10000,0,true,actor,actor) RETURNING id INTO exclusion;
  result:=public.test_delivery_coverage(tenant_a,store_a,0,0);
  IF result->>'decision'<>'excluded' THEN RAISE EXCEPTION 'Exclusion precedence failed'; END IF;
  UPDATE public.delivery_areas SET active=false WHERE id=exclusion;
  result:=public.test_delivery_coverage(tenant_a,store_a,0,0);
  IF result->>'decision'<>'allowed' THEN RAISE EXCEPTION 'Inactive exclusion failed'; END IF;
  BEGIN
    INSERT INTO public.delivery_areas(tenant_id,store_id,name,effect,kind,geometry,priority,fee_cents,created_by,updated_by)
      VALUES(tenant_a,store_a,'Invalid','allow','polygon',extensions.ST_GeomFromText('POLYGON((0 0,1 1,0 1,1 0,0 0))',4326),0,0,actor,actor);
    RAISE EXCEPTION 'Invalid polygon accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    INSERT INTO public.delivery_area_modes(tenant_id,store_id) VALUES(tenant_a,store_b);
    RAISE EXCEPTION 'Cross-tenant store accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL; END;
  IF has_function_privilege('anon','public.test_delivery_coverage(uuid,uuid,double precision,double precision)','EXECUTE') OR
     has_function_privilege('authenticated','public.test_delivery_coverage(uuid,uuid,double precision,double precision)','EXECUTE') THEN RAISE EXCEPTION 'Unsafe RPC grants'; END IF;
  IF has_table_privilege('anon','public.delivery_areas','SELECT') OR has_table_privilege('authenticated','public.delivery_areas','UPDATE') THEN RAISE EXCEPTION 'Unsafe table grants'; END IF;
END $$;
ROLLBACK;
-- All fixture rows are rolled back, including auth user and audit rows.
