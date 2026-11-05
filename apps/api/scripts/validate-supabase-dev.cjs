// Explicitly run against the confirmed development project only. Creates two isolated test accounts.
const fs = require('node:fs');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { createClient } = require('@supabase/supabase-js');

const vars = {};
for (const line of fs.readFileSync('.env', 'utf8').split(/\r?\n/)) {
  const index = line.indexOf('=');
  if (index > 0) vars[line.slice(0, index).trim()] = line.slice(index + 1).trim().replace(/^["']|["']$/g, '');
}
if (new URL(vars.SUPABASE_URL).hostname !== 'zuysaglsyixtxszmrlex.supabase.co') throw Error('Unexpected Supabase project');
const opts = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(vars.SUPABASE_URL, vars.SUPABASE_SECRET_KEY, opts);
const token = crypto.randomBytes(6).toString('hex');
const password = `${crypto.randomBytes(24).toString('base64url')}aA1!`;
const results = [];
function ok(name) { results.push(name); console.log(`PASS ${name}`); }
async function api(path, accessToken, tenantId, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}), ...(tenantId ? { 'x-tenant-id': tenantId } : {}) };
  const res = await fetch(`http://localhost:3001/api${path}`, { ...options, headers });
  return { status: res.status, data: await res.json().catch(() => null) };
}

(async () => {
  const users = [];
  for (const n of [1, 2]) {
    const email = `fase011-${token}-${n}@example.invalid`;
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: `Teste Isolamento ${n}` } });
    if (error) throw new Error(`create_test_user_${n}: ${error.status} ${error.code}`);
    const client = createClient(vars.SUPABASE_URL, vars.SUPABASE_PUBLISHABLE_KEY, opts);
    const login = await client.auth.signInWithPassword({ email, password });
    if (login.error) throw new Error(`login_${n}: ${login.error.status} ${login.error.code}`);
    users.push({ client, id: data.user.id, token: login.data.session.access_token });
  }
  ok('two test users created by admin and logged in with normal sessions (email confirmation bypassed)');
  const invalid = await createClient(vars.SUPABASE_URL, vars.SUPABASE_PUBLISHABLE_KEY, opts).auth.signInWithPassword({ email: `fase011-${token}-1@example.invalid`, password: 'wrong-password' });
  assert.ok(invalid.error); ok('invalid login rejected');
  assert.equal((await api('/onboarding/user-tenants')).status, 401); ok('API rejects unauthenticated requests');

  const organizations = [];
  for (const [index, user] of users.entries()) {
    const body = JSON.stringify({ tenant: { name: `Empresa Teste ${index + 1}`, slug: `fase011-${token}-${index + 1}` }, store: { name: 'Matriz Teste', slug: 'matriz', phone: '11999999999', address: { city: 'Teste', state: 'SP' } } });
    const requests = index === 0 ? 4 : 1;
    const attempts = await Promise.all(Array.from({ length: requests }, () => api('/onboarding', user.token, undefined, { method: 'POST', body })));
    if (!attempts.every((x) => x.status === 201 && x.data?.tenant?.id && x.data?.store?.id)) throw new Error(`onboarding_${index + 1}_statuses: ${attempts.map((x) => x.status).join(',')}`);
    assert.equal(new Set(attempts.map((x) => x.data.tenant.id)).size, 1);
    assert.equal(new Set(attempts.map((x) => x.data.store.id)).size, 1);
    const retry = await api('/onboarding', user.token, undefined, { method: 'POST', body });
    assert.equal(retry.status, 201); assert.equal(retry.data.tenant.id, attempts[0].data.tenant.id);
    organizations.push(attempts[0].data);
  }
  ok('two onboarding flows and concurrent + repeated submissions');
  for (const [index, user] of users.entries()) {
    const own = organizations[index]; const other = organizations[1 - index];
    assert.equal((await api('/tenants/current', user.token, own.tenant.id)).status, 200);
    assert.equal((await api('/tenants/current', user.token, other.tenant.id)).status, 403);
    const entitlements = await api('/entitlements', user.token, own.tenant.id);
    assert.equal(entitlements.status, 200);
    assert.equal(entitlements.data.tenantId, own.tenant.id);
    assert.equal(entitlements.data.planCode, 'starter');
    assert.ok(entitlements.data.activeModules.includes('core_saas'));
    assert.ok(!entitlements.data.activeModules.includes('finance'));
    assert.equal((await api('/entitlements', user.token, other.tenant.id)).status, 403);
    assert.equal((await api(`/stores/${other.store.id}`, user.token, own.tenant.id)).status, 404);
    const foreign = await user.client.from('tenants').select('id').eq('id', other.tenant.id);
    assert.ifError(foreign.error); assert.equal(foreign.data.length, 0);
    const foreignStore = await user.client.from('stores').select('id').eq('id', other.store.id);
    assert.ifError(foreignStore.error); assert.equal(foreignStore.data.length, 0);
    const write = await user.client.from('tenants').update({ name: 'Forbidden change' }).eq('id', other.tenant.id).select();
    assert.ifError(write.error); assert.equal(write.data.length, 0);
    const escalate = await user.client.from('tenant_memberships').update({ role_id: 'a0000000-0000-0000-0000-000000000001' }).eq('user_id', user.id).select();
    assert.ifError(escalate.error); assert.equal(escalate.data.length, 0);
  }
  ok('cross-tenant reads/writes, unauthorized store and privilege escalation blocked');
  ok('starter entitlements are scoped to the authenticated tenant');
  const renewed = await users[0].client.auth.refreshSession(); assert.ifError(renewed.error); assert.ok(renewed.data.session?.access_token);
  ok('session refresh');
  const logout = await users[0].client.auth.signOut(); assert.ifError(logout.error);
  const session = await users[0].client.auth.getSession(); assert.equal(session.data.session, null);
  ok('logout clears client session');
  console.log(`RESULT passed=${results.length}; email_confirmation=NOT_TESTED; password_recovery=NOT_TESTED`);
})().catch((error) => { console.error(`FAIL ${error.message}`); process.exitCode = 1; });
