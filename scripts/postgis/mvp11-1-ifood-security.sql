-- Effective role/RLS, authority and atomicity tests; synthetic, disposable database only.
BEGIN;
DO $security$
DECLARE
 t uuid:='11111111-1111-4111-8111-111111111111'; s uuid:='22222222-2222-4222-8222-222222222222';
 u uuid:='33333333-3333-4333-8333-333333333333'; m uuid:='44444444-4444-4444-8444-444444444444';
 k uuid:=gen_random_uuid(); j jsonb; original jsonb; receipts bigint; rejected boolean;
BEGIN
 FOREACH rejected IN ARRAY ARRAY[false,true] LOOP
  -- Effective roles, not privilege flags alone. A denial rolls role changes back.
  BEGIN
   IF rejected THEN SET LOCAL ROLE authenticated; ELSE SET LOCAL ROLE anon; END IF;
   PERFORM public.ifood_connection_command(t,s,u,'inspect',0,NULL,NULL,NULL,NULL);
   RAISE EXCEPTION 'ASSERT: unprivileged RPC executed';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
   IF rejected THEN SET LOCAL ROLE authenticated; ELSE SET LOCAL ROLE anon; END IF;
   PERFORM count(*) FROM public.integration_connections;
   RAISE EXCEPTION 'ASSERT: unprivileged direct connection read';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
   IF rejected THEN SET LOCAL ROLE authenticated; ELSE SET LOCAL ROLE anon; END IF;
   INSERT INTO public.integration_audit_logs(tenant_id,store_id,provider,action) VALUES(t,s,'ifood','spoofed');
   RAISE EXCEPTION 'ASSERT: unprivileged direct audit write';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 END LOOP;
 SET LOCAL ROLE service_role;
 j:=public.ifood_connection_command(t,s,u,'inspect',0,NULL,NULL,NULL,NULL);
 IF j->'state'->>'status'<>'not_configured' THEN RAISE EXCEPTION 'ASSERT: service RPC failed'; END IF;
 RESET ROLE;
 -- Prove RLS still denies reads if SELECT is granted temporarily (rolled back).
 IF (SELECT count(*) FROM public.integration_connections)=0 THEN RAISE EXCEPTION 'ASSERT: RLS positive control missing'; END IF;
 GRANT SELECT ON public.integration_connections TO authenticated;
 SET LOCAL ROLE authenticated;
 IF (SELECT count(*) FROM public.integration_connections)<>0 THEN RAISE EXCEPTION 'ASSERT: RLS bypass'; END IF;
 RESET ROLE;
 REVOKE SELECT ON public.integration_connections FROM authenticated;
 -- Freshness rejected without creating rows/receipts.
 BEGIN
  PERFORM public.ifood_connection_command(t,s,u,'request',0,k,m,'Synthetic',clock_timestamp()-interval '61 seconds');
  RAISE EXCEPTION 'ASSERT: stale provider verification accepted';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'ifood_invalid_input' THEN RAISE; END IF; END;
 BEGIN
  PERFORM public.ifood_connection_command(t,s,u,'request',0,k,m,'Synthetic',clock_timestamp()+interval '10 seconds');
  RAISE EXCEPTION 'ASSERT: future provider verification accepted';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'ifood_invalid_input' THEN RAISE; END IF; END;
 -- User who can manage tenant A cannot choose a store in tenant B.
 BEGIN
  PERFORM public.ifood_connection_command('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',u,'inspect',0,NULL,NULL,NULL,NULL);
  RAISE EXCEPTION 'ASSERT: cross-tenant authority accepted';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'ifood_forbidden' THEN RAISE; END IF; END;
 -- Real membership+store binding for manager, including another store of SAME tenant.
 UPDATE public.tenant_memberships SET role_id=(SELECT id FROM public.roles WHERE code='manager') WHERE tenant_id=t AND user_id=u;
 INSERT INTO public.store_memberships(store_id,user_id,role_id) VALUES(s,u,(SELECT id FROM public.roles WHERE code='manager'));
 PERFORM public.ifood_connection_command(t,s,u,'inspect',0,NULL,NULL,NULL,NULL);
 BEGIN
  PERFORM public.ifood_connection_command(t,'99999999-9999-4999-8999-999999999999',u,'inspect',0,NULL,NULL,NULL,NULL);
  RAISE EXCEPTION 'ASSERT: manager escaped store membership';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'ifood_forbidden' THEN RAISE; END IF; END;
 UPDATE public.store_memberships SET status='revoked' WHERE store_id=s AND user_id=u;
 BEGIN
  PERFORM public.ifood_connection_command(t,s,u,'inspect',0,NULL,NULL,NULL,NULL);
  RAISE EXCEPTION 'ASSERT: revoked store membership accepted';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'ifood_forbidden' THEN RAISE; END IF; END;
 UPDATE public.tenant_memberships SET role_id=(SELECT id FROM public.roles WHERE code='owner') WHERE tenant_id=t AND user_id=u;
 UPDATE public.subscriptions SET status='canceled' WHERE tenant_id=t;
 BEGIN
  PERFORM public.ifood_connection_command(t,s,u,'request',0,k,m,'Synthetic',clock_timestamp());
  RAISE EXCEPTION 'ASSERT: missing entitlement accepted';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'ifood_forbidden' THEN RAISE; END IF; END;
 UPDATE public.subscriptions SET status='active' WHERE tenant_id=t;
 -- Pending selections are not global claims: both tenants remain unable to activate.
 j:=public.ifood_connection_command(t,s,u,'request',0,k,m,'Synthetic A',clock_timestamp());
 PERFORM public.ifood_connection_command('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','request',0,gen_random_uuid(),m,'Synthetic B',clock_timestamp());
 IF (SELECT count(*) FROM public.integration_connections WHERE provider='ifood' AND external_store_id=m::text)<>2 THEN RAISE EXCEPTION 'ASSERT: pending selection reserved merchant'; END IF;
 IF EXISTS(SELECT 1 FROM public.integration_connections WHERE provider='ifood' AND enabled) THEN RAISE EXCEPTION 'ASSERT: pending selection activated'; END IF;
 SET LOCAL ROLE service_role;
 BEGIN
  UPDATE public.integration_connections SET enabled=true,status='connected' WHERE tenant_id=t AND store_id=s AND provider='ifood';
  RAISE EXCEPTION 'ASSERT: service role activated without ownership';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  UPDATE public.integration_connections SET oauth_access_token_enc='synthetic-not-a-real-token' WHERE tenant_id=t AND store_id=s AND provider='ifood';
  RAISE EXCEPTION 'ASSERT: per-store token persisted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  TRUNCATE public.integration_audit_logs;
  RAISE EXCEPTION 'ASSERT: service role truncated audit';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 RESET ROLE;
 -- Denial is durable/idempotent and cannot look like a successful reauthorization.
 k:=gen_random_uuid();
 j:=public.ifood_connection_command(t,s,u,'deny',1,k,m,NULL,NULL);
 IF j->>'outcome'<>'denied' OR j->'state'->>'revokedAt' IS NULL THEN RAISE EXCEPTION 'ASSERT: denial not persisted'; END IF;
 j:=public.ifood_connection_command(t,s,u,'request',1,k,m,NULL,NULL);
 IF NOT (j->>'replayed')::boolean OR j->>'outcome'<>'denied' THEN RAISE EXCEPTION 'ASSERT: denial replay changed outcome'; END IF;
 -- Receipt failure must roll back connection UPDATE and its new version.
 original:=j->'state'; SELECT count(*) INTO receipts FROM public.integration_audit_logs WHERE provider='ifood';
 EXECUTE $ddl$CREATE FUNCTION pg_temp.reject_ifood_audit() RETURNS trigger LANGUAGE plpgsql AS $fn$BEGIN IF NEW.provider='ifood' THEN RAISE EXCEPTION 'synthetic_audit_failure'; END IF; RETURN NEW; END;$fn$ $ddl$;
 EXECUTE 'CREATE TRIGGER reject_ifood_audit_test BEFORE INSERT ON public.integration_audit_logs FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_ifood_audit()';
 BEGIN
  PERFORM public.ifood_connection_command(t,s,u,'request',(original->>'version')::integer,gen_random_uuid(),m,'Synthetic',clock_timestamp());
  RAISE EXCEPTION 'ASSERT: audit failure ignored';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'synthetic_audit_failure' THEN RAISE; END IF; END;
 j:=public.ifood_connection_command(t,s,u,'inspect',0,NULL,NULL,NULL,NULL);
 IF j->'state' IS DISTINCT FROM original THEN RAISE EXCEPTION 'ASSERT: audit failure left partial connection'; END IF;
 IF (SELECT count(*) FROM public.integration_audit_logs WHERE provider='ifood')<>receipts THEN RAISE EXCEPTION 'ASSERT: audit failure changed receipts'; END IF;
 EXECUTE 'DROP TRIGGER reject_ifood_audit_test ON public.integration_audit_logs';
END $security$;
ROLLBACK;
