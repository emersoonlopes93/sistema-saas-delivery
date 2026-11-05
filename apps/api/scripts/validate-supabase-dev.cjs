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
  const headers = { 'Content-Type': 'application/json', ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}), ...(tenantId ? { 'x-tenant-id': tenantId } : {}), ...(options.headers || {}) };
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
  const catalog = (index, path, method = 'GET', body, store = organizations[index].store.id) => api(`/catalog${path}`, users[index].token, organizations[index].tenant.id, { method, headers: { 'x-store-id': store }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const categoryBody = { name: 'Categoria Teste', slug: `catalogo-${token}` };
  const categories = [];
  for (const i of [0, 1]) {
    const created = await catalog(i, '/categories', 'POST', categoryBody);
    assert.equal(created.status, 201); categories.push(created.data);
  }
  const product = await catalog(0, '/products', 'POST', { name: 'Produto Teste', category_id: categories[0].id, status: 'active' });
  assert.equal(product.status, 201);
  assert.equal((await catalog(0, '/products', 'POST', { name: 'Produto Cruzado', category_id: categories[1].id })).status, 400);
  assert.equal((await catalog(1, `/products/${product.data.id}`)).status, 404);
  assert.equal((await catalog(1, `/products/${product.data.id}`, 'PUT', { name: 'Tentativa Indevida', category_id: categories[1].id })).status, 404);
  assert.equal((await catalog(0, '/categories', 'GET', undefined, organizations[1].store.id)).status, 403);
  const direct = await users[1].client.from('catalog_products').select('*').eq('id', product.data.id);
  assert.ok(direct.error); // Data API access is deliberately denied for ordinary roles.
  ok('catalog tenant and store isolation through API and direct Data API');
  const variant = await catalog(0, `/products/${product.data.id}/variants`, 'POST', { name: 'Grande', price_cents: 1000 });
  assert.equal(variant.status, 201);
  const group = await catalog(0, '/modifier-groups', 'POST', { name: 'Adicionais', min_quantity: 1, max_quantity: 3, free_quantity: 1, max_per_option: 3 });
  assert.equal(group.status, 201);
  const foreignGroup = await catalog(1, '/modifier-groups', 'POST', { name: 'Outro Grupo', min_quantity: 0, max_quantity: 2, free_quantity: 0, max_per_option: 2 });
  assert.equal(foreignGroup.status, 201);
  assert.equal((await catalog(0, `/products/${product.data.id}/modifier-groups/${foreignGroup.data.id}`, 'POST')).status, 400);
  assert.equal((await catalog(0, `/products/${product.data.id}/modifier-groups/${group.data.id}`, 'POST')).status, 201);
  const option = await catalog(0, `/modifier-groups/${group.data.id}/options`, 'POST', { name: 'Extra', price_cents: 250 });
  assert.equal(option.status, 201);
  assert.equal((await catalog(0, `/products/${product.data.id}/variants/${variant.data.id}/availability`, 'PUT', { available: true, price_override_cents: 1200 })).status, 200);
  const price = await catalog(0, `/products/${product.data.id}/price`, 'POST', { variantId: variant.data.id, selections: [{ optionId: option.data.id, quantity: 2 }] });
  assert.equal(price.status, 201); assert.equal(price.data.totalCents, 1450);
  assert.equal((await catalog(0, `/products/${product.data.id}/price`, 'POST', { variantId: variant.data.id, selections: [] })).status, 400);
  assert.equal((await catalog(0, `/products/${product.data.id}/price`, 'POST', { variantId: variant.data.id, selections: [{ optionId: option.data.id, quantity: 4 }] })).status, 400);
  ok('catalog persisted variants, group limits, free unit and store price');
  const form = new FormData();
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/a9sAAAAASUVORK5CYII=', 'base64');
  form.append('image', new Blob([png], { type: 'image/png' }), 'teste.png');
  const upload = await fetch(`http://localhost:3001/api/catalog/products/${product.data.id}/image`, { method: 'POST', headers: { Authorization: `Bearer ${users[0].token}`, 'x-tenant-id': organizations[0].tenant.id, 'x-store-id': organizations[0].store.id }, body: form });
  assert.equal(upload.status, 201);
  const image = await catalog(0, `/products/${product.data.id}/image`); assert.equal(image.status, 200); assert.ok(image.data.url);
  assert.equal((await catalog(1, `/products/${product.data.id}/image`)).status, 404);
  const badForm = new FormData(); badForm.append('image', new Blob(['not an image'], { type: 'image/png' }), 'teste.png');
  const badUpload = await fetch(`http://localhost:3001/api/catalog/products/${product.data.id}/image`, { method: 'POST', headers: { Authorization: `Bearer ${users[0].token}`, 'x-tenant-id': organizations[0].tenant.id, 'x-store-id': organizations[0].store.id }, body: badForm });
  assert.equal(badUpload.status, 400);
  const removed = await catalog(0, `/products/${product.data.id}/image`, 'DELETE'); assert.equal(removed.status, 200); assert.equal(removed.data.cleanupPending, false);
  assert.equal((await catalog(0, `/products/${product.data.id}/image`)).data.url, null);
  ok('private image upload, foreign access rejection, content validation and removal');
  const cashierRole = await admin.from('roles').select('id').eq('code', 'cashier').single(); assert.ifError(cashierRole.error);
  const changeRole = await admin.from('tenant_memberships').update({ role_id: cashierRole.data.id }).eq('tenant_id', organizations[1].tenant.id).eq('user_id', users[1].id); assert.ifError(changeRole.error);
  assert.equal((await catalog(1, '/categories')).status, 200);
  assert.equal((await catalog(1, '/categories', 'POST', { name: 'Não autorizado', slug: 'nao-autorizado' })).status, 403);
  ok('catalog read-only role cannot create categories');
  const renewed = await users[0].client.auth.refreshSession(); assert.ifError(renewed.error); assert.ok(renewed.data.session?.access_token);
  ok('session refresh');
  const logout = await users[0].client.auth.signOut(); assert.ifError(logout.error);
  const session = await users[0].client.auth.getSession(); assert.equal(session.data.session, null);
  ok('logout clears client session');
  console.log(`RESULT passed=${results.length}; email_confirmation=NOT_TESTED; password_recovery=NOT_TESTED`);
})().catch((error) => { console.error(`FAIL ${error.message}`); process.exitCode = 1; });
