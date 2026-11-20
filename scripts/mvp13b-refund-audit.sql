-- Local fixture only: production leases are acquired by compare-and-swap.
ALTER TABLE public.payment_refund_operations ALTER COLUMN lease_token SET DEFAULT 'test-attempt';
ALTER TABLE public.payment_refund_operations ALTER COLUMN lease_until SET DEFAULT (now()+interval '2 minutes');
DO $$
DECLARE t uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); c uuid:=gen_random_uuid(); o uuid:=gen_random_uuid(); p uuid:=gen_random_uuid(); ch uuid:=gen_random_uuid(); op uuid; result jsonb;
BEGIN
 INSERT INTO public.tenants(id,name,slug) VALUES(t,'Audit','audit-refund');
 INSERT INTO public.stores(id,tenant_id,name,slug) VALUES(s,t,'Audit','audit');
 INSERT INTO public.customers(id,tenant_id,name,phone) VALUES(c,t,'Audit','11999999999');
 INSERT INTO public.orders(id,tenant_id,store_id,customer_id,order_number,idempotency_key,request_hash,source,fulfillment_type,customer_name,customer_phone,subtotal_cents,total_cents,payment_method,payment_status)
 VALUES(o,t,s,c,1,gen_random_uuid(),repeat('a',64),'storefront','pickup','Audit','11999999999',1000,1000,'pix','paid');
 INSERT INTO public.payment_records(id,tenant_id,order_id,method,status,amount_cents) VALUES(p,t,o,'pix','paid',1000);
 INSERT INTO public.payment_charges(id,tenant_id,store_id,order_id,payment_record_id,provider_code,provider_charge_id,idempotency_key,gross_cents,status,commission_cents,merchant_net_cents,commission_snapshot,split_strategy)
 VALUES(ch,t,s,o,p,'mercado_pago','audit-charge','audit',1000,'confirmed',20,980,'{}','ledger_receivable');
 INSERT INTO public.payment_refund_operations(tenant_id,charge_id,idempotency_key,amount_cents) VALUES(t,ch,'partial-a',200) RETURNING id INTO op;
 -- Webhook wins the race before the administrative response.
 PERFORM public.reconcile_online_pix_refunds(t,ch,jsonb_build_array(jsonb_build_object('id','refund-a','paymentId','audit-charge','amountCents',200,'status','approved')));
 PERFORM public.complete_online_pix_refund(op,t,'refund-a',200,'test-attempt');
 PERFORM public.reconcile_online_pix_refunds(t,ch,jsonb_build_array(jsonb_build_object('id','refund-a','paymentId','audit-charge','amountCents',200,'status','approved')));
 IF (SELECT refunded_cents FROM public.payment_charges WHERE id=ch)<>200 THEN RAISE EXCEPTION 'duplicate refund'; END IF;
 INSERT INTO public.payment_refund_operations(tenant_id,charge_id,idempotency_key,amount_cents) VALUES(t,ch,'partial-b',300) RETURNING id INTO op;
 PERFORM public.complete_online_pix_refund(op,t,'refund-b',300,'test-attempt');
 IF (SELECT refunded_cents FROM public.payment_charges WHERE id=ch)<>500 THEN RAISE EXCEPTION 'cumulative refund failed'; END IF;
 IF EXISTS(SELECT 1 FROM public.platform_commission_entries WHERE charge_id=ch AND entry_type='reversed') THEN RAISE EXCEPTION 'partial reversed fixed commission'; END IF;
 BEGIN
  PERFORM public.refund_online_pix_charge(t,s,ch,400);
  RAISE EXCEPTION 'regression accepted';
 EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL; END;
 INSERT INTO public.payment_refund_operations(tenant_id,charge_id,idempotency_key,amount_cents) VALUES(t,ch,'rest',500) RETURNING id INTO op;
 PERFORM public.complete_online_pix_refund(op,t,'refund-c',500,'test-attempt');
 PERFORM public.reconcile_online_pix_refunds(t,ch,jsonb_build_array(jsonb_build_object('id','refund-c','paymentId','audit-charge','amountCents',500,'status','approved')));
 IF (SELECT refunded_cents FROM public.payment_charges WHERE id=ch)<>1000 THEN RAISE EXCEPTION 'full refund failed'; END IF;
 IF (SELECT count(*) FROM public.platform_commission_entries WHERE charge_id=ch AND entry_type='reversed')<>1 THEN RAISE EXCEPTION 'commission reversal not unique'; END IF;
 BEGIN
  PERFORM public.complete_online_pix_refund(op,gen_random_uuid(),'refund-c',500,'test-attempt');
  RAISE EXCEPTION 'cross tenant accepted';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'refund_operation_not_found' THEN RAISE; END IF; END;
END $$;
SELECT 'MVP13B_REFUND_ADVERSARIAL_PASS';
-- P0 webhook recovery and conflict fencing, entirely in real PostgreSQL.
DO $$
DECLARE t uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); cu uuid:=gen_random_uuid(); o uuid:=gen_random_uuid(); p uuid:=gen_random_uuid(); ch uuid:=gen_random_uuid(); ev uuid; claim jsonb; before_events integer;
BEGIN
 INSERT INTO public.tenants VALUES(t,'Webhook audit','webhook-audit');
 INSERT INTO public.stores(id,tenant_id,name,slug) VALUES(s,t,'Webhook audit','webhook-audit');
 INSERT INTO public.customers(id,tenant_id,name,phone) VALUES(cu,t,'Webhook','11888888887');
 INSERT INTO public.orders(id,tenant_id,store_id,customer_id,order_number,idempotency_key,request_hash,source,fulfillment_type,customer_name,customer_phone,subtotal_cents,total_cents,payment_method,payment_status) VALUES(o,t,s,cu,1,gen_random_uuid(),repeat('d',64),'storefront','pickup','Webhook','11888888887',1000,1000,'pix','pending');
 INSERT INTO public.payment_records(id,tenant_id,order_id,method,status,amount_cents) VALUES(p,t,o,'pix','pending',1000);
 INSERT INTO public.payment_charges(id,tenant_id,store_id,order_id,payment_record_id,provider_code,idempotency_key,gross_cents,status,commission_cents,merchant_net_cents,commission_snapshot,split_strategy,creation_lease,creation_lease_until) VALUES(ch,t,s,o,p,'mercado_pago','webhook-recovery',1000,'unknown',0,1000,'{}','none','create-token',clock_timestamp()+interval '2 minutes');
 SELECT (public.record_online_pix_event_observation('mercado_pago','late-webhook',repeat('e',64),'late-charge','charge.confirmed','{}','{"id":"late-webhook"}'))->>'eventId' INTO ev;
 IF (SELECT processing_status FROM public.payment_provider_events WHERE id=ev)<>'quarantined' THEN RAISE EXCEPTION 'unknown event not quarantined'; END IF;
 PERFORM public.finish_online_pix_creation(ch,t,'create-token','pending',jsonb_build_object('providerChargeId','late-charge','rawStatus','pending','expiresAt',clock_timestamp()+interval '1 hour'));
 IF (SELECT charge_id FROM public.payment_provider_events WHERE id=ev)<>ch OR (SELECT processing_status FROM public.payment_provider_events WHERE id=ev)<>'received' THEN RAISE EXCEPTION 'durable identity recovery failed'; END IF;
 SELECT x INTO claim FROM public.claim_online_pix_event_recovery('mercado_pago',1) x WHERE x->>'eventId'=ev::text;
 IF claim IS NULL THEN RAISE EXCEPTION 'worker did not claim recovered event'; END IF;
 PERFORM public.apply_online_pix_event(ev,claim->>'leaseToken','processed',jsonb_build_object('status','approved','amountCents',1000,'refunds','[]'::jsonb));
 IF (SELECT payment_status FROM public.orders WHERE id=o)<>'paid' THEN RAISE EXCEPTION 'worker did not process recovered event'; END IF;
 SELECT count(*) INTO before_events FROM public.payment_events WHERE order_id=o;
 IF EXISTS(SELECT 1 FROM public.claim_online_pix_event_recovery('mercado_pago',5) x WHERE x->>'eventId'=ev::text) OR (SELECT count(*) FROM public.payment_events WHERE order_id=o)<>before_events THEN RAISE EXCEPTION 'worker replay duplicated financial effect'; END IF;
 -- A conflict before a claim blocks all financial work and retains both hashes.
 PERFORM public.record_online_pix_event_observation('mercado_pago','conflict-before',repeat('1',64),'late-charge','charge.confirmed','{}','{}');
 PERFORM public.resolve_online_pix_event_identity((SELECT id FROM public.payment_provider_events WHERE provider_event_id='conflict-before'),'late-charge');
 PERFORM public.record_online_pix_event_observation('mercado_pago','conflict-before',repeat('2',64),'late-charge','charge.confirmed','{}','{"different":true}');
 IF EXISTS(SELECT 1 FROM public.claim_online_pix_event_recovery('mercado_pago',10) x WHERE x->>'eventId'=(SELECT id::text FROM public.payment_provider_events WHERE provider_event_id='conflict-before')) THEN RAISE EXCEPTION 'conflict was claimed'; END IF;
 IF (SELECT count(*) FROM public.payment_provider_event_evidence WHERE provider_event_id='conflict-before')<>2 THEN RAISE EXCEPTION 'conflict evidence missing'; END IF;
END $$;
SELECT 'MVP13B_WEBHOOK_P0_POSTGRES_PASS';
ALTER TABLE public.payment_refund_operations ALTER COLUMN lease_token DROP DEFAULT;
ALTER TABLE public.payment_refund_operations ALTER COLUMN lease_until DROP DEFAULT;
