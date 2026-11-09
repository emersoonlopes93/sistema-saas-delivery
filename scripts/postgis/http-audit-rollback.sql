\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN IF current_database() IS DISTINCT FROM 'saas_delivery_geo_http' OR inet_server_addr() IS NOT NULL THEN RAISE EXCEPTION 'Wrong isolated database'; END IF; END $$;
REVOKE INSERT ON public.delivery_area_audit FROM service_role;
SET LOCAL ROLE service_role;
DO $$
DECLARE area uuid; before_version bigint; after_version bigint; before_audit bigint; after_audit bigint; rejected boolean:=false;
BEGIN
 SELECT id,version INTO area,before_version FROM public.delivery_areas WHERE tenant_id='20000000-0000-4000-8000-000000000001' AND store_id='30000000-0000-4000-8000-000000000001' LIMIT 1;
 IF area IS NULL THEN RAISE EXCEPTION 'Missing isolated fixture'; END IF;
 SELECT count(*) INTO before_audit FROM public.delivery_area_audit WHERE area_id=area;
 BEGIN UPDATE public.delivery_areas SET priority=priority+1 WHERE id=area; EXCEPTION WHEN insufficient_privilege THEN rejected:=true; END;
 SELECT version INTO after_version FROM public.delivery_areas WHERE id=area;
 SELECT count(*) INTO after_audit FROM public.delivery_area_audit WHERE area_id=area;
 IF rejected IS DISTINCT FROM true OR before_version IS DISTINCT FROM after_version OR before_audit IS DISTINCT FROM after_audit THEN RAISE EXCEPTION 'Audit failure did not roll back the change'; END IF;
 RAISE NOTICE 'AUDIT_FAILURE_ROLLBACK_PASS';
END $$;
RESET ROLE;
ROLLBACK;
