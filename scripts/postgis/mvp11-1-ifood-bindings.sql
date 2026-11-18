-- Run only through the explicitly gated disposable runner. No remote/existing database.
BEGIN;
DO $$
DECLARE
 t uuid:='11111111-1111-4111-8111-111111111111'; s uuid:='22222222-2222-4222-8222-222222222222';
 u uuid:='33333333-3333-4333-8333-333333333333'; m uuid:='44444444-4444-4444-8444-444444444444';
 k uuid:=gen_random_uuid(); denied_key uuid:=gen_random_uuid(); j jsonb; n integer; v integer;
BEGIN
 IF has_function_privilege('anon','public.ifood_connection_command(uuid,uuid,uuid,text,integer,uuid,uuid,text,timestamptz)','EXECUTE')
 OR has_function_privilege('authenticated','public.ifood_connection_command(uuid,uuid,uuid,text,integer,uuid,uuid,text,timestamptz)','EXECUTE') THEN RAISE EXCEPTION 'ASSERT: public RPC privileges'; END IF;
 IF has_table_privilege('authenticated','public.integration_connections','SELECT') THEN RAISE EXCEPTION 'ASSERT: direct table access'; END IF;
 IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.integration_connections'::regclass) THEN RAISE EXCEPTION 'ASSERT: RLS missing'; END IF;
 BEGIN
  PERFORM public.ifood_connection_command(t,'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',u,'request',0,k,m,'Synthetic',clock_timestamp());
  RAISE EXCEPTION 'ASSERT: cross-tenant store accepted';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'ifood_forbidden' THEN RAISE; END IF; END;
 BEGIN
  PERFORM public.ifood_connection_command(t,s,'cccccccc-cccc-4ccc-8ccc-cccccccccccc','request',0,k,m,'Synthetic',clock_timestamp());
  RAISE EXCEPTION 'ASSERT: cashier accepted';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'ifood_forbidden' THEN RAISE; END IF; END;
 BEGIN
  PERFORM public.ifood_connection_command(t,s,u,'request',0,k,m,NULL,NULL);
  RAISE EXCEPTION 'ASSERT: no remote verification accepted';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'ifood_verification_required' THEN RAISE; END IF; END;
 IF EXISTS(SELECT 1 FROM public.integration_connections WHERE provider='ifood') THEN RAISE EXCEPTION 'ASSERT: probe wrote connection'; END IF;
 j:=public.ifood_connection_command(t,s,u,'request',0,k,m,'Synthetic',clock_timestamp());
 IF j->'state'->>'status'<>'awaiting_authorization' OR (j->'state'->>'enabled')::boolean
 OR (j->'state'->>'ownershipVerified')::boolean THEN RAISE EXCEPTION 'ASSERT: unsupported activation'; END IF;
 IF (j->'state'->>'version')::integer<>1 THEN RAISE EXCEPTION 'ASSERT: initial version'; END IF;
 -- A failed probe for merchant B records a receipt but cannot invalidate pending merchant A.
 j:=public.ifood_connection_command(t,s,u,'deny',1,denied_key,'dddddddd-dddd-4ddd-8ddd-dddddddddddd',NULL,NULL);
 IF j->'state'->>'status'<>'awaiting_authorization' OR j->'state'->>'merchantId'<>m::text
 OR (j->'state'->>'version')::integer<>1 OR j->>'outcome'<>'denied' THEN RAISE EXCEPTION 'ASSERT: foreign merchant denial changed pending selection'; END IF;
 j:=public.ifood_connection_command(t,s,u,'request',1,denied_key,'dddddddd-dddd-4ddd-8ddd-dddddddddddd',NULL,NULL);
 IF NOT (j->>'replayed')::boolean OR j->>'outcome'<>'denied' OR j->'state'->>'merchantId'<>m::text THEN RAISE EXCEPTION 'ASSERT: foreign merchant denial receipt is not idempotent'; END IF;
 j:=public.ifood_connection_command(t,s,u,'request',0,k,m,NULL,NULL);
 IF NOT (j->>'replayed')::boolean THEN RAISE EXCEPTION 'ASSERT: durable replay'; END IF;
 SELECT count(*) INTO n FROM public.integration_audit_logs WHERE provider='ifood';
 IF n<>2 THEN RAISE EXCEPTION 'ASSERT: durable denial receipt missing'; END IF;
 BEGIN
  PERFORM public.ifood_connection_command(t,s,u,'request',0,k,'dddddddd-dddd-4ddd-8ddd-dddddddddddd',NULL,NULL);
  RAISE EXCEPTION 'ASSERT: key reuse accepted';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'ifood_idempotency_conflict' THEN RAISE; END IF; END;
 j:=public.ifood_connection_command(t,s,u,'request',1,gen_random_uuid(),m,'Synthetic',clock_timestamp());
 IF (j->'state'->>'version')::integer<>2 THEN RAISE EXCEPTION 'ASSERT: same selection recheck fences prior verification'; END IF;
 j:=public.ifood_connection_command(t,s,u,'disconnect',2,gen_random_uuid(),NULL,NULL,NULL);
 IF (j->'state'->>'version')::integer<>3 THEN RAISE EXCEPTION 'ASSERT: disconnect fencing'; END IF;
 BEGIN
  PERFORM public.ifood_connection_command(t,s,u,'request',1,gen_random_uuid(),m,'Synthetic',clock_timestamp());
  RAISE EXCEPTION 'ASSERT: late request accepted';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'ifood_stale_version' THEN RAISE; END IF; END;
 j:=public.ifood_connection_command(t,s,u,'request',0,k,m,NULL,NULL);
 IF j->'state'->>'status'<>'disconnected' OR (j->>'appliedVersion')::integer<>1 THEN RAISE EXCEPTION 'ASSERT: replay resurrected state'; END IF;
 j:=public.ifood_connection_command(t,s,u,'revoke',3,gen_random_uuid(),NULL,NULL,NULL);
 IF j->'state'->>'revokedAt' IS NULL THEN RAISE EXCEPTION 'ASSERT: local revocation missing'; END IF;
 v:=(j->'state'->>'version')::integer;
 j:=public.ifood_connection_command(t,s,u,'request',v,gen_random_uuid(),m,'Synthetic',clock_timestamp());
 v:=(j->'state'->>'version')::integer;
 BEGIN
  PERFORM public.ifood_connection_command(t,s,u,'expire',v,gen_random_uuid(),NULL,NULL,NULL);
  RAISE EXCEPTION 'ASSERT: fresh verification expired early';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'ifood_not_expired' THEN RAISE; END IF; END;
 UPDATE public.integration_connections SET ifood_verification_expires_at=clock_timestamp()-interval '1 second' WHERE tenant_id=t AND store_id=s AND provider='ifood';
 j:=public.ifood_connection_command(t,s,u,'expire',v,gen_random_uuid(),NULL,NULL,NULL);
 IF j->'state'->>'status'<>'error' THEN RAISE EXCEPTION 'ASSERT: expiry state'; END IF;
 BEGIN
  UPDATE public.integration_connections SET enabled=true,status='connected' WHERE tenant_id=t AND store_id=s AND provider='ifood';
  RAISE EXCEPTION 'ASSERT: direct activation accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  INSERT INTO public.integration_connections(tenant_id,store_id,provider,polling_enabled,sync_menu_availability)
   VALUES(t,'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','ifood',false,false);
  RAISE EXCEPTION 'ASSERT: cross-reference accepted';
 EXCEPTION WHEN foreign_key_violation THEN NULL; END;
 BEGIN
  UPDATE public.integration_audit_logs SET details='{}'::jsonb WHERE provider='ifood';
  RAISE EXCEPTION 'ASSERT: mutable receipt';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'ifood_audit_immutable' THEN RAISE; END IF; END;
 BEGIN
  DELETE FROM public.integration_audit_logs WHERE provider='ifood';
  RAISE EXCEPTION 'ASSERT: deletable receipt';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'ifood_audit_immutable' THEN RAISE; END IF; END;
 -- Simulate a prior trusted active record in an automatically rolled-back subtransaction.
 -- This tests the conflict branch; it is NOT an ownership verification or activation path.
 BEGIN
  ALTER TABLE public.integration_connections DROP CONSTRAINT ifood_pending_only;
  INSERT INTO public.integration_connections(tenant_id,store_id,provider,status,enabled,external_store_id,polling_enabled,sync_menu_availability)
   VALUES('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','ifood','connected',true,m::text,false,false);
  BEGIN
   PERFORM public.ifood_connection_command(t,s,u,'request',(j->'state'->>'version')::integer,gen_random_uuid(),m,'Synthetic',clock_timestamp());
   RAISE EXCEPTION 'ASSERT: active merchant takeover accepted';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'ifood_merchant_conflict' THEN RAISE; END IF; END;
  BEGIN
   INSERT INTO public.integration_connections(tenant_id,store_id,provider,status,enabled,external_store_id,polling_enabled,sync_menu_availability)
    VALUES(t,'99999999-9999-4999-8999-999999999999','ifood','connected',true,m::text,false,false);
   RAISE EXCEPTION 'ASSERT: unique active merchant failed';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  RAISE EXCEPTION 'rollback_active_fixture';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'rollback_active_fixture' THEN RAISE; END IF; END;
END $$;
ROLLBACK;
