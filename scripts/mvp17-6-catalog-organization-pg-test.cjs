'use strict';
const assert=require('node:assert/strict');
const {readdirSync,readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const {startDisposable,stopDisposable,psql,applyRepositoryMigrations}=require('./lib/disposable-db.cjs');
const name='pedehub-mvp176-'+process.pid;
const BOOTSTRAP_SQL = `
  CREATE SCHEMA IF NOT EXISTS extensions;
  CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
  CREATE TABLE IF NOT EXISTS storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text, owner uuid, metadata jsonb);
  CREATE TABLE IF NOT EXISTS auth.sessions(id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users, not_after timestamptz, created_at timestamptz DEFAULT now());
  CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
    SELECT COALESCE(
      NULLIF(current_setting('request.jwt.claim.sub', true), ''),
      (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
    )::uuid;
  $$;
  CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
    SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb);
  $$;
  GRANT USAGE ON SCHEMA public, auth TO authenticated;
  GRANT EXECUTE ON FUNCTION auth.uid(), auth.jwt() TO authenticated;
  ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;
  ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
  ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS banned_until timestamptz;
`;


async function main(){
  try{
    await startDisposable(name);
    const db='mvp176';
    const dir=resolve(__dirname,'../supabase/migrations');
    const files=readdirSync(dir).filter(f=>f.endsWith('.sql')).sort();
    const migration='20261226120000_mvp17_6_catalog_organization.sql';
    const index=files.indexOf(migration);
    assert.ok(index>0);
    applyRepositoryMigrations(name,db,{files:files.slice(0,index),bootstrapSql:BOOTSTRAP_SQL});
    const sql=q=>psql(name,db,q).trim();
    sql(readFileSync(resolve(dir,migration),'utf8'));
    const t='11111111-1111-4111-8111-111111111111',u='22222222-2222-4222-8222-222222222222';
    const a='33333333-3333-4333-8333-333333333331',b='33333333-3333-4333-8333-333333333332',c='33333333-3333-4333-8333-333333333333';
    const actor='44444444-4444-4444-8444-444444444444',p='55555555-5555-4555-8555-555555555551';
    sql(`
      INSERT INTO auth.users(id,email) VALUES('${actor}','organization@test.local');
      INSERT INTO public.profiles(id,email,full_name) VALUES('${actor}','organization@test.local','Owner');
      INSERT INTO public.tenants(id,name,slug) VALUES('${t}','Tenant A','org-a'),('${u}','Tenant B','org-b');
      INSERT INTO public.catalog_categories(id,tenant_id,name,slug,position) VALUES
       ('${a}','${t}','A','a',0),('${b}','${t}','B','b',0),('${c}','${u}','C','c',9);
      INSERT INTO public.catalog_products(id,tenant_id,category_id,name,status) VALUES('${p}','${t}','${a}','Produto','archived');
    `);
    const list=()=>JSON.parse(sql(`SET ROLE service_role; SELECT public.catalog_organization_snapshot('${t}','categories',NULL);`)).items;
    assert.deepEqual(list().map(x=>x.id),[a,b]);
    const reorder=(expected,next)=>`SET ROLE service_role; SELECT public.catalog_organization_reorder('${t}','categories',NULL,ARRAY[${expected.map(i=>"'"+i+"'").join(',')}]::uuid[],ARRAY[${next.map(i=>"'"+i+"'").join(',')}]::uuid[]);`;
    sql(reorder([a,b],[b,a]));
    assert.deepEqual(list().map(x=>[x.id,x.position]),[[b,0],[a,1]]);
    assert.equal(sql(`SELECT position FROM public.catalog_categories WHERE id='${c}'`),'9');
    assert.throws(()=>sql(reorder([a,b],[a,b])),/organization_conflict/);
    assert.throws(()=>sql(reorder([b,a],[a,c])),/organization_invalid_order/);
    assert.throws(()=>sql(reorder([b,a],[b,b])),/organization_invalid_order/);
    const updated=sql(`SELECT updated_at FROM public.catalog_products WHERE id='${p}'`);
    assert.throws(()=>sql(`SET ROLE service_role; SELECT public.catalog_organization_restore('${u}','${p}','${updated}','${actor}');`),/organization_conflict/);
    sql(`SET ROLE service_role; SELECT public.catalog_organization_restore('${t}','${p}','${updated}','${actor}');`);
    assert.equal(sql(`SELECT status FROM public.catalog_products WHERE id='${p}'`),'draft');
    for(const role of ['anon','authenticated'])assert.throws(()=>sql(`SET ROLE ${role}; SELECT public.catalog_organization_snapshot('${t}','categories',NULL);`),/permission denied/);
    assert.equal(sql(`SELECT has_function_privilege('anon','public.catalog_organization_reorder(uuid,text,uuid,uuid[],uuid[])','EXECUTE')::text||','||has_function_privilege('authenticated','public.catalog_organization_restore(uuid,uuid,timestamptz,uuid)','EXECUTE')::text;`),'false,false');
    console.log('MVP-17.6: order, stale/cross-tenant rejection, restore draft and ACLs OK.');
  }finally{stopDisposable(name);}
}
main().catch(e=>{console.error(e.stderr||e.message);process.exitCode=1;});
