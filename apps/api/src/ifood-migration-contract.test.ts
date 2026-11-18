import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';

const root=resolve(__dirname,'../../..');
const migration=readFileSync(resolve(root,'supabase/migrations/20261117180000_mvp11_1_ifood_pending_bindings.sql'),'utf8');
const runner=readFileSync(resolve(root,'scripts/postgis/verify-mvp11-1-ifood-bindings.cjs'),'utf8');

// Static contract tests ONLY. They do not parse/execute PL/pgSQL or prove DB concurrency.
test('iFood #34 static: existing financial migration #33 bytes remain unchanged',()=>{
  const previous=readFileSync(resolve(root,'supabase/migrations/20261117055214_mvp10_4_canonical_statement_financials.sql'));
  assert.equal(createHash('sha256').update(previous).digest('hex').toUpperCase(),'A0A49F79F3D045EC310937250C329D25DD7C969147B3EE312191A747CDBF7F41');
});

test('iFood #34 static: no financial writes/backfill/destructive table replacement and fail-closed activation',()=>{
  assert.doesNotMatch(migration,/\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+public\.(?:orders|payment_records|payment_events|marketplace_\w+)/i);
  assert.doesNotMatch(migration,/DROP\s+(?:TABLE|COLUMN|CONSTRAINT)|TRUNCATE\s+TABLE/i);
  assert.match(migration,/NOT enabled AND status <> 'connected'/);
  assert.match(migration,/AND oauth_access_token_enc IS NULL AND oauth_refresh_token_enc IS NULL/);
  assert.match(migration,/integration_ifood_active_merchant_unique/);
  assert.match(migration,/WHERE provider='ifood'.*\(enabled OR status='connected'\)/);
});

test('iFood #34 static: scoped authority, store/merchant locks and CAS before mutation',()=>{
  assert.match(migration,/tm\.tenant_id=p_tenant AND tm\.user_id=p_actor AND tm\.status='active'/);
  assert.match(migration,/s\.tenant_id=tm\.tenant_id AND s\.id=p_store/);
  assert.match(migration,/sm\.store_id=p_store AND sm\.user_id=p_actor AND sm\.status='active'/);
  assert.match(migration,/ARRAY\['integrations','orders'\]/);
  assert.match(migration,/ifood:store:/);assert.match(migration,/ifood:merchant:/);
  assert.ok(migration.indexOf("RAISE EXCEPTION 'ifood_stale_version'")<migration.indexOf('INSERT INTO public.integration_connections'));
  assert.match(migration,/IF NOT FOUND THEN RAISE EXCEPTION 'ifood_persistence_failed'/);
});

test('iFood #34 static: receipt/audit and current state replay are atomic and contain no raw provider response',()=>{
  assert.match(migration,/CREATE UNIQUE INDEX integration_ifood_operation_unique/);
  assert.match(migration,/details->>'intentHash' IS DISTINCT FROM v_hash/);
  assert.match(migration,/'state',private\.ifood_connection_state\(c\),'replayed',true/);
  assert.match(migration,/INSERT INTO public.integration_audit_logs/);
  assert.match(migration,/ifood_audit_immutable/);
  assert.doesNotMatch(migration,/'(?:clientSecret|accessToken|refreshToken|rawPayload)'/);
  assert.equal((migration.match(/\$\$/g)??[]).length%2,0);
});

test('iFood #34 static: denial is isolated to its exact merchant/generation and lifecycle commands fence rechecks',()=>{
  assert.match(migration,/p_action='deny' AND \(c\.id IS NULL OR c\.external_store_id IS DISTINCT FROM p_merchant_id::text/);
  assert.match(migration,/'ifood\.connection\.deny'/);
  assert.match(migration,/WHEN 'request' THEN[\s\S]*?v_changed := true;/);
  assert.match(migration,/WHEN 'disconnect' THEN[\s\S]*?v_changed := true;/);
});

test('iFood #34 static: execution restricted to service role and historical RLS not relaxed',()=>{
  assert.match(migration,/REVOKE ALL ON FUNCTION public\.ifood_connection_command[^;]+FROM PUBLIC,anon,authenticated;/);
  assert.match(migration,/GRANT EXECUTE ON FUNCTION public\.ifood_connection_command[^;]+TO service_role;/);
  assert.doesNotMatch(migration,/DISABLE ROW LEVEL SECURITY|CREATE POLICY|TO authenticated|TO anon/);
  assert.match(migration,/REVOKE TRUNCATE ON public\.integration_audit_logs FROM service_role/);
});

test('iFood #34 static: prepared PostgreSQL runner is explicitly gated before Docker and cannot target remote database',()=>{
  assert.ok(runner.indexOf("MVP11_1_ALLOW_DISPOSABLE_MIGRATIONS!=='explicitly-authorized'")<runner.indexOf("execFileSync('docker'"));
  assert.match(runner,/process\.env\.DOCKER_HOST\|\|process\.env\.DOCKER_CONTEXT/);
  assert.match(runner,/'network','create','--internal'/);
  assert.doesNotMatch(runner,/SUPABASE_DB_URL|DATABASE_URL|apps\/api\/\.env/);
  assert.match(runner,/saas-mvp111-ifood-test-/);
});
