-- LOCAL ISOLATED DATABASE ONLY. Never run on shared DEV.
-- Requires baseline Supabase schema and the proposed 03C.4 migration already applied locally.
-- Run with psql -v ON_ERROR_STOP=1 -f scripts/validate-geographic-postgis.sql
-- Connected concurrency/HTTP/EXPLAIN tests are separate gates and not claimed by this script.
\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF current_database() IS DISTINCT FROM 'saas_delivery_geo_test' OR current_setting('saas.isolated_geo_test',true) IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Requires isolated saas_delivery_geo_test database'; END IF;
END $$;

CREATE FUNCTION pg_temp.assert_coverage(actual jsonb, expected jsonb) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE key text; required text[];
BEGIN
  IF jsonb_typeof(actual) IS DISTINCT FROM 'object' OR jsonb_typeof(expected) IS DISTINCT FROM 'object'
    THEN RAISE EXCEPTION 'Coverage must be an object'; END IF;
  CASE actual->>'decision'
    WHEN 'allowed' THEN required:=ARRAY['covered','decision','areaId','areaName','ruleKind','ruleVersion','feeCents','priority'];
    WHEN 'excluded' THEN required:=ARRAY['covered','decision','exclusionId','ruleVersion'];
    WHEN 'outside' THEN required:=ARRAY['covered','decision'];
    WHEN 'disabled' THEN required:=ARRAY['covered','decision'];
    ELSE RAISE EXCEPTION 'Unexpected coverage decision';
  END CASE;
  FOREACH key IN ARRAY required LOOP
    IF actual->key IS NULL OR (actual->key) IS NOT DISTINCT FROM 'null'::jsonb
      OR expected->key IS NULL OR (expected->key) IS NOT DISTINCT FROM 'null'::jsonb
      THEN RAISE EXCEPTION 'Missing coverage property: %',key; END IF;
    IF (actual->key) IS DISTINCT FROM (expected->key) THEN RAISE EXCEPTION 'Wrong coverage property: %',key; END IF;
  END LOOP;
  IF (actual->'covered') IS DISTINCT FROM to_jsonb((actual->>'decision')='allowed')
    THEN RAISE EXCEPTION 'Inconsistent covered flag'; END IF;
  RAISE NOTICE 'COVERAGE_ASSERTION_PASS: %',actual->>'decision';
END $$;

-- Mutation tests: every required property must reject absence and JSON null.
DO $$
DECLARE expected jsonb; broken jsonb; key text; rejected boolean; n integer:=0;
BEGIN
  FOR expected IN SELECT value FROM jsonb_array_elements('[
    {"covered":true,"decision":"allowed","areaId":"00000000-0000-0000-0000-000000000001","areaName":"A","ruleKind":"polygon","ruleVersion":1,"feeCents":500,"priority":10},
    {"covered":false,"decision":"excluded","exclusionId":"00000000-0000-0000-0000-000000000002","ruleVersion":1},
    {"covered":false,"decision":"outside"}, {"covered":false,"decision":"disabled"}
  ]'::jsonb) LOOP
    PERFORM pg_temp.assert_coverage(expected,expected);
    FOR key IN SELECT jsonb_object_keys(expected) LOOP
      FOR broken IN SELECT expected-key UNION ALL SELECT jsonb_set(expected,ARRAY[key],'null'::jsonb) LOOP
        rejected:=false;
        BEGIN PERFORM pg_temp.assert_coverage(broken,expected);
        EXCEPTION WHEN raise_exception THEN rejected:=true; END;
        IF rejected IS DISTINCT FROM true THEN RAISE EXCEPTION 'Assertion accepted absent/null property: %',key; END IF;
        n:=n+1;
      END LOOP;
    END LOOP;
  END LOOP;
  FOR broken IN SELECT value FROM jsonb_array_elements('[null,{},[],{"covered":null,"decision":null}]'::jsonb) LOOP
    rejected:=false;
    BEGIN PERFORM pg_temp.assert_coverage(broken,'{"covered":false,"decision":"outside"}'::jsonb);
    EXCEPTION WHEN raise_exception THEN rejected:=true; END;
    IF rejected IS DISTINCT FROM true THEN RAISE EXCEPTION 'Assertion accepted incomplete result'; END IF;
    n:=n+1;
  END LOOP;
  RAISE NOTICE 'ASSERTION_MUTATIONS_REJECTED=%',n;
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
  PERFORM pg_temp.assert_coverage(result,jsonb_build_object('covered',true,'decision','allowed','areaId',area_a,'areaName','Polygon','ruleKind','polygon','ruleVersion',1,'feeCents',500,'priority',10));
  result:=public.test_delivery_coverage(tenant_a,store_a,0,0);
  PERFORM pg_temp.assert_coverage(result,jsonb_build_object('covered',true,'decision','allowed','areaId',area_a,'areaName','Polygon','ruleKind','polygon','ruleVersion',1,'feeCents',500,'priority',10));
  result:=public.test_delivery_coverage(tenant_a,store_a,20,20);
  PERFORM pg_temp.assert_coverage(result,'{"covered":false,"decision":"outside"}'::jsonb);
  INSERT INTO public.delivery_areas(tenant_id,store_id,name,effect,kind,center,radius_meters,priority,fee_cents,active,created_by,updated_by)
    VALUES(tenant_a,store_a,'Radius','allow','radius',extensions.ST_SetSRID(extensions.ST_MakePoint(0,0),4326),5000,10,400,true,actor,actor) RETURNING id INTO area_b;
  result:=public.test_delivery_coverage(tenant_a,store_a,0,0);
  PERFORM pg_temp.assert_coverage(result,jsonb_build_object('covered',true,'decision','allowed','areaId',area_b,'areaName','Radius','ruleKind','radius','ruleVersion',1,'feeCents',400,'priority',10));
  UPDATE public.delivery_areas SET priority=11,updated_by=actor WHERE id=area_a AND tenant_id=tenant_a AND store_id=store_a AND version=1;
  result:=public.test_delivery_coverage(tenant_a,store_a,0,0);
  PERFORM pg_temp.assert_coverage(result,jsonb_build_object('covered',true,'decision','allowed','areaId',area_a,'areaName','Polygon','ruleKind','polygon','ruleVersion',2,'feeCents',500,'priority',11));
  SELECT count(*) INTO before_count FROM public.delivery_area_audit WHERE area_id=area_a;
  UPDATE public.delivery_areas SET fee_cents=1 WHERE id=area_a AND version=1;
  IF FOUND IS DISTINCT FROM false THEN RAISE EXCEPTION 'Stale update overwrote area'; END IF;
  SELECT count(*) INTO after_count FROM public.delivery_area_audit WHERE area_id=area_a;
  IF before_count IS DISTINCT FROM after_count THEN RAISE EXCEPTION 'Stale update audited'; END IF;
  INSERT INTO public.delivery_areas(tenant_id,store_id,name,effect,kind,center,radius_meters,priority,fee_cents,active,created_by,updated_by)
    VALUES(tenant_a,store_a,'Exclusion','exclude','radius',extensions.ST_SetSRID(extensions.ST_MakePoint(0,0),4326),1000,-10000,0,true,actor,actor) RETURNING id INTO exclusion;
  result:=public.test_delivery_coverage(tenant_a,store_a,0,0);
  PERFORM pg_temp.assert_coverage(result,jsonb_build_object('covered',false,'decision','excluded','exclusionId',exclusion,'ruleVersion',1));
  UPDATE public.delivery_areas SET active=false WHERE id=exclusion;
  result:=public.test_delivery_coverage(tenant_a,store_a,0,0);
  PERFORM pg_temp.assert_coverage(result,jsonb_build_object('covered',true,'decision','allowed','areaId',area_a,'areaName','Polygon','ruleKind','polygon','ruleVersion',2,'feeCents',500,'priority',11));
  BEGIN
    INSERT INTO public.delivery_areas(tenant_id,store_id,name,effect,kind,geometry,priority,fee_cents,created_by,updated_by)
      VALUES(tenant_a,store_a,'Invalid','allow','polygon',extensions.ST_GeomFromText('POLYGON((0 0,1 1,0 1,1 0,0 0))',4326),0,0,actor,actor);
    RAISE EXCEPTION 'Invalid polygon accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    INSERT INTO public.delivery_area_modes(tenant_id,store_id) VALUES(tenant_a,store_b);
    RAISE EXCEPTION 'Cross-tenant store accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL; END;
  IF has_function_privilege('anon','public.test_delivery_coverage(uuid,uuid,double precision,double precision)','EXECUTE') IS DISTINCT FROM false OR
     has_function_privilege('authenticated','public.test_delivery_coverage(uuid,uuid,double precision,double precision)','EXECUTE') IS DISTINCT FROM false THEN RAISE EXCEPTION 'Unsafe RPC grants'; END IF;
  IF has_table_privilege('anon','public.delivery_areas','SELECT') IS DISTINCT FROM false OR has_table_privilege('authenticated','public.delivery_areas','UPDATE') IS DISTINCT FROM false THEN RAISE EXCEPTION 'Unsafe table grants'; END IF;
END $$;
ROLLBACK;
-- All fixture rows are rolled back, including auth user and audit rows.
