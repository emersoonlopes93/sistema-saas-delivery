'use strict';

const assert = require('node:assert/strict');
const { readFileSync, readdirSync } = require('node:fs');
const { resolve } = require('node:path');
const { startDisposable, stopDisposable, docker, psql, execAsync } = require('./lib/disposable-db.cjs');

const name = 'pedehub-commercial-billing-' + process.pid;
const database = 'billing_test';
const sql = (statement) => psql(name, database, statement).trim();
const parallelSql = async (statement) => {
  const { stdout } = await execAsync('docker', ['exec', name, 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1',
    '-U', 'supabase_admin', '-d', database, '-c', statement]);
  return stdout.trim();
};

async function main() {
  try {
    await startDisposable(name);
    assert.match(sqlVersion(), /^17\.11/);
    docker(['exec', name, 'createdb', '-U', 'supabase_admin', database]);
    sql(docker(['exec', name, 'pg_dump', '-s', '-U', 'supabase_admin', '-n', 'auth', 'postgres']));
    sql(`CREATE SCHEMA storage;
      CREATE TABLE storage.buckets(id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
      CREATE TABLE storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text, owner uuid, metadata jsonb);
      CREATE SCHEMA extensions;`);
    const directory = resolve(__dirname, '../supabase/migrations');
    const files = readdirSync(directory).filter((file) => file.endsWith('.sql')).sort();
    const publicationIndex = files.indexOf('20261218203000_mvp15_mvp13d_plan_publication.sql');
    assert.ok(publicationIndex > 0);
    const migrationSql = (file) => readFileSync(resolve(directory, file), 'utf8').replace(/^\uFEFF/, '');
    sql(files.slice(0, publicationIndex).map(migrationSql).join('\n'));
    const tenant = sql("INSERT INTO public.tenants(name, slug) VALUES ('Billing Fixture', 'billing-fixture') RETURNING id;");
    const version = sql(`
      INSERT INTO public.subscriptions(tenant_id, plan_id, status)
      SELECT '${tenant}', id, 'active' FROM public.plans WHERE code = 'starter' RETURNING plan_version_id;
    `);
    const legacySubscription = sql(`
      WITH tenant AS (INSERT INTO public.tenants(name, slug)
        VALUES ('Legacy Fleet Fixture', 'legacy-fleet-fixture') RETURNING id)
      INSERT INTO public.subscriptions(tenant_id, plan_id, status)
      SELECT tenant.id, plans.id, 'active' FROM tenant CROSS JOIN public.plans WHERE plans.code = 'pro'
      RETURNING id;
    `);
    const legacyBinding = `SELECT s.plan_version_id || ':' || ('delivery_fleet' = ANY(v.module_keys))
      FROM public.subscriptions s JOIN public.plan_versions v ON v.id = s.plan_version_id
      WHERE s.id = '${legacySubscription}';`;
    const previousBinding = sql(legacyBinding);
    assert.match(previousBinding, /^[0-9a-f-]{36}:(true|t)$/);

    for (const file of files.slice(publicationIndex)) sql(migrationSql(file));
    console.log('Migrations aplicadas: ' + files.length);
    assert.equal(sql(legacyBinding), previousBinding);
    assert.equal(sql(`SELECT plan_version_id FROM public.subscriptions WHERE tenant_id = '${tenant}';`), version);
    const plan = sql(`SELECT plan_id FROM public.plan_versions WHERE id = '${version}';`);
    const scheduled = sql(`
      INSERT INTO public.plan_versions(plan_id, plan_code, version, model, status, effective_from)
      VALUES ('${plan}', 'starter', 2, 'free', 'scheduled', now() + interval '1 day') RETURNING id;
    `);
    const next = sql(`
      INSERT INTO public.plan_versions(plan_id, plan_code, version, model, status, effective_from, addons)
      VALUES ('${plan}', 'starter', 3, 'free', 'draft', now() - interval '1 day',
        '[{"code":"fixture-addon","name":"Adicional de teste","monthlyFeeCents":100,"moduleKey":"delivery_fleet"}]') RETURNING id;
    `);
    const publish = (id) => `SET ROLE service_role; SELECT public.publish_saas_plan_version('${plan}', '${id}')->>'status';`;
    assert.throws(() => sql(publish(scheduled)), (err) => String(err.stderr).includes('plan_version_not_publishable'));
    assert.equal(sql(`SELECT status FROM public.plan_versions WHERE id = '${version}';`), 'active');
    assert.deepEqual(await Promise.all([parallelSql(publish(next)), parallelSql(publish(next))]), ['active', 'active']);
    assert.equal(sql(`SELECT count(*) FROM public.plan_versions WHERE plan_id = '${plan}' AND status = 'active';`), '1');
    assert.equal(sql(`SELECT plan_version_id FROM public.subscriptions WHERE tenant_id = '${tenant}';`), version);
    const subscription = sql(`SELECT id FROM public.subscriptions WHERE tenant_id = '${tenant}';`);
    function change(action, destination = 'NULL', effectiveAt = 'NULL', addons = 'NULL') {
      return `SET ROLE service_role; SELECT public.manage_saas_subscription_commercial(
        '${subscription}', '${tenant}', '${action}', ${destination}, ${addons}, ${effectiveAt},
        NULL, NULL, 'platform_owner', 'Mudança em teste', 'commercial-billing-test'
      )->>'plan_version_id';`;
    }
    assert.equal(sql(change('schedule_plan', "'"+next+"'", "now() + interval '1 day'")), version);
    assert.throws(() => sql(change('apply_scheduled')), (err) => String(err.stderr).includes('subscription_change_not_due'));
    sql(`UPDATE public.subscriptions SET scheduled_change_effective_at = now() - interval '1 second' WHERE id = '${subscription}';`);
    assert.deepEqual(await Promise.all([parallelSql(change('apply_scheduled')), parallelSql(change('apply_scheduled'))]), [next, next]);
    assert.equal(sql(`SELECT count(*) FROM public.subscription_events WHERE subscription_id = '${subscription}' AND event_type = 'plan_version_migrated';`), '1');
    assert.equal(sql(change('schedule_addons', 'NULL', "now() + interval '1 day'", "ARRAY['fixture-addon']")), next);
    assert.equal(sql(`SELECT count(*) FROM public.subscription_addons WHERE subscription_id = '${subscription}';`), '0');
    sql(`UPDATE public.subscriptions SET scheduled_addons_effective_at = now() - interval '1 second' WHERE id = '${subscription}';`);
    assert.deepEqual(await Promise.all([parallelSql(change('apply_scheduled')), parallelSql(change('apply_scheduled'))]), [next, next]);
    assert.equal(sql(`SELECT monthly_fee_cents || ':' || module_key FROM public.subscription_addons
      WHERE subscription_id = '${subscription}' AND status = 'active';`), '100:delivery_fleet');
    const versionWithoutAddon = sql(`SELECT id FROM public.plan_versions
      WHERE plan_code = 'pro' AND status = 'active';`);
    assert.throws(() => sql(change('schedule_plan', "'" + versionWithoutAddon + "'", "now() + interval '1 day'")),
      (err) => String(err.stderr).includes('subscription_incompatible_addons'));
    assert.equal(sql(`SELECT plan_version_id FROM public.subscriptions WHERE id = '${subscription}';`), next);
    assert.equal(sql(legacyBinding), previousBinding);
    const invoice = sql(`
      SELECT public.generate_saas_invoice_atomic(
        '${tenant}', (SELECT id FROM public.subscriptions WHERE tenant_id = '${tenant}'), '${version}',
        '2026-10', 'America/Sao_Paulo', '2026-10-01T03:00:00Z', '2026-11-01T03:00:00Z',
        '{}', 50000, 500, 0, 0, 0, 50000, 0, 10, 0, 0, '{}', '{}', '{}', '{}', '{}',
        '[{"revenueKind":"subscription_fee","lineCategory":"base_fee","code":"starter","description":"Starter","quantity":1,"unitAmountCents":9900,"amountCents":9900}]',
        9900, 0, 0, 9900, current_date + 2, 'issued'
      )->>'invoiceId';
    `);
    const revisionRequest = `SET ROLE service_role; SELECT public.revise_saas_invoice_from_snapshot(
      '${tenant}', '2026-10', NULL, 100, 100, NULL, NULL, 'platform_owner',
      'Ajustes de teste', 'commercial-billing-test'
    )->>'invoiceId';`;
    const revisions = await Promise.all([parallelSql(revisionRequest), parallelSql(revisionRequest)]);
    assert.equal(revisions[0], revisions[1]);
    assert.notEqual(revisions[0], invoice);
    assert.equal(sql(`SELECT status FROM public.saas_invoices WHERE id = '${invoice}';`), 'superseded');
    assert.equal(sql(`SELECT plan_version_id FROM public.saas_invoices WHERE id = '${revisions[0]}';`), version);
    const payable = revisions[0];
    function review(action, evidence = 'NULL', cents = 'NULL') {
      return `SET ROLE service_role; SELECT public.review_saas_invoice_controlled(
        '${payable}', '${action}', 'Conferência de teste', NULL, NULL, 'platform_owner', 'commercial-billing-test',
        ${evidence}, ${cents}
      )->>'paid_at';`;
    }
    assert.equal(sql(`SET ROLE service_role; SELECT public.review_saas_invoice_controlled(
      '${payable}', 'set_payment_instructions', 'Conferência de teste', NULL, NULL, 'platform_owner',
      'commercial-billing-test', NULL, NULL, 'Procedimento sintético autorizado'
    )->>'payment_instructions';`), 'Procedimento sintético autorizado');
    assert.throws(() => sql(review('mark_overdue')), (err) => String(err.stderr).includes('invoice_review_rejected'));
    assert.throws(() => sql(review('mark_paid', "'LOCAL-ABC'", 5000)), (err) => String(err.stderr).includes('manual_payment_amount_or_evidence_mismatch'));
    const confirmations = await Promise.all([parallelSql(review('mark_paid', "'LOCAL-ABC'", 9900)), parallelSql(review('mark_paid', "'LOCAL-ABC'", 9900))]);
    assert.ok(confirmations[0]);
    assert.equal(confirmations[0], confirmations[1]);
    assert.equal(sql(`SELECT count(*) FROM public.platform_audit_logs WHERE entity_id = '${payable}' AND action = 'SAAS_INVOICE_MARK_PAID';`), '1');
    assert.throws(() => sql(revisionRequest), (err) => String(err.stderr).includes('invoice_revision_not_available'));
    assert.throws(() => sql(review('void')), (err) => String(err.stderr).includes('invoice_review_rejected'));
    assert.equal(sql("SELECT has_function_privilege('authenticated', 'public.publish_saas_plan_version(uuid,uuid)', 'EXECUTE');"), 'f');
    assert.equal(sql("SELECT has_function_privilege('authenticated', 'public.review_saas_invoice_controlled(uuid,text,text,uuid,uuid,text,text,text,bigint,text)', 'EXECUTE');"), 'f');

    // MVP-13D.2 — same disposable chain, independent invoice.
    const onlineInvoice=sql(`SELECT public.generate_saas_invoice_atomic(
      '${tenant}', '${subscription}', '${version}', '2026-11', 'America/Sao_Paulo',
      '2026-11-01T03:00:00Z', '2026-12-01T03:00:00Z',
      '{}', 50000, 500, 0, 0, 0, 50000, 0, 10, 0, 0, '{}', '{}', '{}', '{}', '{}',
      '[{"revenueKind":"subscription_fee","lineCategory":"base_fee","code":"starter","description":"Starter","quantity":1,"unitAmountCents":9900,"amountCents":9900}]',
      9900, 0, 0, 9900, current_date + 2, 'issued')->>'invoiceId';`);
    const reserve = (tenantId=tenant) => `SET ROLE service_role; SELECT public.reserve_saas_invoice_checkout(
      '${onlineInvoice}','${tenantId}',gen_random_uuid(),'123','sandbox')->>'id';`;
    assert.throws(()=>sql(reserve()),err=>String(err.stderr).includes('external_billing_disabled'));
    sql("UPDATE public.platform_settings SET external_billing_enabled=true WHERE id='default';");
    assert.throws(()=>sql(reserve('ff87fb79-c8d3-4993-a441-1fa656ae8939')),err=>String(err.stderr).includes('invoice_not_found'));
    const attempts=await Promise.all([parallelSql(reserve()),parallelSql(reserve())]);
    assert.equal(attempts[0],attempts[1]);
    const attempt=attempts[0];
    assert.throws(()=>sql(`UPDATE public.saas_invoices SET status='voided' WHERE id='${onlineInvoice}'`),err=>String(err.stderr).includes('external_checkout_open'));
    const observe = (id,paid,status,detail,receiver='123')=>`SET ROLE service_role; SELECT public.observe_saas_invoice_checkout(
      '${id}','ORDTST1234567890','${receiver}','sandbox','BRL',9900,${paid},'${status}','${detail}',NULL)->>'state';`;
    assert.throws(()=>sql(observe(attempt,9900,'processed','accredited','456')),err=>String(err.stderr).includes('checkout_identity_mismatch'));
    assert.equal(sql(observe(attempt,0,'created','created')),'open');
    assert.equal(sql(`SELECT status FROM public.saas_invoices WHERE id='${onlineInvoice}'`),'issued');
    const settles=await Promise.all([parallelSql(observe(attempt,9900,'processed','accredited')),parallelSql(observe(attempt,9900,'processed','accredited'))]);
    assert.deepEqual(settles,['paid','paid']);
    assert.equal(sql(`SELECT status FROM public.saas_invoices WHERE id='${onlineInvoice}'`),'paid');
    assert.equal(sql(`SELECT count(*) FROM public.platform_audit_logs WHERE entity_id='${attempt}' AND action='SAAS_CHECKOUT_PAID'`),'1');
    assert.equal(sql("SELECT has_table_privilege('authenticated','public.saas_invoice_checkouts','SELECT')"),'f');
    assert.equal(sql("SELECT has_function_privilege('anon','public.reserve_saas_invoice_checkout(uuid,uuid,uuid,text,text)','EXECUTE')"),'f');
    sql("UPDATE public.platform_settings SET external_billing_enabled=false WHERE id='default';");

    const legacyTenant = sql(`SELECT tenant_id FROM public.subscriptions WHERE id = '${legacySubscription}';`);
    const lifecycle = (action, actor = 'NULL') => `SET ROLE service_role; SELECT public.change_saas_subscription_lifecycle(
      '${legacySubscription}', '${legacyTenant}',
      '${action}', NULL, NULL, ${actor}, NULL, 'platform_owner', 'Transição de teste', 'commercial-lifecycle-test'
    )->>'status';`;
    assert.throws(() => sql(lifecycle('cancel', "'ff87fb79-c8d3-4993-a441-1fa656ae8939'")),
      (err) => String(err.stderr).includes('foreign key constraint'));
    assert.equal(sql(`SELECT status FROM public.subscriptions WHERE id = '${legacySubscription}';`), 'active');
    assert.equal(sql(`SELECT count(*) FROM public.subscription_events WHERE subscription_id = '${legacySubscription}';`), '0');
    assert.equal(sql(lifecycle('cancel')), 'canceled');
    assert.equal(sql(lifecycle('reactivate')), 'active');
    assert.equal(sql(`SELECT count(*) FROM public.subscription_events WHERE subscription_id = '${legacySubscription}' AND event_type IN ('canceled','reactivated');`), '2');
    assert.equal(sql(`SELECT count(*) FROM public.platform_audit_logs WHERE entity_id = '${legacySubscription}' AND action IN ('SUBSCRIPTION_CANCEL','SUBSCRIPTION_REACTIVATE');`), '2');

    sql(`UPDATE public.plan_versions SET effective_until = now() - interval '1 second' WHERE id = '${next}';`);
    assert.throws(() => sql(publish(next)), (err) => String(err.stderr).includes('plan_version_not_publishable'));
    assert.throws(() => sql(`SET ROLE service_role; SELECT public.set_saas_plan_availability('${plan}',true);`),
      (err) => String(err.stderr).includes('plan_without_live_version'));
    assert.equal(sql(`SET ROLE service_role; SELECT public.retire_saas_plan_version('${plan}', '${next}')->>'status';`), 'retired');
    assert.equal(sql(`SELECT is_active FROM public.plans WHERE id = '${plan}';`), 'f');
    assert.throws(() => sql(`SET ROLE service_role; SELECT public.set_saas_plan_availability('${plan}',true);`),
      (err) => String(err.stderr).includes('plan_without_live_version'));
    assert.equal(sql(`SELECT plan_version_id FROM public.subscriptions WHERE id = '${subscription}';`), next);
    assert.equal(sql(legacyBinding), previousBinding);
    console.log('PostgreSQL 17.11: upgrade, publicação, ciclo atômico, aposentadoria, entitlements, adicionais, revisão e baixa validados.');
  } finally {
    stopDisposable(name);
  }
}

function sqlVersion() {
  return psql(name, 'postgres', 'SHOW server_version;').trim();
}

main().catch((error) => {
  console.error(String(error.stderr || error));
  process.exitCode = 1;
});
