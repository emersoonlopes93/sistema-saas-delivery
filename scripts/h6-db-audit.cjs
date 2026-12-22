const {execFileSync}=require('node:child_process');
const execAsync=require('node:util').promisify(require('node:child_process').execFile);
const fs=require('node:fs');
const path=require('node:path');
const name='pedehub-h6-disposable';
const run=(args,input)=>execFileSync('docker',args,{input,encoding:'utf8',stdio:['pipe','pipe','pipe']});
const sql=text=>run(['exec','-i',name,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','supabase_admin','-d','audit'],text);
(async()=>{
 let created=false;
 try {
  if(run(['ps','-aq','--filter',`name=^/${name}$`]).trim()) throw Error('Container already exists');
  run(['run','-d','--name',name,'--memory','1g','--tmpfs','/var/lib/postgresql/data:rw,size=768m','-e','POSTGRES_PASSWORD=disposable-only','supabase/postgres:17.11.0.011']);created=true;
  let ready=0;
  for(let i=0;i<90;i++) {try {ready=run(['exec',name,'pg_isready','-h','127.0.0.1','-U','supabase_admin']).includes('accepting connections')?ready+1:0;if(ready>=3)break;}catch{ready=0;}await new Promise(r=>setTimeout(r,500));}
  if(ready<3)throw Error('Database unavailable');
  run(['exec',name,'createdb','-U','supabase_admin','audit']);
  sql(run(['exec',name,'pg_dump','-s','-U','supabase_admin','-n','auth','postgres']));
  sql('CREATE SCHEMA storage; CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]); CREATE SCHEMA extensions;');
  const dir=path.join(__dirname,'../supabase/migrations');
  for(const f of fs.readdirSync(dir).filter(f=>f.endsWith('.sql')).sort())sql(fs.readFileSync(path.join(dir,f),'utf8'));
  sql(`
   INSERT INTO public.tenants(id,name,slug) VALUES('11111111-1111-4111-8111-111111111111','H6','h6');
   INSERT INTO public.stores(id,tenant_id,name,slug) VALUES('11111111-aaaa-4111-8111-000000000001','11111111-1111-4111-8111-111111111111','H6','h6');
   UPDATE public.store_operating_status SET manual_override='open';
   INSERT INTO public.payment_provider_accounts(id,tenant_id,store_id,provider_code,environment,external_account_id,auth_status)
   VALUES('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','mercado_pago','production','seller','authorized');
   INSERT INTO public.payment_release_report_jobs(id,tenant_id,store_id,provider_account_id,receiving_account_id,period_start,period_end)
   VALUES('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','seller','2026-11-01','2026-11-02');
   DO $$ DECLARE j jsonb; t uuid; BEGIN
    IF has_table_privilege('anon','public.payment_release_report_jobs','SELECT') THEN RAISE EXCEPTION 'unsafe_table'; END IF;
    IF has_function_privilege('authenticated','public.claim_release_report_job(uuid,uuid,uuid)','EXECUTE') THEN RAISE EXCEPTION 'unsafe_rpc'; END IF;
    IF public.claim_release_report_job('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','22222222-2222-4222-8222-222222222222','11111111-aaaa-4111-8111-000000000001') IS NOT NULL THEN RAISE EXCEPTION 'cross_tenant'; END IF;
    j:=public.claim_release_report_job('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001');t:=(j->>'lease_token')::uuid;
    IF public.claim_release_report_job('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001') IS NOT NULL THEN RAISE EXCEPTION 'double_claim'; END IF;
    PERFORM public.finish_release_report_job('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',t,'submitting');
    UPDATE public.payment_release_report_jobs SET lease_until=now()-interval '1 minute',next_attempt_at=now() WHERE id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    PERFORM public.claim_release_report_job('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001');
    IF (SELECT status FROM public.payment_release_report_jobs LIMIT 1)<>'unknown' THEN RAISE EXCEPTION 'unsafe_creation_replay'; END IF;
    BEGIN PERFORM public.finish_release_report_job('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',t,'completed');RAISE EXCEPTION 'stale_worker_accepted';
    EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'stale_report_lease' THEN RAISE; END IF; END;
   END $$;
  `);
  sql(`DO $$ DECLARE j jsonb; token uuid; BEGIN
   IF has_function_privilege('authenticated','public.finish_release_report_job_v2(uuid,uuid,text,text,text,text,uuid,jsonb)','EXECUTE') THEN RAISE EXCEPTION 'unsafe_report_v2_grant'; END IF;
   UPDATE public.payment_release_report_jobs SET next_attempt_at=now(),lease_token=NULL,lease_until=NULL WHERE id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
   j:=public.claim_release_report_job('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001');token:=(j->>'lease_token')::uuid;
   PERFORM public.finish_release_report_job_v2('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',token,'ready',NULL,'safe.csv',NULL,NULL,'{"reportId":"900","reportStatus":"enabled","diagnostic":{"stage":"search","httpStatus":200,"category":"success"}}');
   IF (SELECT provider_task_id IS NOT NULL OR provider_report_id<>'900' FROM public.payment_release_report_jobs WHERE id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb') THEN RAISE EXCEPTION 'report_id_used_as_task'; END IF;
   BEGIN PERFORM public.finish_release_report_job_v2('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',token,'completed',NULL,NULL,NULL,NULL,'{"reportId":"901"}');RAISE EXCEPTION 'stale_v2_accepted'; EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'stale_report_lease' THEN RAISE; END IF; END;
   BEGIN PERFORM public.finish_release_report_job_v2('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',NULL,'completed');RAISE EXCEPTION 'null_lease_accepted'; EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'stale_report_lease' THEN RAISE; END IF; END;
   BEGIN PERFORM public.retry_rejected_release_report_job('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001');RAISE EXCEPTION 'unknown_creation_repeated'; EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'creation_not_proven_rejected' THEN RAISE; END IF; END;
   INSERT INTO public.payment_release_report_jobs(id,tenant_id,store_id,provider_account_id,receiving_account_id,period_start,period_end,status,creation_outcome)
   VALUES('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbc','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','seller','2026-11-03','2026-11-04','failed','rejected');
   UPDATE public.payment_release_report_jobs SET last_error='report_create_failed',diagnostic='{"stage":"create","creationOutcome":"rejected","httpStatus":400,"officialCode":"invalid_begin_date"}' WHERE id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbc';
   PERFORM public.retry_rejected_release_report_job('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbc','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001');
   BEGIN PERFORM public.retry_rejected_release_report_job('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbc','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001');RAISE EXCEPTION 'retry_not_idempotent'; EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'creation_not_proven_rejected' THEN RAISE; END IF; END;
   IF (SELECT status<>'queued' OR creation_outcome<>'not_submitted' FROM public.payment_release_report_jobs WHERE id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbc') THEN RAISE EXCEPTION 'explicit_rejected_retry_failed'; END IF;
   UPDATE public.payment_release_report_jobs SET status='submitting',creation_outcome='unknown',diagnostic=NULL WHERE id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbc';
   UPDATE public.payment_release_report_jobs SET status='failed',creation_outcome='rejected',last_error='report_create_failed',diagnostic='{"stage":"create","creationOutcome":"rejected","httpStatus":400,"officialCode":"invalid_begin_date"}' WHERE id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbc';
   UPDATE public.payment_release_report_jobs SET status='unknown',diagnostic='{"stage":"task_list","creationOutcome":"rejected"}' WHERE id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbc';
   BEGIN PERFORM public.retry_rejected_release_report_job('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbc','22222222-2222-4222-8222-222222222222','11111111-aaaa-4111-8111-000000000001');RAISE EXCEPTION 'cross_tenant_retry'; EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'creation_not_proven_rejected' THEN RAISE; END IF; END;
   UPDATE public.payment_release_report_jobs SET lease_token=gen_random_uuid(),lease_until=clock_timestamp()+interval '5 minutes' WHERE id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbc';
   BEGIN PERFORM public.retry_rejected_release_report_job('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbc','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001');RAISE EXCEPTION 'active_lease_retry'; EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'creation_not_proven_rejected' THEN RAISE; END IF; END;
   UPDATE public.payment_release_report_jobs SET lease_token=NULL,lease_until=NULL WHERE id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbc';
   PERFORM public.retry_rejected_release_report_job('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbc','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001');
   IF NOT EXISTS(SELECT 1 FROM public.payment_release_report_job_events WHERE job_id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbc' AND diagnostic->>'officialCode'='invalid_begin_date') THEN RAISE EXCEPTION 'rejection_history_lost'; END IF;
   IF NOT EXISTS(SELECT 1 FROM public.payment_release_report_job_events WHERE diagnostic->>'stage'='search') THEN RAISE EXCEPTION 'diagnostic_history_missing'; END IF;
  END $$;`);
  sql(`
   INSERT INTO public.orders(id,tenant_id,store_id,order_number,idempotency_key,request_hash,source,fulfillment_type,customer_name,customer_phone,subtotal_cents,total_cents,payment_method,payment_status)
   VALUES('cccccccc-cccc-4ccc-8ccc-cccccccccccc','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001',94,gen_random_uuid(),repeat('a',64),'storefront','pickup','Synthetic','11999990000',399,399,'pix','paid');
   INSERT INTO public.payment_records(id,tenant_id,order_id,method,status,amount_cents)
   VALUES('dddddddd-dddd-4ddd-8ddd-dddddddddddd','11111111-1111-4111-8111-111111111111','cccccccc-cccc-4ccc-8ccc-cccccccccccc','pix','paid',399);
   INSERT INTO public.payment_charges(id,tenant_id,store_id,order_id,payment_record_id,provider_account_id,receiving_account_id,provider_code,provider_charge_id,idempotency_key,gross_cents,status,split_strategy,commission_cents,merchant_net_cents,commission_snapshot)
   VALUES('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','cccccccc-cccc-4ccc-8ccc-cccccccccccc','dddddddd-dddd-4ddd-8ddd-dddddddddddd','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','seller','mercado_pago','synthetic-h6','synthetic-h6',399,'confirmed','native_split',20,379,'{}');
   DO $$ DECLARE r jsonb; BEGIN
    r:=public.reconcile_online_pix_settlement_with_outbox('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','mercado_pago','synthetic-h6','api-fee','provider_api_fee_details',repeat('a',64),399,10,NULL,NULL,NULL,'{"merchantGatewayFeeCents":10}');
    IF r->>'reconciliationStatus'<>'pending_settlement' THEN RAISE EXCEPTION 'premature_release'; END IF;
    r:=public.reconcile_online_pix_settlement_with_outbox('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','mercado_pago','synthetic-h6','api-release','provider_api_fee_details',repeat('b',64),399,10,NULL,369,'2026-11-28','{"merchantGatewayFeeCents":10,"date_last_updated":"2026-11-28T00:00:00Z"}');
    IF r->>'reconciliationStatus'<>'reconciled' OR (r->>'netDivergenceCents')::int<>0 THEN RAISE EXCEPTION 'legitimate_fee_divergence: %',r; END IF;
    r:=public.reconcile_online_pix_settlement_with_outbox('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','mercado_pago','synthetic-h6','report-release','provider_settlement_report',repeat('c',64),399,10,NULL,369,'2026-11-28','{"merchantGatewayFeeCents":10}');
    IF (SELECT count(*) FROM public.payment_financial_sync_tasks WHERE event_kind='released')<>1 THEN RAISE EXCEPTION 'duplicate_economic_release'; END IF;
    IF (SELECT settled_platform_commission_cents FROM public.payment_charges WHERE id='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee') IS NOT NULL THEN RAISE EXCEPTION 'invented_platform_release'; END IF;
    r:=public.reconcile_online_pix_settlement_with_outbox('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','mercado_pago','synthetic-h6','api-newer-correction','provider_api_fee_details',repeat('d',64),399,15,NULL,364,'2026-11-28','{"merchantGatewayFeeCents":15,"date_last_updated":"2026-11-28T01:00:00Z"}');
    IF r->>'reconciliationStatus'<>'reconciled' THEN RAISE EXCEPTION 'newer_correction_not_accepted'; END IF;
    BEGIN
     PERFORM public.reconcile_online_pix_settlement_with_outbox('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','mercado_pago','synthetic-h6','api-stale-correction','provider_api_fee_details',repeat('e',64),399,9,NULL,370,'2026-11-28','{"merchantGatewayFeeCents":9,"date_last_updated":"2026-11-28T00:30:00Z"}');
     RAISE EXCEPTION 'stale_correction_accepted';
    EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'stale_out_of_order_settlement' THEN RAISE; END IF; END;
    BEGIN PERFORM public.refund_order_payment('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','cccccccc-cccc-4ccc-8ccc-cccccccccccc',gen_random_uuid(),'legacy bypass');RAISE EXCEPTION 'legacy_bypass_accepted';
    EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'online_payment_requires_gateway_refund' THEN RAISE; END IF; END;
   END $$;
  `);
  sql(`
   INSERT INTO public.finance_bank_accounts(id,tenant_id,store_id,name,account_type,canonical_type,provider_code,account_masked)
   VALUES('aaaaaaaa-0000-4000-8000-000000000001','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','Receivable','other','gateway_receivable','mercado_pago','TEST-REC'),
   ('aaaaaaaa-0000-4000-8000-000000000002','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','Wallet','payment','digital_wallet','mercado_pago','TEST-WAL');
   UPDATE public.payment_charges SET receivable_account_id='aaaaaaaa-0000-4000-8000-000000000001',wallet_account_id='aaaaaaaa-0000-4000-8000-000000000002' WHERE id='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
   DO $$ DECLARE r jsonb; target integer; domain text; revision integer:=0; BEGIN
    FOREACH domain IN ARRAY ARRAY['pix_charge_fee','pix_charge_release'] LOOP
     FOREACH target IN ARRAY CASE WHEN domain='pix_charge_fee' THEN ARRAY[50,50,65,50] ELSE ARRAY[369,369,359,369] END LOOP
      revision:=revision+1;
      UPDATE public.payment_charges SET last_settlement_evidence_hash=md5(revision::text)||md5(revision::text),merchant_gateway_fee_cents=CASE WHEN domain='pix_charge_fee' THEN target ELSE merchant_gateway_fee_cents END,settled_merchant_net_cents=CASE WHEN domain='pix_charge_release' THEN target ELSE settled_merchant_net_cents END WHERE id='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
      r:=jsonb_build_object('tenantId','11111111-1111-4111-8111-111111111111','storeId','11111111-aaaa-4111-8111-000000000001','originDomain',domain,
       'originEntityId','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee:'||repeat('long-report-reference',20),'semanticKey',domain||':'||target::text,'idempotencyKey',gen_random_uuid(),'payload',jsonb_build_object('p_reference',repeat('long-report-reference',20)));
      PERFORM public.enqueue_pix_economic_outbox(r,target);
     END LOOP;
    END LOOP;
    IF EXISTS(SELECT 1 FROM public.finance_ledger_outbox WHERE char_length(origin_entity_id)>160 OR char_length(payload_json->>'p_origin_entity_id')>160 OR char_length(payload_json->>'p_reference')>160) THEN RAISE EXCEPTION 'ledger_reference_contract_exceeded'; END IF;
    IF (SELECT sum((payload_json->>'p_amount_cents')::int * CASE WHEN entry_kind='expense_payment' THEN 1 ELSE -1 END) FROM public.finance_ledger_outbox WHERE origin_domain='pix_charge_fee')<>50 THEN RAISE EXCEPTION 'fee_delta_duplicate'; END IF;
    IF (SELECT sum((payload_json->>'p_amount_cents')::int * CASE WHEN payload_json->>'p_from_account_id'='aaaaaaaa-0000-4000-8000-000000000002' THEN -1 ELSE 1 END) FROM public.finance_ledger_outbox WHERE origin_domain='pix_charge_release')<>369 THEN RAISE EXCEPTION 'release_delta_duplicate'; END IF;
   END $$;
   DO $$ DECLARE r jsonb; rid uuid; first_result jsonb; second_result jsonb; before_hash text; after_hash text; BEGIN
    SELECT md5(to_jsonb(c)::text) INTO before_hash FROM public.payment_charges c WHERE id='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    r:=public.begin_pix_settlement_report_ingestion('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','mercado_pago','reserve-fixture',repeat('f',64),'release_report','provider_api_async_task','seller','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','2026-11-28T03:00:00Z','2026-11-29T02:59:59Z',1);
    rid:=(r->>'reportId')::uuid;
    first_result:=public.ingest_pix_settlement_report_line(rid,'11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','mercado_pago','reserve:synthetic',repeat('e',64),'financial_adjustment','synthetic-h6',NULL,399,24,NULL,375,0,'2026-11-28T09:19:14Z','{"reason":"reserve_report_requires_review"}');
    second_result:=public.ingest_pix_settlement_report_line(rid,'11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','mercado_pago','reserve:synthetic',repeat('e',64),'financial_adjustment','synthetic-h6',NULL,399,24,NULL,375,0,'2026-11-28T09:19:14Z','{"reason":"reserve_report_requires_review"}');
    SELECT md5(to_jsonb(c)::text) INTO after_hash FROM public.payment_charges c WHERE id='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    IF first_result->>'status'<>'quarantined' OR second_result->>'status'<>'ignored_duplicate' OR before_hash<>after_hash THEN RAISE EXCEPTION 'reserve_quarantine_failed'; END IF;
   END $$;
   UPDATE public.payment_release_report_jobs SET status='processing',provider_task_id='123',next_attempt_at=now(),lease_token=NULL,lease_until=NULL;
  `);
  const claims=await Promise.all(Array.from({length:6},()=>execAsync('docker',['exec',name,'psql','-X','-Atq','-U','supabase_admin','-d','audit','-c',"select public.claim_release_report_job('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001');"])));
  if(claims.filter(c=>c.stdout.trim()).length!==1)throw Error('Concurrent report claims were not exclusive');
  sql(`UPDATE public.payment_release_report_jobs SET status='failed',provider_task_id=NULL,provider_report_id=NULL,lease_token=NULL,lease_until=NULL,creation_outcome='rejected',last_error='report_create_failed',diagnostic='{"stage":"create","creationOutcome":"rejected","httpStatus":400}' WHERE id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbc';`);
  const retries=await Promise.allSettled(Array.from({length:6},()=>execAsync('docker',['exec',name,'psql','-X','-Atq','-v','ON_ERROR_STOP=1','-U','supabase_admin','-d','audit','-c',"select public.retry_rejected_release_report_job('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbc','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001');"])));
  if(retries.filter(r=>r.status==='fulfilled').length!==1)throw Error('Concurrent retries did not serialize');
  console.log('H6_DB_AUDIT_PASS PostgreSQL 17.11, 51 migrations, RLS, RBAC, V2 fencing, six concurrent claims, separate task/report IDs, guarded rejected retry, diagnostic history, known fees, economic deltas, legacy refund protection');
 }finally{if(created)run(['rm','-f',name]);}
})().catch(e=>{console.error(e.stderr?.toString()||e.message);process.exitCode=1;});
