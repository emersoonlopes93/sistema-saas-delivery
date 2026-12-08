DO $$
DECLARE f regprocedure; owner_name text; definer boolean; config text[]; t regclass; col text; role_name text; privilege text;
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
  IF owner_name NOT IN ('postgres','supabase_admin') OR owner_name IS NULL OR definer IS NOT TRUE OR ('search_path=""' = ANY(config)) IS NOT TRUE THEN RAISE EXCEPTION 'unexpected privileged function metadata: %', f; END IF;
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated',f);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role',f);
  IF has_function_privilege('anon',f,'EXECUTE') OR has_function_privilege('authenticated',f,'EXECUTE') OR NOT has_function_privilege('service_role',f,'EXECUTE') OR EXISTS (SELECT 1 FROM pg_proc p, LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE p.oid=f AND a.grantee=0 AND a.privilege_type='EXECUTE') THEN
   RAISE EXCEPTION 'printing RPC access remains unsafe: %',f;
  END IF;
 END LOOP;
 FOREACH t IN ARRAY ARRAY['public.store_printers'::regclass,'public.print_agents'::regclass,'public.print_jobs'::regclass,'public.print_job_events'::regclass] LOOP
  IF NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid=t AND c.relkind IN ('r','p') AND c.relrowsecurity AND pg_get_userbyid(c.relowner) IN ('postgres','supabase_admin')) THEN
   RAISE EXCEPTION 'unexpected printing table owner or RLS: %',t;
  END IF;
  EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE %s FROM PUBLIC, anon, authenticated',t);
  FOR col IN SELECT a.attname FROM pg_attribute a WHERE a.attrelid=t AND a.attnum>0 AND NOT a.attisdropped LOOP
   EXECUTE format('REVOKE ALL PRIVILEGES (%I) ON TABLE %s FROM PUBLIC, anon, authenticated',col,t);
  END LOOP;
  EXECUTE format('GRANT ALL PRIVILEGES ON TABLE %s TO service_role',t);
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
   FOREACH privilege IN ARRAY ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] LOOP
    IF has_table_privilege(role_name,t,privilege) THEN RAISE EXCEPTION 'unsafe table privilege: % % %',t,role_name,privilege; END IF;
   END LOOP;
   FOR col IN SELECT a.attname FROM pg_attribute a WHERE a.attrelid=t AND a.attnum>0 AND NOT a.attisdropped LOOP
    FOREACH privilege IN ARRAY ARRAY['SELECT','INSERT','UPDATE','REFERENCES'] LOOP
     IF has_column_privilege(role_name,t,col,privilege) THEN RAISE EXCEPTION 'unsafe column privilege: % % % %',t,col,role_name,privilege; END IF;
    END LOOP;
   END LOOP;
  END LOOP;
 END LOOP;
END;
$$;
