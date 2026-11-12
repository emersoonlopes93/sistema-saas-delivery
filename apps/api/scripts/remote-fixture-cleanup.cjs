const { readFixtureLedger } = require('./remote-fixture-ledger.cjs');

// All public rows created by validate-supabase-dev are tenant-scoped; deletion remains exact to tracked tenant/store IDs.
const tenantTables = [
  'order_status_history', 'payment_records', 'order_item_modifiers', 'order_items', 'orders',
  'catalog_image_cleanup', 'catalog_store_variants', 'catalog_product_groups', 'catalog_modifier_options',
  'catalog_modifier_groups', 'catalog_variants', 'catalog_products', 'catalog_categories',
  'delivery_area_audit', 'delivery_areas', 'delivery_area_modes',
  'delivery_zones', 'store_order_counters', 'store_order_settings', 'tenant_memberships',
  'subscriptions', 'audit_logs', 'customers'
];

function requireCleanupArguments(args, expectedProject, options = {}) {
  const manifestIndex = args.indexOf('--manifest');
  const confirmation = args.find(value => value.startsWith('--confirm-cleanup='));
  if (manifestIndex < 0 || !args[manifestIndex + 1] || !confirmation) throw new Error('Cleanup exige --manifest <arquivo> e --confirm-cleanup=<runId>.');
  const ledger = readFixtureLedger(args[manifestIndex + 1], { ...options, expectedProject });
  if (confirmation !== `--confirm-cleanup=${ledger.runId}`) throw new Error('Confirmação de cleanup não corresponde ao ledger autorizado.');
  return { ledger, manifest: args[manifestIndex + 1] };
}

async function listStorageObjects(bucket, prefix) {
  const all = [];
  let offset = 0;
  for (;;) {
    const { data, error } = await bucket.list(prefix, { limit: 1000, offset });
    if (error) throw error;
    if (!data?.length) return all;
    for (const item of data) {
      const name = `${prefix}${item.name}`;
      if (item.id) all.push(name);
      else all.push(...await listStorageObjects(bucket, name.endsWith('/') ? name : `${name}/`));
    }
    if (data.length < 1000) return all;
    offset += data.length;
  }
}

async function cleanupRemoteFixtures({ admin, ledger, record = () => {} }) {
  const tenants = [...new Set(ledger.fixtures.tenants || [])];
  const users = [...new Set(ledger.fixtures.authUsers || [])];
  const stores = [...new Set(ledger.fixtures.stores || [])];
  const plans = [...new Set(ledger.fixtures.plans || [])];
  if (!tenants.length && !users.length) throw new Error('Ledger has no exact fixture identifiers; refusing cleanup.');
  const failures = [];
  const unresolvedIntents = ledger.pendingIntents || [];
  if (unresolvedIntents.length) failures.push(`unresolved creation intents: ${JSON.stringify(unresolvedIntents)}`);
  const remove = async (table, column, values) => {
    if (!values.length) return;
    const { error } = await admin.from(table).delete().in(column, values);
    if (error) failures.push(`${table}: ${error.code || error.message}`); else record('deleted', { table, column, values });
  };

  // Use Storage API (not PostgREST's storage schema) and only prefixes of exact ledger tenants.
  const bucket = admin.storage.from('catalog-images');
  for (const tenantId of tenants) {
    try {
      const objects = await listStorageObjects(bucket, `${tenantId}/`);
      if (objects.length) {
        const { error } = await bucket.remove(objects);
        if (error) failures.push(`storage.remove: ${error.message}`); else record('deleted', { table: 'storage.objects', tenantId, paths: objects });
      }
    } catch (error) { failures.push(`storage.list: ${error.code || error.message}`); }
  }

  for (const table of tenantTables) await remove(table, 'tenant_id', tenants);
  await remove('audit_logs', 'user_id', users);
  await remove('store_memberships', 'store_id', stores);
  await remove('stores', 'id', stores);
  await remove('tenants', 'id', tenants);
  await remove('plan_entitlements', 'plan_id', plans);
  await remove('plans', 'id', plans);
  for (const userId of users) {
    const { error } = await admin.auth.admin.deleteUser(userId);
    if (error && error.status !== 404) failures.push(`auth.users/${userId}: ${error.code || error.message}`); else record('deleted', { table: 'auth.users', id: userId });
  }

  const residuals = {};
  for (const table of tenantTables) {
    if (!tenants.length) { residuals[table] = 0; continue; }
    const { count, error } = await admin.from(table).select('*', { count: 'exact', head: true }).in('tenant_id', tenants);
    if (error) failures.push(`verify ${table}: ${error.code || error.message}`);
    residuals[table] = count ?? null;
  }
  for (const [table, column, values] of [['store_memberships', 'store_id', stores], ['stores', 'id', stores], ['tenants', 'id', tenants], ['plan_entitlements', 'plan_id', plans], ['plans', 'id', plans]]) {
    if (!values.length) { residuals[table] = 0; continue; }
    const { count, error } = await admin.from(table).select('*', { count: 'exact', head: true }).in(column, values);
    if (error) failures.push(`verify ${table}: ${error.code || error.message}`);
    residuals[table] = count ?? null;
  }
  residuals.storage = 0;
  for (const tenantId of tenants) {
    try { residuals.storage += (await listStorageObjects(bucket, `${tenantId}/`)).length; } catch (error) { failures.push(`verify storage: ${error.code || error.message}`); residuals.storage = null; break; }
  }
  residuals.authUsers = 0;
  for (const userId of users) {
    const { data, error } = await admin.auth.admin.getUserById(userId);
    if (error && error.status !== 404) failures.push(`verify auth.users/${userId}: ${error.code || error.message}`);
    if (data?.user) residuals.authUsers += 1;
  }
  residuals.profiles = 0;
  if (users.length) {
    const { count, error } = await admin.from('profiles').select('*', { count: 'exact', head: true }).in('id', users);
    if (error) failures.push(`verify profiles: ${error.code || error.message}`);
    residuals.profiles = count ?? null;
  }
  residuals.auditLogsByUsers = 0;
  if (users.length) {
    const { count, error } = await admin.from('audit_logs').select('*', { count: 'exact', head: true }).in('user_id', users);
    if (error) failures.push(`verify audit_logs by user: ${error.code || error.message}`);
    residuals.auditLogsByUsers = count ?? null;
  }
  if (Object.values(residuals).some(value => value !== 0)) failures.push(`residual fixtures: ${JSON.stringify(residuals)}`);
  return { cleaned: failures.length === 0, failures, residuals, verifiedAt: new Date().toISOString() };
}

module.exports = { cleanupRemoteFixtures, requireCleanupArguments, tenantTables, listStorageObjects };
