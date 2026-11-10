const { readFixtureLedger } = require('./remote-fixture-ledger.cjs');

const tenantTables = [
  'order_status_history', 'payment_records', 'order_item_modifiers', 'order_items', 'orders',
  'catalog_image_cleanup', 'catalog_store_variants', 'catalog_product_groups',
  'catalog_modifier_options', 'catalog_modifier_groups', 'catalog_variants', 'catalog_products',
  'catalog_categories', 'delivery_area_audit', 'delivery_areas', 'delivery_area_modes',
  'delivery_zones', 'store_order_counters', 'store_order_settings',
  'tenant_memberships', 'subscriptions', 'audit_logs', 'customers'
];

function requireCleanupArguments(args, expectedProject) {
  const manifestIndex = args.indexOf('--manifest');
  const confirmation = args.find(value => value.startsWith('--confirm-cleanup='));
  if (manifestIndex < 0 || !args[manifestIndex + 1] || !confirmation) throw new Error('Cleanup exige --manifest <arquivo> e --confirm-cleanup=<runId>.');
  const ledger = readFixtureLedger(args[manifestIndex + 1]);
  if (ledger.projectId !== expectedProject || confirmation !== `--confirm-cleanup=${ledger.runId}`) throw new Error('Confirmação de cleanup não corresponde ao ledger autorizado.');
  return { ledger, manifest: args[manifestIndex + 1] };
}

async function cleanupRemoteFixtures({ admin, ledger, record = () => {} }) {
  const tenants = [...new Set(ledger.fixtures.tenants)];
  const users = [...new Set(ledger.fixtures.authUsers)];
  const stores = [...new Set(ledger.fixtures.stores)];
  if (!tenants.length && !users.length) throw new Error('Ledger has no exact fixture identifiers; refusing cleanup.');
  const failures = [];
  const remove = async (table, column, values) => {
    if (!values.length) return;
    const { error } = await admin.from(table).delete().in(column, values);
    if (error) failures.push(`${table}: ${error.code || error.message}`); else record('deleted', { table, column, values });
  };

  // Storage objects are scoped by exact fixture tenant paths; no bucket-wide listing or pattern cleanup is used.
  for (const tenantId of tenants) {
    const { data: objects, error } = await admin.schema('storage').from('objects').select('bucket_id,name').eq('bucket_id', 'catalog-images').like('name', `${tenantId}/%`);
    if (error) failures.push(`storage.objects: ${error.code || error.message}`);
    else if (objects?.length) {
      const { error: removeError } = await admin.storage.from('catalog-images').remove(objects.map(item => item.name));
      if (removeError) failures.push(`storage.remove: ${removeError.message}`); else record('deleted', { table: 'storage.objects', tenantId, count: objects.length });
    }
  }

  for (const table of tenantTables) await remove(table, 'tenant_id', tenants);
  await remove('store_memberships', 'store_id', stores);
  await remove('stores', 'id', stores);
  await remove('tenants', 'id', tenants);
  await remove('plan_entitlements', 'plan_id', ledger.fixtures.plans || []);
  await remove('plans', 'id', ledger.fixtures.plans || []);
  for (const userId of users) {
    const { error } = await admin.auth.admin.deleteUser(userId);
    if (error && error.status !== 404) failures.push(`auth.users/${userId}: ${error.code || error.message}`); else record('deleted', { table: 'auth.users', id: userId });
  }

  const residuals = {};
  for (const table of ['tenants', 'stores', 'catalog_products', 'orders', 'delivery_zones']) {
    const column = table === 'tenants' ? 'id' : table === 'stores' ? 'id' : 'tenant_id';
    const values = table === 'tenants' ? tenants : table === 'stores' ? stores : tenants;
    if (!values.length) { residuals[table] = 0; continue; }
    const { count, error } = await admin.from(table).select('*', { count: 'exact', head: true }).in(column, values);
    if (error) failures.push(`verify ${table}: ${error.code || error.message}`); residuals[table] = count ?? null;
  }
  residuals.authUsers = 0;
  for (const userId of users) {
    const { data, error } = await admin.auth.admin.getUserById(userId);
    if (error && error.status !== 404) failures.push(`verify auth.users/${userId}: ${error.code || error.message}`);
    if (data?.user) residuals.authUsers += 1;
  }
  if (Object.values(residuals).some(value => value !== 0)) failures.push(`residual fixtures: ${JSON.stringify(residuals)}`);
  return { cleaned: failures.length === 0, failures, residuals };
}

module.exports = { cleanupRemoteFixtures, requireCleanupArguments, tenantTables };
