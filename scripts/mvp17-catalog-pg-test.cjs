#!/usr/bin/env node
'use strict';
/**
 * MVP-17 Migration #56 (55 -> 56) PostgreSQL 17.11 Integration & Parity Test
 *
 * Valida em instância descartável (supabase/postgres:17.11.0.011):
 *  - Upgrade a partir das 55 migrations atuais (#55 -> #56) + preservação de pedidos legados;
 *  - Compatibilidade entre versões (combos nunca ativos em catalog_products, catalog_search_products);
 *  - Ciclo de vida, CAS de revisão, publicação, bloqueio de aninhamento e arquivo de rascunho;
 *  - 4 modalidades de preço, modifiers_included, paridade exata SQL x calculateCatalogPrice (TS);
 *  - Picks repetidos independentes e combo_storefront_summary ciente da modalidade;
 *  - Agendamento por fuso horário da unidade e virada de meia-noite;
 *  - Integridade transacional em create_public_order (locks determinísticos FOR SHARE, anti-tampering,
 *    replays idempotentes preservados mesmo após pausa/alteração de preço, imutabilidade de snapshot);
 *  - Bloqueio explícito no POS e mapeamento de marketplace + preservação de pedido externo como não associado;
 *  - Vitrines, best_sellers com evidência mínima e isolamento RLS/grants (anon/authenticated negados).
 *  - Replays de criação de variante serializados pela chave UUID existente.
 */
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');

function exec(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'], ...opts });
}

function waitForPg(container, psql) {
  let stable = 0;
  for (let i = 0; i < 60; i++) {
    try {
      const res = exec('docker', ['exec', container, 'pg_isready', '-U', 'supabase_admin', '-d', 'postgres']);
      if (res.includes('accepting connections') && psql('SELECT 1;') === '1') {
        stable += 1;
        if (stable >= 3) return;
      }
    } catch {
      stable = 0;
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
  }
  throw new Error('Timeout waiting for disposable PostgreSQL 17.11');
}

function expectPgError(fn, needle) {
  let caught = null;
  try {
    fn();
  } catch (err) {
    caught = String(err.stderr || err.message || err);
  }
  assert.ok(caught, `Expected PG error containing "${needle}", but succeeded`);
  assert.ok(caught.includes(needle), `Expected PG error containing "${needle}", got:\n${caught}`);
}

function main() {
  const { calculateCatalogPrice } = require(path.join(root, 'apps/api/dist/modules/catalog/catalog-pricing.js'));
  const container = `mvp17-cat-pg-${process.pid}`;
  const psql = (sql) =>
    exec(
      'docker',
      ['exec', '-i', container, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'],
      { input: sql },
    ).trim();
  const psqlExec = (sql) =>
    exec(
      'docker',
      ['exec', '-i', container, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'],
      { input: sql },
    );

  try {
    exec('docker', [
      'run', '-d', '--name', container,
      '-e', 'POSTGRES_PASSWORD=postgres',
      'supabase/postgres:17.11.0.011',
    ]);
    waitForPg(container, psql);

    psqlExec(`
      CREATE SCHEMA IF NOT EXISTS storage;
      CREATE TABLE IF NOT EXISTS storage.buckets (id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
      CREATE TABLE IF NOT EXISTS storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text, owner uuid, metadata jsonb);
    `);

    const migDir = path.join(root, 'supabase', 'migrations');
    const files = fs.readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort();
    assert.ok(files.length >= 56, `Expected at least 56 migrations, found ${files.length}`);
    assert.ok(files[55].includes('20261203120000_mvp17_catalog_combos_showcases.sql'), `Expected migration #56 to be MVP-17, got ${files[55]}`);

    // 1. Apply migrations 1..55 (DEV baseline)
    for (const f of files.slice(0, 55)) {
      psqlExec(fs.readFileSync(path.join(migDir, f), 'utf8'));
    }

    const T = '11111111-1111-4111-8111-111111111111';
    const S_SP = '22222222-2222-4222-8222-222222222221';
    const S_MAO = '22222222-2222-4222-8222-222222222222';
    const ACTOR = '33333333-3333-4333-8333-333333333333';
    const CAT = '44444444-4444-4444-8444-444444444444';
    const P_BURGER = '55555555-5555-4555-8555-555555555551';
    const P_FRIES = '55555555-5555-4555-8555-555555555552';
    const P_SODA = '55555555-5555-4555-8555-555555555553';
    const V_BURGER = '66666666-6666-4666-8666-666666666661';
    const V_FRIES = '66666666-6666-4666-8666-666666666662';
    const V_SODA = '66666666-6666-4666-8666-666666666663';
    const MG_SAUCE = '77777777-7777-4777-8777-777777777771';
    const MO_KETCHUP = '88888888-8888-4888-8888-888888888881';
    const MO_MAYO = '88888888-8888-4888-8888-888888888882';
    const MO_CHEDDAR = '88888888-8888-4888-8888-888888888883';
    const LEGACY_IDEM = '99999999-9999-4999-8999-999999999991';
    const LEGACY_HASH = 'a'.repeat(64);

    // Seed baseline data + 1 legacy order before applying #56
    psqlExec(`
      INSERT INTO auth.users(id, email) VALUES ('${ACTOR}', 'owner@mvp17.local');
      INSERT INTO public.profiles(id, full_name, email) VALUES ('${ACTOR}', 'Owner MVP17', 'owner@mvp17.local');
      INSERT INTO public.tenants(id, name, slug, status) VALUES ('${T}', 'PedeHub Grill', 'pedehub-grill', 'active');
      INSERT INTO public.stores(id, tenant_id, name, slug, status, settings) VALUES
        ('${S_SP}', '${T}', 'Loja SP', 'loja-sp', 'active', '{"timezone":"America/Sao_Paulo"}'::jsonb),
        ('${S_MAO}', '${T}', 'Loja Manaus', 'loja-mao', 'active', '{"timezone":"America/Manaus"}'::jsonb);
      UPDATE public.store_operating_status SET manual_override = 'open';
      INSERT INTO public.store_order_settings(tenant_id, store_id, delivery_enabled, pickup_enabled, cash_enabled, card_enabled, pix_enabled)
      VALUES ('${T}', '${S_SP}', true, true, true, true, true), ('${T}', '${S_MAO}', true, true, true, true, true)
      ON CONFLICT DO NOTHING;

      INSERT INTO public.catalog_categories(id, tenant_id, name, slug, position, active)
      VALUES ('${CAT}', '${T}', 'Lanches', 'lanches', 0, true);
      INSERT INTO public.catalog_products(id, tenant_id, category_id, name, status, position) VALUES
        ('${P_BURGER}', '${T}', '${CAT}', 'Smash Burger', 'active', 0),
        ('${P_FRIES}', '${T}', '${CAT}', 'Batata Rústica', 'active', 1),
        ('${P_SODA}', '${T}', '${CAT}', 'Refrigerante Lata', 'active', 2);
      INSERT INTO public.catalog_variants(id, tenant_id, product_id, name, price_cents, active, position) VALUES
        ('${V_BURGER}', '${T}', '${P_BURGER}', 'Padrão', 2500, true, 0),
        ('${V_FRIES}', '${T}', '${P_FRIES}', 'Média', 1200, true, 0),
        ('${V_SODA}', '${T}', '${P_SODA}', '350ml', 800, true, 0);
      INSERT INTO public.catalog_store_variants(tenant_id, store_id, product_id, variant_id, available, price_override_cents) VALUES
        ('${T}', '${S_SP}', '${P_BURGER}', '${V_BURGER}', true, NULL),
        ('${T}', '${S_SP}', '${P_FRIES}', '${V_FRIES}', true, NULL),
        ('${T}', '${S_SP}', '${P_SODA}', '${V_SODA}', true, 700),
        ('${T}', '${S_MAO}', '${P_BURGER}', '${V_BURGER}', true, 2700),
        ('${T}', '${S_MAO}', '${P_FRIES}', '${V_FRIES}', true, NULL),
        ('${T}', '${S_MAO}', '${P_SODA}', '${V_SODA}', true, NULL);

      INSERT INTO public.catalog_modifier_groups(id, tenant_id, name, min_quantity, max_quantity, free_quantity, max_per_option, active, position)
      VALUES ('${MG_SAUCE}', '${T}', 'Molhos', 1, 3, 1, 2, true, 0);
      INSERT INTO public.catalog_modifier_options(id, tenant_id, group_id, name, price_cents, max_quantity, active, position) VALUES
        ('${MO_KETCHUP}', '${T}', '${MG_SAUCE}', 'Ketchup', 100, 2, true, 0),
        ('${MO_MAYO}', '${T}', '${MG_SAUCE}', 'Maionese', 200, 2, true, 1),
        ('${MO_CHEDDAR}', '${T}', '${MG_SAUCE}', 'Cheddar', 400, 2, true, 2);
      INSERT INTO public.catalog_product_groups(tenant_id, product_id, group_id, position)
      VALUES ('${T}', '${P_BURGER}', '${MG_SAUCE}', 0);

      SELECT public.create_public_order(
        '${T}'::uuid, '${S_SP}'::uuid, '${LEGACY_IDEM}'::uuid, '${LEGACY_HASH}',
        jsonb_build_object(
          'customerName', 'Cliente Legado',
          'customerPhone', '11999990000',
          'fulfillmentType', 'pickup',
          'paymentMethod', 'pix',
          'items', jsonb_build_array(
            jsonb_build_object(
              'productId', '${P_BURGER}', 'productName', 'Smash Burger',
              'variantId', '${V_BURGER}', 'variantName', 'Padrão',
              'quantity', 1, 'unitPriceCents', 2500, 'extrasCents', 0, 'totalCents', 2500,
              'modifiers', '[]'::jsonb
            )
          )
        )
      );
    `);

    // 2. Apply migration #56
    psqlExec(fs.readFileSync(path.join(migDir, files[55]), 'utf8'));

    // Upgrade the existing schema to #57 before testing the catalogue contract.
    assert.ok(files[56]?.includes('mvp17d1_catalog_ux.sql'), 'Expected MVP-17.1 migration #57');
    psqlExec(fs.readFileSync(path.join(migDir, files[56]), 'utf8'));

    // Test 1: Legacy order replay still works after #56
    const legacyReplay = JSON.parse(psql(`
      SELECT public.create_public_order(
        '${T}'::uuid, '${S_SP}'::uuid, '${LEGACY_IDEM}'::uuid, '${LEGACY_HASH}',
        '{"items":[{"quantity":1}]}'::jsonb
      );
    `));
    assert.equal(legacyReplay.replayed, true);
    assert.equal(legacyReplay.totalCents, 2500);

    // Test 2: Create combo draft & check guards (product_kind immutable, status='active' reserved, search excludes combos)
    const createdCombo = JSON.parse(psql(`
      SELECT public.create_combo_draft('${T}'::uuid, '${CAT}'::uuid, 'Combo Duplo', '2 burgers + bebida', 5000, 'fixed_plus_surcharges', 0);
    `));
    const C_ID = createdCombo.productId;
    const C_VAR = createdCombo.variantId;
    assert.equal(createdCombo.draftRevision, 1);

    expectPgError(
      () => psql(`UPDATE public.catalog_products SET status = 'active' WHERE id = '${C_ID}'`),
      'combo_status_reserved',
    );
    expectPgError(
      () => psql(`UPDATE public.catalog_products SET product_kind = 'simple' WHERE id = '${C_ID}'`),
      'combo_kind_immutable',
    );
    const simpleSearch = JSON.parse(psql(`SELECT public.catalog_search_products('${T}'::uuid, '${S_SP}'::uuid, null, null, '', null, 50, 0);`));
    assert.equal(simpleSearch.items.some((p) => p.id === C_ID), false, 'catalog_search_products must exclude combos');
    const soda = simpleSearch.items.find((p) => p.id === P_SODA);
    assert.equal(soda.category_name, 'Lanches');
    assert.equal(soda.min_price_cents, 700);
    assert.equal(soda.max_price_cents, 700);
    assert.equal(soda.available_in_store, true);
    const otherStore = JSON.parse(psql(`SELECT public.catalog_search_products('${T}'::uuid, '${S_MAO}'::uuid, null, null, 'Refrigerante', null, 1, 0);`));
    assert.equal(otherStore.total, 1);
    assert.equal(otherStore.items[0].min_price_cents, 800);
    assert.equal(JSON.parse(psql(`SELECT public.catalog_search_products('${T}'::uuid, '${S_SP}'::uuid, null, null, '', null, 1, 1);`)).items.length, 1);
    assert.equal(psql(`SELECT has_function_privilege('anon', 'public.catalog_search_products(uuid,uuid,text,uuid,text,text,integer,integer)', 'EXECUTE');`), 'f');
    assert.equal(psql(`SELECT has_function_privilege('authenticated', 'public.catalog_search_products(uuid,uuid,text,uuid,text,text,integer,integer)', 'EXECUTE');`), 'f');
    assert.equal(psql(`SELECT has_function_privilege('service_role', 'public.catalog_search_products(uuid,uuid,text,uuid,text,text,integer,integer)', 'EXECUTE');`), 't');
    const foreignTenant = JSON.parse(psql(`SELECT public.catalog_search_products('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid, '${S_SP}'::uuid, null, null, '', null, 50, 0);`));
    assert.equal(foreignTenant.total, 0);
    psqlExec(`UPDATE public.catalog_store_variants SET available = false WHERE tenant_id = '${T}' AND store_id = '${S_SP}' AND variant_id = '${V_SODA}';`);
    const unavailable = JSON.parse(psql(`SELECT public.catalog_search_products('${T}'::uuid, '${S_SP}'::uuid, null, '${CAT}'::uuid, 'Refrigerante', 'unavailable', 50, 0);`));
    assert.equal(unavailable.total, 1);
    assert.equal(unavailable.items[0].available_in_store, false);
    psqlExec(`UPDATE public.catalog_store_variants SET available = true WHERE tenant_id = '${T}' AND store_id = '${S_SP}' AND variant_id = '${V_SODA}';`);
    const inactiveVariant = '66666666-6666-4666-8666-666666666664';
    const freeVariant = '66666666-6666-4666-8666-666666666665';
    psqlExec(`
      INSERT INTO public.catalog_variants(id, tenant_id, product_id, name, price_cents, active, position) VALUES
        ('${inactiveVariant}', '${T}', '${P_SODA}', 'Inativa', 99999, false, 1),
        ('${freeVariant}', '${T}', '${P_SODA}', 'Gratuita', 0, true, 2);
      INSERT INTO public.catalog_store_variants(tenant_id, store_id, product_id, variant_id, available) VALUES
        ('${T}', '${S_SP}', '${P_SODA}', '${inactiveVariant}', true),
        ('${T}', '${S_SP}', '${P_SODA}', '${freeVariant}', true);
    `);
    const priced = JSON.parse(psql(`SELECT public.catalog_search_products('${T}'::uuid, '${S_SP}'::uuid, 'active', '${CAT}'::uuid, 'Refrigerante', 'available', 50, 0);`));
    assert.equal(priced.total, 1);
    assert.equal(priced.items[0].min_price_cents, 0);
    assert.equal(priced.items[0].max_price_cents, 700);
    const wrongStatus = JSON.parse(psql(`SELECT public.catalog_search_products('${T}'::uuid, '${S_SP}'::uuid, 'draft', '${CAT}'::uuid, 'Refrigerante', 'available', 50, 0);`));
    assert.equal(wrongStatus.total, 0);
    psqlExec(`DELETE FROM public.catalog_store_variants WHERE variant_id IN ('${inactiveVariant}', '${freeVariant}'); DELETE FROM public.catalog_variants WHERE id IN ('${inactiveVariant}', '${freeVariant}');`);

    require('./mvp17d1-pg-cases.cjs')({ psql, psqlExec, expectPgError, T, S_SP, S_MAO, P_BURGER, P_SODA, CAT });

    // The existing UUID primary key serializes variant creation replays without a schema change.
    const replayVariant = '66666666-6666-4666-8666-666666666666';
    psqlExec(`
      INSERT INTO public.catalog_variants(id, tenant_id, product_id, name, sku, price_cents, active, position)
      VALUES ('${replayVariant}', '${T}', '${P_BURGER}', 'Replay seguro', 'REPLAY-SAFE', 1500, true, 5);
    `);
    expectPgError(
      () => psql(`
        INSERT INTO public.catalog_variants(id, tenant_id, product_id, name, sku, price_cents, active, position)
        VALUES ('${replayVariant}', '${T}', '${P_BURGER}', 'Replay seguro', 'REPLAY-SAFE', 1500, true, 5);
      `),
      'duplicate key value violates unique constraint',
    );
    assert.equal(psql(`SELECT count(*) FROM public.catalog_variants WHERE id = '${replayVariant}';`), '1');

    // Test 3: Archiving an unpublished draft works (checks CHECK constraint fix)
    const draftToArchive = JSON.parse(psql(`SELECT public.create_combo_draft('${T}'::uuid, '${CAT}'::uuid, 'Combo Rascunho', null, 1000, 'fixed', 0);`));
    const archRes = JSON.parse(psql(`SELECT public.set_combo_status('${T}'::uuid, '${draftToArchive.productId}'::uuid, 'archived');`));
    assert.equal(archRes.status, 'archived');

    // Test 4: Nested combo & choice quantity != 1 blocked; CAS revision conflict; publish validations
    expectPgError(
      () => psql(`
        SELECT public.save_combo_draft('${T}'::uuid, '${C_ID}'::uuid, 1, jsonb_build_object(
          'pricingMode', 'fixed_plus_surcharges', 'discountValue', 0,
          'groups', jsonb_build_array(jsonb_build_object(
            'name', 'Aninhado', 'kind', 'fixed', 'minQuantity', 1, 'maxQuantity', 1,
            'items', jsonb_build_array(jsonb_build_object('componentProductId', '${C_ID}', 'componentVariantId', '${C_VAR}', 'quantity', 1, 'surchargeCents', 0))
          ))
        ));
      `),
      'combo_nested_not_allowed',
    );
    expectPgError(
      () => psql(`
        SELECT public.save_combo_draft('${T}'::uuid, '${C_ID}'::uuid, 1, jsonb_build_object(
          'pricingMode', 'fixed_plus_surcharges', 'discountValue', 0,
          'groups', jsonb_build_array(jsonb_build_object(
            'name', 'Escolha', 'kind', 'choice', 'minQuantity', 1, 'maxQuantity', 1,
            'items', jsonb_build_array(jsonb_build_object('componentProductId', '${P_FRIES}', 'componentVariantId', '${V_FRIES}', 'quantity', 2, 'surchargeCents', 0))
          ))
        ));
      `),
      'combo_choice_item_quantity',
    );

    // Save valid 2-group combo: 1x Burger (choice 2 picks, same component repeatable, modifiers_included=false) + 1x Choice (Fries 0 / Soda +200)
    const savedRev = JSON.parse(psql(`
      SELECT public.save_combo_draft('${T}'::uuid, '${C_ID}'::uuid, 1, jsonb_build_object(
        'pricingMode', 'fixed_plus_surcharges', 'discountValue', 0,
        'groups', jsonb_build_array(
          jsonb_build_object(
            'name', 'Burgers', 'kind', 'choice', 'minQuantity', 2, 'maxQuantity', 2,
            'items', jsonb_build_array(jsonb_build_object(
              'componentProductId', '${P_BURGER}', 'componentVariantId', '${V_BURGER}',
              'quantity', 1, 'surchargeCents', 0, 'maxPicks', 2, 'isDefault', true, 'modifiersIncluded', false
            ))
          ),
          jsonb_build_object(
            'name', 'Acompanhamento', 'kind', 'choice', 'minQuantity', 1, 'maxQuantity', 1,
            'items', jsonb_build_array(
              jsonb_build_object('componentProductId', '${P_FRIES}', 'componentVariantId', '${V_FRIES}', 'quantity', 1, 'surchargeCents', 0, 'isDefault', true, 'modifiersIncluded', false),
              jsonb_build_object('componentProductId', '${P_SODA}', 'componentVariantId', '${V_SODA}', 'quantity', 1, 'surchargeCents', 200, 'isDefault', false, 'modifiersIncluded', false)
            )
          )
        )
      ));
    `));
    assert.equal(savedRev.draftRevision, 2);

    // Stale CAS fails
    expectPgError(
      () => psql(`SELECT public.save_combo_draft('${T}'::uuid, '${C_ID}'::uuid, 1, '{"pricingMode":"fixed","discountValue":0,"groups":[]}'::jsonb);`),
      'combo_revision_conflict',
    );

    // Publish fails on stale revision, succeeds on rev 2
    expectPgError(() => psql(`SELECT public.publish_combo('${T}'::uuid, '${C_ID}'::uuid, 1, '${ACTOR}'::uuid);`), 'combo_revision_conflict');
    const pub = JSON.parse(psql(`SELECT public.publish_combo('${T}'::uuid, '${C_ID}'::uuid, 2, '${ACTOR}'::uuid);`));
    assert.equal(pub.version, 1);

    // Enable combo in Loja SP at R$ 45,00 (4500 cents)
    psqlExec(`
      INSERT INTO public.catalog_store_variants(tenant_id, store_id, product_id, variant_id, available, price_override_cents)
      VALUES ('${T}', '${S_SP}', '${C_ID}', '${C_VAR}', true, 4500);
    `);

    const publishedBeforePreview = psql(`SELECT row_to_json(d) FROM public.catalog_combo_definitions d WHERE product_id='${C_ID}'`);
    const previewSummary = JSON.parse(psql(`SELECT public.catalog_preview_combo('${T}','${S_SP}','${C_ID}',2)`));
    assert.equal(previewSummary.minPriceCents, 4500);
    assert.equal(psql(`SELECT row_to_json(d) FROM public.catalog_combo_definitions d WHERE product_id='${C_ID}'`), publishedBeforePreview, 'preview never changes the existing publication');
    assert.equal(psql(`SELECT count(*) FROM public.catalog_combo_publications WHERE product_id='${C_ID}'`), '1', 'temporary preview publication rolled back');
    const defJson = JSON.parse(psql(`SELECT published_snapshot FROM public.catalog_combo_definitions WHERE product_id = '${C_ID}'`));
    const maximum = Number(psql(`SELECT public.catalog_combo_max_price('${T}','${S_SP}','${JSON.stringify(defJson)}',4500)`));
    assert.equal(maximum,4700,'commercial maximum includes the side surcharge, excluding optional premium charges');
    const freeSnapshot = structuredClone(defJson);
    for(const group of freeSnapshot.groups) for(const item of group.items) item.modifiersIncluded=true;
    freeSnapshot.pricingMode='sum_discount_percent'; freeSnapshot.discountValue=100;
    assert.equal(Number(psql(`SELECT public.catalog_combo_max_price('${T}','${S_SP}','${JSON.stringify(freeSnapshot)}',4500)`)),0,'100 percent discount with covered modifiers has a fixed zero price');
    freeSnapshot.pricingMode='sum_discount_fixed'; freeSnapshot.discountValue=1000000;
    assert.equal(Number(psql(`SELECT public.catalog_combo_max_price('${T}','${S_SP}','${JSON.stringify(freeSnapshot)}',4500)`)),0,'a discount covering every feasible composition cannot advertise price variation');
    const sodaPublic=JSON.parse(psql(`SELECT public.catalog_public_price_summaries('${T}','${S_SP}',ARRAY['${P_SODA}'::uuid])`));
    assert.equal(sodaPublic[0].minPriceCents,700); assert.equal(sodaPublic[0].priceFrom,false);
    const G_BURGER = defJson.groups[0].id;
    const I_BURGER = defJson.groups[0].items[0].id;
    const G_SIDE = defJson.groups[1].id;
    const I_FRIES = defJson.groups[1].items[0].id;
    const I_SODA = defJson.groups[1].items[1].id;

    // Test 5: Parity between SQL price_component_modifiers and JS calculateCatalogPrice
    const pricedGroupsForTs = [{
      id: MG_SAUCE,
      min_quantity: 1,
      max_quantity: 3,
      free_quantity: 1,
      max_per_option: 2,
      active: true,
      options: [
        { id: MO_KETCHUP, price_cents: 100, max_quantity: 2, active: true },
        { id: MO_MAYO, price_cents: 200, max_quantity: 2, active: true },
        { id: MO_CHEDDAR, price_cents: 400, max_quantity: 2, active: true },
      ],
    }];
    const parityCases = [
      [{ optionId: MO_KETCHUP, quantity: 1 }],
      [{ optionId: MO_CHEDDAR, quantity: 1 }, { optionId: MO_MAYO, quantity: 2 }],
      [{ optionId: MO_KETCHUP, quantity: 2 }, { optionId: MO_CHEDDAR, quantity: 1 }],
    ];
    for (const sel of parityCases) {
      const tsRes = calculateCatalogPrice(0, pricedGroupsForTs, sel);
      const sqlRes = JSON.parse(psql(`SELECT public.price_component_modifiers('${T}'::uuid, '${P_BURGER}'::uuid, '${JSON.stringify(sel)}'::jsonb, false);`));
      assert.equal(Number(sqlRes.extrasCents), tsRes.extrasCents, `SQL vs TS modifier parity mismatch for ${JSON.stringify(sel)}`);
    }

    // Test 6: Independent repeated component picks + fixed_plus_surcharges pricing
    // Pick 1: Burger + Ketchup (100, 1 free => 0 extras)
    // Pick 2: Burger + Mayo x1 (200, 1 free => 0) + Cheddar x1 (400 => 400 extras)
    // Pick 3: Soda (+200 surcharge)
    // Total base = 4500 + 200 = 4700; extras = 400; unitTotal = 5100; reference = 2500+2500+700 = 5700; savings = 1000
    const selectionPayload = {
      comboProductId: C_ID,
      comboVersion: 1,
      picks: [
        { groupId: G_BURGER, itemId: I_BURGER, selections: [{ optionId: MO_KETCHUP, quantity: 1 }] },
        { groupId: G_BURGER, itemId: I_BURGER, selections: [{ optionId: MO_MAYO, quantity: 1 }, { optionId: MO_CHEDDAR, quantity: 1 }] },
        { groupId: G_SIDE, itemId: I_SODA, selections: [] },
      ],
    };
    const sale1 = JSON.parse(psql(`SELECT public.resolve_combo_sale('${T}'::uuid, '${S_SP}'::uuid, '${JSON.stringify(selectionPayload)}'::jsonb);`));
    assert.equal(sale1.baseCents, 4700);
    assert.equal(sale1.extrasCents, 400);
    assert.equal(sale1.unitTotalCents, 5100);
    assert.equal(sale1.referenceCents, 5700);
    assert.equal(sale1.savingsCents, 1000);
    assert.equal(sale1.components.length, 3);
    assert.notEqual(sale1.components[0].modifiers[0].optionId, sale1.components[1].modifiers[0].optionId);

    // Different config yields different compositionHash
    const altSelection = {
      ...selectionPayload,
      picks: [
        { groupId: G_BURGER, itemId: I_BURGER, selections: [{ optionId: MO_CHEDDAR, quantity: 1 }] },
        { groupId: G_BURGER, itemId: I_BURGER, selections: [{ optionId: MO_CHEDDAR, quantity: 1 }] },
        { groupId: G_SIDE, itemId: I_FRIES, selections: [] },
      ],
    };
    const saleAlt = JSON.parse(psql(`SELECT public.resolve_combo_sale('${T}'::uuid, '${S_SP}'::uuid, '${JSON.stringify(altSelection)}'::jsonb);`));
    assert.notEqual(sale1.compositionHash, saleAlt.compositionHash);

    // Test 5b: Other 3 pricing modes + modifiers_included=true (limits enforced, waivedCents tracked)
    const dup = JSON.parse(psql(`SELECT public.duplicate_combo('${T}'::uuid, '${C_ID}'::uuid, 'Combo Soma %');`));
    const C2_ID = dup.productId;
    const C2_VAR = psql(`SELECT combo_variant_id FROM public.catalog_combo_definitions WHERE product_id = '${C2_ID}'`);
    psqlExec(`
      INSERT INTO public.catalog_store_variants(tenant_id, store_id, product_id, variant_id, available) VALUES ('${T}', '${S_SP}', '${C2_ID}', '${C2_VAR}', true);
      SELECT public.save_combo_draft('${T}'::uuid, '${C2_ID}'::uuid, 2, jsonb_build_object(
        'pricingMode', 'sum_discount_percent', 'discountValue', 15,
        'groups', jsonb_build_array(jsonb_build_object(
          'name', 'Burger Incluso', 'kind', 'fixed', 'minQuantity', 1, 'maxQuantity', 1,
          'items', jsonb_build_array(jsonb_build_object(
            'componentProductId', '${P_BURGER}', 'componentVariantId', '${V_BURGER}',
            'quantity', 1, 'surchargeCents', 100, 'modifiersIncluded', true
          ))
        ))
      ));
      SELECT public.publish_combo('${T}'::uuid, '${C2_ID}'::uuid, 3, '${ACTOR}'::uuid);
    `);
    const def2 = JSON.parse(psql(`SELECT published_snapshot FROM public.catalog_combo_definitions WHERE product_id = '${C2_ID}'`));
    const G2 = def2.groups[0].id;
    const I2 = def2.groups[0].items[0].id;
    // sum=2500 + surcharge=100 = 2600; 15% off => 2600 - 390 = 2210; Cheddar (400) waived => extrasCents = 0, waivedCents = 400; min modifier still enforced
    expectPgError(
      () => psql(`SELECT public.resolve_combo_sale('${T}'::uuid, '${S_SP}'::uuid, '${JSON.stringify({ comboProductId: C2_ID, comboVersion: 1, picks: [{ groupId: G2, itemId: I2, selections: [] }] })}'::jsonb);`),
      'modifier_group_limits',
    );
    const sale2 = JSON.parse(psql(`SELECT public.resolve_combo_sale('${T}'::uuid, '${S_SP}'::uuid, '${JSON.stringify({ comboProductId: C2_ID, comboVersion: 1, picks: [{ groupId: G2, itemId: I2, selections: [{ optionId: MO_KETCHUP, quantity: 1 }, { optionId: MO_CHEDDAR, quantity: 1 }] }] })}'::jsonb);`));
    assert.equal(sale2.baseCents, 2210);
    assert.equal(sale2.extrasCents, 0);
    assert.equal(sale2.waivedModifiersCents, 400);

    // sum_discount_fixed + fixed mode
    const dupFix = JSON.parse(psql(`SELECT public.duplicate_combo('${T}'::uuid, '${C2_ID}'::uuid, 'Combo Fixo Desc');`));
    const C3_ID = dupFix.productId;
    const C3_VAR = psql(`SELECT combo_variant_id FROM public.catalog_combo_definitions WHERE product_id = '${C3_ID}'`);
    psqlExec(`
      INSERT INTO public.catalog_store_variants(tenant_id, store_id, product_id, variant_id, available) VALUES ('${T}', '${S_SP}', '${C3_ID}', '${C3_VAR}', true);
      SELECT public.save_combo_draft('${T}'::uuid, '${C3_ID}'::uuid, 2, jsonb_build_object(
        'pricingMode', 'sum_discount_fixed', 'discountValue', 500,
        'groups', jsonb_build_array(jsonb_build_object(
          'name', 'Soda', 'kind', 'fixed', 'minQuantity', 1, 'maxQuantity', 1,
          'items', jsonb_build_array(jsonb_build_object('componentProductId', '${P_SODA}', 'componentVariantId', '${V_SODA}', 'quantity', 1, 'surchargeCents', 0))
        ))
      ));
      SELECT public.publish_combo('${T}'::uuid, '${C3_ID}'::uuid, 3, '${ACTOR}'::uuid);
    `);
    const def3 = JSON.parse(psql(`SELECT published_snapshot FROM public.catalog_combo_definitions WHERE product_id = '${C3_ID}'`));
    const sale3 = JSON.parse(psql(`SELECT public.resolve_combo_sale('${T}'::uuid, '${S_SP}'::uuid, '${JSON.stringify({ comboProductId: C3_ID, comboVersion: 1, picks: [{ groupId: def3.groups[0].id, itemId: def3.groups[0].items[0].id, selections: [] }] })}'::jsonb);`));
    assert.equal(sale3.baseCents, 200); // 700 (SP override) - 500 = 200

    // Test 7: Schedule timezone & overnight window (22:00 - 02:00)
    // 2026-12-04 is Friday (isodow 5). 01:30 America/Sao_Paulo = 04:30Z (overnight part of Thursday isodow 4!)
    const overnightThuOk = psql(`SELECT public.mvp17_schedule_ok(null, null, ARRAY[4]::smallint[], '22:00'::time, '02:00'::time, 'America/Sao_Paulo', '2026-12-04T04:30:00Z'::timestamptz);`);
    const overnightFriBlocked = psql(`SELECT public.mvp17_schedule_ok(null, null, ARRAY[5]::smallint[], '22:00'::time, '02:00'::time, 'America/Sao_Paulo', '2026-12-04T04:30:00Z'::timestamptz);`);
    assert.equal(overnightThuOk, 't');
    assert.equal(overnightFriBlocked, 'f');
    // Same UTC 01:30Z = 22:30 in Sao_Paulo (-03:00), 21:30 in Manaus (-04:00)
    assert.equal(psql(`SELECT public.mvp17_schedule_ok(null, null, NULL, '22:00'::time, '23:00'::time, 'America/Sao_Paulo', '2026-12-04T01:30:00Z'::timestamptz);`), 't');
    assert.equal(psql(`SELECT public.mvp17_schedule_ok(null, null, NULL, '22:00'::time, '23:00'::time, 'America/Manaus', '2026-12-04T01:30:00Z'::timestamptz);`), 'f');

    // Test 8: combo_storefront_summary (true min price & hides when component unavailable)
    const summaryBefore = JSON.parse(psql(`SELECT public.combo_storefront_summary('${T}'::uuid, '${S_SP}'::uuid);`));
    const c1Sum = summaryBefore.find((s) => s.productId === C_ID);
    assert.ok(c1Sum);
    // Min price of C1: base 4500 + Fries (surcharge 0) + 2x Burger (min mod cost: min_quantity=1, free_quantity=1 => 0) = 4500; ref = 2500+2500+1200 = 6200; savings = 1700
    assert.equal(c1Sum.minPriceCents, 4500);
    assert.equal(c1Sum.referenceCents, 6200);
    assert.equal(c1Sum.savingsCents, 1700);
    const c2Sum = summaryBefore.find((s) => s.productId === C2_ID);
    assert.equal(c2Sum.minPriceCents, 2210); // modifiers_included=true -> 0 mod cost

    // Disable Burger in Loja SP -> C1 and C2 disappear, C3 (only Soda) stays!
    psqlExec(`UPDATE public.catalog_store_variants SET available = false WHERE store_id = '${S_SP}' AND variant_id = '${V_BURGER}';`);
    const summaryNoBurger = JSON.parse(psql(`SELECT public.combo_storefront_summary('${T}'::uuid, '${S_SP}'::uuid);`));
    assert.equal(summaryNoBurger.some((s) => s.productId === C_ID), false);
    assert.equal(summaryNoBurger.some((s) => s.productId === C2_ID), false);
    assert.equal(summaryNoBurger.some((s) => s.productId === C3_ID), true);
    psqlExec(`UPDATE public.catalog_store_variants SET available = true WHERE store_id = '${S_SP}' AND variant_id = '${V_BURGER}';`);

    // Test 9: Transactional create_public_order for combos + tamper rejection + immutability + replay + locks
    const COMBO_IDEM = '99999999-9999-4999-8999-999999999992';
    const COMBO_HASH = 'b'.repeat(64);
    const makeComboOrderPayload = (unitPriceCents = 4700, extrasCents = 400, comboVersion = 1, itemKind = 'combo') => ({
      customerName: 'Cliente Combo',
      customerPhone: '11988887777',
      fulfillmentType: 'pickup',
      paymentMethod: 'pix',
      items: [{
        itemKind,
        productId: C_ID,
        productName: 'Combo Duplo',
        variantId: C_VAR,
        variantName: 'Combo',
        quantity: 1,
        unitPriceCents,
        extrasCents,
        totalCents: unitPriceCents + extrasCents,
        combo: itemKind === 'combo' ? { comboVersion, picks: selectionPayload.picks } : undefined,
      }],
    });

    // Reject combo sent as simple item
    expectPgError(
      () => psql(`SELECT public.create_public_order('${T}'::uuid, '${S_SP}'::uuid, '99999999-9999-4999-8999-999999999993'::uuid, '${'c'.repeat(64)}', '${JSON.stringify(makeComboOrderPayload(4700, 400, 1, 'simple'))}'::jsonb);`),
      'combo_requires_composition',
    );
    // Reject price tamper
    expectPgError(
      () => psql(`SELECT public.create_public_order('${T}'::uuid, '${S_SP}'::uuid, '99999999-9999-4999-8999-999999999994'::uuid, '${'d'.repeat(64)}', '${JSON.stringify(makeComboOrderPayload(100, 0, 1, 'combo'))}'::jsonb);`),
      'combo_price_changed',
    );
    // Reject version mismatch
    expectPgError(
      () => psql(`SELECT public.create_public_order('${T}'::uuid, '${S_SP}'::uuid, '99999999-9999-4999-8999-999999999995'::uuid, '${'e'.repeat(64)}', '${JSON.stringify(makeComboOrderPayload(4700, 400, 99, 'combo'))}'::jsonb);`),
      'combo_version_changed',
    );

    // Valid combo order succeeds
    const comboOrder = JSON.parse(psql(`
      SELECT public.create_public_order('${T}'::uuid, '${S_SP}'::uuid, '${COMBO_IDEM}'::uuid, '${COMBO_HASH}', '${JSON.stringify(makeComboOrderPayload())}'::jsonb);
    `));
    assert.equal(comboOrder.replayed, false);
    assert.equal(comboOrder.totalCents, 5100);

    const savedOi = JSON.parse(psql(`
      SELECT jsonb_build_object('item_kind', item_kind, 'combo_version', combo_version, 'composition_hash', composition_hash, 'components', jsonb_array_length(composition_snapshot->'components'))
      FROM public.order_items WHERE order_id = '${comboOrder.id}';
    `));
    assert.equal(savedOi.item_kind, 'combo');
    assert.equal(savedOi.combo_version, 1);
    assert.equal(savedOi.composition_hash, sale1.compositionHash);
    assert.equal(savedOi.components, 3);

    // Snapshot is immutable
    expectPgError(
      () => psql(`UPDATE public.order_items SET composition_snapshot = '{}'::jsonb WHERE order_id = '${comboOrder.id}';`),
      'composition_snapshot_immutable',
    );

    // Replay STILL works AFTER combo is paused and base price is changed!
    psqlExec(`
      SELECT public.set_combo_status('${T}'::uuid, '${C_ID}'::uuid, 'paused');
      UPDATE public.catalog_store_variants SET price_override_cents = 9999 WHERE store_id = '${S_SP}' AND variant_id = '${C_VAR}';
    `);
    const comboReplay = JSON.parse(psql(`
      SELECT public.create_public_order('${T}'::uuid, '${S_SP}'::uuid, '${COMBO_IDEM}'::uuid, '${COMBO_HASH}', '${JSON.stringify(makeComboOrderPayload())}'::jsonb);
    `));
    assert.equal(comboReplay.replayed, true);
    assert.equal(comboReplay.totalCents, 5100);

    // lock_combo_rows acquires RowShareLock across all combo/component tables
    const lockedRelations = psql(`
      BEGIN;
      SELECT public.lock_combo_rows('${T}'::uuid, '${S_SP}'::uuid, '[{"itemKind":"combo","productId":"${C_ID}"}]'::jsonb);
      SELECT string_agg(DISTINCT c.relname, ',' ORDER BY c.relname)
      FROM pg_locks l
      JOIN pg_class c ON c.oid = l.relation
      WHERE l.pid = pg_backend_pid() AND l.mode = 'RowShareLock' AND c.relname LIKE 'catalog_%';
      ROLLBACK;
    `);
    for (const tbl of ['catalog_categories', 'catalog_combo_definitions', 'catalog_modifier_groups', 'catalog_modifier_options', 'catalog_products', 'catalog_store_variants', 'catalog_variants']) {
      assert.ok(lockedRelations.includes(tbl), `Expected RowShareLock on ${tbl}, got: ${lockedRelations}`);
    }

    // Test 10: POS blocked + Marketplace mapping blocked + Marketplace order preserved as unmapped
    expectPgError(
      () => psql(`
        SELECT public.create_pos_order(
          '${T}'::uuid, '${S_SP}'::uuid, '${ACTOR}'::uuid,
          '99999999-9999-4999-8999-999999999996'::uuid, '${'f'.repeat(64)}',
          '{"paymentMethod":"pix","confirmPayment":false,"customerName":"Cliente PDV","customerPhone":"11988887777","items":[{"productId":"${C_ID}","productName":"Combo","variantId":"${C_VAR}","variantName":"Combo","quantity":1,"unitPriceCents":4500,"extrasCents":0,"totalCents":4500}]}'::jsonb
        );
      `),
      'combo_requires_composition',
    );
    expectPgError(
      () => psql(`
        INSERT INTO public.integration_product_mappings(tenant_id, store_id, provider, external_product_id, external_product_name, product_id, variant_id)
        VALUES ('${T}', '${S_SP}', '99food', 'ext-1', 'Combo Ext', '${C_ID}', '${C_VAR}');
      `),
      'combo_not_mappable',
    );

    const extOrdId = psql(`
      INSERT INTO public.orders(tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash, source, fulfillment_type, customer_name, customer_phone, subtotal_cents, delivery_fee_cents, discount_cents, total_cents, payment_method, external_provider, external_order_id)
      SELECT '${T}', '${S_SP}', id, 999, gen_random_uuid(), '${'1'.repeat(64)}', '99food', 'delivery', 'Ext', '11900000000', 4500, 0, 0, 4500, 'pix', '99food', 'ext-ord-1'
      FROM public.customers WHERE tenant_id = '${T}' LIMIT 1
      RETURNING id;
    `);
    psqlExec(`
      INSERT INTO public.order_items(tenant_id, order_id, product_id, product_name, variant_id, variant_name, quantity, unit_price_cents, extras_cents, total_cents, external_item_id, is_unmapped)
      VALUES ('${T}', '${extOrdId}', '${C_ID}', 'Combo Ext', '${C_VAR}', 'Combo', 1, 4500, 0, 4500, 'ext-item-1', false);
    `);
    const extOrderRow = JSON.parse(psql(`
      SELECT jsonb_build_object('productId', oi.product_id, 'variantId', oi.variant_id, 'isUnmapped', oi.is_unmapped, 'orderHasUnmapped', o.has_unmapped_items)
      FROM public.order_items oi JOIN public.orders o ON o.id = oi.order_id WHERE o.id = '${extOrdId}';
    `));
    assert.equal(extOrderRow.productId, null);
    assert.equal(extOrderRow.variantId, null);
    assert.equal(extOrderRow.isUnmapped, true);
    assert.equal(extOrderRow.orderHasUnmapped, true);

    // Test 11: Showcases + best_sellers
    const sc1 = JSON.parse(psql(`SELECT public.save_showcase('${T}'::uuid, null, null, '{"name":"Destaques","kind":"featured","maxItems":5,"sortMode":"manual"}'::jsonb, ARRAY['${P_BURGER}'::uuid]);`));
    assert.equal(sc1.revision, 1);
    expectPgError(
      () => psql(`SELECT public.save_showcase('${T}'::uuid, '${sc1.id}'::uuid, 99, '{"name":"Destaques","kind":"featured","maxItems":5}'::jsonb, ARRAY['${P_BURGER}'::uuid]);`),
      'showcase_revision_conflict',
    );
    psqlExec(`
      UPDATE public.catalog_showcases SET status = 'active' WHERE id = '${sc1.id}';
      INSERT INTO public.catalog_showcase_stores(tenant_id, showcase_id, store_id) VALUES ('${T}', '${sc1.id}', '${S_SP}');
    `);
    assert.equal(Number(psql(`SELECT count(*) FROM public.showcases_for_store('${T}'::uuid, '${S_SP}'::uuid);`)), 1);
    assert.equal(Number(psql(`SELECT count(*) FROM public.showcases_for_store('${T}'::uuid, '${S_MAO}'::uuid);`)), 0);

    // best_sellers counts valid non-canceled/non-refunded mapped orders (legacy Burger + combo order = 2; unmapped marketplace order excluded)
    assert.equal(Number(psql(`SELECT count(*) FROM public.showcase_best_sellers('${T}'::uuid, '${S_SP}'::uuid, now() - interval '30 days', 10, 1);`)), 2);
    psqlExec(`UPDATE public.orders SET operational_status = 'canceled' WHERE id = '${comboOrder.id}';`);
    assert.equal(Number(psql(`SELECT count(*) FROM public.showcase_best_sellers('${T}'::uuid, '${S_SP}'::uuid, now() - interval '30 days', 10, 1);`)), 1);
    assert.equal(Number(psql(`SELECT count(*) FROM public.showcase_best_sellers('${T}'::uuid, '${S_SP}'::uuid, now() - interval '30 days', 10, 5);`)), 0);

    // Test 12: RLS & privileges deny anon and authenticated
    for (const role of ['anon', 'authenticated']) {
      for (const tbl of [
        'catalog_combo_definitions', 'catalog_combo_groups', 'catalog_combo_group_items',
        'catalog_combo_publications', 'catalog_labels', 'catalog_product_labels',
        'catalog_showcases', 'catalog_showcase_items', 'catalog_showcase_stores',
      ]) {
        expectPgError(
          () => psql(`BEGIN; SET LOCAL ROLE ${role}; SELECT 1 FROM public.${tbl} LIMIT 1; ROLLBACK;`),
          'permission denied',
        );
      }
      expectPgError(
        () => psql(`BEGIN; SET LOCAL ROLE ${role}; SELECT public.resolve_combo_sale('${T}'::uuid, '${S_SP}'::uuid, '{}'::jsonb); ROLLBACK;`),
        'permission denied',
      );
    }

    console.log('MVP-17 PG 17.11 migration #56 + parity + locks + POS/marketplace + RLS test PASSED');
  } finally {
    try { exec('docker', ['rm', '-f', container]); } catch {}
  }
}

main();
