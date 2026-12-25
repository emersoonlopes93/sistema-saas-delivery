'use strict';

const assert = require('node:assert/strict');
const { readdirSync, readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const {
  startDisposable,
  stopDisposable,
  psql,
  applyRepositoryMigrations,
} = require('./lib/disposable-db.cjs');

const name = 'pedehub-mvp175-' + process.pid;

const BOOTSTRAP_SQL = `
  CREATE SCHEMA IF NOT EXISTS extensions;
  CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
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

    // 1. Clean install (all 89 migrations)
    const cleanDb = 'mvp175_clean';
    const totalClean = applyRepositoryMigrations(name, cleanDb, { bootstrapSql: BOOTSTRAP_SQL });
    console.log(`MVP-17.5 clean install (${totalClean} migrations): OK.`);

    // 2. Explicit upgrade (88 -> 89)
    const db = 'mvp175_upgrade';
    const migrationsDir = resolve(__dirname, '../supabase/migrations');
    const allFiles = readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
    const targetFile = '20261225120000_mvp17_5_combos_with_pizza.sql';
    const targetIdx = allFiles.indexOf(targetFile);
    assert.ok(targetIdx > 0, `Migration ${targetFile} deve existir`);

    applyRepositoryMigrations(name, db, {
      files: allFiles.slice(0, targetIdx),
      bootstrapSql: BOOTSTRAP_SQL,
    });
    const sql = (q) => psql(name, db, q).trim();
    for (const f of allFiles.slice(targetIdx)) {
      sql(readFileSync(resolve(migrationsDir, f), 'utf8'));
    }

    // 3. ACL check
    const aclCheck = sql(`
      SELECT has_function_privilege('anon', 'public.mvp17_combo_item_price_bounds(uuid,uuid,jsonb)', 'EXECUTE')::text
        || ',' || has_function_privilege('authenticated', 'public.mvp17_combo_item_price_bounds(uuid,uuid,jsonb)', 'EXECUTE')::text
        || ',' || has_function_privilege('service_role', 'public.mvp17_combo_item_price_bounds(uuid,uuid,jsonb)', 'EXECUTE')::text;
    `);
    assert.equal(aclCheck, 'false,false,true', `Unexpected ACLs: ${aclCheck}`);

    // 4. End-to-end DB tests on upgrade_db
    const tenantId = '11111111-1111-4111-8111-111111111111';
    const storeId = '22222222-2222-4222-8222-222222222221';
    const actorId = '33333333-3333-4333-8333-333333333331';
    const catId = '44444444-4444-4444-8444-444444444441';
    const drinkProdId = '55555555-5555-4555-8555-555555555551';
    const drinkVarId = '55555555-5555-4555-8555-555555555552';
    const borderGroupId = '66666666-6666-4666-8666-666666666661';
    const borderOptId = '66666666-6666-4666-8666-666666666662';
    const sizeId = '77777777-7777-4777-8777-777777777771';
    const sizeVarId = '77777777-7777-4777-8777-777777777772';
    const flCalabresa = '88888888-8888-4888-8888-888888888881';
    const flMussarela = '88888888-8888-4888-8888-888888888882';
    const flCamarao = '88888888-8888-4888-8888-888888888883';

    sql(`
      INSERT INTO auth.users (id, email) VALUES ('${actorId}', 'owner@test.local');
      INSERT INTO public.profiles (id, email, full_name) VALUES ('${actorId}', 'owner@test.local', 'Owner');
      INSERT INTO public.tenants (id, name, slug) VALUES ('${tenantId}', 'Pizzaria Teste', 'pizzaria-teste');
      INSERT INTO public.stores (id, tenant_id, name, slug) VALUES ('${storeId}', '${tenantId}', 'Matriz', 'matriz');
      INSERT INTO public.catalog_categories (id, tenant_id, name, slug, active, position) VALUES ('${catId}', '${tenantId}', 'Combos', 'combos', true, 0);

      INSERT INTO public.catalog_products (id, tenant_id, category_id, name, status, product_kind) VALUES ('${drinkProdId}', '${tenantId}', '${catId}', 'Coca-Cola 2L', 'active', 'simple');
      INSERT INTO public.catalog_variants (id, tenant_id, product_id, name, price_cents, active) VALUES ('${drinkVarId}', '${tenantId}', '${drinkProdId}', '2L', 1200, true);
      INSERT INTO public.catalog_store_variants (tenant_id, store_id, product_id, variant_id, available) VALUES ('${tenantId}', '${storeId}', '${drinkProdId}', '${drinkVarId}', true) ON CONFLICT (tenant_id, store_id, variant_id) DO UPDATE SET available = true;

      INSERT INTO public.catalog_modifier_groups (id, tenant_id, name, min_quantity, max_quantity, free_quantity, max_per_option, active)
        VALUES ('${borderGroupId}', '${tenantId}', 'Borda Recheada', 0, 1, 0, 1, true);
      INSERT INTO public.catalog_modifier_options (id, tenant_id, group_id, name, price_cents, active)
        VALUES ('${borderOptId}', '${tenantId}', '${borderGroupId}', 'Catupiry', 800, true);

      INSERT INTO public.catalog_pizza_flavors (id, tenant_id, name, active) VALUES
        ('${flCalabresa}', '${tenantId}', 'Calabresa', true),
        ('${flMussarela}', '${tenantId}', 'Mussarela', true),
        ('${flCamarao}', '${tenantId}', 'Camarao Premium', true);
    `);

    const pizzaCreate = JSON.parse(sql(`
      SELECT public.pizza_create_draft('${tenantId}', '${catId}', 'Pizza Salgada', NULL, '${actorId}', NULL)::text;
    `));
    const pizzaProdId = pizzaCreate.productId;

    sql(`
      SELECT public.pizza_save_definition(
        '${tenantId}', '${pizzaProdId}', 0,
        '${JSON.stringify({
          sizes: [{
            id: sizeId,
            variantId: sizeVarId,
            name: 'Grande',
            description: '8 fatias',
            diameterCm: 35,
            slices: 8,
            divisions: [1, 2, 3],
            flavors: [
              { flavorId: flCalabresa, priceCents: 4500, recipeVariantId: null },
              { flavorId: flMussarela, priceCents: 4000, recipeVariantId: null },
              { flavorId: flCamarao, priceCents: 6500, recipeVariantId: null },
            ],
            modifierProductId: null,
            modifierGroupIds: [borderGroupId],
          }],
        })}'::jsonb,
        '${actorId}', true
      );
      SELECT public.pizza_set_store(
        '${tenantId}', '${storeId}', '${pizzaProdId}',
        '{"expectedRevision":0,"available":true,"pricingPolicy":"highest","unavailableSizeIds":[],"unavailableFlavorIds":[],"prices":[]}'::jsonb,
        '${actorId}'
      );
    `);

    const comboCreate = JSON.parse(sql(`
      SELECT public.create_combo_draft('${tenantId}', '${catId}', 'Combo Tradicional', '1 Pizza Grande + 1 Refri 2L', 5200, 'fixed', 0)::text;
    `));
    const comboId = comboCreate.productId;
    const comboVarId = sql(`SELECT combo_variant_id FROM public.catalog_combo_definitions WHERE tenant_id = '${tenantId}' AND product_id = '${comboId}';`);

    sql(`
      INSERT INTO public.catalog_store_variants (tenant_id, store_id, product_id, variant_id, available)
      VALUES ('${tenantId}', '${storeId}', '${comboId}', '${comboVarId}', true)
      ON CONFLICT (tenant_id, store_id, variant_id) DO UPDATE SET available = true;
    `);

    const draftRes = JSON.parse(sql(`
      SELECT public.save_combo_draft(
        '${tenantId}', '${comboId}', 1,
        '${JSON.stringify({
          pricingMode: 'fixed',
          discountValue: 0,
          groups: [
            {
              name: 'Pizza Grande',
              kind: 'fixed',
              minQuantity: 1,
              maxQuantity: 1,
              items: [{
                componentProductId: pizzaProdId,
                componentVariantId: sizeVarId,
                componentKind: 'pizza',
                pizzaSizeId: sizeId,
                pizzaMaxParts: 2,
                pizzaAllowedFlavorIds: [flCalabresa, flMussarela],
                quantity: 1,
                surchargeCents: 0,
                modifiersIncluded: false,
              }],
            },
            {
              name: 'Bebida',
              kind: 'fixed',
              minQuantity: 1,
              maxQuantity: 1,
              items: [{
                componentProductId: drinkProdId,
                componentVariantId: drinkVarId,
                componentKind: 'simple',
                quantity: 1,
                surchargeCents: 0,
                modifiersIncluded: false,
              }],
            },
          ],
        })}'::jsonb
      )::text;
    `));
    assert.equal(draftRes.draftRevision, 2);

    const preview = JSON.parse(sql(`
      SELECT public.catalog_preview_combo('${tenantId}', '${storeId}', '${comboId}', 2)::text;
    `));
    assert.equal(preview.minPriceCents, 5200);
    assert.equal(preview.referenceCents, 5200);

    const pub = JSON.parse(sql(`
      SELECT public.publish_combo('${tenantId}', '${comboId}', 2, '${actorId}')::text;
    `));
    assert.equal(pub.version, 1);

    const snap = JSON.parse(sql(`
      SELECT published_snapshot::text FROM public.catalog_combo_definitions WHERE tenant_id = '${tenantId}' AND product_id = '${comboId}';
    `));
    const gPizza = snap.groups[0];
    const iPizza = gPizza.items[0];
    const gDrink = snap.groups[1];
    const iDrink = gDrink.items[0];

    const quote = JSON.parse(sql(`
      SELECT public.resolve_combo_sale(
        '${tenantId}', '${storeId}',
        '${JSON.stringify({
          comboProductId: comboId,
          comboVersion: 1,
          picks: [
            {
              groupId: gPizza.id,
              itemId: iPizza.id,
              selections: [],
              pizza: {
                pizzaVersion: 1,
                sizeId,
                parts: 2,
                flavorIds: [flCalabresa, flMussarela],
                selections: [{ optionId: borderOptId, quantity: 1 }],
              },
            },
            { groupId: gDrink.id, itemId: iDrink.id, selections: [] },
          ],
        })}'::jsonb
      )::text;
    `));

    assert.equal(quote.baseCents, 5200);
    assert.equal(quote.extrasCents, 800);
    assert.equal(quote.unitTotalCents, 6000);
    assert.equal(quote.referenceCents, 5700);
    assert.equal(quote.savingsCents, 500);
    assert.equal(quote.components[0].componentKind, 'pizza');
    assert.equal(quote.components[0].pizza.parts, 2);
    assert.equal(quote.components[0].pizza.flavors.length, 2);

    // Disallowed flavor rejected
    let rejectedFlavor = false;
    try {
      sql(`
        SELECT public.resolve_combo_sale(
          '${tenantId}', '${storeId}',
          '${JSON.stringify({
            comboProductId: comboId,
            comboVersion: 1,
            picks: [
              {
                groupId: gPizza.id,
                itemId: iPizza.id,
                selections: [],
                pizza: { pizzaVersion: 1, sizeId, parts: 1, flavorIds: [flCamarao], selections: [] },
              },
              { groupId: gDrink.id, itemId: iDrink.id, selections: [] },
            ],
          })}'::jsonb
        );
      `);
    } catch (err) {
      rejectedFlavor = String(err.message).includes('combo_pizza_flavor_not_allowed');
    }
    assert.equal(rejectedFlavor, true, 'Disallowed pizza flavor must be rejected');

    // Exceeding pizzaMaxParts rejected
    let rejectedParts = false;
    try {
      sql(`
        SELECT public.resolve_combo_sale(
          '${tenantId}', '${storeId}',
          '${JSON.stringify({
            comboProductId: comboId,
            comboVersion: 1,
            picks: [
              {
                groupId: gPizza.id,
                itemId: iPizza.id,
                selections: [],
                pizza: { pizzaVersion: 1, sizeId, parts: 3, flavorIds: [flCalabresa, flMussarela, flCalabresa], selections: [] },
              },
              { groupId: gDrink.id, itemId: iDrink.id, selections: [] },
            ],
          })}'::jsonb
        );
      `);
    } catch (err) {
      rejectedParts = String(err.message).includes('combo_pizza_parts_exceeded');
    }
    assert.equal(rejectedParts, true, 'Parts exceeding pizzaMaxParts must be rejected');

    // Duplication preserves pizza fields
    const dup = JSON.parse(sql(`
      SELECT public.duplicate_combo('${tenantId}', '${comboId}', 'Combo Tradicional Copia')::text;
    `));
    const dupSnap = JSON.parse(sql(`
      SELECT public.mvp17_combo_draft_snapshot('${tenantId}', '${dup.productId}')::text;
    `));
    assert.equal(dupSnap.groups[0].items[0].componentKind, 'pizza');
    assert.equal(dupSnap.groups[0].items[0].pizzaSizeId, sizeId);
    assert.equal(dupSnap.groups[0].items[0].pizzaMaxParts, 2);
    assert.deepEqual(dupSnap.groups[0].items[0].pizzaAllowedFlavorIds, [flCalabresa, flMussarela]);

    console.log('MVP-17.5 PostgreSQL 17.11 (clean, upgrade, ACL, pizza combo preview/publish/quote/restrictions/duplicate): PASS.');
  } finally {
    stopDisposable(name);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
