-- Execute only in the named disposable database, via a local Unix socket.
\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
 IF current_database() <> 'saas_03c4_checkout' OR inet_server_addr() IS NOT NULL THEN
   RAISE EXCEPTION 'Wrong checkout test database';
 END IF;
END $$;
DO $$
DECLARE
 t uuid := 'a1000000-0000-4000-8000-000000000001';
 t2 uuid := 'a1000000-0000-4000-8000-000000000002';
 s uuid := 'a2000000-0000-4000-8000-000000000001';
 s2 uuid := 'a2000000-0000-4000-8000-000000000002';
 s3 uuid := 'a2000000-0000-4000-8000-000000000003';
 zone uuid := 'a3000000-0000-4000-8000-000000000001';
 foreign_zone uuid := 'a3000000-0000-4000-8000-000000000002';
 payload jsonb; first_order jsonb; replay jsonb; shadow_order jsonb; rejected boolean:=false;
BEGIN
 INSERT INTO public.tenants(id,name,slug) VALUES(t,'Teste isolado','isolado-checkout'),(t2,'Outro isolado','outro-checkout');
 INSERT INTO public.stores(id,tenant_id,name,slug) VALUES(s,t,'Loja A','a'),(s2,t,'Loja B','b'),(s3,t2,'Loja C','c');
 INSERT INTO public.delivery_zones(id,tenant_id,store_id,name,fee_cents) VALUES(zone,t,s,'Zona nominal',725),(foreign_zone,t,s2,'Zona de outra loja',999);
 payload := jsonb_build_object('fulfillmentType','delivery','deliveryZoneId',zone,'deliveryAddress',jsonb_build_object('street','Teste isolado'),
   'customerName','Cliente isolado','customerPhone','11999999999','paymentMethod','pix',
   'items',jsonb_build_array(jsonb_build_object('productId','a4000000-0000-4000-8000-000000000001','productName','Produto isolado',
   'variantId','a5000000-0000-4000-8000-000000000001','variantName','Padrão','quantity',2,'unitPriceCents',1000,'extrasCents',100,'totalCents',2200)));
 first_order:=public.create_public_order(t,s,'a6000000-0000-4000-8000-000000000001',repeat('a',64),payload);
 IF first_order->>'totalCents'<>'2925' OR first_order->>'deliveryFeeCents'<>'725' OR first_order->>'paymentStatus'<>'pending' THEN RAISE EXCEPTION 'nominal totals incorrect'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.orders WHERE id=(first_order->>'id')::uuid AND tenant_id=t AND store_id=s AND delivery_zone_name='Zona nominal' AND delivery_fee_cents=725 AND public_token=(first_order->>'publicToken')::uuid) THEN RAISE EXCEPTION 'snapshot missing'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.order_items WHERE order_id=(first_order->>'id')::uuid AND total_cents=2200) OR NOT EXISTS(SELECT 1 FROM public.payment_records WHERE order_id=(first_order->>'id')::uuid AND status='pending') OR NOT EXISTS(SELECT 1 FROM public.order_status_history WHERE order_id=(first_order->>'id')::uuid AND new_status='pending') THEN RAISE EXCEPTION 'transaction missing child records'; END IF;
 replay:=public.create_public_order(t,s,'a6000000-0000-4000-8000-000000000001',repeat('a',64),payload);
 IF replay->>'id'<>first_order->>'id' OR replay->>'replayed'<>'true' OR (SELECT count(*) FROM public.orders WHERE tenant_id=t AND store_id=s)<>1 THEN RAISE EXCEPTION 'idempotency failure'; END IF;
 INSERT INTO public.delivery_area_modes(tenant_id,store_id,mode) VALUES(t,s,'SHADOW');
 shadow_order:=public.create_public_order(t,s,'a6000000-0000-4000-8000-000000000002',repeat('b',64),payload);
 IF shadow_order->>'totalCents'<>first_order->>'totalCents' OR shadow_order->>'deliveryFeeCents'<>'725' THEN RAISE EXCEPTION 'shadow changed checkout'; END IF;
 BEGIN PERFORM public.create_public_order(t,s,'a6000000-0000-4000-8000-000000000003',repeat('c',64),jsonb_set(payload,'{deliveryZoneId}',to_jsonb(foreign_zone)));
 EXCEPTION WHEN raise_exception THEN IF SQLERRM='delivery_zone_not_available' THEN rejected:=true; ELSE RAISE; END IF; END;
 IF NOT rejected OR (SELECT count(*) FROM public.orders WHERE tenant_id=t AND store_id=s)<>2 THEN RAISE EXCEPTION 'cross-store zone was accepted'; END IF;
 rejected:=false;
 BEGIN PERFORM public.create_public_order(t,s,'a6000000-0000-4000-8000-000000000004',repeat('d',64),jsonb_set(jsonb_set(payload,'{customerPhone}','"11911112222"'),'{items,0,totalCents}','1'));
 EXCEPTION WHEN raise_exception THEN IF SQLERRM='invalid_item_snapshot' THEN rejected:=true; ELSE RAISE; END IF; END;
 IF NOT rejected OR EXISTS(SELECT 1 FROM public.customers WHERE tenant_id=t AND phone='11911112222') OR (SELECT count(*) FROM public.orders WHERE tenant_id=t AND store_id=s)<>2 THEN RAISE EXCEPTION 'failed transaction left rows'; END IF;
 IF EXISTS(SELECT 1 FROM public.orders WHERE tenant_id=t2 OR store_id IN(s2,s3)) THEN RAISE EXCEPTION 'cross-scope order'; END IF;
 RAISE NOTICE 'CHECKOUT_LEGACY_SQL_PASS: nominal snapshot, child rows, pending payment, token, idempotency, shadow, cross-store, rollback';
END $$;
ROLLBACK;
