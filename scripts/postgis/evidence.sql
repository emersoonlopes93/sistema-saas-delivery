\set ON_ERROR_STOP on
DO $$ BEGIN
 IF current_database() IS DISTINCT FROM 'saas_delivery_geo_test' OR current_setting('saas.isolated_geo_test',true) IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Wrong database'; END IF;
END $$;
SELECT version(),extensions.postgis_full_version();
SELECT e.extname,e.extversion,n.nspname FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace WHERE e.extname='postgis';
SELECT c.relname,c.relrowsecurity,c.relacl FROM pg_class c WHERE c.oid IN ('public.delivery_areas'::regclass,'public.delivery_area_modes'::regclass,'public.delivery_area_audit'::regclass);
SELECT p.oid::regprocedure,p.prosecdef,p.proconfig,p.proacl FROM pg_proc p WHERE p.oid IN ('private.version_delivery_area()'::regprocedure,'private.audit_delivery_area()'::regprocedure,'public.test_delivery_coverage(uuid,uuid,double precision,double precision)'::regprocedure);
SELECT has_schema_privilege('service_role','private','USAGE') AS service_private_usage;
SELECT * FROM public.delivery_zones;
SELECT * FROM public.orders;
SELECT (SELECT count(*) FROM public.tenants) AS residual_tenants,(SELECT count(*) FROM public.delivery_areas) AS residual_areas,(SELECT count(*) FROM public.delivery_area_audit) AS residual_audit;
