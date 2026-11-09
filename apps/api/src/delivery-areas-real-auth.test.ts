import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
test('real local Auth sessions reach the Nest guards and cannot read PostGIS directly',{skip:!process.env.GEO_REAL_USERS_FILE},async()=>{
 const file=process.env.GEO_REAL_USERS_FILE!;const users=JSON.parse(readFileSync(file,'utf8')) as {email:string;password:string}[];
 const apiKey=process.env.GEO_ISOLATED_ANON_JWT;if(!apiKey)throw Error('Missing disposable local anon key');
 const sessions=await Promise.all(users.map(async user=>{const response=await fetch('http://127.0.0.1:55443/auth/v1/token?grant_type=password',{method:'POST',headers:{apikey:apiKey,'content-type':'application/json'},body:JSON.stringify({email:user.email,password:user.password})});assert.equal(response.status,200);return await response.json() as {access_token:string}}));const [owner,attendant]=sessions;
 const tenant='20000000-0000-4000-8000-000000000001',store='30000000-0000-4000-8000-000000000001';
 const call=(token:string,t=tenant,s=store)=>fetch('http://127.0.0.1:3001/api/delivery-areas',{headers:{authorization:`Bearer ${token}`,'x-tenant-id':t,'x-store-id':s}});
 assert.equal((await call(owner!.access_token)).status,200);
 assert.equal((await call(attendant!.access_token)).status,403);
 assert.equal((await call(owner!.access_token,'20000000-0000-4000-8000-000000000002','30000000-0000-4000-8000-000000000003')).status,403);
 assert.equal((await call(owner!.access_token,tenant,'30000000-0000-4000-8000-000000000004')).status,403);
 const direct=await fetch('http://127.0.0.1:55442/delivery_areas?select=id',{headers:{authorization:`Bearer ${owner!.access_token}`}});assert([401,403].includes(direct.status));
});
