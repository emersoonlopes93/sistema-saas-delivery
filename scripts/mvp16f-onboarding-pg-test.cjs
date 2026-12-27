'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readdirSync, readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const {
  startDisposable,
  stopDisposable,
  psql,
  execAsync,
  applyRepositoryMigrations,
} = require('./lib/disposable-db.cjs');

const name = 'pedehub-mvp16f-' + process.pid;

const parallelSql = async (db, statement) => {
  const { stdout } = await execAsync('docker', [
    'exec',
    name,
    'psql',
    '-X',
    '-qAt',
    '-v',
    'ON_ERROR_STOP=1',
    '-U',
    'supabase_admin',
    '-d',
    db,
    '-c',
    statement,
  ]);
  return stdout.trim();
};

const GOTRUE_AUTH_BOOTSTRAP = `
  CREATE TABLE IF NOT EXISTS storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text, owner uuid, metadata jsonb);
  CREATE TABLE IF NOT EXISTS auth.sessions(id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users, not_after timestamptz, created_at timestamptz DEFAULT now());
  CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
    SELECT COALESCE(
      NULLIF(current_setting('request.jwt.claim.sub', true), ''),
      (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
    )::uuid;
  $$;
  CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
    SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb);
  $$;
  GRANT USAGE ON SCHEMA public, auth TO authenticated;
  GRANT EXECUTE ON FUNCTION auth.uid(), auth.jwt() TO authenticated;
  ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;
  ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
  ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS banned_until timestamptz;
`;

async function main() {
  try {
    await startDisposable(name);

    // 1. Clean install on bare supabase/postgres:17.11 image (WITHOUT GoTrue-added columns on auth.users).
    // Proves migration #81 applies cleanly on all CI disposable DB scripts and fails closed on email confirmation.
    const cleanDb = 'wizard_clean';
    const totalClean = applyRepositoryMigrations(name, cleanDb, {
      bootstrapSql:
        'CREATE TABLE IF NOT EXISTS storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text, owner uuid, metadata jsonb);',
    });
    const cleanSql = (q) => psql(name, cleanDb, q).trim();
    const bareUser = randomUUID();
    cleanSql(
      `INSERT INTO auth.users(id, email, created_at, raw_user_meta_data) VALUES ('${bareUser}', 'bare@test.local', now(), '{"signup_source":"merchant-web","merchant_contact_opt_in":true}');`,
    );
    assert.equal(cleanSql(`SELECT stage || ':' || coalesce(email, 'NULL') FROM public.list_merchant_signup_leads(0) WHERE id='${bareUser}';`), 'awaiting_confirmation:NULL');
    console.log(`MVP-16F clean install (${totalClean} migrations, bare auth.users): fail-closed OK.`);

    // 2. Upgrade scenario (#80 -> #81) on GoTrue-compatible auth.users schema.
    const db = 'wizard_upgrade';
    const migrationsDir = resolve(__dirname, '../supabase/migrations');
    const allFiles = readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
    const mvp16fIndex = allFiles.indexOf('20261222120000_mvp16f_onboarding_drafts.sql');
    assert.ok(mvp16fIndex > 0, 'MVP-16F migration must be present');

    applyRepositoryMigrations(name, db, {
      files: allFiles.slice(0, mvp16fIndex),
      bootstrapSql: GOTRUE_AUTH_BOOTSTRAP,
    });

    const sql = (q) => psql(name, db, q).trim();
    const asUser = (uid, email, q) =>
      sql(
        `SET ROLE authenticated; SET request.jwt.claims='{"sub":"${uid}","email":"${email}","role":"authenticated"}'; ${q}`,
      );
    const asUserAsync = (uid, email, q) =>
      parallelSql(
        db,
        `SET ROLE authenticated; SET request.jwt.claims='{"sub":"${uid}","email":"${email}","role":"authenticated"}'; ${q}`,
      );

    // Existing account onboarded BEFORE migration #81 (upgrade compatibility).
    const preUpgradeUser = randomUUID();
    sql(
      `INSERT INTO auth.users(id, email, created_at, email_confirmed_at, raw_user_meta_data)
       VALUES ('${preUpgradeUser}', 'pre@test.local', now(), now(), '{"signup_source":"merchant-web"}');`,
    );
    const prePayload = {
      tenant: { name: 'Pre Upgrade', slug: 'pre-upgrade' },
      store: { name: 'Matriz Pre', slug: 'matriz-pre', phone: '11999990001' },
    };
    const preRes = JSON.parse(asUser(preUpgradeUser, 'pre@test.local', `SELECT public.complete_onboarding('${JSON.stringify(prePayload)}');`));
    assert.ok(preRes.store.id);

    // Apply migration #81 (and any subsequent migrations).
    for (const file of allFiles.slice(mvp16fIndex)) {
      sql(readFileSync(resolve(migrationsDir, file), 'utf8'));
    }

    // Automatic public links preserve pre-existing legacy stores.
    assert.equal(sql(`SELECT public_slug IS NULL FROM public.stores WHERE id='${preRes.store.id}';`), 't');

    // 3. ACL / privilege checks for anon and authenticated.
    for (const role of ['anon', 'authenticated']) {
      assert.equal(sql(`SELECT has_table_privilege('${role}','public.merchant_onboarding_drafts','SELECT');`), 'f');
      assert.equal(sql(`SELECT has_table_privilege('${role}','public.merchant_onboarding_drafts','INSERT');`), 'f');
      assert.equal(sql(`SELECT has_function_privilege('${role}','public.list_merchant_signup_leads(integer)','EXECUTE');`), 'f');
      assert.equal(sql(`SELECT has_function_privilege('${role}','public.save_merchant_onboarding_draft(uuid,jsonb,timestamptz)','EXECUTE');`), 'f');
      assert.equal(sql(`SELECT has_function_privilege('${role}','public.complete_onboarding_before_setup(jsonb)','EXECUTE');`), 'f');
      assert.equal(sql(`SELECT has_function_privilege('${role}','public.allocate_store_public_slug(text)','EXECUTE');`), 'f');
    }
    assert.equal(sql(`SELECT has_function_privilege('anon','public.complete_onboarding(jsonb)','EXECUTE');`), 'f');
    assert.equal(sql(`SELECT has_function_privilege('authenticated','public.complete_onboarding(jsonb)','EXECUTE');`), 't');
    assert.equal(sql(`SELECT relrowsecurity FROM pg_class WHERE oid = 'public.merchant_onboarding_drafts'::regclass;`), 't');

    // 4. Leads visibility, privacy, opt-in, and identity isolation.
    const uDelivery = randomUUID();
    const uPickup = randomUUID();
    const uLegacy = randomUUID();
    const uNoOptIn = randomUUID();
    const uUnconfirmed = randomUUID();
    const uConsumer = randomUUID();
    const uPlatform = randomUUID();
    const uBanned = randomUUID();
    const uDeleted = randomUUID();
    const uOld = randomUUID();
    const uOtherSource = randomUUID();

    sql(`
      INSERT INTO auth.users(id, email, created_at, email_confirmed_at, deleted_at, banned_until, raw_user_meta_data) VALUES
        ('${uDelivery}', 'delivery@test.local', now(), now(), NULL, NULL, '{"signup_source":"merchant-web","merchant_contact_opt_in":true}'),
        ('${uPickup}', 'pickup@test.local', now(), now(), NULL, NULL, '{"signup_source":"merchant-web","merchant_contact_opt_in":true}'),
        ('${uLegacy}', 'legacy@test.local', now(), now(), NULL, NULL, '{"signup_source":"merchant-web","merchant_contact_opt_in":false}'),
        ('${uNoOptIn}', 'noopt@test.local', now(), now(), NULL, NULL, '{"signup_source":"merchant-web","merchant_contact_opt_in":false}'),
        ('${uUnconfirmed}', 'pending@test.local', now(), NULL, NULL, NULL, '{"signup_source":"merchant-web","merchant_contact_opt_in":true}'),
        ('${uConsumer}', 'consumer@test.local', now(), now(), NULL, NULL, '{"signup_source":"merchant-web","merchant_contact_opt_in":true}'),
        ('${uPlatform}', 'staff@test.local', now(), now(), NULL, NULL, '{"signup_source":"merchant-web","merchant_contact_opt_in":true}'),
        ('${uBanned}', 'banned@test.local', now(), now(), NULL, now() + interval '1 day', '{"signup_source":"merchant-web","merchant_contact_opt_in":true}'),
        ('${uDeleted}', 'deleted@test.local', now(), now(), now(), NULL, '{"signup_source":"merchant-web","merchant_contact_opt_in":true}'),
        ('${uOld}', 'old@test.local', now() - interval '31 days', now() - interval '31 days', NULL, NULL, '{"signup_source":"merchant-web","merchant_contact_opt_in":true}'),
        ('${uOtherSource}', 'other@test.local', now(), now(), NULL, NULL, '{}');
    `);
    sql(`INSERT INTO public.consumer_accounts(auth_user_id, full_name, email) VALUES ('${uConsumer}', 'Consumidor Teste', 'consumer@test.local');`);
    sql(`INSERT INTO public.platform_users(user_id, email, full_name, role, status) VALUES ('${uPlatform}', 'staff@test.local', 'Equipe Plataforma', 'support', 'active');`);

    // Expected leads: uDelivery, uPickup, uLegacy, uNoOptIn, uUnconfirmed (5 total).
    // Excluded: preUpgradeUser (has tenant_membership), uConsumer, uPlatform, uBanned, uDeleted, uOld, uOtherSource.
    assert.equal(sql(`SELECT count(*) FROM public.list_merchant_signup_leads(0);`), '5');
    assert.equal(sql(`SELECT stage || ':' || coalesce(email, 'NULL') FROM public.list_merchant_signup_leads(0) WHERE id='${uDelivery}';`), 'awaiting_setup:delivery@test.local');
    assert.equal(sql(`SELECT stage || ':' || coalesce(email, 'NULL') FROM public.list_merchant_signup_leads(0) WHERE id='${uNoOptIn}';`), 'awaiting_setup:NULL');
    assert.equal(sql(`SELECT stage || ':' || coalesce(email, 'NULL') FROM public.list_merchant_signup_leads(0) WHERE id='${uUnconfirmed}';`), 'awaiting_confirmation:NULL');
    for (const excluded of [preUpgradeUser, uConsumer, uPlatform, uBanned, uDeleted, uOld, uOtherSource]) {
      assert.equal(sql(`SELECT count(*) FROM public.list_merchant_signup_leads(0) WHERE id='${excluded}';`), '0');
    }

    // 5. Draft saving, optimistic locking, concurrency, and stage transition.
    const stamp1 = sql(`SET ROLE service_role; SELECT public.save_merchant_onboarding_draft('${uDelivery}','{"step":2,"tenantName":"Pizzaria Entrega"}',NULL);`);
    assert.equal(sql(`SELECT stage || ':' || coalesce(business_name, '') FROM public.list_merchant_signup_leads(0) WHERE id='${uDelivery}';`), 'onboarding_started:Pizzaria Entrega');
    assert.throws(() => sql(`SET ROLE service_role; SELECT public.save_merchant_onboarding_draft('${uDelivery}','{"step":2}',NULL);`), (err) => String(err.stderr).includes('draft conflict'));

    // Concurrent draft updates with same expected revision: exactly 1 succeeds, 1 conflicts (40001).
    const draftRace = await Promise.allSettled([
      parallelSql(db, `SET ROLE service_role; SELECT public.save_merchant_onboarding_draft('${uDelivery}','{"step":2,"tenantName":"Device A"}','${stamp1}');`),
      parallelSql(db, `SET ROLE service_role; SELECT public.save_merchant_onboarding_draft('${uDelivery}','{"step":2,"tenantName":"Device B"}','${stamp1}');`),
    ]);
    assert.equal(draftRace.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(draftRace.filter((r) => r.status === 'rejected').length, 1);
    assert.match(String(draftRace.find((r) => r.status === 'rejected').reason.stderr), /draft conflict/);

    // Platform user and consumer cannot save drafts.
    assert.throws(() => sql(`SET ROLE service_role; SELECT public.save_merchant_onboarding_draft('${uPlatform}','{"step":1}',NULL);`));
    assert.throws(() => sql(`SET ROLE service_role; SELECT public.save_merchant_onboarding_draft('${uConsumer}','{"step":1}',NULL);`));

    // 6. Unconfirmed user cannot complete onboarding with setup; invalid setup rolls back atomically.
    const deliveryPayload = {
      tenant: { name: 'Pizzaria Entrega', slug: 'pizzaria-entrega' },
      store: {
        name: 'Matriz Entrega',
        slug: 'matriz-entrega',
        phone: '11999999999',
        address: { city: 'Santos', state: 'SP', street: 'Rua Exemplo', number: '10', neighborhood: 'Centro', zipCode: '11000000' },
      },
      setup: {
        delivery: true,
        pickup: false,
        cash: true,
        card: false,
        pix: false,
        days: [1, 2],
        opening: '18:00',
        closing: '02:00',
        neighborhood: 'Centro',
        feeCents: 500,
      },
    };
    assert.throws(
      () => asUser(uUnconfirmed, 'pending@test.local', `SELECT public.complete_onboarding('${JSON.stringify(deliveryPayload)}');`),
      (err) => String(err.stderr).includes('onboarding not eligible'),
    );
    const badPayload = { ...deliveryPayload, setup: { ...deliveryPayload.setup, neighborhood: '' } };
    assert.throws(
      () => asUser(uDelivery, 'delivery@test.local', `SELECT public.complete_onboarding('${JSON.stringify(badPayload)}');`),
      (err) => String(err.stderr).includes('invalid delivery setup'),
    );
    assert.equal(sql(`SELECT count(*) FROM public.tenants WHERE slug='pizzaria-entrega';`), '0');

    // 7. Concurrent onboarding submission + draft save race: idempotent, single tenant/store/zone, no orphan draft.
    const latestDraftStamp = sql(`SELECT updated_at FROM public.merchant_onboarding_drafts WHERE user_id='${uDelivery}';`);
    const [r1, r2, draftDuringOnboard] = await Promise.allSettled([
      asUserAsync(uDelivery, 'delivery@test.local', `SELECT public.complete_onboarding('${JSON.stringify(deliveryPayload)}');`),
      asUserAsync(uDelivery, 'delivery@test.local', `SELECT public.complete_onboarding('${JSON.stringify(deliveryPayload)}');`),
      parallelSql(db, `SET ROLE service_role; SELECT public.save_merchant_onboarding_draft('${uDelivery}','{"step":3}','${latestDraftStamp}');`),
    ]);
    assert.equal(r1.status, 'fulfilled');
    assert.equal(r2.status, 'fulfilled');
    const resDelivery = JSON.parse(r1.value);
    assert.equal(JSON.parse(r2.value).store.id, resDelivery.store.id);
    assert.equal(resDelivery.store.publicSlug, 'pizzaria-entrega');
    assert.equal(JSON.parse(r2.value).store.publicSlug, resDelivery.store.publicSlug);
    assert.equal(sql(`SELECT public_slug FROM public.stores WHERE id='${resDelivery.store.id}';`), resDelivery.store.publicSlug);
    assert.equal(sql(`SELECT count(*) FROM public.merchant_onboarding_drafts WHERE user_id='${uDelivery}';`), '0');
    assert.equal(sql(`SELECT count(*) FROM public.delivery_zones WHERE store_id='${resDelivery.store.id}';`), '1');
    assert.equal(sql(`SELECT fee_cents FROM public.delivery_zones WHERE store_id='${resDelivery.store.id}';`), '500');
    assert.equal(sql(`SELECT mode FROM public.delivery_area_modes WHERE store_id='${resDelivery.store.id}';`), 'LEGACY');
    assert.equal(
      sql(`SELECT delivery_enabled AND NOT pickup_enabled AND cash_enabled AND NOT card_enabled AND NOT pix_enabled FROM public.store_order_settings WHERE store_id='${resDelivery.store.id}';`),
      't',
    );
    assert.equal(
      sql(`SELECT (settings->>'allowDelivery')::boolean AND NOT (settings->>'allowTakeout')::boolean FROM public.stores WHERE id='${resDelivery.store.id}';`),
      't',
    );
    assert.equal(sql(`SELECT count(*) FROM public.store_operating_hours WHERE store_id='${resDelivery.store.id}' AND spans_next_day;`), '2');
    assert.equal(sql(`SELECT schedule_enforced FROM public.store_operating_status WHERE store_id='${resDelivery.store.id}';`), 't');
    // Verify real operating hours evaluator consumes the configured schedule (Monday 2026-12-21 19:00 BRT = open; 10:00 BRT = closed).
    assert.equal(
      sql(`SET ROLE service_role; SELECT public.evaluate_store_operating_state('${resDelivery.tenant.id}','${resDelivery.store.id}','2026-12-21T19:00:00-03:00'::timestamptz)->>'status';`),
      'open',
    );
    assert.equal(
      sql(`SET ROLE service_role; SELECT public.evaluate_store_operating_state('${resDelivery.tenant.id}','${resDelivery.store.id}','2026-12-21T10:00:00-03:00'::timestamptz)->>'status';`),
      'closed',
    );
    // Completed user disappears from leads and cannot save new drafts or create a second tenant with setup.
    assert.equal(sql(`SELECT count(*) FROM public.list_merchant_signup_leads(0) WHERE id='${uDelivery}';`), '0');
    assert.throws(() => sql(`SET ROLE service_role; SELECT public.save_merchant_onboarding_draft('${uDelivery}','{}',NULL);`));
    assert.throws(
      () =>
        asUser(
          uDelivery,
          'delivery@test.local',
          `SELECT public.complete_onboarding('${JSON.stringify({ ...deliveryPayload, tenant: { name: 'Outra', slug: 'outra-empresa' } })}');`,
        ),
      (err) => String(err.stderr).includes('onboarding already completed'),
    );
    // Retry with altered setup does NOT mutate existing store settings or fee.
    deliveryPayload.setup.feeCents = 9900;
    assert.equal(JSON.parse(asUser(uDelivery, 'delivery@test.local', `SELECT public.complete_onboarding('${JSON.stringify(deliveryPayload)}');`)).store.id, resDelivery.store.id);
    assert.equal(sql(`SELECT fee_cents FROM public.delivery_zones WHERE store_id='${resDelivery.store.id}';`), '500');
    void draftDuringOnboard;

    // 8. Pickup-only onboarding: no delivery zone, no delivery_area_modes row, pickup_enabled=true, delivery_enabled=false.
    const pickupPayload = {
      tenant: { name: 'Cafe Retirada', slug: 'cafe-retirada' },
      store: { name: 'Cafe Retirada', slug: 'cafe-retirada', publicSlug: resDelivery.store.publicSlug, phone: '11988887777', address: { city: 'Santos', state: 'SP' } },
      setup: { delivery: false, pickup: true, cash: false, card: true, pix: true, days: [1, 3, 5], opening: '08:00', closing: '18:00', neighborhood: '', feeCents: 0 },
    };
    const resPickup = JSON.parse(asUser(uPickup, 'pickup@test.local', `SELECT public.complete_onboarding('${JSON.stringify(pickupPayload)}');`));
    assert.equal(resPickup.store.publicSlug, 'pizzaria-entrega-2');
    assert.equal(sql(`SELECT public_slug FROM public.stores WHERE id='${resPickup.store.id}';`), resPickup.store.publicSlug);
    assert.equal(
      sql(`SELECT NOT delivery_enabled AND pickup_enabled AND NOT cash_enabled AND card_enabled AND pix_enabled FROM public.store_order_settings WHERE store_id='${resPickup.store.id}';`),
      't',
    );
    assert.equal(sql(`SELECT count(*) FROM public.delivery_zones WHERE store_id='${resPickup.store.id}';`), '0');
    assert.equal(sql(`SELECT count(*) FROM public.delivery_area_modes WHERE store_id='${resPickup.store.id}';`), '0');
    assert.equal(sql(`SELECT count(*) FROM public.store_operating_hours WHERE store_id='${resPickup.store.id}' AND NOT spans_next_day;`), '3');

    // 9. Backward compatibility: legacy onboarding call WITHOUT setup still works and cleans up any draft.
    sql(`SET ROLE service_role; SELECT public.save_merchant_onboarding_draft('${uLegacy}','{"step":1,"tenantName":"Legacy"}',NULL);`);
    const legacyPayload = {
      tenant: { name: 'Legacy Store', slug: 'legacy-store' },
      store: { name: 'Legacy Matriz', slug: 'legacy-matriz', publicSlug: 'meu-endereco-curto', phone: '11977776666' },
    };
    const resLegacy = JSON.parse(asUser(uLegacy, 'legacy@test.local', `SELECT public.complete_onboarding('${JSON.stringify(legacyPayload)}');`));
    assert.ok(resLegacy.store.id);
    assert.equal(resLegacy.store.publicSlug, 'meu-endereco-curto');
    assert.equal(sql(`SELECT count(*) FROM public.merchant_onboarding_drafts WHERE user_id='${uLegacy}';`), '0');

    // 10. MVP-16F.1 (Migration #82): Multiple operating shifts + distance_band delivery areas (SHADOW mode).
    const uDistance = randomUUID();
    sql(
      `INSERT INTO auth.users(id, email, created_at, email_confirmed_at, raw_user_meta_data)
       VALUES ('${uDistance}', 'distance@test.local', now(), now(), '{"signup_source":"merchant-web","merchant_contact_opt_in":true}');`,
    );
    const distancePayload = {
      tenant: { name: 'Pizzaria Distancia', slug: 'pizzaria-distancia' },
      store: {
        name: 'Matriz Distancia',
        slug: 'matriz-distancia',
        phone: '11966665555',
        address: {
          city: 'Santos',
          state: 'SP',
          street: 'Av Ana Costa',
          number: '100',
          neighborhood: 'Gonzaga',
          zipCode: '11060001',
          latitude: -23.9608,
          longitude: -46.3336,
        },
      },
      setup: {
        delivery: true,
        pickup: true,
        cash: true,
        card: true,
        pix: true,
        days: [1, 2],
        opening: '11:00',
        closing: '15:00',
        shifts: [
          { opening: '11:00', closing: '15:00' },
          { opening: '18:00', closing: '02:00' },
        ],
        deliveryMode: 'distance_band',
        neighborhood: '',
        feeCents: 0,
        storeCoordinates: { latitude: -23.9608, longitude: -46.3336 },
        distanceBands: [
          { minDistanceMeters: 0, maxDistanceMeters: 3000, feeCents: 500 },
          { minDistanceMeters: 3000, maxDistanceMeters: 6000, feeCents: 900 },
        ],
      },
    };
    const resDist = JSON.parse(asUser(uDistance, 'distance@test.local', `SELECT public.complete_onboarding('${JSON.stringify(distancePayload)}');`));
    assert.equal(sql(`SELECT count(*) FROM public.store_operating_hours WHERE store_id='${resDist.store.id}';`), '4');
    assert.equal(
      sql(`SET ROLE service_role; SELECT public.evaluate_store_operating_state('${resDist.tenant.id}','${resDist.store.id}','2026-12-21T12:00:00-03:00'::timestamptz)->>'status';`),
      'open',
    );
    assert.equal(
      sql(`SET ROLE service_role; SELECT public.evaluate_store_operating_state('${resDist.tenant.id}','${resDist.store.id}','2026-12-21T16:00:00-03:00'::timestamptz)->>'status';`),
      'closed',
    );
    assert.equal(
      sql(`SET ROLE service_role; SELECT public.evaluate_store_operating_state('${resDist.tenant.id}','${resDist.store.id}','2026-12-21T20:00:00-03:00'::timestamptz)->>'status';`),
      'open',
    );
    assert.equal(sql(`SELECT mode FROM public.delivery_area_modes WHERE store_id='${resDist.store.id}';`), 'SHADOW');
    assert.equal(sql(`SELECT count(*) FROM public.delivery_zones WHERE store_id='${resDist.store.id}';`), '0');
    assert.equal(sql(`SELECT count(*) FROM public.delivery_areas WHERE store_id='${resDist.store.id}' AND kind='distance_band' AND active;`), '2');
    // Verify real PostGIS coverage decision for band 1 (~1km), band 2 (~4.5km) and outside (~15km).
    sql(`GRANT SELECT ON public.stores, public.tenants TO service_role;`);
    const covNear = JSON.parse(
      sql(`SET ROLE service_role; SELECT public.test_delivery_coverage('${resDist.tenant.id}','${resDist.store.id}',-46.3336,-23.9518);`),
    );
    assert.equal(covNear.decision, 'allowed');
    assert.equal(covNear.feeCents, 500);
    const covMid = JSON.parse(
      sql(`SET ROLE service_role; SELECT public.test_delivery_coverage('${resDist.tenant.id}','${resDist.store.id}',-46.3336,-23.9200);`),
    );
    assert.equal(covMid.decision, 'allowed');
    assert.equal(covMid.feeCents, 900);
    const covFar = JSON.parse(
      sql(`SET ROLE service_role; SELECT public.test_delivery_coverage('${resDist.tenant.id}','${resDist.store.id}',-46.3336,-23.8000);`),
    );
    assert.notEqual(covFar.decision, 'allowed');

    // Overlapping shifts must roll back atomically (GiST exclusion constraint 23P01).
    const uOverlap = randomUUID();
    sql(
      `INSERT INTO auth.users(id, email, created_at, email_confirmed_at, raw_user_meta_data)
       VALUES ('${uOverlap}', 'overlap@test.local', now(), now(), '{"signup_source":"merchant-web"}');`,
    );
    const overlapPayload = {
      ...distancePayload,
      tenant: { name: 'Overlap Store', slug: 'overlap-store' },
      setup: {
        ...distancePayload.setup,
        shifts: [
          { opening: '11:00', closing: '15:00' },
          { opening: '14:00', closing: '18:00' },
        ],
      },
    };
    assert.throws(() => asUser(uOverlap, 'overlap@test.local', `SELECT public.complete_onboarding('${JSON.stringify(overlapPayload)}');`));
    assert.equal(sql(`SELECT count(*) FROM public.tenants WHERE slug='overlap-store';`), '0');

    // 11. Migration #83: When legacy 'starter' plan is retired and a new public commercial plan is active (PROD scenario),
    // onboarding dynamically binds the active public commercial plan instead of failing with PT409.
    sql(`
      UPDATE public.plans SET is_active = false WHERE code IN ('starter', 'pro', 'enterprise');
      UPDATE public.plan_versions SET status = 'retired' WHERE plan_code IN ('starter', 'pro', 'enterprise');
      WITH new_plan AS (
        INSERT INTO public.plans(code, name, is_active) VALUES ('plano_faturamento', 'Plano por Faturamento', true) RETURNING id
      )
      INSERT INTO public.plan_versions(plan_id, plan_code, version, model, billing_cycle, status, is_public, effective_from)
      SELECT id, 'plano_faturamento', 1, 'free', 'monthly', 'active', true, now() - interval '1 minute' FROM new_plan;
    `);
    const uRetiredStarter = randomUUID();
    sql(
      `INSERT INTO auth.users(id, email, created_at, email_confirmed_at, raw_user_meta_data)
       VALUES ('${uRetiredStarter}', 'prodplan@test.local', now(), now(), '{"signup_source":"merchant-web"}');`,
    );
    const prodPlanPayload = {
      tenant: { name: 'Loja Plano Ativo', slug: 'loja-plano-ativo' },
      store: { name: 'Matriz Plano Ativo', slug: 'matriz-plano-ativo', phone: '11955554444', address: { city: 'Santos', state: 'SP' } },
      setup: { delivery: false, pickup: true, cash: true, card: true, pix: true, days: [1, 2], opening: '18:00', closing: '23:00', neighborhood: '', feeCents: 0 },
    };
    const resProdPlan = JSON.parse(
      asUser(uRetiredStarter, 'prodplan@test.local', `SELECT public.complete_onboarding('${JSON.stringify(prodPlanPayload)}');`),
    );
    assert.equal(
      sql(`SELECT p.code || ':' || v.status FROM public.subscriptions s JOIN public.plans p ON p.id=s.plan_id JOIN public.plan_versions v ON v.id=s.plan_version_id WHERE s.tenant_id='${resProdPlan.tenant.id}';`),
      'plano_faturamento:active',
    );
    assert.equal(sql(`SELECT has_function_privilege('authenticated','public.complete_onboarding_unchecked(jsonb)','EXECUTE');`), 'f');

    console.log('MVP-16F + MVP-16F.1 + Migration #83 PostgreSQL: clean install, upgrade #80->#83, entrega bairro/distância, múltiplos turnos, resolução dinâmica de plano ativo, concorrência, rollback, compatibilidade, privacidade e ACL aprovados.');
  } finally {
    stopDisposable(name);
  }
}

main().catch((e) => {
  console.error(e.stderr ? String(e.stderr) : e);
  process.exitCode = 1;
});
