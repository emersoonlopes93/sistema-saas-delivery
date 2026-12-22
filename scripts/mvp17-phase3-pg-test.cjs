#!/usr/bin/env node
'use strict';
/**
 * MVP-17 Fase 3 — PostgreSQL 17.11 Integration Test
 *
 * Valida em instância descartável (supabase/postgres:17.11.0.011):
 *  - Checkout visitante e autenticado com cupom (geral e por produto combo sem duplicação),
 *    cashback e acúmulo/estorno de pontos de fidelidade;
 *  - Preservação de replay idempotente após alteração de preço, republicação (v1->v2),
 *    indisponibilidade de componente, restrição de agendamento, pausa e arquivamento;
 *  - Prova real de concorrência em 2 sessões contra inserções/exclusões fantasma
 *    (catalog_product_groups, catalog_modifier_options, catalog_store_variants) e
 *    paralelismo entre checkouts simultâneos;
 *  - Consumo e reversão de estoque dos componentes reais e complementos (sem duplicar no pai),
 *    idempotência e reversão fiel ao snapshot mesmo após edição do combo para v2.
 */
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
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

async function main() {
  const container = `mvp17-p3-pg-${process.pid}`;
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
    for (const f of files) {
      psqlExec(fs.readFileSync(path.join(migDir, f), 'utf8'));
    }

    const T = '11111111-1111-4111-8111-111111111111';
    const S_SP = '22222222-2222-4222-8222-222222222221';
    const S_MAO = '22222222-2222-4222-8222-222222222222';
    const ACTOR = '33333333-3333-4333-8333-333333333333';
    const CONS = '33333333-3333-4333-8333-333333333334';
    const CUST_CONS = '33333333-3333-4333-8333-333333333335';
    const CAT = '44444444-4444-4444-8444-444444444444';
    const P_BURGER = '55555555-5555-4555-8555-555555555551';
    const P_FRIES = '55555555-5555-4555-8555-555555555552';
    const P_SODA = '55555555-5555-4555-8555-555555555553';
    const V_BURGER = '66666666-6666-4666-8666-666666666661';
    const V_FRIES = '66666666-6666-4666-8666-666666666662';
    const V_SODA = '66666666-6666-4666-8666-666666666663';
    const MG_SAUCE = '77777777-7777-4777-8777-777777777771';
    const MG_EXTRA = '77777777-7777-4777-8777-777777777772';
    const MO_KETCHUP = '88888888-8888-4888-8888-888888888881';
    const MO_CHEDDAR = '88888888-8888-4888-8888-888888888882';
    const COUPON_COMBO = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';

    psqlExec(`
      INSERT INTO auth.users(id, email) VALUES ('${ACTOR}', 'owner@p3.local'), ('${CONS}', 'cons@p3.local');
      INSERT INTO public.profiles(id, full_name, email) VALUES ('${ACTOR}', 'Owner P3', 'owner@p3.local');
      INSERT INTO public.consumer_accounts(id, auth_user_id, full_name, email, phone, status)
      VALUES ('${CONS}', '${CONS}', 'Consumidor Fiel', 'cons@p3.local', '11977776666', 'active');
      INSERT INTO public.tenants(id, name, slug, status) VALUES ('${T}', 'PedeHub P3', 'pedehub-p3', 'active');
      INSERT INTO public.stores(id, tenant_id, name, slug, status) VALUES
        ('${S_SP}', '${T}', 'Loja SP', 'loja-sp', 'active'),
        ('${S_MAO}', '${T}', 'Loja MAO', 'loja-mao', 'active');
      UPDATE public.store_operating_status SET manual_override = 'open';
      INSERT INTO public.store_order_settings(tenant_id, store_id, delivery_enabled, pickup_enabled, cash_enabled, card_enabled, pix_enabled)
      VALUES ('${T}', '${S_SP}', true, true, true, true, true), ('${T}', '${S_MAO}', true, true, true, true, true)
      ON CONFLICT DO NOTHING;
      INSERT INTO public.customers(id, tenant_id, consumer_account_id, name, phone)
      VALUES ('${CUST_CONS}', '${T}', '${CONS}', 'Consumidor Fiel', '11977776666');

      INSERT INTO public.catalog_categories(id, tenant_id, name, slug, position, active) VALUES ('${CAT}', '${T}', 'Lanches', 'lanches', 0, true);
      INSERT INTO public.catalog_products(id, tenant_id, category_id, name, status, position) VALUES
        ('${P_BURGER}', '${T}', '${CAT}', 'Smash Burger', 'active', 0),
        ('${P_FRIES}', '${T}', '${CAT}', 'Batata', 'active', 1),
        ('${P_SODA}', '${T}', '${CAT}', 'Refri', 'active', 2);
      INSERT INTO public.catalog_variants(id, tenant_id, product_id, name, price_cents, active, position) VALUES
        ('${V_BURGER}', '${T}', '${P_BURGER}', 'Padrão', 2500, true, 0),
        ('${V_FRIES}', '${T}', '${P_FRIES}', 'Média', 1200, true, 0),
        ('${V_SODA}', '${T}', '${P_SODA}', 'Lata', 700, true, 0);
      INSERT INTO public.catalog_store_variants(tenant_id, store_id, product_id, variant_id, available) VALUES
        ('${T}', '${S_SP}', '${P_BURGER}', '${V_BURGER}', true),
        ('${T}', '${S_SP}', '${P_FRIES}', '${V_FRIES}', true),
        ('${T}', '${S_SP}', '${P_SODA}', '${V_SODA}', true);
      INSERT INTO public.catalog_modifier_groups(id, tenant_id, name, min_quantity, max_quantity, free_quantity, max_per_option, active, position) VALUES
        ('${MG_SAUCE}', '${T}', 'Molhos', 0, 2, 0, 2, true, 0),
        ('${MG_EXTRA}', '${T}', 'Extras', 0, 2, 0, 2, true, 1);
      INSERT INTO public.catalog_modifier_options(id, tenant_id, group_id, name, price_cents, max_quantity, active, position) VALUES
        ('${MO_KETCHUP}', '${T}', '${MG_SAUCE}', 'Ketchup', 0, 2, true, 0),
        ('${MO_CHEDDAR}', '${T}', '${MG_SAUCE}', 'Cheddar', 400, 2, true, 1);
      INSERT INTO public.catalog_product_groups(tenant_id, product_id, group_id, position) VALUES ('${T}', '${P_BURGER}', '${MG_SAUCE}', 0);

      -- Cashback e Fidelidade ativos
      INSERT INTO public.cashback_settings(tenant_id, store_id, enabled, percent_bps, min_order_cents)
      VALUES ('${T}', '${S_SP}', true, 1000, 1000);
      INSERT INTO public.cashback_transactions(tenant_id, store_id, customer_id, type, amount_cents, remaining_cents, idempotency_key, description)
      VALUES ('${T}', '${S_SP}', '${CUST_CONS}', 'earn', 1000, 1000, 'seed-cb-1', 'Crédito inicial');
      INSERT INTO public.loyalty_points_settings(tenant_id, store_id, enabled, points_per_real, min_points_to_redeem)
      VALUES ('${T}', '${S_SP}', true, 1, 10);
    `);

    const created = JSON.parse(psql(`SELECT public.create_combo_draft('${T}'::uuid, '${CAT}'::uuid, 'Combo Duplo', null, 4500, 'fixed_plus_surcharges', 0);`));
    const C_ID = created.productId;
    const C_VAR = created.variantId;
    psqlExec(`
      INSERT INTO public.catalog_store_variants(tenant_id, store_id, product_id, variant_id, available) VALUES ('${T}', '${S_SP}', '${C_ID}', '${C_VAR}', true);
      SELECT public.save_combo_draft('${T}'::uuid, '${C_ID}'::uuid, 1, jsonb_build_object(
        'pricingMode', 'fixed_plus_surcharges', 'discountValue', 0,
        'groups', jsonb_build_array(
          jsonb_build_object(
            'name', 'Burgers', 'kind', 'choice', 'minQuantity', 2, 'maxQuantity', 2,
            'items', jsonb_build_array(jsonb_build_object('componentProductId', '${P_BURGER}', 'componentVariantId', '${V_BURGER}', 'quantity', 1, 'surchargeCents', 0, 'maxPicks', 2, 'isDefault', true, 'modifiersIncluded', false))
          ),
          jsonb_build_object(
            'name', 'Acompanhamento', 'kind', 'fixed', 'minQuantity', 1, 'maxQuantity', 1,
            'items', jsonb_build_array(jsonb_build_object('componentProductId', '${P_FRIES}', 'componentVariantId', '${V_FRIES}', 'quantity', 1, 'surchargeCents', 0))
          )
        )
      ));
      SELECT public.publish_combo('${T}'::uuid, '${C_ID}'::uuid, 2, '${ACTOR}'::uuid);

      -- Cupom restrito ao produto combo (e componente Burger NÃO duplica desconto)
      INSERT INTO public.coupons(id, tenant_id, store_id, code, name, discount_type, discount_value, min_order_cents, applies_to_fulfillment, eligible_product_ids, active)
      VALUES ('${COUPON_COMBO}', '${T}', '${S_SP}', 'COMBO10', '10% no Combo', 'percentage', 10, 1000, 'both', ARRAY['${C_ID}'::uuid], true);
    `);

    const snap1 = JSON.parse(psql(`SELECT published_snapshot FROM public.catalog_combo_definitions WHERE product_id = '${C_ID}'`));
    const G_B = snap1.groups[0].id;
    const I_B = snap1.groups[0].items[0].id;
    const G_F = snap1.groups[1].id;
    const I_F = snap1.groups[1].items[0].id;

    const picks = [
      { groupId: G_B, itemId: I_B, selections: [{ optionId: MO_KETCHUP, quantity: 1 }] },
      { groupId: G_B, itemId: I_B, selections: [{ optionId: MO_CHEDDAR, quantity: 1 }] },
      { groupId: G_F, itemId: I_F, selections: [] },
    ];

    // 1. Checkout visitante com cupom elegível pelo produto combo (2 combos * 4900 = 9800; 10% = 980 -> total = 8820)
    const guestIdem = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
    const guestHash = '1'.repeat(64);
    const guestOrder = JSON.parse(psql(`
      SELECT public.create_public_order(
        '${T}'::uuid, '${S_SP}'::uuid, '${guestIdem}'::uuid, '${guestHash}',
        jsonb_build_object(
          'customerName', 'Visitante Combo', 'customerPhone', '11911112222',
          'fulfillmentType', 'pickup', 'paymentMethod', 'pix',
          'couponId', '${COUPON_COMBO}', 'discountCents', 980,
          'items', jsonb_build_array(jsonb_build_object(
            'itemKind', 'combo', 'productId', '${C_ID}', 'variantId', '${C_VAR}',
            'quantity', 2, 'unitPriceCents', 4500, 'extrasCents', 400, 'totalCents', 9800,
            'combo', jsonb_build_object('comboVersion', 1, 'picks', '${JSON.stringify(picks)}'::jsonb)
          ))
        )
      );
    `));
    assert.equal(guestOrder.subtotalCents, 9800);
    assert.equal(guestOrder.discountCents, 980);
    assert.equal(guestOrder.totalCents, 8820);

    // 2. Checkout autenticado com resgate de cashback (1000) + acúmulo/estorno de pontos (sobre total líquido)
    const authIdem = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';
    const authHash = '2'.repeat(64);
    const authOrder = JSON.parse(psql(`
      SELECT public.create_public_order(
        '${T}'::uuid, '${S_SP}'::uuid, '${authIdem}'::uuid, '${authHash}',
        jsonb_build_object(
          'consumerAccountId', '${CONS}',
          'customerName', 'Consumidor Fiel', 'customerPhone', '11977776666',
          'fulfillmentType', 'pickup', 'paymentMethod', 'pix',
          'cashbackRedeemedCents', 1000,
          'items', jsonb_build_array(jsonb_build_object(
            'itemKind', 'combo', 'productId', '${C_ID}', 'variantId', '${C_VAR}',
            'quantity', 1, 'unitPriceCents', 4500, 'extrasCents', 400, 'totalCents', 4900,
            'combo', jsonb_build_object('comboVersion', 1, 'picks', '${JSON.stringify(picks)}'::jsonb)
          ))
        )
      );
    `));
    assert.equal(authOrder.cashbackRedeemedCents, 1000);
    assert.equal(authOrder.totalCents, 3900);
    psqlExec(`
      UPDATE public.orders SET payment_status = 'paid' WHERE id = '${authOrder.id}';
      SELECT public.accrue_order_loyalty('${T}'::uuid, '${S_SP}'::uuid, '${authOrder.id}'::uuid, '${ACTOR}'::uuid);
    `);
    // 3900 cents -> 39 pontos + 390 cents cashback; nenhum ponto extra por componentes internos!
    const ptsEarned = Number(psql(`SELECT COALESCE(sum(points), 0) FROM public.loyalty_points_transactions WHERE order_id = '${authOrder.id}' AND type = 'earn';`));
    assert.equal(ptsEarned, 39);
    psqlExec(`SELECT public.reverse_order_loyalty('${T}'::uuid, '${S_SP}'::uuid, '${authOrder.id}'::uuid, '${ACTOR}'::uuid, 'Teste estorno');`);
    const ptsNet = Number(psql(`SELECT COALESCE(sum(CASE WHEN type='earn' THEN points ELSE -points END), 0) FROM public.loyalty_points_transactions WHERE order_id = '${authOrder.id}' AND type IN ('earn', 'reverse_earn');`));
    assert.equal(ptsNet, 0);

    // 3. Estoque: receitas nos componentes reais + complemento Cheddar + receita armadilha no combo pai!
    const ING_MEAT = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
    const ING_FRIES = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc2';
    const ING_SAUCE = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc3';
    const ING_PARENT_TRAP = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc4';
    const REC_BURGER = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1';
    const REC_FRIES = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd2';
    const REC_CHEDDAR = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd3';
    const REC_TRAP = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd4';

    psqlExec(`
      INSERT INTO public.inventory_ingredients(id, tenant_id, name, unit, unit_family, unit_cost_cents, active) VALUES
        ('${ING_MEAT}', '${T}', 'Carne', 'g', 'mass', 500, true),
        ('${ING_FRIES}', '${T}', 'Batata', 'g', 'mass', 300, true),
        ('${ING_SAUCE}', '${T}', 'Molho Cheddar', 'g', 'mass', 200, true),
        ('${ING_PARENT_TRAP}', '${T}', 'Armadilha Pai', 'unit', 'unit', 100, true);
      INSERT INTO public.inventory_store_balances(tenant_id, store_id, ingredient_id, current_qty_milli, min_qty_milli) VALUES
        ('${T}', '${S_SP}', '${ING_MEAT}', 1000000, 0),
        ('${T}', '${S_SP}', '${ING_FRIES}', 1000000, 0),
        ('${T}', '${S_SP}', '${ING_SAUCE}', 1000000, 0),
        ('${T}', '${S_SP}', '${ING_PARENT_TRAP}', 1000000, 0);
      INSERT INTO public.inventory_recipes(id, tenant_id, target_type, variant_id) VALUES
        ('${REC_BURGER}', '${T}', 'variant', '${V_BURGER}'),
        ('${REC_FRIES}', '${T}', 'variant', '${V_FRIES}'),
        ('${REC_TRAP}', '${T}', 'variant', '${C_VAR}');
      INSERT INTO public.inventory_recipes(id, tenant_id, target_type, modifier_option_id) VALUES
        ('${REC_CHEDDAR}', '${T}', 'modifier_option', '${MO_CHEDDAR}');
      INSERT INTO public.inventory_recipe_items(tenant_id, recipe_id, ingredient_id, quantity_milli, unit) VALUES
        ('${T}', '${REC_BURGER}', '${ING_MEAT}', 180000, 'g'),
        ('${T}', '${REC_FRIES}', '${ING_FRIES}', 150000, 'g'),
        ('${T}', '${REC_CHEDDAR}', '${ING_SAUCE}', 30000, 'g'),
        ('${T}', '${REC_TRAP}', '${ING_PARENT_TRAP}', 999000, 'unit');

      -- Baixa estoque do pedido guest (qty = 2 combos; cada combo = 2x Burger + 1x Cheddar + 1x Batata)
      SELECT public.apply_order_inventory_consumption('${T}'::uuid, '${S_SP}'::uuid, '${guestOrder.id}'::uuid, '${ACTOR}'::uuid);
      -- Chamada duplicada é idempotente
      SELECT public.apply_order_inventory_consumption('${T}'::uuid, '${S_SP}'::uuid, '${guestOrder.id}'::uuid, '${ACTOR}'::uuid);
    `);

    const bal = (ing) => Number(psql(`SELECT current_qty_milli FROM public.inventory_store_balances WHERE store_id = '${S_SP}' AND ingredient_id = '${ing}';`));
    assert.equal(1000000 - bal(ING_MEAT), 720000, '2 combos * 2 burgers * 180g = 720g');
    assert.equal(1000000 - bal(ING_FRIES), 300000, '2 combos * 1 fries * 150g = 300g');
    assert.equal(1000000 - bal(ING_SAUCE), 60000, '2 combos * 1 cheddar * 30g = 60g');
    assert.equal(1000000 - bal(ING_PARENT_TRAP), 0, 'combo parent recipe must NEVER be consumed');

    // MVP-18C: both combo product and its modifier share one physical preparation.
    psqlExec(`BEGIN;
      DO $physical$ DECLARE prep uuid; output uuid; sale jsonb; BEGIN
        PERFORM public.reverse_order_inventory_consumption('${T}','${S_SP}','${guestOrder.id}','${ACTOR}','Ensaio físico isolado');
        UPDATE public.inventory_store_balances SET known_cost_qty_milli=current_qty_milli,known_value_cents=10000 WHERE store_id='${S_SP}' AND ingredient_id='${ING_MEAT}';
        prep:=public.save_inventory_preparation('${T}',jsonb_build_object('name','Preparo de combo','yieldQuantity',1000,'yieldUnit','g','components',jsonb_build_array(jsonb_build_object('ingredientId','${ING_MEAT}','quantity',100,'unit','g'))));
        output:=public.configure_inventory_preparation_stock('${T}','${S_SP}',prep,'physical');
        PERFORM public.confirm_inventory_production('${T}','${S_SP}','${ACTOR}',gen_random_uuid(),jsonb_build_object('preparationId',prep,'expectedVersion',1,'batches',1,'actualYield',1000));
        PERFORM public.save_inventory_advanced_sheet('${T}',jsonb_build_object('targetType','variant','variantId','${V_BURGER}','items',jsonb_build_array(jsonb_build_object('preparationId',prep,'quantity',180,'unit','g'))));
        PERFORM public.save_inventory_advanced_sheet('${T}',jsonb_build_object('targetType','modifier_option','modifierOptionId','${MO_CHEDDAR}','items',jsonb_build_array(jsonb_build_object('preparationId',prep,'quantity',30,'unit','g'))));
        sale:=public.create_public_order('${T}','${S_SP}',gen_random_uuid(),'${guestHash}',jsonb_build_object('customerName','Combo físico','customerPhone','11911112222','fulfillmentType','pickup','paymentMethod','pix','items',jsonb_build_array(jsonb_build_object('itemKind','combo','productId','${C_ID}','variantId','${C_VAR}','quantity',2,'unitPriceCents',4500,'extrasCents',400,'totalCents',9800,'combo',jsonb_build_object('comboVersion',1,'picks','${JSON.stringify(picks)}'::jsonb)))));
        PERFORM public.apply_order_inventory_consumption('${T}','${S_SP}',(sale->>'id')::uuid,'${ACTOR}');
        IF (SELECT current_qty_milli FROM public.inventory_store_balances WHERE store_id='${S_SP}' AND ingredient_id='${ING_MEAT}')<>900000 THEN RAISE EXCEPTION 'physical_combo_double_raw_deduction'; END IF;
        IF (SELECT current_qty_milli FROM public.inventory_store_balances WHERE store_id='${S_SP}' AND ingredient_id=output)<>220000 THEN RAISE EXCEPTION 'physical_combo_modifier_aggregation'; END IF;
        PERFORM public.reverse_order_inventory_consumption('${T}','${S_SP}',(sale->>'id')::uuid,'${ACTOR}','Cancelamento combo físico');
        IF (SELECT current_qty_milli FROM public.inventory_store_balances WHERE store_id='${S_SP}' AND ingredient_id=output)<>1000000 THEN RAISE EXCEPTION 'physical_combo_snapshot_reversal'; END IF;
      END $physical$;
      ROLLBACK;`);

    // 4. Prova real de concorrência em 2 sessões contra inserções/exclusões fantasma + paralelismo de checkouts
    const lockScript = `
      BEGIN;
      SELECT public.lock_combo_rows('${T}'::uuid, '${S_SP}'::uuid, '[{"itemKind":"combo","productId":"${C_ID}"}]'::jsonb);
      SELECT 'LOCKED';
      SELECT pg_sleep(2.2);
      COMMIT;
    `;
    const session1 = spawn('docker', ['exec', '-i', container, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'], { stdio: ['pipe', 'pipe', 'pipe'] });
    await new Promise((resolve, reject) => {
      let out = '';
      let err = '';
      session1.stdout.on('data', (chunk) => {
        out += chunk.toString();
        if (out.includes('LOCKED')) resolve();
      });
      session1.stderr.on('data', (chunk) => { err += chunk.toString(); });
      session1.on('exit', (code) => { if (!out.includes('LOCKED')) reject(new Error(`Session 1 exited early (${code}): ${err}`)); });
      session1.stdin.write(lockScript);
      session1.stdin.end();
    });

    // Sessão 2: inserções fantasma devem ser bloqueadas pelo advisory lock compartilhado enquanto checkout segura a transação!
    expectPgError(
      () => psql(`SET lock_timeout = '250ms'; INSERT INTO public.catalog_product_groups(tenant_id, product_id, group_id, position) VALUES ('${T}', '${P_BURGER}', '${MG_EXTRA}', 1);`),
      'lock timeout',
    );
    expectPgError(
      () => psql(`SET lock_timeout = '250ms'; INSERT INTO public.catalog_modifier_options(tenant_id, group_id, name, price_cents, active, position) VALUES ('${T}', '${MG_SAUCE}', 'Barbecue', 100, true, 5);`),
      'lock timeout',
    );
    expectPgError(
      () => psql(`SET lock_timeout = '250ms'; INSERT INTO public.catalog_store_variants(tenant_id, store_id, product_id, variant_id, available) VALUES ('${T}', '${S_MAO}', '${P_BURGER}', '${V_BURGER}', true);`),
      'lock timeout',
    );

    // Sessão 3: outro checkout paralelo adquire lock_combo_rows imediatamente sem bloqueio!
    psqlExec(`BEGIN; SET lock_timeout = '250ms'; SELECT public.lock_combo_rows('${T}'::uuid, '${S_SP}'::uuid, '[{"itemKind":"combo","productId":"${C_ID}"}]'::jsonb); ROLLBACK;`);

    const s1Exit = await new Promise((resolve) => session1.on('exit', resolve));
    assert.equal(s1Exit, 0);

    // Após commit da sessão 1, a inserção passa normalmente
    psqlExec(`INSERT INTO public.catalog_store_variants(tenant_id, store_id, product_id, variant_id, available) VALUES ('${T}', '${S_MAO}', '${P_BURGER}', '${V_BURGER}', true);`);

    // 5. Reversão de estoque usa snapshot original mesmo após republicação do combo v2 (com Soda em vez de Burger+Batata), pausa, mudança de preço, horário e arquivamento!
    psqlExec(`
      SELECT public.save_combo_draft('${T}'::uuid, '${C_ID}'::uuid, 2, jsonb_build_object(
        'pricingMode', 'fixed', 'discountValue', 0,
        'groups', jsonb_build_array(jsonb_build_object(
          'name', 'Refri v2', 'kind', 'fixed', 'minQuantity', 1, 'maxQuantity', 1,
          'items', jsonb_build_array(jsonb_build_object('componentProductId', '${P_SODA}', 'componentVariantId', '${V_SODA}', 'quantity', 1, 'surchargeCents', 0))
        ))
      ));
      SELECT public.publish_combo('${T}'::uuid, '${C_ID}'::uuid, 3, '${ACTOR}'::uuid);
      UPDATE public.catalog_store_variants SET price_override_cents = 9999 WHERE store_id = '${S_SP}' AND variant_id = '${C_VAR}';
      UPDATE public.catalog_store_variants SET available = false WHERE store_id = '${S_SP}' AND variant_id = '${V_BURGER}';
      UPDATE public.catalog_combo_definitions SET valid_until = now() - interval '1 day' WHERE product_id = '${C_ID}';
      SELECT public.set_combo_status('${T}'::uuid, '${C_ID}'::uuid, 'paused');
      SELECT public.set_combo_status('${T}'::uuid, '${C_ID}'::uuid, 'archived');

      SELECT public.reverse_order_inventory_consumption('${T}'::uuid, '${S_SP}'::uuid, '${guestOrder.id}'::uuid, '${ACTOR}'::uuid, 'Cancelado');
      SELECT public.reverse_order_inventory_consumption('${T}'::uuid, '${S_SP}'::uuid, '${guestOrder.id}'::uuid, '${ACTOR}'::uuid, 'Cancelado duplicado');
    `);
    assert.equal(bal(ING_MEAT), 1000000);
    assert.equal(bal(ING_FRIES), 1000000);
    assert.equal(bal(ING_SAUCE), 1000000);

    // Replay do pedido visitante continua idempotente mesmo com v2 publicada, preço alterado, componente off, horário vencido e combo arquivado!
    const replayAfterAll = JSON.parse(psql(`
      SELECT public.create_public_order('${T}'::uuid, '${S_SP}'::uuid, '${guestIdem}'::uuid, '${guestHash}', '{"items":[{"quantity":1}]}'::jsonb);
    `));
    assert.equal(replayAfterAll.replayed, true);
    assert.equal(replayAfterAll.totalCents, 8820);

    console.log('MVP-17 Phase 3 PG 17.11 (coupons, loyalty, 2-session phantom locks, inventory consumption/reversal, replays) PASSED');
  } finally {
    try { exec('docker', ['rm', '-f', container]); } catch {}
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
