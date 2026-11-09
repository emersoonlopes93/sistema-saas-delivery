\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
 IF current_database() IS DISTINCT FROM 'saas_delivery_geo_test' OR current_setting('saas.isolated_geo_test',true) IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Wrong database'; END IF;
END $$;
CREATE FUNCTION pg_temp.assert_true(value boolean,label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF value IS DISTINCT FROM true THEN RAISE EXCEPTION 'Failed: %',label; END IF; RAISE NOTICE 'ASSERTION_PASS: %',label; END $$;
CREATE FUNCTION pg_temp.expect_error(statement text, expected_state text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE rejected boolean:=false;
BEGIN
 BEGIN EXECUTE statement; EXCEPTION WHEN OTHERS THEN
  IF SQLSTATE IS DISTINCT FROM expected_state THEN RAISE; END IF;
  rejected:=true;
 END;
 IF rejected IS DISTINCT FROM true THEN RAISE EXCEPTION 'Expected SQLSTATE %',expected_state; END IF;
END $$;
-- Explicit permissions for test-only assertion helpers while SET ROLE changes invoker.
DO $$ BEGIN EXECUTE format('GRANT USAGE ON SCHEMA %I TO anon,authenticated,service_role',pg_my_temp_schema()::regnamespace::text); END $$;
DO $$
DECLARE t uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); t2 uuid:=gen_random_uuid(); s2 uuid:=gen_random_uuid(); u uuid:=gen_random_uuid(); a uuid; b uuid; x uuid;
 g extensions.geometry; result jsonb; n bigint; old_n bigint; v bigint; wrong_role text; statement text; plan json;
BEGIN
 PERFORM pg_temp.assert_true(current_setting('server_version_num')::integer/10000=17,'PostgreSQL17');
 PERFORM pg_temp.assert_true((SELECT nspname='extensions' FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace WHERE extname='postgis'),'PostGIS schema');
 PERFORM pg_temp.assert_true(NOT has_schema_privilege('service_role','private','USAGE'),'No broad private USAGE');
 PERFORM pg_temp.assert_true(has_schema_privilege('service_role','extensions','USAGE'),'Extension schema usable');
 PERFORM pg_temp.assert_true(NOT has_function_privilege('service_role','private.version_delivery_area()','EXECUTE') AND NOT has_function_privilege('service_role','private.audit_delivery_area()','EXECUTE'),'No direct private function grants');
 PERFORM pg_temp.assert_true((SELECT count(*)=3 AND bool_and((NOT prosecdef AND proconfig @> ARRAY['search_path=""']) IS NOT DISTINCT FROM true) FROM pg_proc WHERE oid IN ('private.version_delivery_area()'::regprocedure,'private.audit_delivery_area()'::regprocedure,'public.test_delivery_coverage(uuid,uuid,double precision,double precision)'::regprocedure)),'Invoker and empty search_path');
 PERFORM pg_temp.assert_true((SELECT bool_and(relrowsecurity) FROM pg_class WHERE oid IN ('public.delivery_areas'::regclass,'public.delivery_area_modes'::regclass,'public.delivery_area_audit'::regclass)),'RLS enabled');
 PERFORM pg_temp.assert_true(NOT EXISTS(SELECT 1 FROM pg_policies WHERE tablename IN ('delivery_areas','delivery_area_modes','delivery_area_audit')),'No permissive policies');
 INSERT INTO auth.users(id,email) VALUES(u,u::text||'@example.invalid');
 INSERT INTO public.tenants VALUES(t,'Isolated T',t::text,'active'),(t2,'Isolated T2',t2::text,'active');
 INSERT INTO public.stores VALUES(s,t,'Isolated S',s::text,'active'),(s2,t2,'Isolated S2',s2::text,'active');
 SET LOCAL ROLE service_role;
 INSERT INTO public.delivery_area_modes(tenant_id,store_id,mode) VALUES(t,s,'SHADOW');
 INSERT INTO public.delivery_areas(tenant_id,store_id,name,effect,kind,center,radius_meters,priority,fee_cents,active,created_by,updated_by)
 VALUES(t,s,'Role insert','allow','radius',extensions.ST_SetSRID(extensions.ST_MakePoint(0,0),4326),1000,10,500,true,u,u) RETURNING id INTO a;
 result:=public.test_delivery_coverage(t,s,0,0);
 RESET ROLE;
 PERFORM pg_temp.assert_true(result->'covered'='true'::jsonb AND result->>'areaId'=a::text,'service_role resolver works');
 PERFORM pg_temp.assert_true((SELECT count(*)=1 AND bool_and(actor_id=u AND new_version=1) FROM public.delivery_area_audit WHERE area_id=a),'Insert audit correct actor/version');
 SET LOCAL ROLE service_role;
 UPDATE public.delivery_areas SET fee_cents=550,updated_by=u WHERE tenant_id=t AND store_id=s AND id=a AND version=1;
 RESET ROLE;
 PERFORM pg_temp.assert_true((SELECT version=2 AND fee_cents=550 FROM public.delivery_areas WHERE id=a),'Invoker trigger update works without private USAGE');
 PERFORM pg_temp.assert_true((SELECT count(*)=1 FROM public.delivery_area_audit WHERE area_id=a AND previous_version=1 AND new_version=2 AND actor_id=u),'Update audit');
 FOREACH wrong_role IN ARRAY ARRAY['anon','authenticated'] LOOP
  EXECUTE format('SET LOCAL ROLE %I',wrong_role);
  PERFORM pg_temp.expect_error('SELECT * FROM public.delivery_areas','42501');
  PERFORM pg_temp.expect_error('SELECT public.test_delivery_coverage(null,null,0,0)','42501');
  RESET ROLE;
 END LOOP;
 PERFORM pg_temp.expect_error(format('UPDATE public.delivery_areas SET tenant_id=%L WHERE id=%L',t2,a),'22023');
 PERFORM pg_temp.expect_error(format('UPDATE public.delivery_areas SET store_id=%L WHERE id=%L',s2,a),'22023');
 PERFORM pg_temp.expect_error(format('SELECT public.test_delivery_coverage(%L,%L,0,0)',t,s2),'42501');
 -- Explicit backend scope predicates: not a claim that service_role is row-isolated by RLS.
 UPDATE public.delivery_areas SET fee_cents=1 WHERE id=a AND tenant_id=t2 AND store_id=s2;
 GET DIAGNOSTICS n=ROW_COUNT;PERFORM pg_temp.assert_true(n=0,'Cross-scope UPDATE predicate');
 UPDATE public.delivery_areas SET fee_cents=1 WHERE id=a AND tenant_id=t AND store_id=s2;
 GET DIAGNOSTICS n=ROW_COUNT;PERFORM pg_temp.assert_true(n=0,'Cross-store UPDATE predicate');

 statement:=format('INSERT INTO public.delivery_areas(tenant_id,store_id,name,effect,kind,geometry,priority,fee_cents,active,created_by,updated_by) VALUES(%L,%L,''Geometry test'',''allow'',''polygon'',extensions.ST_GeomFromEWKT(%%L),0,0,true,%L,%L)',t,s,u,u);
 FOREACH wrong_role IN ARRAY ARRAY['SRID=4326;POLYGON EMPTY','SRID=4326;POLYGON((0 0,1 1,0 1,1 0,0 0))','SRID=4326;POLYGON((181 0,182 0,182 1,181 0))','SRID=4326;POLYGON((0 0,0.00000001 0,0.00000001 0.00000001,0 0))'] LOOP
  PERFORM pg_temp.expect_error(format(statement,wrong_role),'23514');
 END LOOP;
 g:=extensions.ST_Buffer(extensions.ST_SetSRID(extensions.ST_MakePoint(0,0),4326),0.01,'quad_segs=126');
 PERFORM pg_temp.assert_true(extensions.ST_NPoints(g)>500,'Excess vertices fixture');
 PERFORM pg_temp.expect_error(format(statement,extensions.ST_AsEWKT(g)),'23514');
 SELECT extensions.ST_Multi(extensions.ST_Collect(extensions.ST_MakeEnvelope(40+i,0,40.1+i,0.1,4326))) INTO g FROM generate_series(0,10) i;
 PERFORM pg_temp.assert_true(extensions.ST_IsValid(g) AND extensions.ST_NumGeometries(g)=11,'11 valid polygons fixture');
 PERFORM pg_temp.expect_error(replace(format(statement,extensions.ST_AsEWKT(g)),'''polygon''','''multipolygon'''),'23514');
 SELECT extensions.ST_MakePolygon(extensions.ST_ExteriorRing(extensions.ST_MakeEnvelope(0,0,1,1,4326)),array_agg(extensions.ST_ExteriorRing(extensions.ST_MakeEnvelope(0.01+i*0.02,0.01,0.02+i*0.02,0.02,4326)))) INTO g FROM generate_series(0,19) i;
 PERFORM pg_temp.assert_true(extensions.ST_IsValid(g) AND extensions.ST_NRings(g)=21,'21 valid rings fixture');
 PERFORM pg_temp.expect_error(format(statement,extensions.ST_AsEWKT(g)),'23514');
 INSERT INTO public.delivery_areas(tenant_id,store_id,name,effect,kind,geometry,priority,fee_cents,active,created_by,updated_by)
 VALUES(t,s,'Hole','allow','polygon',extensions.ST_GeomFromText('POLYGON((10 10,11 10,11 11,10 11,10 10),(10.2 10.2,10.2 10.8,10.8 10.8,10.8 10.2,10.2 10.2))',4326),0,0,true,u,u) RETURNING id INTO b;
 result:=public.test_delivery_coverage(t,s,10.5,10.5);PERFORM pg_temp.assert_true(result->>'decision'='outside','Inside hole is outside');
 result:=public.test_delivery_coverage(t,s,10.2,10.5);PERFORM pg_temp.assert_true(result->>'areaId'=b::text,'Hole boundary included');
 INSERT INTO public.delivery_areas(tenant_id,store_id,name,effect,kind,geometry,priority,fee_cents,active,created_by,updated_by)
 VALUES(t,s,'Multi','allow','multipolygon',extensions.ST_GeomFromText('MULTIPOLYGON(((20 20,20.1 20,20.1 20.1,20 20)),((21 21,21.1 21,21.1 21.1,21 21)))',4326),0,0,true,u,u) RETURNING id INTO x;
 result:=public.test_delivery_coverage(t,s,20.05,20.01);PERFORM pg_temp.assert_true(result->>'areaId'=x::text,'Multipolygon coverage');
 INSERT INTO public.delivery_areas(tenant_id,store_id,name,effect,kind,center,min_distance_meters,max_distance_meters,priority,fee_cents,active,created_by,updated_by)
 VALUES(t,s,'Band','allow','distance_band',extensions.ST_SetSRID(extensions.ST_MakePoint(30,30),4326),500,2000,0,0,true,u,u) RETURNING id INTO x;
 g:=extensions.ST_Project(extensions.ST_SetSRID(extensions.ST_MakePoint(30,30),4326)::extensions.geography,1000,0)::extensions.geometry;
 result:=public.test_delivery_coverage(t,s,extensions.ST_X(g),extensions.ST_Y(g));PERFORM pg_temp.assert_true(result->>'areaId'=x::text,'Geodesic band');
 result:=public.test_delivery_coverage(t,s,30,30);PERFORM pg_temp.assert_true(result->>'decision'='outside','Band minimum');
 result:=public.test_delivery_coverage(t2,s2,0,0);PERFORM pg_temp.assert_true(result->>'decision'='disabled' AND result->'covered'='false'::jsonb,'Absent mode LEGACY');
 INSERT INTO public.delivery_area_modes(tenant_id,store_id,mode) VALUES(t2,s2,'SHADOW');
 result:=public.test_delivery_coverage(t2,s2,0,0);PERFORM pg_temp.assert_true(result->>'decision'='outside' AND result->'covered'='false'::jsonb,'SHADOW empty');

 -- Deterministic tie fixture: same fee/priority, older creation wins.
 INSERT INTO public.delivery_areas(tenant_id,store_id,name,effect,kind,center,radius_meters,priority,fee_cents,active,created_by,updated_by)
 VALUES(t,s,'Newer equal','allow','radius',extensions.ST_SetSRID(extensions.ST_MakePoint(0,0),4326),1000,10,550,true,u,u) RETURNING id INTO b;
 result:=public.test_delivery_coverage(t,s,0,0);PERFORM pg_temp.assert_true(result->>'areaId'=a::text,'Creation date tie-break');
 -- Isolated fixture setup only: force equal timestamps to exercise final UUID ordering.
 ALTER TABLE public.delivery_areas DISABLE TRIGGER version_delivery_area;
 UPDATE public.delivery_areas SET created_at='2026-01-01T00:00:00Z' WHERE id IN(a,b);
 ALTER TABLE public.delivery_areas ENABLE TRIGGER version_delivery_area;
 result:=public.test_delivery_coverage(t,s,0,0);PERFORM pg_temp.assert_true(result->>'areaId'=least(a,b)::text,'UUID tie-break');
 SELECT count(*) INTO old_n FROM public.delivery_area_audit WHERE area_id=a;
 SELECT version INTO v FROM public.delivery_areas WHERE id=a;
 -- A real audit INSERT failure must roll the original UPDATE back.
 REVOKE INSERT ON public.delivery_area_audit FROM service_role;
 SET LOCAL ROLE service_role;
 PERFORM pg_temp.expect_error(format('UPDATE public.delivery_areas SET fee_cents=999,updated_by=%L WHERE id=%L AND version=%s',u,a,v),'42501');
 RESET ROLE;
 GRANT INSERT ON public.delivery_area_audit TO service_role;
 PERFORM pg_temp.assert_true((SELECT version=v AND fee_cents=550 FROM public.delivery_areas WHERE id=a),'Audit failure rollback');
 SELECT count(*) INTO n FROM public.delivery_area_audit WHERE area_id=a;PERFORM pg_temp.assert_true(n=old_n,'No false success audit');
 PERFORM pg_temp.assert_true((SELECT fee_cents=500 FROM public.delivery_zones WHERE id='00000000-0000-0000-0000-000000000011'),'Legacy fee unchanged');
 PERFORM pg_temp.assert_true((SELECT total_cents=1500 FROM public.orders WHERE id='00000000-0000-0000-0000-000000000012'),'Order unchanged');
END $$;
-- Plans are output for inspection, not inferred from index existence.
SET LOCAL enable_seqscan=off;
EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) SELECT id FROM public.delivery_areas WHERE active AND geometry IS NOT NULL AND extensions.ST_Covers(geometry,extensions.ST_SetSRID(extensions.ST_MakePoint(0,0),4326));
EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) SELECT id FROM public.delivery_areas WHERE active AND center IS NOT NULL AND extensions.ST_DWithin(center::extensions.geography,extensions.ST_SetSRID(extensions.ST_MakePoint(0,0),4326)::extensions.geography,100000);
SELECT version(),extensions.postgis_full_version();
ROLLBACK;
