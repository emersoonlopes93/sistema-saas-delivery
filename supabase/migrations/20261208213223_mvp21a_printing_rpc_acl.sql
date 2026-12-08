DO $$
DECLARE f regprocedure; owner_name text; definer boolean; config text[];
BEGIN
 FOREACH f IN ARRAY ARRAY[
  'public.enqueue_print_job(uuid,uuid,uuid,uuid,uuid,text,text,text,text,boolean,uuid,integer,integer,text,integer,text,text,text,uuid,jsonb)'::regprocedure,
  'public.claim_print_jobs(uuid,uuid,uuid,integer,integer,text)'::regprocedure,
  'public.renew_print_job_lease(uuid,uuid,uuid,uuid,text,integer)'::regprocedure,
  'public.complete_print_job(uuid,uuid,uuid,uuid,text,text,text)'::regprocedure,
  'public.fail_print_job(uuid,uuid,uuid,uuid,text,text,text,integer)'::regprocedure,
  'public.cancel_print_job(uuid,uuid,uuid,uuid,text)'::regprocedure
 ] LOOP
  SELECT pg_get_userbyid(proowner),prosecdef,proconfig INTO owner_name,definer,config FROM pg_proc WHERE oid=f;
  IF owner_name IS NULL OR definer IS NOT TRUE OR NOT ('search_path=""' = ANY(config)) THEN RAISE EXCEPTION 'unexpected privileged function metadata: %', f; END IF;
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated',f);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role',f);
  IF has_function_privilege('anon',f,'EXECUTE') OR has_function_privilege('authenticated',f,'EXECUTE') OR NOT has_function_privilege('service_role',f,'EXECUTE') OR EXISTS (SELECT 1 FROM pg_proc p, LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE p.oid=f AND a.grantee=0 AND a.privilege_type='EXECUTE') THEN
   RAISE EXCEPTION 'printing RPC access remains unsafe: %',f;
  END IF;
 END LOOP;
END;
$$;
