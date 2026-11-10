// Explicitly run against the confirmed development project only. Creates two isolated test accounts.
const fs = require('node:fs');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { createClient } = require('@supabase/supabase-js');
const { requireWriteConfirmation } = require('./connected-write-guard.cjs');
const { createFixtureLedger } = require('./remote-fixture-ledger.cjs');
const { cleanupRemoteFixtures } = require('./remote-fixture-cleanup.cjs');
try { requireWriteConfirmation(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exit(1); }

const vars = {};
for (const line of fs.readFileSync('.env', 'utf8').split(/\r?\n/)) {
  const index = line.indexOf('=');
  if (index > 0) vars[line.slice(0, index).trim()] = line.slice(index + 1).trim().replace(/^["']|["']$/g, '');
}
const { assertFixtureDestination } = require('../dist/fixture-authorization.js');
assertFixtureDestination({ ...requireWriteConfirmation(process.argv.slice(2)), SUPABASE_URL: vars.SUPABASE_URL });
const opts = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(vars.SUPABASE_URL, vars.SUPABASE_SECRET_KEY, opts);
const token = crypto.randomBytes(6).toString('hex');
const password = `${crypto.randomBytes(24).toString('base64url')}aA1!`;
const ledger = createFixtureLedger({ projectId: confirmation.CONNECTED_FIXTURE_PROJECT, root: process.cwd() });
const results = [];
function ok(name) { results.push(name); console.log(`PASS ${name}`); }
let cleanupStarted = false;
async function cleanupFixtures(reason) {
  if (cleanupStarted) return;
  cleanupStarted = true;
  ledger.event('cleanup_started', { reason });
  const result = await cleanupRemoteFixtures({ admin, ledger, record: (kind, details) => ledger.event(kind, details) });
  if (!result.cleaned) {
    ledger.finish('cleanup_failed', result);
    throw new Error(`Fixture cleanup incomplete. Manifest: ${ledger.file}. ${result.failures.join('; ')}`);
  }
  ledger.finish('cleaned', result);
  console.log(`REMOTE_FIXTURE_CLEANUP_CONFIRMED manifest=${ledger.file}`);
}
function interrupted(signal) {
  ledger.finish('interrupted', { signal, cleanup: 'not attempted; use explicit cleanup command with this manifest' });
  console.error(`REMOTE_FIXTURE_RUN_INTERRUPTED manifest=${ledger.file}`);
  process.exit(signal === 'SIGINT' ? 130 : 143);
}
process.once('SIGINT', () => interrupted('SIGINT'));
process.once('SIGTERM', () => interrupted('SIGTERM'));
async function retryRestore(action) {
  let result;
  for (let attempt = 0; attempt < 3; attempt++) {
    result = await action();
    if (!result.error) return result;
    if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 2000));
  }
  throw new Error('Temporary test plan could not be restored; inspect the test tenant and plan');
}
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
    ledger.track('authUsers', data.user.id);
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
    ledger.track('tenants', attempts[0].data.tenant.id);
    ledger.track('stores', attempts[0].data.store.id);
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
  for (const table of ['catalog_categories', 'catalog_products', 'catalog_variants', 'catalog_modifier_groups', 'catalog_modifier_options', 'catalog_product_groups', 'catalog_store_variants', 'catalog_image_cleanup']) {
    const read = await users[0].client.from(table).select('*').limit(1);
    const write = await users[0].client.from(table).insert({});
    assert.equal(read.error?.code, '42501'); assert.equal(write.error?.code, '42501');
  }
  const filtered = await catalog(0, `/products?limit=1&offset=0&search=${encodeURIComponent('Produto Teste')}&status=active`);
  assert.equal(filtered.status, 200); assert.equal(filtered.data.total, 1); assert.equal(filtered.data.items[0].id, product.data.id);
  ok('catalog tenant and store isolation through API and direct Data API');
  const variant = await catalog(0, `/products/${product.data.id}/variants`, 'POST', { name: 'Grande', price_cents: 1000 });
  assert.equal(variant.status, 201);
  const foreignProduct = await catalog(1, '/products', 'POST', { name: 'Produto do outro tenant', category_id: categories[1].id, status: 'active' });
  assert.equal(foreignProduct.status, 201);
  assert.equal((await catalog(0, `/products/${foreignProduct.data.id}/variants`, 'POST', { name: 'Variação indevida', price_cents: 1000 })).status, 400);
  const foreignVariant = await catalog(1, `/products/${foreignProduct.data.id}/variants`, 'POST', { name: 'Outra variação', price_cents: 1000 });
  assert.equal(foreignVariant.status, 201);
  assert.equal((await catalog(0, `/products/${product.data.id}/variants/${foreignVariant.data.id}/availability`, 'PUT', { available: true })).status, 400);
  const group = await catalog(0, '/modifier-groups', 'POST', { name: 'Adicionais', min_quantity: 1, max_quantity: 3, free_quantity: 1, max_per_option: 3 });
  assert.equal(group.status, 201);
  const foreignGroup = await catalog(1, '/modifier-groups', 'POST', { name: 'Outro Grupo', min_quantity: 0, max_quantity: 2, free_quantity: 0, max_per_option: 2 });
  assert.equal(foreignGroup.status, 201);
  assert.equal((await catalog(0, `/products/${product.data.id}/modifier-groups/${foreignGroup.data.id}`, 'POST')).status, 400);
  assert.equal((await catalog(0, `/products/${product.data.id}/modifier-groups/${group.data.id}`, 'POST')).status, 201);
  assert.equal((await catalog(1, `/products/${product.data.id}/modifier-groups/${group.data.id}`, 'DELETE')).status, 404);
  assert.equal((await catalog(0, `/products/${product.data.id}/modifier-groups`, 'GET')).data.items.length, 1);
  assert.equal((await catalog(0, `/products/${product.data.id}/modifier-groups/${group.data.id}`, 'DELETE')).status, 200);
  assert.equal((await catalog(0, `/products/${product.data.id}/modifier-groups/${group.data.id}`, 'POST')).status, 201);
  const option = await catalog(0, `/modifier-groups/${group.data.id}/options`, 'POST', { name: 'Extra', price_cents: 250 });
  assert.equal(option.status, 201);
  assert.equal((await catalog(0, `/products/${product.data.id}/variants`, 'POST', { name: 'Inválida', price_cents: -1 })).status, 400);
  assert.equal((await catalog(0, `/modifier-groups/${group.data.id}`, 'PUT', { name: 'Adicionais', min_quantity: 4, max_quantity: 3, free_quantity: 1, max_per_option: 3 })).status, 400);
  assert.equal((await catalog(0, `/products/${product.data.id}/variants/${variant.data.id}/availability`, 'PUT', { available: true, price_override_cents: 1200 })).status, 200);
  const price = await catalog(0, `/products/${product.data.id}/price`, 'POST', { variantId: variant.data.id, selections: [{ optionId: option.data.id, quantity: 2 }] });
  assert.equal(price.status, 201); assert.equal(price.data.totalCents, 1450);
  const productSummary = await catalog(0, '/products?limit=1&search=Produto%20Teste');
  assert.equal(productSummary.status, 200); assert.equal(productSummary.data.items[0].category_name, categoryBody.name); assert.equal(productSummary.data.items[0].min_price_cents, 1200); assert.equal(productSummary.data.items[0].available_in_store, true);
  assert.equal((await catalog(0, `/modifier-options/${option.data.id}`, 'PUT', { name: 'Extra', price_cents: 250, active: false })).status, 200);
  assert.equal((await catalog(0, `/products/${product.data.id}/price`, 'POST', { variantId: variant.data.id, selections: [{ optionId: option.data.id, quantity: 1 }] })).status, 400);
  assert.equal((await catalog(0, `/modifier-options/${option.data.id}`, 'PUT', { name: 'Extra', price_cents: 250, active: true })).status, 200);
  assert.equal((await catalog(0, `/products/${product.data.id}/price`, 'POST', { variantId: variant.data.id, selections: [] })).status, 400);
  assert.equal((await catalog(0, `/products/${product.data.id}/price`, 'POST', { variantId: variant.data.id, selections: [{ optionId: option.data.id, quantity: 4 }] })).status, 400);
  ok('catalog persisted variants, group limits, free unit and store price');
  const secondStore = await api('/stores', users[0].token, organizations[0].tenant.id, { method: 'POST', body: JSON.stringify({ name: 'Filial de teste', slug: 'filial-teste', phone: '11999999999' }) });
  assert.equal(secondStore.status, 201);
  ledger.track('stores', secondStore.data.id);
  const choice = { variantId: variant.data.id, selections: [{ optionId: option.data.id, quantity: 2 }] };
  assert.equal((await catalog(0, `/products/${product.data.id}/price`, 'POST', choice, secondStore.data.id)).status, 400);
  const unavailable = await catalog(0, '/products?availability=unavailable', 'GET', undefined, secondStore.data.id);
  assert.equal(unavailable.status, 200); assert.ok(unavailable.data.items.some(item => item.id === product.data.id));
  const available = await catalog(0, '/products?availability=available');
  assert.equal(available.status, 200); assert.ok(available.data.items.some(item => item.id === product.data.id));
  const directRpc = await users[0].client.rpc('catalog_search_products', { p_tenant_id: organizations[0].tenant.id, p_store_id: organizations[0].store.id, p_status: null, p_category_id: null, p_search: '', p_availability: null, p_limit: 10, p_offset: 0 });
  assert.ok(directRpc.error);
  assert.equal((await catalog(0, `/products/${product.data.id}/variants/${variant.data.id}/availability`, 'PUT', { available: true, price_override_cents: 1600 }, secondStore.data.id)).status, 200);
  assert.equal((await catalog(0, `/products/${product.data.id}/price`, 'POST', choice, secondStore.data.id)).data.totalCents, 1850);
  const otherSummary = await catalog(0, '/products?limit=1&search=Produto%20Teste', 'GET', undefined, secondStore.data.id);
  assert.equal(otherSummary.data.items[0].min_price_cents, 1600); assert.equal(otherSummary.data.items[0].available_in_store, true);
  assert.equal((await catalog(0, `/products/${product.data.id}/price`, 'POST', choice)).data.totalCents, 1450);
  assert.equal((await catalog(0, `/products/${product.data.id}/variants`, 'GET', undefined, secondStore.data.id)).data.items[0].availability.price_override_cents, 1600);
  ok('same-tenant stores have independent availability and effective prices');
  const publicPath = `/public/menu/fase011-${token}-1/matriz`;
  const publicMenu = await api(publicPath); assert.equal(publicMenu.status, 200);
  const publicProduct = publicMenu.data.products.find(item => item.id === product.data.id); assert.equal(publicProduct.minPriceCents, 1200); assert.equal(publicProduct.available, true);
  assert.equal(JSON.stringify(publicMenu.data).includes('internal_code'), false); assert.equal(JSON.stringify(publicMenu.data).includes('image_path'), false);
  assert.equal((await api('/public/menu/inexistente/matriz')).status, 404);
  assert.equal((await api(`/public/menu/fase011-${token}-2/matriz/products/${product.data.id}`)).status, 404);
  const publicDetail = await api(`${publicPath}/products/${product.data.id}`); assert.equal(publicDetail.status, 200); assert.equal(publicDetail.data.groups[0].options[0].id, option.data.id);
  const publicPrice = await api(`${publicPath}/products/${product.data.id}/price`, undefined, undefined, { method: 'POST', body: JSON.stringify(choice) }); assert.equal(publicPrice.status, 201); assert.equal(publicPrice.data.totalCents, 1450);
  assert.equal((await api(`${publicPath}/products/${product.data.id}/price`, undefined, undefined, { method: 'POST', body: JSON.stringify({variantId:variant.data.id,selections:[]}) })).status, 400);
  assert.equal((await api(`/public/menu/fase011-${token}-1/filial-teste/products/${product.data.id}/price`, undefined, undefined, { method:'POST', body:JSON.stringify(choice) })).data.totalCents, 1850);
  ok('anonymous menu projection, tenant isolation, choice validation and per-store pricing');

  const subscription = await admin.from('subscriptions').select('id,plan_id').eq('tenant_id', organizations[0].tenant.id).eq('status', 'active').single(); assert.ifError(subscription.error);
  const core = await admin.from('modules').select('id').eq('key', 'core_saas').single(); assert.ifError(core.error);
  const tempPlan = await admin.from('plans').insert({ code: `test-no-catalog-${token}`, name: 'Plano temporário de teste' }).select('id').single(); assert.ifError(tempPlan.error);
  ledger.track('plans', tempPlan.data.id);
  try {
    const entitlement = await admin.from('plan_entitlements').insert({ plan_id: tempPlan.data.id, module_id: core.data.id }); assert.ifError(entitlement.error);
    const switched = await admin.from('subscriptions').update({ plan_id: tempPlan.data.id }).eq('id', subscription.data.id); assert.ifError(switched.error);
    assert.equal((await catalog(0, '/products')).status, 403);
    assert.equal((await catalog(0, '/categories', 'POST', categoryBody)).status, 403);
  } finally {
    await retryRestore(() => admin.from('subscriptions').update({ plan_id: subscription.data.plan_id }).eq('id', subscription.data.id));
    await retryRestore(() => admin.from('plans').delete().eq('id', tempPlan.data.id));
  }
  assert.equal((await catalog(0, '/products')).status, 200);
  ok('disabled catalog entitlement blocks direct API and test plan is reverted');
  const form = new FormData();
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/a9sAAAAASUVORK5CYII=', 'base64');
  form.append('image', new Blob([png], { type: 'image/png' }), 'teste.png');
  const upload = await fetch(`http://localhost:3001/api/catalog/products/${product.data.id}/image`, { method: 'POST', headers: { Authorization: `Bearer ${users[0].token}`, 'x-tenant-id': organizations[0].tenant.id, 'x-store-id': organizations[0].store.id }, body: form });
  assert.equal(upload.status, 201);
  const image = await catalog(0, `/products/${product.data.id}/image`); assert.equal(image.status, 200); assert.ok(image.data.url);
  assert.equal((await catalog(1, `/products/${product.data.id}/image`)).status, 404);
  // Use a distinct disposable object and the real database; only the failing Storage response is simulated.
  const orphanPath = `${organizations[0].tenant.id}/${product.data.id}/${crypto.randomUUID()}.png`;
  const orphanUpload = await admin.storage.from('catalog-images').upload(orphanPath, png, { contentType: 'image/png', upsert: false }); assert.ifError(orphanUpload.error);
  const discovered = await catalog(0, '/image-cleanup/discover', 'POST'); assert.equal(discovered.status, 201); assert.ok(discovered.data.queued >= 1);
  const orphanTask = await admin.from('catalog_image_cleanup').select('id').eq('tenant_id', organizations[0].tenant.id).eq('object_path', orphanPath).single(); assert.ifError(orphanTask.error);
  const { CatalogService } = require('../dist/modules/catalog/catalog.service.js');
  const failingDb = { from: admin.from.bind(admin), storage: { from: () => ({ remove: async () => ({ error: { message: 'simulated unavailable storage' } }) }) } };
  const failingCleanup = new CatalogService({ getAdminClient: () => failingDb });
  assert.equal((await failingCleanup.cleanupImage(organizations[0].tenant.id, orphanTask.data.id, true)).state, 'pending');
  const visibleTasks = await catalog(0, '/image-cleanup'); assert.equal(visibleTasks.status, 200); assert.ok(visibleTasks.data.items.some(t => t.id === orphanTask.data.id && t.attempts === 1));
  assert.equal((await catalog(1, `/image-cleanup/${orphanTask.data.id}/retry`, 'POST')).status, 404);
  const realCleanup = new CatalogService({ getAdminClient: () => admin });
  assert.equal((await realCleanup.cleanupImage(organizations[0].tenant.id, orphanTask.data.id, true)).state, 'completed');
  ok('simulated Storage failure persists and disposable object is retried against real Storage');
  const concurrentPath = `${organizations[0].tenant.id}/${product.data.id}/${crypto.randomUUID()}.png`;
  const concurrentUpload = await admin.storage.from('catalog-images').upload(concurrentPath, png, { contentType: 'image/png', upsert: false }); assert.ifError(concurrentUpload.error);
  const concurrentTask = await admin.from('catalog_image_cleanup').insert({ tenant_id: organizations[0].tenant.id, object_path: concurrentPath, next_attempt_at: new Date(Date.now() - 1000).toISOString() }).select('id').single(); assert.ifError(concurrentTask.error);
  const otherCleanup = new CatalogService({ getAdminClient: () => admin });
  await Promise.all([realCleanup.processCleanupQueue(organizations[0].tenant.id), otherCleanup.processCleanupQueue(organizations[0].tenant.id)]);
  const completedTask = await admin.from('catalog_image_cleanup').select('state').eq('id', concurrentTask.data.id).single(); assert.ifError(completedTask.error); assert.equal(completedTask.data.state, 'completed');
  assert.ok((await catalog(0, `/products/${product.data.id}/image`)).data.url);
  ok('concurrent cleanup attempts preserve the referenced image');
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
  const tenantMember = await admin.from('tenant_memberships').insert({ tenant_id: organizations[0].tenant.id, user_id: users[1].id, role_id: cashierRole.data.id }); assert.ifError(tenantMember.error);
  const storeMember = await admin.from('store_memberships').insert({ store_id: organizations[0].store.id, user_id: users[1].id, role_id: cashierRole.data.id }); assert.ifError(storeMember.error);
  const cashierRequest = (storeId, method = 'GET', body) => api('/catalog/categories', users[1].token, organizations[0].tenant.id, { method, headers: { 'x-store-id': storeId }, ...(body ? { body: JSON.stringify(body) } : {}) });
  assert.equal((await cashierRequest(organizations[0].store.id)).status, 200);
  assert.equal((await cashierRequest(secondStore.data.id)).status, 403);
  assert.equal((await cashierRequest(organizations[0].store.id, 'POST', { name: 'Não autorizado', slug: 'nao-autorizado' })).status, 403);
  ok('catalog read-only role cannot create categories');
  ok('store membership is enforced for a non-owner across two stores');
  const managerRole = await admin.from('roles').select('id').eq('code', 'manager').single(); assert.ifError(managerRole.error);
  const promoteManager = await admin.from('tenant_memberships').update({ role_id: managerRole.data.id }).eq('tenant_id', organizations[0].tenant.id).eq('user_id', users[1].id); assert.ifError(promoteManager.error);
  assert.equal((await cashierRequest(organizations[0].store.id)).status, 200);
  for (const [path, method] of [['/catalog/image-cleanup', 'GET'], ['/catalog/image-cleanup/discover', 'POST'], [`/catalog/image-cleanup/${orphanTask.data.id}/retry`, 'POST']]) {
    const denied = await api(path, users[1].token, organizations[0].tenant.id, { method, headers: { 'x-store-id': organizations[0].store.id } });
    assert.equal(denied.status, 403);
  }
  ok('manager can use catalog but cannot invoke technical storage maintenance');
  const checkoutPath = `/public/menu/${organizations[0].tenant.slug}/${organizations[0].store.slug}`;
  const zone = await admin.from('delivery_zones').insert({ tenant_id: organizations[0].tenant.id, store_id: organizations[0].store.id, name: `Zona ${token}`, fee_cents: 500 }).select('id').single(); assert.ifError(zone.error);
  const checkoutPayload = { idempotencyKey: crypto.randomUUID(), expectedSubtotalCents: 1200, customer: { name: 'Cliente Checkout', phone: '11999999999' }, fulfillmentType: 'delivery', deliveryZoneId: zone.data.id, deliveryAddress: { zipCode: '01001-000', street: 'Rua Teste', number: '10', neighborhood: 'Centro', city: 'São Paulo' }, paymentMethod: 'cash', changeForCents: 3000, items: [{ productId: product.data.id, variantId: variant.data.id, quantity: 1, selections: [{ optionId: option.data.id, quantity: 1 }] }] };
  const placed = await api(`${checkoutPath}/orders`, undefined, undefined, { method: 'POST', body: JSON.stringify(checkoutPayload) }); assert.equal(placed.status, 201); assert.equal(placed.data.totalCents, 1700);
  const replay = await api(`${checkoutPath}/orders`, undefined, undefined, { method: 'POST', body: JSON.stringify(checkoutPayload) }); assert.equal(replay.status, 201); assert.equal(replay.data.replayed, true); assert.equal(replay.data.id, placed.data.id);
  const changed = await api(`${checkoutPath}/orders`, undefined, undefined, { method: 'POST', body: JSON.stringify({ ...checkoutPayload, expectedSubtotalCents: 1 }) }); assert.equal(changed.status, 409);
  const tracking = await api(`/public/orders/${placed.data.publicToken}`); assert.equal(tracking.status, 200); assert.equal(tracking.data.orderNumber, placed.data.orderNumber);
  assert.equal((await api('/orders', users[1].token, organizations[1].tenant.id, { headers: { 'x-store-id': organizations[1].store.id } })).data.items.length, 0);
  assert.equal((await api('/orders', users[0].token, organizations[1].tenant.id, { headers: { 'x-store-id': organizations[1].store.id } })).status, 403);
  const directOrders = await users[1].client.from('orders').select('*'); assert.ok(directOrders.error || (directOrders.data ?? []).length === 0);
  ok('public checkout recalculates price, is idempotent, tracks safely and denies cross-tenant Data API access');
  const orderHeaders = { 'x-store-id': organizations[0].store.id };
  const transition = (id, expectedStatus, nextStatus, reason) => api(`/orders/${id}/status`, users[0].token, organizations[0].tenant.id, { method: 'PATCH', headers: orderHeaders, body: JSON.stringify({ expectedStatus, nextStatus, ...(reason ? { reason } : {}) }) });
  const competingPayload = { ...checkoutPayload, idempotencyKey: crypto.randomUUID() };
  const competing = await api(`${checkoutPath}/orders`, undefined, undefined, { method: 'POST', body: JSON.stringify(competingPayload) }); assert.equal(competing.status, 201);
  const beforeRace = await admin.from('orders').select('operational_status').eq('id', competing.data.id).single(); assert.ifError(beforeRace.error); assert.equal(beforeRace.data.operational_status, 'pending');
  const race = await Promise.all([transition(competing.data.id, 'pending', 'accepted'), transition(competing.data.id, 'pending', 'accepted')]);
  const sanitizeRace = (result, label) => ({ label, method: 'PATCH', endpoint: '/orders/:id/status', status: result.status, code: result.data?.code ?? null, message: result.data?.message ?? null });
  const afterRace = await admin.from('orders').select('operational_status').eq('id', competing.data.id).single(); assert.ifError(afterRace.error);
  const raceHistory = await admin.from('order_status_history').select('previous_status,new_status').eq('order_id', competing.data.id); assert.ifError(raceHistory.error);
  console.log(`CONCURRENCY ${JSON.stringify({ before: beforeRace.data.operational_status, attempts: [sanitizeRace(race[0], 'A'), sanitizeRace(race[1], 'B')], after: afterRace.data.operational_status, transitionHistory: raceHistory.data.filter(item => item.new_status === 'accepted').length })}`);
  assert.equal(race.filter(result => result.status === 200).length, 1); assert.equal(race.filter(result => result.status === 409).length, 1);
  assert.equal((await transition(competing.data.id, 'accepted', 'preparing')).status, 200);
  assert.equal((await transition(competing.data.id, 'preparing', 'ready')).status, 200);
  assert.equal((await transition(competing.data.id, 'ready', 'delivered')).status, 400);
  assert.equal((await transition(competing.data.id, 'ready', 'dispatched')).status, 200);
  assert.equal((await transition(competing.data.id, 'dispatched', 'delivered')).status, 200);
  const history = await admin.from('order_status_history').select('previous_status,new_status').eq('order_id', competing.data.id); assert.ifError(history.error); assert.equal(history.data.length, 6);
  const cancellation = await api(`${checkoutPath}/orders`, undefined, undefined, { method: 'POST', body: JSON.stringify({ ...checkoutPayload, idempotencyKey: crypto.randomUUID() }) }); assert.equal(cancellation.status, 201);
  assert.equal((await api(`/orders/${cancellation.data.id}/cancel`, users[0].token, organizations[0].tenant.id, { method: 'PATCH', headers: orderHeaders, body: JSON.stringify({ expectedStatus: 'pending', nextStatus: 'canceled' }) })).status, 400);
  assert.equal((await api(`/orders/${cancellation.data.id}/cancel`, users[0].token, organizations[0].tenant.id, { method: 'PATCH', headers: orderHeaders, body: JSON.stringify({ expectedStatus: 'pending', nextStatus: 'canceled', reason: 'Cliente solicitou cancelamento' }) })).status, 200);
  assert.equal((await api(`/orders/${cancellation.data.id}/status`, users[0].token, organizations[0].tenant.id, { method: 'PATCH', headers: orderHeaders, body: JSON.stringify({ expectedStatus: 'canceled', nextStatus: 'preparing' }) })).status, 400);
  const directTransition = await users[0].client.rpc('transition_order_status', { p_tenant_id: organizations[0].tenant.id, p_store_id: organizations[0].store.id, p_order_id: competing.data.id, p_expected_status: 'delivered', p_next_status: 'canceled', p_actor_id: users[0].id, p_reason: 'forbidden' }); assert.ok(directTransition.error);
  assert.equal((await api(`/orders/${competing.data.id}/status`, users[0].token, organizations[1].tenant.id, { method: 'PATCH', headers: { 'x-store-id': organizations[1].store.id }, body: JSON.stringify({ expectedStatus: 'delivered', nextStatus: 'canceled', reason: 'forbidden' }) })).status, 403);
  ok('atomic order transitions, concurrency, immutable history, cancellation and direct RPC isolation');
  const paginationCustomer = await admin.from('customers').insert({ tenant_id: organizations[0].tenant.id, name: `Cliente paginação ${token}`, phone: `11${token.slice(0, 8)}` }).select('id').single(); assert.ifError(paginationCustomer.error);
  const hash = 'a'.repeat(64), baseNumber = 100000;
  const activeOlder = await admin.from('orders').insert({ tenant_id: organizations[0].tenant.id, store_id: organizations[0].store.id, customer_id: paginationCustomer.data.id, order_number: baseNumber, idempotency_key: crypto.randomUUID(), request_hash: hash, fulfillment_type: 'pickup', customer_name: 'Ativo fora da janela', customer_phone: '11999999999', subtotal_cents: 1000, total_cents: 1000, payment_method: 'cash', operational_status: 'pending', created_at: new Date(Date.now() - 200000).toISOString() }).select('id').single(); assert.ifError(activeOlder.error);
  const terminalRows = Array.from({ length: 101 }, (_, index) => ({ tenant_id: organizations[0].tenant.id, store_id: organizations[0].store.id, customer_id: paginationCustomer.data.id, order_number: baseNumber + index + 1, idempotency_key: crypto.randomUUID(), request_hash: hash, fulfillment_type: 'pickup', customer_name: `Histórico ${index}`, customer_phone: '11999999999', subtotal_cents: 1000, total_cents: 1000, payment_method: 'cash', operational_status: index % 2 ? 'delivered' : 'canceled', created_at: new Date(Date.now() - index * 1000).toISOString() }));
  const terminalInsert = await admin.from('orders').insert(terminalRows); assert.ifError(terminalInsert.error);
  const activePage = await api('/orders?active=true&limit=100&offset=0', users[0].token, organizations[0].tenant.id, { headers: orderHeaders });
  assert.equal(activePage.status, 200); assert.ok(activePage.data.total >= 1); assert.ok(activePage.data.items.some(item => item.id === activeOlder.data.id)); assert.ok(activePage.data.items.every(item => !['delivered', 'canceled'].includes(item.operational_status)));
  const foreignActivePage = await api('/orders?active=true&limit=100&offset=0', users[1].token, organizations[1].tenant.id, { headers: { 'x-store-id': organizations[1].store.id } }); assert.equal(foreignActivePage.status, 200); assert.equal(foreignActivePage.data.total, 0);
  ok('active operations survive more than 100 terminal orders and remain store isolated');
  const renewed = await users[0].client.auth.refreshSession(); assert.ifError(renewed.error); assert.ok(renewed.data.session?.access_token);
  ok('session refresh');
  const logout = await users[0].client.auth.signOut(); assert.ifError(logout.error);
  const session = await users[0].client.auth.getSession(); assert.equal(session.data.session, null);
  ok('logout clears client session');
  await cleanupFixtures('completed');
  console.log(`RESULT passed=${results.length}; email_confirmation=NOT_TESTED; password_recovery=NOT_TESTED`);
})().catch(async (error) => {
  console.error(`FAIL ${error.message}`);
  try { await cleanupFixtures('failure'); } catch (cleanupError) { console.error(`CLEANUP_FAILURE ${cleanupError.message}`); }
  if (ledger.data.status === 'running') ledger.finish('failed', { message: error.message, manifest: ledger.file });
  process.exitCode = 1;
});
