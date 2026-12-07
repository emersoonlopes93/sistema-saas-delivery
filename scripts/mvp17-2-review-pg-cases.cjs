'use strict';
const {randomUUID}=require('node:crypto');
module.exports=({sql,lit,equal,fails,tenant,store,actor,category,b,c})=>{
  const [category2,store2,store3,size1,size2,variant1,variant2]=Array.from({length:7},randomUUID);
  sql(`INSERT INTO public.catalog_categories(id,tenant_id,name,slug,active) VALUES('${category2}','${tenant}','Especiais','especiais',true);
    INSERT INTO public.stores(id,tenant_id,name,slug,status) VALUES('${store2}','${tenant}','Outra','outra','active'),('${store3}','${tenant}','Nova','nova','active');`);
  const pid=JSON.parse(sql(`SELECT public.pizza_create_draft('${tenant}','${category}','Pizza publicada','Descrição publicada','${actor}')`)).productId;
  const definition={name:'Pizza publicada',description:'Descrição publicada',categoryId:category,sizes:[
    {id:size1,variantId:variant1,name:'Grande',divisions:[1,2,3,4],flavors:[{flavorId:b,priceCents:5000},{flavorId:c,priceCents:6000}]},
    {id:size2,variantId:variant2,name:'Broto',divisions:[1,2],flavors:[{flavorId:b,priceCents:3000},{flavorId:c,priceCents:4000}]},
  ]};
  const save=(body,revision,publish)=>JSON.parse(sql(`SELECT public.pizza_save_definition('${tenant}','${pid}',${revision},${lit(body)},'${actor}',${publish})`));
  const get=(sid=store)=>JSON.parse(sql(`SELECT to_jsonb(s) FROM public.catalog_pizza_stores s WHERE product_id='${pid}' AND store_id='${sid}'`));
  const set=(body,sid=store)=>JSON.parse(sql(`SET ROLE service_role; SELECT public.pizza_set_store('${tenant}','${sid}','${pid}',${lit(body)},'${actor}')`));
  const input=(row)=>({expectedRevision:row.revision,available:row.available,pricingPolicy:row.pricing_policy,...row.config});
  const menu=()=>JSON.parse(sql(`SELECT public.pizza_public_menu('${tenant}','${store}','${pid}')`))[0];
  save(definition,0,true);
  const initial={expectedRevision:0,available:true,pricingPolicy:'proportional',unavailableSizeIds:[size2],unavailableFlavorIds:[c],prices:[{sizeId:size1,flavorId:b,priceCents:5100},{sizeId:size2,flavorId:c,priceCents:5900}]};
  equal(set(initial).revision,1);set({...initial,available:false,pricingPolicy:'highest'},store2);
  const draft={...definition,name:'Pizza revisada',description:'Descrição revisada',categoryId:category2,sizes:[{...definition.sizes[0],flavors:[{flavorId:b,priceCents:5500}]}]};
  const saved=save(draft,1,false);
  equal(saved.draft.name,draft.name);equal(saved.draft.description,draft.description);equal(saved.draft.categoryId,category2);
  equal(saved.published_version,1);equal(saved.published_snapshot.sizes.length,2);
  equal(menu().name,definition.name);equal(menu().description,definition.description);equal(menu().categoryId,category);
  equal(menu().version,1);equal(menu().minPriceCents,5100);equal(get().revision,1);
  const published=save(draft,2,true);equal(published.published_version,2);
  equal(menu().name,draft.name);equal(menu().description,draft.description);equal(menu().categoryId,category2);
  for(const sid of [store,store2]){
    const row=get(sid);equal(row.revision,2);equal(row.config.prices,[initial.prices[0]]);
    equal(row.config.unavailableSizeIds,[]);equal(row.config.unavailableFlavorIds,[]);
  }
  equal(get(store2).available,false);equal(get(store2).pricing_policy,'highest');
  equal(sql(`SELECT count(*) FROM public.catalog_pizza_audit WHERE product_id='${pid}' AND action='store.reconcile' AND details->>'storeId' IS NOT NULL`),'2');
  // Independent sessions read the same revision, then attempt different writes.
  const sessionA=input(get());const sessionB=input(get());equal(sessionA.expectedRevision,sessionB.expectedRevision);
  const paused=set({...sessionA,unavailableFlavorIds:[b]});equal(paused.revision,3);
  const stale={...sessionB,prices:[{sizeId:size1,flavorId:b,priceCents:5200}]};
  fails(`SELECT public.pizza_set_store('${tenant}','${store}','${pid}',${lit(stale)},'${actor}')`,'pizza_store_changed');
  equal(get().config.unavailableFlavorIds,[b]);equal(get().config.prices,sessionA.prices);
  const fresh={...input(get()),prices:stale.prices};equal(set(fresh).revision,4);
  const audits=sql(`SELECT count(*) FROM public.catalog_pizza_audit WHERE product_id='${pid}' AND action='store.update'`);
  equal(set(fresh).replayed,true);equal(get().revision,4);
  equal(sql(`SELECT count(*) FROM public.catalog_pizza_audit WHERE product_id='${pid}' AND action='store.update'`),audits);
  const created=set({...initial,unavailableSizeIds:[],unavailableFlavorIds:[],prices:[]},store3);equal(created.revision,1);
  fails(`SELECT public.pizza_set_store('${tenant}','${store3}','${pid}',${lit({...initial,available:false,prices:[]})},'${actor}')`,'pizza_store_changed');
  equal(set({...initial,unavailableSizeIds:[],unavailableFlavorIds:[],prices:[]},store3).replayed,true);
  // Reintroduction is paused, and neither retired overrides nor old availability reappear.
  save({...definition,name:draft.name,description:draft.description,categoryId:category2},3,true);
  for(const sid of [store,store2,store3]){
    const row=get(sid);equal(row.config.unavailableSizeIds,[size2]);equal(row.config.unavailableFlavorIds.includes(c),true);
    equal(row.config.prices.some(p=>p.sizeId===size2),false);
  }
  equal(get().config.prices,stale.prices);equal(get(store2).available,false);equal(get().config.unavailableFlavorIds.includes(b),true);
  // Even an up-to-date request carrying invisible retired prices can pause safely.
  save(draft,4,true);
  const pause={...input(get()),available:false,unavailableSizeIds:[size2],unavailableFlavorIds:[b,c],prices:[...get().config.prices,initial.prices[1]]};
  const stopped=set(pause);equal(stopped.available,false);equal(stopped.config.prices,stale.prices);
  equal(stopped.config.unavailableSizeIds,[]);equal(stopped.config.unavailableFlavorIds,[b]);equal(set(pause).replayed,true);
  fails(`SET ROLE anon; SELECT public.pizza_reconcile_store_config(${lit(draft)},'{}')`,'permission denied');
  fails(`SELECT public.pizza_set_store('${randomUUID()}','${store}','${pid}',${lit(initial)},'${actor}')`,'pizza_not_found');
  equal(JSON.parse(sql(`SELECT draft FROM public.catalog_pizza_definitions WHERE product_id='${pid}'`)).name,draft.name);
};
