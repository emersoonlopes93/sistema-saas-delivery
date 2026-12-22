'use strict';
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {startDisposable,stopDisposable,psql,applyRepositoryMigrations} = require('./lib/disposable-db.cjs');
const name='pedehub-mvp16f-'+process.pid;
const a=randomUUID(),b=randomUUID(),other=randomUUID();
async function main() {
  try {
    await startDisposable(name);
    applyRepositoryMigrations(name,'wizard',{bootstrapSql:`CREATE TABLE IF NOT EXISTS storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),bucket_id text,name text,owner uuid,metadata jsonb); CREATE TABLE IF NOT EXISTS auth.sessions(id uuid PRIMARY KEY,user_id uuid NOT NULL REFERENCES auth.users,not_after timestamptz,created_at timestamptz DEFAULT now());`});
    const sql=q=>psql(name,'wizard',q).trim();
    const asUser=(uid,q)=>sql(`SET ROLE authenticated; SET request.jwt.claims='{"sub":"${uid}","email":"wizard@test.local","role":"authenticated"}'; ${q}`);
    sql(`INSERT INTO auth.users(id,email,created_at,email_confirmed_at,raw_user_meta_data) VALUES
      ('${a}','wizard@test.local',now(),now(),'{"signup_source":"merchant-web","merchant_contact_opt_in":true}'),
      ('${b}','pending@test.local',now(),NULL,'{"signup_source":"merchant-web","merchant_contact_opt_in":true}'),
      ('${other}','consumer@test.local',now(),now(),'{}');`);
    assert.equal(sql(`SELECT count(*) FROM public.list_merchant_signup_leads(0);`),'2');
    assert.equal(sql(`SELECT email IS NULL FROM public.list_merchant_signup_leads(0) WHERE id='${b}';`),'t');
    assert.equal(sql(`SELECT email FROM public.list_merchant_signup_leads(0) WHERE id='${a}';`),'wizard@test.local');
    for(const role of ['anon','authenticated']){
      assert.equal(sql(`SELECT has_table_privilege('${role}','public.merchant_onboarding_drafts','SELECT');`),'f');
      assert.equal(sql(`SELECT has_function_privilege('${role}','public.list_merchant_signup_leads(integer)','EXECUTE');`),'f');
      assert.equal(sql(`SELECT has_function_privilege('${role}','public.save_merchant_onboarding_draft(uuid,jsonb,timestamptz)','EXECUTE');`),'f');
    }
    const stamp=sql(`SET ROLE service_role; SELECT public.save_merchant_onboarding_draft('${a}','{"step":2,"tenantName":"Wizard"}',NULL);`);
    assert.throws(()=>sql(`SET ROLE service_role; SELECT public.save_merchant_onboarding_draft('${a}','{}',NULL);`));
    assert.notEqual(sql(`SET ROLE service_role; SELECT public.save_merchant_onboarding_draft('${a}','{"step":3}','${stamp}');`),stamp);
    const payload={tenant:{name:'Wizard',slug:'wizard'},store:{name:'Wizard',slug:'wizard',phone:'11999999999',address:{city:'Santos',state:'SP',street:'Rua Exemplo',number:'1',zipCode:'11000000'}},setup:{delivery:true,pickup:false,cash:true,card:false,pix:false,days:[1,2],opening:'18:00',closing:'02:00',neighborhood:'Centro',feeCents:500}};
    const result=JSON.parse(asUser(a,`SELECT public.complete_onboarding('${JSON.stringify(payload)}');`));
    const sid=result.store.id;
    assert.equal(sql(`SELECT delivery_enabled AND NOT pickup_enabled AND cash_enabled AND NOT card_enabled AND NOT pix_enabled FROM public.store_order_settings WHERE store_id='${sid}';`),'t');
    assert.equal(sql(`SELECT count(*) FROM public.store_operating_hours WHERE store_id='${sid}' AND spans_next_day;`),'2');
    assert.equal(sql(`SELECT schedule_enforced FROM public.store_operating_status WHERE store_id='${sid}';`),'t');
    assert.equal(sql(`SELECT fee_cents FROM public.delivery_zones WHERE store_id='${sid}';`),'500');
    assert.equal(sql(`SELECT count(*) FROM public.merchant_onboarding_drafts WHERE user_id='${a}';`),'0');
    assert.equal(sql(`SELECT count(*) FROM public.list_merchant_signup_leads(0) WHERE id='${a}';`),'0');
    payload.setup.feeCents=1000;
    assert.equal(JSON.parse(asUser(a,`SELECT public.complete_onboarding('${JSON.stringify(payload)}');`)).store.id,sid);
    assert.equal(sql(`SELECT fee_cents FROM public.delivery_zones WHERE store_id='${sid}';`),'500');
    assert.throws(()=>sql(`SET ROLE service_role; SELECT public.save_merchant_onboarding_draft('${a}','{}',NULL);`));
    console.log('MVP-16F PostgreSQL: cadastro, configuração atômica, retry, conflito e ACL aprovados.');
  } finally {stopDisposable(name);}
}
main().catch(e=>{console.error(e.stderr ? String(e.stderr):e);process.exitCode=1;});
