// Disposable end-to-end geographic harness. No Supabase DEV environment is read.
const {execFileSync,spawn,spawnSync}=require('node:child_process');
const crypto=require('node:crypto'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const root=path.resolve(__dirname,'../..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'saas-geo-harness-'));
const network='saas-03c4-test-internal',db='saas-03c4-test-db',mail='saas-03c4-test-mail',auth='saas-03c4-test-auth',rest='saas-03c4-test-rest',commercialRest='saas-03c4-test-commercial-rest';
const isP2Auth=process.env.P2_AUTH_E2E==='1';
const secret=crypto.randomBytes(32).toString('hex'),password=crypto.randomBytes(20).toString('hex');
const base64=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
const jwt=role=>{const h=base64({alg:'HS256',typ:'JWT'}),p=base64({role,iss:'supabase',iat:Math.floor(Date.now()/1000),exp:Math.floor(Date.now()/1000)+7200});return `${h}.${p}.${crypto.createHmac('sha256',secret).update(`${h}.${p}`).digest('base64url')}`};
const anon=jwt('anon'),service=jwt('service_role');let server;const created=[];let networkCreated=false;
const run=(cmd,args,opt={})=>{try{return execFileSync(cmd,args,{cwd:root,encoding:'utf8',stdio:['pipe','pipe','pipe'],...opt})}catch(error){const detail=String(error.stderr||'').split(password).join('[redacted]').split(secret).join('[redacted]').slice(-600);throw Error(`${cmd} ${args[0]||''} failed in isolated harness${detail?`: ${detail}`:''}`)}};
const docker=(...args)=>run('docker',args).trim();
// Never inherit a Cloud/DEV connection from a developer shell or .env process.
// Explicit harness values are layered back below and point only to loopback services.
const localEnvironment=(overrides={})=>{const value={...process.env};for(const key of Object.keys(value))if(/^(SUPABASE_|NEXT_PUBLIC_SUPABASE_|DATABASE_URL$|CONNECTED_FIXTURE_|GEO_|P2_|P3A_|P3B_|P3C_|E2E_03C5A_|E2E_03C6_|SMTP_|TEAM_INVITE_)/.test(key))delete value[key];return {...value,...overrides}};
const sql=(database,statement)=>run('docker',['exec','-i',db,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','supabase_admin','-d',database],{input:statement});
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function ready(check,label){for(let i=0;i<90;i++){try{if(await check())return;}catch{}await wait(500)}throw Error(`${label} not ready`)}
function envFile(name,vars){const file=path.join(tmp,name);fs.writeFileSync(file,Object.entries(vars).map(([k,v])=>`${k}=${v}`).join('\n')+'\n',{mode:0o600});return file;}
function command(command,args,env){const r=spawnSync(command,args,{cwd:root,stdio:'inherit',env:localEnvironment(env),shell:false});if(r.status!==0)throw Error(`${command} failed (${r.status})`)}
(async()=>{try{
  if(process.env.GEO_ONLY==='1'&&process.env.GEO_CHECKOUT_ONLY==='1')throw Error('Choose only one subset');
  for(const name of [db,mail,auth,rest,commercialRest])if(docker('ps','-aq','--filter',`name=^/${name}$`))throw Error(`Container ${name} already exists`);
  if(docker('network','ls','-q','--filter',`name=^${network}$`))throw Error('Harness network already exists');
  docker('network','create','--internal',network);networkCreated=true;
  if(docker('network','inspect','--format','{{.Internal}}',network)!=='true')throw Error('Harness network is not internal');
  docker('run','-d','--name',db,'--network',network,'--memory','1g','--tmpfs','/var/lib/postgresql/data:rw,size=512m','-e',`POSTGRES_PASSWORD=${password}`,'supabase/postgres:17.11.0.011');created.push(db);
  await ready(()=>{try{return docker('exec',db,'cat','/proc/1/comm')==='.postgres-wrapp'&&docker('exec',db,'pg_isready','-U','supabase_admin','-d','postgres').includes('accepting connections')}catch{return false}},'PostgreSQL');
  if(isP2Auth){
    docker('run','-d','--name',mail,'--network',network,'-p','127.0.0.1:55445:8025','-p','127.0.0.1:55446:1025','axllent/mailpit:latest');created.push(mail);docker('network','connect','bridge',mail);
    await ready(async()=>{const r=await fetch('http://127.0.0.1:55445/api/v1/messages');return r.ok},'Mailpit');
    docker('exec',db,'psql','-X','-v','ON_ERROR_STOP=1','-U','supabase_admin','-d','template1','-c','CREATE DATABASE saas_03c4_commercial TEMPLATE template0');
    const authSchema=run('docker',['exec',db,'pg_dump','-s','-U','supabase_admin','-n','auth','postgres']);sql('saas_03c4_commercial',authSchema);
    sql('saas_03c4_commercial',`ALTER ROLE supabase_auth_admin PASSWORD '${password}'; CREATE ROLE geo_harness_authenticator LOGIN NOINHERIT PASSWORD '${password}'; GRANT anon,authenticated,service_role TO geo_harness_authenticator;`);
    sql('saas_03c4_commercial','CREATE SCHEMA storage; CREATE TABLE storage.buckets (id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]); CREATE SCHEMA extensions; ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON TABLES TO service_role;');
    for(const name of fs.readdirSync(path.join(root,'supabase/migrations')).filter(n=>n.endsWith('.sql')).sort())sql('saas_03c4_commercial',fs.readFileSync(path.join(root,'supabase/migrations',name),'utf8'));
    const activeIdem=path.join(root,'supabase/migrations/20261109234459_delivery_area_creation_idempotency.sql');
    if(!fs.existsSync(activeIdem))sql('saas_03c4_commercial',fs.readFileSync(path.join(root,'supabase/migrations/proposals/20261109234459_delivery_area_creation_idempotency.sql'),'utf8'));
    sql('saas_03c4_commercial',fs.readFileSync(path.join(__dirname,'commercial-p1-local-grants.sql'),'utf8'));
    const authEnv=envFile('auth.env',{GOTRUE_API_HOST:'0.0.0.0',GOTRUE_API_PORT:'9999',API_EXTERNAL_URL:'http://127.0.0.1:55441',GOTRUE_DB_DRIVER:'postgres',GOTRUE_DB_DATABASE_URL:`postgres://supabase_auth_admin:${password}@${db}:5432/saas_03c4_commercial`,GOTRUE_SITE_URL:'http://localhost:3000',GOTRUE_URI_ALLOW_LIST:'http://localhost:3000/**',GOTRUE_JWT_SECRET:secret,GOTRUE_JWT_AUD:'authenticated',GOTRUE_JWT_DEFAULT_GROUP_NAME:'authenticated',GOTRUE_EXTERNAL_EMAIL_ENABLED:'true',GOTRUE_MAILER_AUTOCONFIRM:'false',GOTRUE_SMTP_HOST:mail,GOTRUE_SMTP_PORT:'1025',GOTRUE_SMTP_ADMIN_EMAIL:'noreply@example.invalid',GOTRUE_SMTP_SENDER_NAME:'Sistema SaaS Delivery',GOTRUE_SMTP_MAX_FREQUENCY:'1s',GOTRUE_RATE_LIMIT_EMAIL_SENT:'60',GOTRUE_DISABLE_SIGNUP:'false'});
    docker('run','-d','--name',auth,'--network',network,'--env-file',authEnv,'-p','127.0.0.1:55441:9999','supabase/gotrue:v2.197.0');created.push(auth);docker('network','connect','bridge',auth);
    await ready(async()=>{const r=await fetch('http://127.0.0.1:55441/health');return r.ok},'GoTrue');
    const commercialEnv=envFile('commercial-rest.env',{PGRST_DB_URI:`postgres://geo_harness_authenticator:${password}@${db}:5432/saas_03c4_commercial`,PGRST_DB_SCHEMAS:'public',PGRST_DB_ANON_ROLE:'anon',PGRST_JWT_SECRET:secret});
    docker('run','-d','--name',commercialRest,'--network',network,'--env-file',commercialEnv,'-p','127.0.0.1:55444:3000','postgrest/postgrest:v14.18');created.push(commercialRest);docker('network','connect','bridge',commercialRest);
    await ready(async()=>{const r=await fetch('http://127.0.0.1:55444/');return r.ok},'Commercial PostgREST');
    const users=[];for(const role of ['owner','attendant','second-owner']){const email=`${role}-${crypto.randomBytes(4).toString('hex')}@example.invalid`,pw=crypto.randomBytes(20).toString('hex');const response=await fetch('http://127.0.0.1:55441/admin/users',{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${service}`},body:JSON.stringify({email,password:pw,email_confirm:true})});if(!response.ok)throw Error(`Admin user seed failed (${response.status})`);const body=await response.json();const id=body.user?.id||body.id;if(!id)throw Error('Seeded user ID missing');users.push({email,password:pw,id});}
    const userFile=path.join(tmp,'users.json');fs.writeFileSync(userFile,JSON.stringify(users),{mode:0o600});
    const p2Options={GEO_HARNESS:'1',GEO_ANON:anon,GEO_SERVICE:service,GEO_COMMERCIAL:'1',GEO_REST_PORT:'55444',MVP_P1_USERS_FILE:userFile,P2_MAILPIT_URL:'http://127.0.0.1:55445',GEO_GOTRUE_DIRECT_URL:'http://127.0.0.1:55441',NEXT_PUBLIC_SUPABASE_URL:'http://127.0.0.1:55443',NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:anon,NEXT_PUBLIC_API_URL:'http://127.0.0.1:3001/api',SMTP_HOST:'127.0.0.1',SMTP_PORT:'55446',SMTP_FROM:'noreply@example.invalid',TEAM_INVITE_BASE_URL:'http://localhost:3000',INTEGRATIONS_ENCRYPTION_KEY:crypto.randomBytes(32).toString('hex'),...(process.env.E2E_03C5A_GEO_CHECKOUT==='1'?{GEO_HARNESS_DETERMINISTIC_GEOCODER:'1',GEOAPIFY_API_KEY:'geoapify-harness-test-key-secret-03c5b',GEOAPIFY_BASE_URL:'http://127.0.0.1:55443',GEOAPIFY_TIMEOUT_MS:'400'}:{})};
    const pwConfig=process.env.E2E_MVP12_HOURS==='1'?'playwright.mvp12-hours.config.cjs':process.env.E2E_MVP10_INTEGRATIONS==='1'?'playwright.mvp10-integrations.config.cjs':process.env.E2E_MVP09_MARKETING==='1'?'playwright.mvp09-marketing.config.cjs':process.env.E2E_MVP08_FINANCE==='1'?'playwright.mvp08-finance.config.cjs':process.env.E2E_MVP07_INVENTORY==='1'?'playwright.mvp07-inventory.config.cjs':process.env.E2E_MVP06_POS_KDS==='1'?'playwright.mvp06-pos-kds.config.cjs':process.env.E2E_MVP05_PAYMENTS_CASH==='1'?'playwright.mvp05-payments-cash.config.cjs':process.env.E2E_MVP04_CUSTOMERS==='1'?'playwright.mvp04-customers-local.config.cjs':process.env.E2E_03C6_DASHBOARD==='1'?'playwright.03c6-dashboard-local.config.cjs':process.env.E2E_03C5A_GEO_CHECKOUT==='1'?'playwright.03c5a-geographic-checkout.config.cjs':process.env.P3C_TRACKING_E2E==='1'?'playwright.p3c-tracking-local.config.cjs':process.env.P3B_DELIVERIES_E2E==='1'?'playwright.p3b-deliveries-local.config.cjs':process.env.P3A_TEAM_E2E==='1'?'playwright.p3a-team-local.config.cjs':'playwright.p2-auth-local.config.cjs';
    server=spawn(process.execPath,[path.join(__dirname,'geo-harness-server.cjs')],{cwd:root,env:localEnvironment(p2Options),stdio:'inherit'});
    await ready(async()=>{try{return (await fetch('http://127.0.0.1:3001/api/delivery-areas')).status===401}catch{return false}},'Commercial Nest');
    command(process.execPath,[path.join(root,'node_modules/@playwright/test/cli.js'),'test','--config',pwConfig],p2Options);
    console.log('P2_AUTH_LOCAL_E2E_EXIT_CODE=0');
    return;
  }
  docker('exec',db,'psql','-X','-v','ON_ERROR_STOP=1','-U','supabase_admin','-d','template1','-c','CREATE DATABASE saas_delivery_geo_real TEMPLATE template0');
  const authSchema=run('docker',['exec',db,'pg_dump','-s','-U','supabase_admin','-n','auth','postgres']);sql('saas_delivery_geo_real',authSchema);
  sql('saas_delivery_geo_real',`ALTER ROLE supabase_auth_admin PASSWORD '${password}'; CREATE ROLE geo_harness_authenticator LOGIN NOINHERIT PASSWORD '${password}'; GRANT anon,authenticated,service_role TO geo_harness_authenticator;`);
  const authEnv=envFile('auth.env',{GOTRUE_API_HOST:'0.0.0.0',GOTRUE_API_PORT:'9999',API_EXTERNAL_URL:'http://127.0.0.1:55441',GOTRUE_DB_DRIVER:'postgres',GOTRUE_DB_DATABASE_URL:`postgres://supabase_auth_admin:${password}@${db}:5432/saas_delivery_geo_real`,GOTRUE_SITE_URL:'http://localhost:3000',GOTRUE_JWT_SECRET:secret,GOTRUE_JWT_AUD:'authenticated',GOTRUE_JWT_DEFAULT_GROUP_NAME:'authenticated',GOTRUE_EXTERNAL_EMAIL_ENABLED:'true',GOTRUE_MAILER_AUTOCONFIRM:'true',GOTRUE_DISABLE_SIGNUP:'false'});
  // Docker Desktop needs bridge only to publish the explicit loopback port; all
  // harness URLs and generated credentials remain local and ephemeral.
  docker('run','-d','--name',auth,'--network',network,'--env-file',authEnv,'-p','127.0.0.1:55441:9999','supabase/gotrue:v2.197.0');created.push(auth);docker('network','connect','bridge',auth);
  await ready(async()=>{const r=await fetch('http://127.0.0.1:55441/health');return r.ok},'GoTrue');
  const users=[];for(const role of ['owner','attendant','second-owner']){const email=`${role}-${crypto.randomBytes(4).toString('hex')}@example.invalid`,pw=crypto.randomBytes(20).toString('hex');const response=await fetch('http://127.0.0.1:55441/signup',{method:'POST',headers:{'content-type':'application/json',apikey:anon},body:JSON.stringify({email,password:pw})});if(!response.ok)throw Error(`Synthetic signup failed (${response.status})`);const body=await response.json();const id=body.user?.id||body.id;if(!id)throw Error('Synthetic user ID missing');users.push({email,password:pw,id});}
  let fixture=fs.readFileSync(path.join(__dirname,'http-fixture.sql'),'utf8').replace("current_database() IS DISTINCT FROM 'saas_delivery_geo_http'","current_database() IS DISTINCT FROM 'saas_delivery_geo_real'").replace('CREATE SCHEMA auth;','').replace('CREATE TABLE auth.users(id uuid PRIMARY KEY,email text);','').replace(/INSERT INTO auth\.users VALUES[^;]*;/,'').replaceAll('10000000-0000-4000-8000-000000000001',users[0].id).replaceAll('10000000-0000-4000-8000-000000000002',users[1].id);
  sql('saas_delivery_geo_real',fixture);
  // The geographic fixture predates the operational identity guards. Provide
  // their minimum isolated equivalents; this is not a production migration.
  sql('saas_delivery_geo_real', `
    CREATE TABLE public.platform_users(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL,status text NOT NULL);
    CREATE FUNCTION public.is_operational_user_eligible(p_auth_user_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$ SELECT EXISTS(SELECT 1 FROM auth.users WHERE id=p_auth_user_id) AND NOT EXISTS(SELECT 1 FROM public.platform_users WHERE user_id=p_auth_user_id AND status<>'revoked') $$;
    CREATE FUNCTION public.is_web_push_session_active(p_user_id uuid,p_auth_session_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$ SELECT EXISTS(SELECT 1 FROM auth.sessions WHERE id=p_auth_session_id AND user_id=p_user_id AND (not_after IS NULL OR not_after>now())) $$;
    GRANT SELECT ON public.platform_users TO service_role;
    GRANT EXECUTE ON FUNCTION public.is_operational_user_eligible(uuid),public.is_web_push_session_active(uuid,uuid) TO service_role;
  `);
  sql('saas_delivery_geo_real',`INSERT INTO public.tenant_memberships(id,tenant_id,user_id,role_id,status) VALUES('50000000-0000-4000-8000-000000000009','20000000-0000-4000-8000-000000000001','${users[2].id}','40000000-0000-4000-8000-000000000001','active')`);
  sql('saas_delivery_geo_real',`INSERT INTO public.tenants VALUES ('20000000-0000-4000-8000-000000000004','Second isolated tenant','second','active'); INSERT INTO public.stores(id,tenant_id,name,slug,status) VALUES ('30000000-0000-4000-8000-000000000005','20000000-0000-4000-8000-000000000004','Other tenant store','other','active'); INSERT INTO public.tenant_memberships VALUES ('50000000-0000-4000-8000-000000000010','20000000-0000-4000-8000-000000000004','${users[0].id}','40000000-0000-4000-8000-000000000001','active'); INSERT INTO public.subscriptions VALUES ('a0000000-0000-4000-8000-000000000004','20000000-0000-4000-8000-000000000004','80000000-0000-4000-8000-000000000001','active');`);
  sql('saas_delivery_geo_real', `
    CREATE TABLE public.plan_versions(id uuid PRIMARY KEY,module_keys jsonb);
    ALTER TABLE public.subscriptions ADD COLUMN trial_ends_at timestamptz, ADD COLUMN grace_ends_at timestamptz, ADD COLUMN created_at timestamptz DEFAULT now(), ADD COLUMN plan_version_id uuid REFERENCES public.plan_versions(id);
    CREATE TABLE public.subscription_addons(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),subscription_id uuid REFERENCES public.subscriptions(id),module_key text,status text);
    GRANT SELECT ON public.plan_versions,public.subscription_addons TO service_role;
  `);
  sql('saas_delivery_geo_real',`ALTER TABLE public.roles ADD COLUMN name text; UPDATE public.roles SET name=code; ALTER TABLE public.stores ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(); GRANT USAGE ON SCHEMA public TO authenticated; GRANT SELECT ON public.roles,public.tenants,public.stores,public.tenant_memberships TO authenticated; ALTER TABLE public.tenant_memberships ENABLE ROW LEVEL SECURITY; ALTER TABLE public.tenants ENABLE ROW LEVEL SECURITY; ALTER TABLE public.stores ENABLE ROW LEVEL SECURITY; CREATE POLICY test_membership ON public.tenant_memberships FOR SELECT TO authenticated USING(user_id=auth.uid()); CREATE POLICY test_tenants ON public.tenants FOR SELECT TO authenticated USING(EXISTS(SELECT 1 FROM public.tenant_memberships m WHERE m.tenant_id=tenants.id AND m.user_id=auth.uid())); CREATE POLICY test_stores ON public.stores FOR SELECT TO authenticated USING(EXISTS(SELECT 1 FROM public.tenant_memberships m WHERE m.tenant_id=stores.tenant_id AND m.user_id=auth.uid()));`);
  // Match the current entitlement read contract while keeping this fixture local.
  sql('saas_delivery_geo_real', `
    ALTER TABLE public.plans ADD COLUMN name text;
    ALTER TABLE public.plan_versions ADD COLUMN version integer, ADD COLUMN limits jsonb;
    ALTER TABLE public.subscriptions ADD COLUMN current_period_end timestamptz, ADD COLUMN custom_limits jsonb;
  `);
  sql('saas_delivery_geo_real',fs.readFileSync(path.join(root,'supabase/migrations/20261109055653_geographic_delivery_areas.sql'),'utf8'));
  const geographicCheckoutSql=fs.readFileSync(path.join(root,'supabase/migrations/20261112120000_geographic_checkout_foundation.sql'),'utf8');
  const evaluatorStart=geographicCheckoutSql.indexOf('CREATE OR REPLACE FUNCTION public.evaluate_delivery_coverage_point(');
  const evaluatorEnd=geographicCheckoutSql.indexOf('CREATE OR REPLACE FUNCTION public.create_delivery_quote(');
  if(evaluatorStart<0||evaluatorEnd<=evaluatorStart)throw Error('Geographic evaluator definition missing');
  sql('saas_delivery_geo_real',geographicCheckoutSql.slice(evaluatorStart,evaluatorEnd));
  const activeIdempotencyMigration=path.join(root,'supabase/migrations/20261109234459_delivery_area_creation_idempotency.sql');
  const idempotencyMigration=fs.existsSync(activeIdempotencyMigration)?activeIdempotencyMigration:path.join(root,'supabase/migrations/proposals/20261109234459_delivery_area_creation_idempotency.sql');
  sql('saas_delivery_geo_real',fs.readFileSync(idempotencyMigration,'utf8'));
  sql('saas_delivery_geo_real',fs.readFileSync(path.join(__dirname,'idempotency-security.sql'),'utf8'));console.log('IDEMPOTENCY_SECURITY_PASS');
  const restEnv=envFile('rest.env',{PGRST_DB_URI:`postgres://geo_harness_authenticator:${password}@${db}:5432/saas_delivery_geo_real`,PGRST_DB_SCHEMAS:'public',PGRST_DB_ANON_ROLE:'anon',PGRST_JWT_SECRET:secret});
  docker('run','-d','--name',rest,'--network',network,'--env-file',restEnv,'-p','127.0.0.1:55442:3000','postgrest/postgrest:v14.18');created.push(rest);docker('network','connect','bridge',rest);
  await ready(async()=>{const r=await fetch('http://127.0.0.1:55442/');return r.ok},'PostgREST');
  const userFile=path.join(tmp,'users.json');fs.writeFileSync(userFile,JSON.stringify(users),{mode:0o600});
  const env={GEO_HARNESS:'1',GEO_ANON:anon,GEO_SERVICE:service,GEO_REAL_USERS_FILE:userFile,GEO_ISOLATED_JWT:service,GEO_ISOLATED_ANON_JWT:anon,GEO_ISOLATED_TEST:'1',GEO_ISOLATED_REST_PORT:'55442',GEO_OWNER_ID:users[0].id,GEO_ATTENDANT_ID:users[1].id,NEXT_PUBLIC_SUPABASE_URL:'http://127.0.0.1:55443',NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:anon,NEXT_PUBLIC_API_URL:'http://127.0.0.1:3001/api'};
  server=spawn(process.execPath,[path.join(__dirname,'geo-harness-server.cjs')],{cwd:root,env:localEnvironment(env),stdio:'inherit'});
  await ready(async()=>{try{return (await fetch('http://127.0.0.1:3001/api/delivery-areas')).status===401}catch{return false}},'Nest');
  const signed=await fetch('http://127.0.0.1:55443/auth/v1/token?grant_type=password',{method:'POST',headers:{apikey:anon,'content-type':'application/json'},body:JSON.stringify({email:users[0].email,password:users[0].password})});if(!signed.ok)throw Error('Synthetic login failed');const session=await signed.json();const membership=await fetch('http://127.0.0.1:3001/api/onboarding/user-tenants',{headers:{authorization:`Bearer ${session.access_token}`}});const membershipData=await membership.json();if(!membership.ok||!Array.isArray(membershipData)||!membershipData.some(m=>m.tenantId==='20000000-0000-4000-8000-000000000001'))throw Error(`Synthetic tenant context failed: HTTP ${membership.status}, count ${Array.isArray(membershipData)?membershipData.length:'invalid'}`);
  if(process.env.GEO_CHECKOUT_ONLY!=='1'){
    command(process.execPath,['--test','apps/api/dist/delivery-areas-real-auth.test.js'],env);
    if(process.env.GEO_API_ONLY!=='1') command(process.execPath,[path.join(root,'node_modules/@playwright/test/cli.js'),'test','--config','playwright.geographic-real-auth.config.cjs'],env);
    command(process.execPath,['--test','apps/api/dist/delivery-area-idempotency.test.js'],env);
    command(process.execPath,['--test','apps/api/dist/delivery-areas-isolated.test.js'],env);
    console.log('GEOGRAPHIC_INTEGRATION_PASS');
  }else console.log('GEOGRAPHIC_INTEGRATION_SKIPPED=checkout-only');
  if(process.env.GEO_ONLY==='1'){console.log('GEO_REAL_INTEGRATED_EXIT_CODE=0; COMMERCIAL_SKIPPED=geo-only');return;}
  console.log('Preparing full commercial schema');
  docker('exec',db,'psql','-X','-v','ON_ERROR_STOP=1','-U','supabase_admin','-d','template1','-c','CREATE DATABASE saas_03c4_commercial TEMPLATE template0');
  // GoTrue upgrades auth.uid() to the current JWT claims format at startup.
  const currentAuthSchema=run('docker',['exec',db,'pg_dump','-s','-U','supabase_admin','-n','auth','saas_delivery_geo_real']);
  sql('saas_03c4_commercial',currentAuthSchema);
  // P1 clones only local GoTrue identities; the legacy checkout fixture creates its own fixed test identity.
  if(process.env.MVP_P1==='1'){
    const currentAuthUsers=run('docker',['exec',db,'pg_dump','--data-only','--inserts','-U','supabase_admin','-t','auth.users','saas_delivery_geo_real']);
    sql('saas_03c4_commercial',currentAuthUsers);
  }
  sql('saas_03c4_commercial','CREATE SCHEMA storage; CREATE TABLE storage.buckets (id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]); CREATE SCHEMA extensions; ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON TABLES TO service_role;');
  for(const name of fs.readdirSync(path.join(root,'supabase/migrations')).filter(n=>n.endsWith('.sql')).sort())sql('saas_03c4_commercial',fs.readFileSync(path.join(root,'supabase/migrations',name),'utf8'));
  if(!fs.existsSync(activeIdempotencyMigration))sql('saas_03c4_commercial',fs.readFileSync(idempotencyMigration,'utf8'));
  if(process.env.MVP_P1==='1')sql('saas_03c4_commercial',fs.readFileSync(path.join(__dirname,'commercial-p1-local-grants.sql'),'utf8'));
  if(process.env.MVP_P1!=='1')sql('saas_03c4_commercial',fs.readFileSync(path.join(__dirname,'checkout-http-fixture.sql'),'utf8').replaceAll('10000000-0000-4000-8000-000000000001',users[0].id));
  const commercialEnv=envFile('commercial-rest.env',{PGRST_DB_URI:`postgres://geo_harness_authenticator:${password}@${db}:5432/saas_03c4_commercial`,PGRST_DB_SCHEMAS:'public',PGRST_DB_ANON_ROLE:'anon',PGRST_JWT_SECRET:secret});
  docker('run','-d','--name',commercialRest,'--network',network,'--env-file',commercialEnv,'-p','127.0.0.1:55444:3000','postgrest/postgrest:v14.18');created.push(commercialRest);docker('network','connect','bridge',commercialRest);
  await ready(async()=>{const r=await fetch('http://127.0.0.1:55444/');return r.ok},'Commercial PostgREST');
  server.kill();await new Promise(resolve=>server.once('exit',resolve));
  const commercialOptions={...env,GEO_REST_PORT:'55444',GEO_COMMERCIAL:'1',MVP_P1_USERS_FILE:userFile};
  server=spawn(process.execPath,[path.join(__dirname,'geo-harness-server.cjs')],{cwd:root,env:localEnvironment(commercialOptions),stdio:'inherit'});
  await ready(async()=>{try{return (await fetch('http://127.0.0.1:3001/api/delivery-areas')).status===401}catch{return false}},'Commercial Nest');
  for(const table of ['tenants','stores','subscriptions','plans','plan_entitlements','modules','store_order_settings','delivery_zones']){const check=await fetch(`http://127.0.0.1:55444/${table}?select=*&limit=1`,{headers:{authorization:`Bearer ${service}`}});if(!check.ok){const body=await check.json().catch(()=>({}));throw Error(`Commercial table ${table}: HTTP ${check.status}, code ${body.code||'unknown'}`)}}
  if(process.env.MVP_P1==='1'){
    command(process.execPath,[path.join(root,'node_modules/@playwright/test/cli.js'),'test','--config','playwright.mvp-local.config.cjs'],commercialOptions);
    console.log('MVP_P1_COMMERCIAL_E2E_EXIT_CODE=0');
  }else{
    const checkoutCheck=await fetch('http://127.0.0.1:3001/api/public/menu/empresa-isolada/loja-a/checkout');if(!checkoutCheck.ok){const body=await checkoutCheck.json().catch(()=>({}));throw Error(`Commercial checkout preflight: HTTP ${checkoutCheck.status}, ${body.message||'unknown'}`)}
    const tenantCheck=await fetch('http://127.0.0.1:3001/api/onboarding/user-tenants',{headers:{authorization:`Bearer ${session.access_token}`}});const tenantData=await tenantCheck.json();if(!tenantCheck.ok||!Array.isArray(tenantData)||tenantData.length<1)throw Error(`Commercial user context: HTTP ${tenantCheck.status}, rows ${Array.isArray(tenantData)?tenantData.length:'error'}`);
    command(process.execPath,[path.join(root,'node_modules/@playwright/test/cli.js'),'test','--config','playwright.checkout-isolated.config.cjs'],commercialOptions);
    console.log('CHECKOUT_COMMERCIAL_E2E_EXIT_CODE=0');
  }
  if(process.env.GEO_CHECKOUT_ONLY!=='1')console.log('GEO_REAL_INTEGRATED_EXIT_CODE=0');
}catch(e){console.error('GEO_REAL_INTEGRATED_FAILED:',e.message);process.exitCode=1;}finally{
  if(server)server.kill();for(const name of created.reverse())try{docker('rm','-f',name)}catch{console.error(`Could not remove ${name}`);process.exitCode=1}if(networkCreated)try{docker('network','rm',network)}catch{console.error('Could not remove harness network');process.exitCode=1}if(path.dirname(tmp)===path.resolve(os.tmpdir())&&path.basename(tmp).startsWith('saas-geo-harness-'))fs.rmSync(tmp,{recursive:true,force:true});else{console.error('Temporary path verification failed');process.exitCode=1;}
}})();
