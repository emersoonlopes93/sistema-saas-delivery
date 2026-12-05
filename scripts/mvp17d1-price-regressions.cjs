'use strict';
module.exports = ({ psqlExec, T, S_SP, S_MAO, CAT }) => {
psqlExec(`BEGIN;
UPDATE public.stores SET status='inactive' WHERE tenant_id='${T}' AND id='${S_MAO}';
DO $$ DECLARE
 a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); va uuid:=gen_random_uuid(); vb uuid:=gen_random_uuid(); vb2 uuid:=gen_random_uuid();
 mandatory uuid:=gen_random_uuid(); premium uuid:=gen_random_uuid(); oa uuid:=gen_random_uuid(); oa2 uuid:=gen_random_uuid(); op uuid:=gen_random_uuid();
 c jsonb; snap jsonb; summary jsonb; qa jsonb; qb jsonb; row jsonb; d integer; minimum bigint;
BEGIN
 INSERT INTO public.catalog_products(id,tenant_id,category_id,name,status) VALUES
 (a,'${T}','${CAT}','Price regression A','active'),(b,'${T}','${CAT}','Price regression B','active');
 INSERT INTO public.catalog_variants(id,tenant_id,product_id,name,price_cents) VALUES
 (va,'${T}',a,'A',1000),(vb,'${T}',b,'B',2000),(vb2,'${T}',b,'B same price',2000);
 INSERT INTO public.catalog_modifier_groups(id,tenant_id,name,min_quantity,max_quantity,free_quantity,max_per_option) VALUES
 (mandatory,'${T}','Required',1,2,0,1),(premium,'${T}','Optional premium',0,1,0,1);
 INSERT INTO public.catalog_modifier_options(id,tenant_id,group_id,name,price_cents) VALUES
 (oa,'${T}',mandatory,'Required 500',500),(oa2,'${T}',mandatory,'Required 800',800),(op,'${T}',premium,'Optional 1000',1000);
 INSERT INTO public.catalog_product_groups(tenant_id,product_id,group_id) VALUES ('${T}',a,mandatory),('${T}',b,premium);
 SELECT value INTO row FROM jsonb_array_elements(public.catalog_public_price_summaries('${T}','${S_SP}',ARRAY[b]));
 IF row->>'minPriceCents'<>'2000' OR row->>'priceFrom'<>'false' THEN RAISE EXCEPTION 'optional premium or equal variants made price variable: %',row; END IF;
 UPDATE public.catalog_variants SET price_cents=2500 WHERE id=vb2;
 SELECT value INTO row FROM jsonb_array_elements(public.catalog_public_price_summaries('${T}','${S_SP}',ARRAY[b]));
 IF row->>'priceFrom'<>'true' THEN RAISE EXCEPTION 'different variants must vary'; END IF;
 UPDATE public.catalog_variants SET price_cents=2000 WHERE id=vb2;
 SELECT value INTO row FROM jsonb_array_elements(public.catalog_public_price_summaries('${T}','${S_SP}',ARRAY[a]));
 IF row->>'minPriceCents'<>'1500' OR row->>'priceFrom'<>'true' THEN RAISE EXCEPTION 'required choices must vary: %',row; END IF;
 UPDATE public.catalog_modifier_options SET active=false WHERE id=oa2;
 IF public.catalog_max_modifier_cost('${T}',a,false)<>500 THEN RAISE EXCEPTION 'optional quantities included in commercial variability'; END IF;
 FOREACH d IN ARRAY ARRAY[500,1000,1500,2000,2500] LOOP
 c:=public.create_combo_draft('${T}','${CAT}','Fixed discount regression',NULL,0,'sum_discount_fixed',d);
 PERFORM public.save_combo_draft('${T}',(c->>'productId')::uuid,1,jsonb_build_object('pricingMode','sum_discount_fixed','discountValue',d,'groups',jsonb_build_array(jsonb_build_object(
 'name','Required choice','kind','choice','minQuantity',1,'maxQuantity',1,'items',jsonb_build_array(
 jsonb_build_object('componentProductId',a,'componentVariantId',va,'quantity',1,'maxPicks',1,'surchargeCents',0),
 jsonb_build_object('componentProductId',b,'componentVariantId',vb,'quantity',1,'maxPicks',1,'surchargeCents',0))))));
 PERFORM public.publish_combo('${T}',(c->>'productId')::uuid,2,NULL);
 SELECT published_snapshot INTO snap FROM public.catalog_combo_definitions WHERE product_id=(c->>'productId')::uuid;
 SELECT public.resolve_combo_sale('${T}','${S_SP}',jsonb_build_object('comboProductId',c->>'productId','comboVersion',1,'picks',jsonb_build_array(jsonb_build_object('groupId',g->>'id','itemId',i->>'id','selections',jsonb_build_array(jsonb_build_object('optionId',oa,'quantity',1)))))) INTO qa
 FROM jsonb_array_elements(snap->'groups') g CROSS JOIN LATERAL jsonb_array_elements(g->'items') i WHERE i->>'componentProductId'=a::text;
 SELECT public.resolve_combo_sale('${T}','${S_SP}',jsonb_build_object('comboProductId',c->>'productId','comboVersion',1,'picks',jsonb_build_array(jsonb_build_object('groupId',g->>'id','itemId',i->>'id','selections','[]'::jsonb)))) INTO qb
 FROM jsonb_array_elements(snap->'groups') g CROSS JOIN LATERAL jsonb_array_elements(g->'items') i WHERE i->>'componentProductId'=b::text;
 minimum:=least((qa->>'unitTotalCents')::bigint,(qb->>'unitTotalCents')::bigint);
 SELECT value INTO summary FROM jsonb_array_elements(public.combo_storefront_summary('${T}','${S_SP}')) WHERE value->>'productId'=c->>'productId';
 IF (summary->>'minPriceCents')::bigint<>minimum OR (summary->>'priceFrom')::boolean<>(greatest((qa->>'unitTotalCents')::bigint,(qb->>'unitTotalCents')::bigint)>minimum) THEN RAISE EXCEPTION 'fixed discount minimum mismatch d=% expected=% actual=%',d,minimum,summary; END IF;
 IF d=2000 AND minimum<>0 THEN RAISE EXCEPTION 'reproduction must reach zero through B'; END IF;
 END LOOP;
 snap:=jsonb_set(snap,'{groups}',(snap->'groups')||(snap->'groups'));
 FOREACH d IN ARRAY ARRAY[1000,2000,3000,4000,4500] LOOP
   snap:=jsonb_set(snap,'{discountValue}',to_jsonb(d));
   row:=public.catalog_fixed_discount_min('${T}','${S_SP}',snap);
   minimum:=least(greatest(0,2000-d)+1000,greatest(0,3000-d)+500,greatest(0,4000-d));
   IF (row->>'cost')::bigint<>minimum THEN RAISE EXCEPTION 'multi-group floor mismatch d=% result=%',d,row; END IF;
 END LOOP;
 c:=public.create_combo_draft('${T}','${CAT}','Fixed optional premium',NULL,3000,'fixed',0);
 PERFORM public.save_combo_draft('${T}',(c->>'productId')::uuid,1,jsonb_build_object('pricingMode','fixed','discountValue',0,'groups',jsonb_build_array(jsonb_build_object(
 'name','B','kind','fixed','minQuantity',1,'maxQuantity',1,'items',jsonb_build_array(jsonb_build_object('componentProductId',b,'componentVariantId',vb,'quantity',1,'surchargeCents',0))))));
 PERFORM public.publish_combo('${T}',(c->>'productId')::uuid,2,NULL);
 SELECT published_snapshot INTO snap FROM public.catalog_combo_definitions WHERE product_id=(c->>'productId')::uuid;
 SELECT value INTO summary FROM jsonb_array_elements(public.combo_storefront_summary('${T}','${S_SP}')) WHERE value->>'productId'=c->>'productId';
 IF summary->>'minPriceCents'<>'3000' OR summary->>'priceFrom'<>'false' THEN RAISE EXCEPTION 'fixed optional premium mislabeled: %',summary; END IF;
 SELECT public.resolve_combo_sale('${T}','${S_SP}',jsonb_build_object('comboProductId',c->>'productId','comboVersion',1,'picks',jsonb_build_array(jsonb_build_object('groupId',g->>'id','itemId',i->>'id','selections',jsonb_build_array(jsonb_build_object('optionId',op,'quantity',1)))))) INTO qb
 FROM jsonb_array_elements(snap->'groups') g CROSS JOIN LATERAL jsonb_array_elements(g->'items') i;
 IF qb->>'unitTotalCents'<>'4000' THEN RAISE EXCEPTION 'optional premium must still be charged'; END IF;
END $$;
ROLLBACK;`);
console.log('MVP17D1_PRICE_REGRESSIONS_PASS optional/required/equal-and-different-variants/fixed-combo/fixed-discounts');
};
