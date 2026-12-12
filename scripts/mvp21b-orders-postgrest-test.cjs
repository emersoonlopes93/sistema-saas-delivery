const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const suffix = Date.now().toString(36), network = `mvp21b-cursor-${suffix}`, pg = `${network}-db`, rest = `${network}-rest`;
const docker = (...a) => execFileSync('docker', a, { encoding:'utf8', stdio:['ignore','pipe','pipe'] }).trim();
const sleep = ms => new Promise(r => setTimeout(r,ms));
(async()=>{
 docker('network','create',network);
 docker('run','-d','--name',pg,'--network',network,'-e','POSTGRES_PASSWORD=synthetic-test-password','postgres:17.11');
 for(let i=0;;i++){try{docker('exec',pg,'pg_isready','-U','postgres');break}catch{if(i>45)throw Error('DB not ready');await sleep(1000)}}
 docker('exec',pg,'psql','-U','postgres','-v','ON_ERROR_STOP=1','-c',"CREATE TABLE public.orders(id uuid primary key,tenant_id text,store_id text,created_at timestamptz,source text,external_provider text,operational_status text); INSERT INTO public.orders SELECT md5(i::text)::uuid,'t1','s1',CASE WHEN i<=10 THEN '2026-12-10T12:00:00Z'::timestamptz ELSE '2026-12-10T12:00:00Z'::timestamptz + (i || ' microseconds')::interval END,CASE WHEN i%2=0 THEN '99food' ELSE 'ifood' END,CASE WHEN i%2=0 THEN '99food' ELSE 'ifood' END,'pending' FROM generate_series(1,240) i; INSERT INTO public.orders SELECT md5((i+1000)::text)::uuid,'other','s1',now(),'99food','99food','pending' FROM generate_series(1,10) i;");
 docker('run','-d','--name',rest,'--network',network,'-p','127.0.0.1::3000','-e',`PGRST_DB_URI=postgres://postgres:synthetic-test-password@${pg}:5432/postgres?sslmode=disable`,'-e','PGRST_DB_SCHEMAS=public','-e','PGRST_DB_ANON_ROLE=postgres','postgrest/postgrest:v14.18');
 const binding=docker('port',rest,'3000/tcp');const port=Number(binding.match(/:(\d+)$/)?.[1]);assert.ok(port>0);
 const get=async cursor=>{const p=new URLSearchParams({select:'id,created_at,source',tenant_id:'eq.t1',store_id:'eq.s1',operational_status:'eq.pending',order:'created_at.desc,id.desc',limit:'50'});const src='source.eq.99food,external_provider.eq.99food';p.append('or',cursor?`(and(or(${src}),or(created_at.lt.${cursor.created_at},and(created_at.eq.${cursor.created_at},id.lt.${cursor.id}))))`:`(${src})`);const r=await fetch(`http://127.0.0.1:${port}/orders?`+p);if(!r.ok)throw Error('PostgREST HTTP '+r.status);return r.json()};
 let first;for(let i=0;i<40;i++){try{first=await get();break}catch(e){if(i===39)throw e;await sleep(500)}}
 assert.equal(first.length,50); const cursor=first.at(-1);
 assert.ok(first.every(x=>x.source==='99food'));
 assert.ok(first.some(x=>x.created_at===first[0].created_at),'cursor fixture must include equal timestamps');
 docker('exec',pg,'psql','-U','postgres','-c',"UPDATE public.orders SET operational_status='delivered' WHERE tenant_id='t1' AND created_at > '2026-12-10T12:00:00.000140Z'");
 const second=await get(cursor); assert.equal(second.length,50);assert.equal(new Set([...first,...second].map(x=>x.id)).size,100);assert.ok(second.every(x=>x.source==='99food'));
 assert.ok([...first,...second].every(x=>x.id && x.created_at));
 assert.equal(docker('exec',pg,'psql','-U','postgres','-At','-c',"SELECT count(*) FROM public.orders WHERE tenant_id='t1' AND store_id='s1' AND source='99food'"),'120');
 console.log('POSTGREST_CURSOR_INTEGRATION_PASS: PostgreSQL 17.11, PostgREST 14.18, server source/context filter and concurrent removals');
})().catch(e=>{console.error('ISOLATED_TEST_FAILURE:',e.message);process.exitCode=1}).finally(()=>{for(const n of [rest,pg])try{docker('stop','--time','5',n)}catch{};try{docker('network','rm',network)}catch{};console.log('isolated test containers stopped and removed')});
