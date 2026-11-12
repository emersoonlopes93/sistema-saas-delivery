\set ON_ERROR_STOP on
DO $$ DECLARE f regprocedure:='public.create_delivery_area_once(uuid,uuid,uuid,uuid,text,jsonb)'::regprocedure; BEGIN
 IF (current_database()<>'saas_delivery_geo_real' AND NOT(current_database()='saas_delivery_geo_test' AND current_setting('saas.isolated_geo_test',true)='true')) OR inet_server_addr() IS NOT NULL THEN RAISE EXCEPTION 'Wrong isolated database'; END IF;
 IF has_function_privilege('anon',f,'EXECUTE') OR has_function_privilege('authenticated',f,'EXECUTE') OR NOT has_function_privilege('service_role',f,'EXECUTE') THEN RAISE EXCEPTION 'RPC grants invalid'; END IF;
 IF EXISTS(SELECT 1 FROM pg_proc WHERE oid=f AND (prosecdef OR NOT ('search_path=""'=ANY(proconfig)))) THEN RAISE EXCEPTION 'RPC security invalid'; END IF;
 IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.delivery_area_creation_requests'::regclass) THEN RAISE EXCEPTION 'RLS disabled'; END IF;
 IF has_table_privilege('anon','public.delivery_area_creation_requests','SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('authenticated','public.delivery_area_creation_requests','SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('service_role','public.delivery_area_creation_requests','UPDATE,DELETE') THEN RAISE EXCEPTION 'Table grants invalid'; END IF;
 RAISE NOTICE 'IDEMPOTENCY_SECURITY_PASS';
END $$;
