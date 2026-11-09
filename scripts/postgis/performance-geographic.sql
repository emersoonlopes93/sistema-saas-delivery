-- Test-only benchmark: disposable database, transaction always rolled back.
\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN IF current_database() IS DISTINCT FROM 'saas_delivery_geo_http' OR inet_server_addr() IS NOT NULL THEN RAISE EXCEPTION 'Wrong isolated database'; END IF; END $$;
INSERT INTO public.delivery_areas(tenant_id,store_id,name,effect,kind,geometry,center,radius_meters,min_distance_meters,max_distance_meters,priority,fee_cents,active,created_by,updated_by)
SELECT '20000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','Benchmark '||i,
 CASE WHEN i%4=3 THEN 'exclude' ELSE 'allow' END,
 CASE WHEN i%4=0 THEN 'polygon' WHEN i%4=2 THEN 'distance_band' ELSE 'radius' END,
 CASE WHEN i%4=0 THEN extensions.ST_MakeEnvelope(-50+(i%100)*0.02,-25+(i/100)*0.02,-49.98+(i%100)*0.02,-24.98+(i/100)*0.02,4326) END,
 CASE WHEN i%4<>0 THEN extensions.ST_SetSRID(extensions.ST_MakePoint(-50+(i%100)*0.02,-25+(i/100)*0.02),4326) END,
 CASE WHEN i%4 IN (1,3) THEN 5000 END,CASE WHEN i%4=2 THEN 100 END,CASE WHEN i%4=2 THEN 5000 END,
 i%10,CASE WHEN i%4=3 THEN 0 ELSE 500 END,true,'10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001'
FROM generate_series(1,5000) i;
ANALYZE public.delivery_areas;
SELECT 'BENCHMARK_FIXTURES=5000; distribution=1250 polygons/1250 bands/2500 radii including 1250 exclusions; overlapping; transaction=rollback';
EXPLAIN (ANALYZE,BUFFERS) SELECT id FROM public.delivery_areas WHERE tenant_id='20000000-0000-4000-8000-000000000001' AND store_id='30000000-0000-4000-8000-000000000001' AND active ORDER BY created_at DESC,id DESC LIMIT 20 OFFSET 20;
EXPLAIN (ANALYZE,BUFFERS) SELECT count(*) FROM public.delivery_areas a WHERE a.active AND a.kind='polygon' AND extensions.ST_Covers(a.geometry,extensions.ST_SetSRID(extensions.ST_MakePoint(-49.76,-24.8),4326));
EXPLAIN (ANALYZE,BUFFERS) SELECT count(*) FROM public.delivery_areas a WHERE a.active AND a.kind='radius' AND a.effect='allow' AND extensions.ST_DWithin(a.center::extensions.geography,extensions.ST_SetSRID(extensions.ST_MakePoint(-49.76,-24.8),4326)::extensions.geography,100000) AND extensions.ST_DWithin(a.center::extensions.geography,extensions.ST_SetSRID(extensions.ST_MakePoint(-49.76,-24.8),4326)::extensions.geography,a.radius_meters);
EXPLAIN (ANALYZE,BUFFERS) SELECT count(*) FROM public.delivery_areas a WHERE a.active AND a.kind='distance_band' AND extensions.ST_DWithin(a.center::extensions.geography,extensions.ST_SetSRID(extensions.ST_MakePoint(-49.76,-24.8),4326)::extensions.geography,100000) AND extensions.ST_DWithin(a.center::extensions.geography,extensions.ST_SetSRID(extensions.ST_MakePoint(-49.76,-24.8),4326)::extensions.geography,a.max_distance_meters) AND extensions.ST_Distance(a.center::extensions.geography,extensions.ST_SetSRID(extensions.ST_MakePoint(-49.76,-24.8),4326)::extensions.geography)>=a.min_distance_meters;
EXPLAIN (ANALYZE,BUFFERS) SELECT count(*) FROM public.delivery_areas a WHERE a.active AND a.effect='exclude' AND extensions.ST_DWithin(a.center::extensions.geography,extensions.ST_SetSRID(extensions.ST_MakePoint(-49.76,-24.8),4326)::extensions.geography,100000) AND extensions.ST_DWithin(a.center::extensions.geography,extensions.ST_SetSRID(extensions.ST_MakePoint(-49.76,-24.8),4326)::extensions.geography,a.radius_meters);
-- The predicate and deterministic ordering mirror the current database resolver for plan inspection.
EXPLAIN (ANALYZE,BUFFERS) SELECT a.id FROM public.delivery_areas a WHERE a.tenant_id='20000000-0000-4000-8000-000000000001' AND a.store_id='30000000-0000-4000-8000-000000000001' AND a.active AND (
 (a.geometry IS NOT NULL AND extensions.ST_Covers(a.geometry,extensions.ST_SetSRID(extensions.ST_MakePoint(-49.76,-24.8),4326))) OR
 (a.kind='radius' AND extensions.ST_DWithin(a.center::extensions.geography,extensions.ST_SetSRID(extensions.ST_MakePoint(-49.76,-24.8),4326)::extensions.geography,100000) AND extensions.ST_DWithin(a.center::extensions.geography,extensions.ST_SetSRID(extensions.ST_MakePoint(-49.76,-24.8),4326)::extensions.geography,a.radius_meters)) OR
 (a.kind='distance_band' AND extensions.ST_DWithin(a.center::extensions.geography,extensions.ST_SetSRID(extensions.ST_MakePoint(-49.76,-24.8),4326)::extensions.geography,100000) AND extensions.ST_DWithin(a.center::extensions.geography,extensions.ST_SetSRID(extensions.ST_MakePoint(-49.76,-24.8),4326)::extensions.geography,a.max_distance_meters) AND extensions.ST_Distance(a.center::extensions.geography,extensions.ST_SetSRID(extensions.ST_MakePoint(-49.76,-24.8),4326)::extensions.geography)>=a.min_distance_meters)
) ORDER BY (a.effect='exclude') DESC,a.priority DESC,a.fee_cents ASC,a.created_at ASC,a.id ASC LIMIT 1;
EXPLAIN (ANALYZE,BUFFERS) SELECT public.test_delivery_coverage('20000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001',-49.76,-24.8);
ROLLBACK;
