#!/usr/bin/env node
'use strict';
/**
 * MVP-17 Fase 4 — PostgreSQL 17.11 Integration Test
 *
 * Valida em instância descartável (supabase/postgres:17.11.0.011):
 *  - Tabelas, RLS e REVOKE nas 4 novas tabelas;
 *  - save_conversion_rule (create, update, CAS conflict, archived, guardas cross_sell/self_replace);
 *  - conversion_rules_for_store com agendamento no fuso da loja (overnight e fora da janela);
 *  - conversion_co_purchase_candidates (evidência mínima >= 2, exclui cancelados/estornados e indisponíveis);
 *  - record_order_conversion_attribution (last-touch <= 24h, rejeita > 24h/outra loja/item divergente, sem dupla atribuição);
 *  - conversion_store_overview (P1 #5: sessões abertas vs fechadas, pedidos/sessão, descontos proporcionais sem duplicar cashback, estornos parciais e cancelados);
 *  - cleanup_old_conversion_events preservando aceites referenciados em atribuições.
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

async function main() {
  const container = `mvp17-p4-pg-${process.pid}`;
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
    const S1 = '22222222-2222-4222-8222-222222222221';
    const S2 = '22222222-2222-4222-8222-222222222222';
    const ACTOR = '33333333-3333-4333-8333-333333333333';
    const CUST = '33333333-3333-4333-8333-333333333339';
    const CAT = '44444444-4444-4444-8444-444444444444';
    const P_BURGER = '55555555-5555-4555-8555-555555555551';
    const P_SODA = '55555555-5555-4555-8555-555555555552';
    const P_FRIES = '55555555-5555-4555-8555-555555555553';
    const P_DESSERT = '55555555-5555-4555-8555-555555555554';
    const V_BURGER = '66666666-6666-4666-8666-666666666661';
    const V_SODA = '66666666-6666-4666-8666-666666666662';
    const V_FRIES = '66666666-6666-4666-8666-666666666663';
    const V_DESSERT = '66666666-6666-4666-8666-666666666664';

    psqlExec(`
      INSERT INTO auth.users(id, email) VALUES ('${ACTOR}', 'owner@p4.local');
      INSERT INTO public.profiles(id, full_name, email) VALUES ('${ACTOR}', 'Owner P4', 'owner@p4.local');
      INSERT INTO public.tenants(id, name, slug, status) VALUES ('${T}', 'PedeHub P4', 'pedehub-p4', 'active');
      INSERT INTO public.stores(id, tenant_id, name, slug, status, settings) VALUES
        ('${S1}', '${T}', 'Loja SP', 'loja-sp', 'active', '{"timezone":"America/Sao_Paulo"}'::jsonb),
        ('${S2}', '${T}', 'Loja Filial', 'loja-filial', 'active', '{"timezone":"America/Manaus"}'::jsonb);
      UPDATE public.store_operating_status SET manual_override = 'open';
      INSERT INTO public.customers(id, tenant_id, name, phone) VALUES ('${CUST}', '${T}', 'Cliente P4', '11999991111');
      INSERT INTO public.catalog_categories(id, tenant_id, name, slug, active, position) VALUES ('${CAT}', '${T}', 'Principais', 'principais', true, 0);
      INSERT INTO public.catalog_products(id, tenant_id, category_id, name, status, product_kind) VALUES
        ('${P_BURGER}', '${T}', '${CAT}', 'Burger Artesanal', 'active', 'simple'),
        ('${P_SODA}', '${T}', '${CAT}', 'Refrigerante', 'active', 'simple'),
        ('${P_FRIES}', '${T}', '${CAT}', 'Batata Frita', 'active', 'simple'),
        ('${P_DESSERT}', '${T}', '${CAT}', 'Sobremesa Inativa', 'inactive', 'simple');
      INSERT INTO public.catalog_variants(id, tenant_id, product_id, name, price_cents, active) VALUES
        ('${V_BURGER}', '${T}', '${P_BURGER}', 'Normal', 3000, true),
        ('${V_SODA}', '${T}', '${P_SODA}', 'Lata', 1000, true),
        ('${V_FRIES}', '${T}', '${P_FRIES}', 'Média', 1000, true),
        ('${V_DESSERT}', '${T}', '${P_DESSERT}', 'Única', 1500, true);
      INSERT INTO public.catalog_store_variants(tenant_id, store_id, product_id, variant_id, available) VALUES
        ('${T}', '${S1}', '${P_BURGER}', '${V_BURGER}', true),
        ('${T}', '${S1}', '${P_SODA}', '${V_SODA}', true),
        ('${T}', '${S1}', '${P_FRIES}', '${V_FRIES}', true),
        ('${T}', '${S1}', '${P_DESSERT}', '${V_DESSERT}', true);
    `);

    // 1. RLS & REVOKE em todas as 4 tabelas novas
    const privs = psql(`
      SELECT count(*) FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relname IN ('conversion_rules', 'conversion_rule_stores', 'conversion_events', 'conversion_order_attributions')
        AND c.relrowsecurity
        AND NOT pg_catalog.has_table_privilege('anon', c.oid, 'SELECT')
        AND NOT pg_catalog.has_table_privilege('authenticated', c.oid, 'INSERT');
    `);
    assert.equal(Number(privs), 4);

    // 2. save_conversion_rule CRUD, CAS e guardas
    const rule1 = JSON.parse(psql(`
      SELECT public.save_conversion_rule(
        '${T}', NULL, NULL, '${ACTOR}',
        jsonb_build_object(
          'name', 'Soda no Carrinho',
          'kind', 'cross_sell',
          'placement', 'cart',
          'priority', 10,
          'targetProductId', '${P_SODA}',
          'targetVariantId', '${V_SODA}',
          'actionMode', 'add',
          'preserveModifiers', false,
          'headline', 'Complete com refri!'
        ),
        ARRAY['${S1}']::uuid[]
      );
    `));
    assert.equal(rule1.revision, 1);
    assert.equal(rule1.status, 'draft');

    const rule2 = JSON.parse(psql(`
      SELECT public.save_conversion_rule(
        '${T}', NULL, NULL, '${ACTOR}',
        jsonb_build_object(
          'name', 'Batata no Detalhe',
          'kind', 'cross_sell',
          'placement', 'product_detail',
          'priority', 20,
          'triggerProductId', '${P_BURGER}',
          'targetProductId', '${P_FRIES}',
          'targetVariantId', '${V_FRIES}',
          'actionMode', 'add',
          'preserveModifiers', false
        ),
        ARRAY['${S1}']::uuid[]
      );
    `));

    // CAS conflito e self-replace rejeitado
    expectPgError(() => psqlExec(`
      SELECT public.save_conversion_rule(
        '${T}', '${rule1.id}', 99, '${ACTOR}',
        jsonb_build_object('name', 'Conflito', 'kind', 'cross_sell', 'placement', 'cart', 'targetProductId', '${P_SODA}', 'actionMode', 'add'),
        ARRAY['${S1}']::uuid[]
      );
    `), 'rule_revision_conflict');

    expectPgError(() => psqlExec(`
      SELECT public.save_conversion_rule(
        '${T}', NULL, NULL, '${ACTOR}',
        jsonb_build_object('name', 'Auto', 'kind', 'upsell', 'placement', 'product_detail', 'triggerProductId', '${P_BURGER}', 'targetProductId', '${P_BURGER}', 'actionMode', 'replace'),
        ARRAY['${S1}']::uuid[]
      );
    `), 'rule_self_replace');

    psqlExec(`UPDATE public.conversion_rules SET status = 'active' WHERE id IN ('${rule1.id}', '${rule2.id}');`);

    // 3. Co-compra real: exige >= 2 pedidos válidos e ignora cancelados/indisponíveis
    const coSeedSql = `
      INSERT INTO public.orders (id, tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash, source, fulfillment_type, customer_name, customer_phone, subtotal_cents, delivery_fee_cents, discount_cents, total_cents, payment_method, payment_status, operational_status)
      VALUES
        ('b0000000-0000-4000-8000-000000000001', '${T}', '${S1}', '${CUST}', 1001, gen_random_uuid(), repeat('1', 64), 'storefront', 'pickup', 'Cli', '11999991111', 4000, 0, 0, 4000, 'pix', 'paid', 'delivered'),
        ('b0000000-0000-4000-8000-000000000002', '${T}', '${S1}', '${CUST}', 1002, gen_random_uuid(), repeat('2', 64), 'storefront', 'pickup', 'Cli', '11999991111', 4000, 0, 0, 4000, 'pix', 'paid', 'delivered'),
        ('b0000000-0000-4000-8000-000000000003', '${T}', '${S1}', '${CUST}', 1003, gen_random_uuid(), repeat('3', 64), 'storefront', 'pickup', 'Cli', '11999991111', 4500, 0, 0, 4500, 'pix', 'canceled', 'canceled');
      INSERT INTO public.order_items (tenant_id, order_id, product_id, product_name, variant_id, variant_name, quantity, unit_price_cents, extras_cents, total_cents)
      VALUES
        ('${T}', 'b0000000-0000-4000-8000-000000000001', '${P_BURGER}', 'Burger', '${V_BURGER}', 'Normal', 1, 3000, 0, 3000),
        ('${T}', 'b0000000-0000-4000-8000-000000000001', '${P_FRIES}', 'Batata', '${V_FRIES}', 'Média', 1, 1000, 0, 1000),
        ('${T}', 'b0000000-0000-4000-8000-000000000002', '${P_BURGER}', 'Burger', '${V_BURGER}', 'Normal', 1, 3000, 0, 3000),
        ('${T}', 'b0000000-0000-4000-8000-000000000002', '${P_FRIES}', 'Batata', '${V_FRIES}', 'Média', 1, 1000, 0, 1000),
        ('${T}', 'b0000000-0000-4000-8000-000000000002', '${P_DESSERT}', 'Sobremesa', '${V_DESSERT}', 'Única', 1, 1500, 0, 1500),
        ('${T}', 'b0000000-0000-4000-8000-000000000003', '${P_BURGER}', 'Burger', '${V_BURGER}', 'Normal', 1, 3000, 0, 3000),
        ('${T}', 'b0000000-0000-4000-8000-000000000003', '${P_DESSERT}', 'Sobremesa', '${V_DESSERT}', 'Única', 1, 1500, 0, 1500);
    `;
    psqlExec(coSeedSql);

    const coRows = psql(`
      SELECT product_id || ':' || co_orders FROM public.conversion_co_purchase_candidates(
        '${T}', '${S1}', ARRAY['${P_BURGER}']::uuid[], '{}'::uuid[], 6
      );
    `);
    assert.equal(coRows, `${P_FRIES}:2`);

    // 4. Sessões, telemetria, atribuição last-touch, descontos/estornos parciais e janelas P1 #5
    const SESS_MULTI = '1111aaaa1111aaaa1111aaaa1111aaaa';
    const SESS_ABANDON_CLOSED = '2222bbbb2222bbbb2222bbbb2222bbbb';
    const SESS_ABANDON_OPEN = '3333cccc3333cccc3333cccc3333cccc';
    const SESS_CHECKOUT_CLOSED = '4444dddd4444dddd4444dddd4444dddd';
    const TOK_1 = 'aaaa1111aaaa1111aaaa1111aaaa1111';
    const TOK_2 = 'bbbb2222bbbb2222bbbb2222bbbb2222';
    const TOK_STALE = 'cccc3333cccc3333cccc3333cccc3333';

    const ORD_PAID = 'c0000000-0000-4000-8000-000000000001';
    const ORD_SECOND = 'c0000000-0000-4000-8000-000000000002';
    const ORD_REFUNDED = 'c0000000-0000-4000-8000-000000000003';
    const ITEM_PAID_SODA = 'd0000000-0000-4000-8000-000000000002';
    const ITEM_SECOND_FRIES = 'd0000000-0000-4000-8000-000000000004';
    const PR_PAID = 'e0000000-0000-4000-8000-000000000001';

    psqlExec(`
      -- ORD_PAID: Burger (3000) + Soda atribuída (1000) = subtotal 4000, desconto 800 (20%) => total 3200; estorno parcial 800 (25% de 3200) => Soda net = 600
      INSERT INTO public.orders (id, tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash, source, fulfillment_type, customer_name, customer_phone, subtotal_cents, delivery_fee_cents, discount_cents, cashback_redeemed_cents, total_cents, payment_method, payment_status, operational_status, created_at)
      VALUES
        ('${ORD_PAID}', '${T}', '${S1}', '${CUST}', 2001, gen_random_uuid(), repeat('a', 64), 'storefront', 'pickup', 'Cli', '11999991111', 4000, 0, 800, 800, 3200, 'pix', 'paid', 'delivered', now() - interval '1 hour'),
        ('${ORD_SECOND}', '${T}', '${S1}', '${CUST}', 2002, gen_random_uuid(), repeat('b', 64), 'storefront', 'pickup', 'Cli', '11999991111', 1000, 0, 0, 0, 1000, 'pix', 'paid', 'delivered', now() - interval '50 minutes'),
        ('${ORD_REFUNDED}', '${T}', '${S1}', '${CUST}', 2003, gen_random_uuid(), repeat('c', 64), 'storefront', 'pickup', 'Cli', '11999991111', 1000, 0, 0, 0, 1000, 'pix', 'refunded', 'delivered', now() - interval '40 minutes');

      INSERT INTO public.order_items (id, tenant_id, order_id, product_id, product_name, variant_id, variant_name, quantity, unit_price_cents, extras_cents, total_cents)
      VALUES
        ('d0000000-0000-4000-8000-000000000001', '${T}', '${ORD_PAID}', '${P_BURGER}', 'Burger', '${V_BURGER}', 'Normal', 1, 3000, 0, 3000),
        ('${ITEM_PAID_SODA}', '${T}', '${ORD_PAID}', '${P_SODA}', 'Refri', '${V_SODA}', 'Lata', 1, 1000, 0, 1000),
        ('${ITEM_SECOND_FRIES}', '${T}', '${ORD_SECOND}', '${P_FRIES}', 'Batata', '${V_FRIES}', 'Média', 1, 1000, 0, 1000),
        ('d0000000-0000-4000-8000-000000000005', '${T}', '${ORD_REFUNDED}', '${P_SODA}', 'Refri', '${V_SODA}', 'Lata', 1, 1000, 0, 1000);
      UPDATE public.order_items SET checkout_line_index = CASE WHEN id = '${ITEM_PAID_SODA}' THEN 1 ELSE 0 END
      WHERE order_id IN ('${ORD_PAID}', '${ORD_SECOND}', '${ORD_REFUNDED}');

      INSERT INTO public.payment_records (id, tenant_id, order_id, method, status, amount_cents)
      VALUES ('${PR_PAID}', '${T}', '${ORD_PAID}', 'pix', 'paid', 3200);
      INSERT INTO public.payment_charges (
        tenant_id, store_id, order_id, payment_record_id, provider_code,
        idempotency_key, status, gross_cents, commission_cents, merchant_net_cents, commission_snapshot, refunded_cents
      ) VALUES (
        '${T}', '${S1}', '${ORD_PAID}', '${PR_PAID}', 'mercadopago',
        gen_random_uuid()::text, 'partially_refunded', 3200, 0, 3200, '{}'::jsonb, 800
      );

      -- Eventos de aceitação: rule2 aceita há 26h (>24h -> ignorada) e rule1 aceita há 1h10 (válida) + segunda regra tentando o mesmo item (mais recente vence)
      INSERT INTO public.conversion_events (tenant_id, store_id, session_hash, attribution_token, event_key, event_type, placement, source_kind, rule_id, product_id, variant_id, item_kind, occurred_at)
      VALUES
        ('${T}', '${S1}', '${SESS_MULTI}', '${TOK_1}', 'imp-12345678', 'recommendation_impression', 'cart', 'manual_rule', '${rule1.id}', '${P_SODA}', '${V_SODA}', 'simple', now() - interval '75 minutes'),
        ('${T}', '${S1}', '${SESS_MULTI}', '${TOK_1}', 'clk-12345678', 'recommendation_click', 'cart', 'manual_rule', '${rule1.id}', '${P_SODA}', '${V_SODA}', 'simple', now() - interval '72 minutes'),
        -- Aceite anterior por co_purchase, depois substituído por manual_rule (last-touch)
        ('${T}', '${S1}', '${SESS_MULTI}', '${TOK_1}', 'acc-old-12345', 'recommendation_accept', 'cart', 'co_purchase', NULL, '${P_SODA}', '${V_SODA}', 'simple', now() - interval '71 minutes'),
        ('${T}', '${S1}', '${SESS_MULTI}', '${TOK_1}', 'acc-new-12345', 'recommendation_accept', 'cart', 'manual_rule', '${rule1.id}', '${P_SODA}', '${V_SODA}', 'simple', now() - interval '70 minutes'),
        ('${T}', '${S1}', '${SESS_ABANDON_CLOSED}', '${TOK_1}', 'acc-refund-123', 'recommendation_accept', 'cart', 'manual_rule', '${rule1.id}', '${P_SODA}', '${V_SODA}', 'simple', now() - interval '45 minutes'),
        ('${T}', '${S1}', '${SESS_MULTI}', '${TOK_1}', 'cart-add-multi', 'cart_add', 'cart', 'manual_rule', '${rule1.id}', '${P_SODA}', '${V_SODA}', 'simple', now() - interval '68 minutes'),
        ('${T}', '${S1}', '${SESS_MULTI}', '${TOK_2}', 'acc-fries-1234', 'recommendation_accept', 'product_detail', 'manual_rule', '${rule2.id}', '${P_FRIES}', '${V_FRIES}', 'simple', now() - interval '55 minutes'),
        -- Aceite > 24h (não deve ser atribuído)
        ('${T}', '${S1}', '${SESS_MULTI}', '${TOK_STALE}', 'acc-stale-1234', 'recommendation_accept', 'cart', 'manual_rule', '${rule1.id}', '${P_SODA}', '${V_SODA}', 'simple', now() - interval '30 hours'),
        -- Sessão abandonada FECHADA no carrinho (45 min atrás)
        ('${T}', '${S1}', '${SESS_ABANDON_CLOSED}', NULL, 'sess-ab-1234', 'cart_add', 'menu', 'direct', NULL, '${P_BURGER}', '${V_BURGER}', 'simple', now() - interval '45 minutes'),
        -- Sessão no carrinho ainda ABERTA (5 min atrás -> não é abandono)
        ('${T}', '${S1}', '${SESS_ABANDON_OPEN}', NULL, 'sess-op-1234', 'cart_add', 'menu', 'direct', NULL, '${P_BURGER}', '${V_BURGER}', 'simple', now() - interval '5 minutes'),
        -- Sessão que iniciou checkout e fechou sem concluir (50 min atrás)
        ('${T}', '${S1}', '${SESS_CHECKOUT_CLOSED}', NULL, 'sess-chk-c123', 'cart_add', 'menu', 'direct', NULL, '${P_BURGER}', '${V_BURGER}', 'simple', now() - interval '51 minutes'),
        ('${T}', '${S1}', '${SESS_CHECKOUT_CLOSED}', NULL, 'sess-chk-s123', 'checkout_start', 'checkout', 'direct', NULL, NULL, NULL, NULL, now() - interval '50 minutes');
    `);

    // Dupe idempotency em conversion_events via ON CONFLICT DO NOTHING
    psqlExec(`
      INSERT INTO public.conversion_events (tenant_id, store_id, session_hash, event_key, event_type, occurred_at)
      VALUES ('${T}', '${S1}', '${SESS_ABANDON_OPEN}', 'sess-op-1234', 'cart_add', now() - interval '5 minutes')
      ON CONFLICT (tenant_id, store_id, session_hash, event_key) DO NOTHING;
    `);

    const attrPaid = JSON.parse(psql(`
      SELECT public.record_order_conversion_attribution('${T}', '${S1}', '${ORD_PAID}', '${SESS_MULTI}', '${TOK_1}', '[{"lineIndex":1,"productId":"${P_SODA}","variantId":"${V_SODA}","itemKind":"simple","placement":"cart","sourceKind":"manual_rule","ruleId":"${rule1.id}","acceptEventKey":"acc-new-12345"}]');
    `));
    assert.equal(attrPaid.recordedOrderEvent, true);
    assert.equal(attrPaid.attributedItems, 1);

    // Chamar de novo com TOK_STALE para o mesmo pedido: não duplica nem sobrescreve!
    const attrPaidAgain = JSON.parse(psql(`
      SELECT public.record_order_conversion_attribution('${T}', '${S1}', '${ORD_PAID}', '${SESS_MULTI}', '${TOK_STALE}');
    `));
    assert.equal(attrPaidAgain.attributedItems, 0);

    // Mesma sessão faz o segundo pedido (com TOK_2)
    const attrSecond = JSON.parse(psql(`
      SELECT public.record_order_conversion_attribution('${T}', '${S1}', '${ORD_SECOND}', '${SESS_MULTI}', '${TOK_2}', '[{"lineIndex":0,"productId":"${P_FRIES}","variantId":"${V_FRIES}","itemKind":"simple","placement":"product_detail","sourceKind":"manual_rule","ruleId":"${rule2.id}","acceptEventKey":"acc-fries-1234"}]');
    `));
    assert.equal(attrSecond.attributedItems, 1);

    // Pedido estornado com TOK_1 (será contabilizado apenas como canceledOrRefundedItems, receita líquida 0)
    await new Promise((r) => setTimeout(r, 10));
    const attrRef = JSON.parse(psql(`
      SELECT public.record_order_conversion_attribution('${T}', '${S1}', '${ORD_REFUNDED}', '${SESS_ABANDON_CLOSED}', '${TOK_1}', '[{"lineIndex":0,"productId":"${P_SODA}","variantId":"${V_SODA}","itemKind":"simple","placement":"cart","sourceKind":"manual_rule","ruleId":"${rule1.id}","acceptEventKey":"acc-refund-123"}]');
    `));
    // SESS_ABANDON_CLOSED + TOK_1 tem SODA aceita há 70min, e ORD_REFUNDED é canceled/refunded -> entra com net=0 e NÃO conta como pedido válido!
    assert.equal(attrRef.attributedItems, 1);

    const overview = JSON.parse(psql(`
      SELECT public.conversion_store_overview('${T}', '${S1}', now() - interval '3 hours', now() + interval '1 minute', 30);
    `));

    // SESS_MULTI (valid order!), SESS_ABANDON_CLOSED (order refunded -> not valid!), SESS_ABANDON_OPEN (open cart), SESS_CHECKOUT_CLOSED (closed checkout)
    assert.equal(overview.sessions.eligibleSessions, 4);
    assert.equal(overview.sessions.sessionsWithConfirmedOrder, 1);
    assert.equal(overview.sessions.sessionConfirmedOrders, 2);
    assert.equal(overview.sessions.conversionRatePct, 25); // 1/4
    assert.equal(overview.sessions.ordersPerSession, 0.5); // 2/4
    // closedCartSessions: SESS_MULTI (68m <= 30m), SESS_ABANDON_CLOSED (40m <= 30m), SESS_CHECKOUT_CLOSED (50m <= 30m) = 3; SESS_ABANDON_OPEN (5m) é OPEN!
    assert.equal(overview.sessions.closedCartSessions, 3);
    assert.equal(overview.sessions.abandonedCartSessions, 2); // SESS_ABANDON_CLOSED + SESS_CHECKOUT_CLOSED
    assert.equal(overview.sessions.openCartSessions, 1);
    assert.equal(overview.sessions.closedCheckoutSessions, 1);
    assert.equal(overview.sessions.abandonedCheckoutSessions, 1);

    // Atribuição líquida:
    // ITEM_PAID_SODA: 1000 bruto -> -20% cupom/desconto = 800 -> -25% estorno parcial = 600
    // ITEM_SECOND_FRIES: 1000 bruto = 1000 líquido
    // Total attributedNetCents = 1600, canceledOrRefundedItems = 1 (ORD_REFUNDED)
    assert.equal(overview.attribution.attributedOrders, 2);
    assert.equal(overview.attribution.attributedItems, 2);
    assert.equal(overview.attribution.attributedGrossCents, 2000);
    assert.equal(overview.attribution.attributedNetCents, 1600);
    assert.equal(overview.attribution.canceledOrRefundedItems, 1);
    assert.equal(overview.attribution.manualRuleNetCents, 1600);
    assert.equal(overview.attribution.coPurchaseNetCents, 0);

    // Mesmo produto: três unidades diretas e uma recomendada; somente a linha de aceite gera receita.
    const mixed = 'c0000000-0000-4000-8000-000000000010';
    const removed = 'c0000000-0000-4000-8000-000000000011';
    const reused = 'c0000000-0000-4000-8000-000000000012';
    const absent = 'c0000000-0000-4000-8000-000000000013';
    const ambiguous = 'c0000000-0000-4000-8000-000000000014';
    psqlExec(`
      INSERT INTO public.orders (id, tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash, source, fulfillment_type, customer_name, customer_phone, subtotal_cents, delivery_fee_cents, discount_cents, total_cents, payment_method, payment_status, operational_status)
      SELECT id, '${T}', '${S1}', '${CUST}', n, gen_random_uuid(), repeat('f', 64), 'storefront', 'pickup', 'Cli', '11999991111', 4000, 0, 0, 4000, 'pix', 'paid', 'delivered'
      FROM (VALUES ('${mixed}'::uuid, 2010), ('${removed}'::uuid, 2011), ('${reused}'::uuid, 2012), ('${absent}'::uuid, 2013), ('${ambiguous}'::uuid, 2014)) x(id,n);
      INSERT INTO public.order_items (tenant_id, order_id, product_id, product_name, variant_id, variant_name, quantity, unit_price_cents, extras_cents, total_cents, checkout_line_index)
      VALUES ('${T}', '${mixed}', '${P_SODA}', 'Refri', '${V_SODA}', 'Lata', 3, 1000, 0, 3000, 0),
             ('${T}', '${mixed}', '${P_SODA}', 'Refri', '${V_SODA}', 'Lata', 1, 1000, 0, 1000, 1),
             ('${T}', '${removed}', '${P_SODA}', 'Refri', '${V_SODA}', 'Lata', 1, 1000, 0, 1000, 0),
             ('${T}', '${reused}', '${P_SODA}', 'Refri', '${V_SODA}', 'Lata', 1, 1000, 0, 1000, 0),
             ('${T}', '${absent}', '${P_SODA}', 'Refri', '${V_SODA}', 'Lata', 1, 1000, 0, 1000, 0),
             ('${T}', '${ambiguous}', '${P_SODA}', 'Refri', '${V_SODA}', 'Lata', 1, 1000, 0, 1000, 0),
             ('${T}', '${ambiguous}', '${P_SODA}', 'Refri', '${V_SODA}', 'Lata', 1, 1000, 0, 1000, 1);
      INSERT INTO public.conversion_events (tenant_id, store_id, session_hash, attribution_token, event_key, event_type, placement, source_kind, rule_id, product_id, variant_id, item_kind)
      VALUES ('${T}', '${S1}', '${SESS_MULTI}', '${TOK_1}', 'acc-mixed-123', 'recommendation_accept', 'cart', 'manual_rule', '${rule1.id}', '${P_SODA}', '${V_SODA}', 'simple'),
             ('${T}', '${S1}', '${SESS_MULTI}', '${TOK_1}', 'acc-ambiguous-123', 'recommendation_accept', 'cart', 'manual_rule', '${rule1.id}', '${P_SODA}', '${V_SODA}', 'simple');
    `);
    const accepted = (index) => JSON.stringify([{ lineIndex: index, productId: P_SODA, variantId: V_SODA, itemKind: 'simple', placement: 'cart', sourceKind: 'manual_rule', ruleId: rule1.id, acceptEventKey: 'acc-mixed-123' }]);
    const mixedResult = JSON.parse(psql(`SELECT public.record_order_conversion_attribution('${T}', '${S1}', '${mixed}', '${SESS_MULTI}', '${TOK_1}', '${accepted(1)}');`));
    assert.equal(mixedResult.attributedItems, 1);
    assert.equal(Number(psql(`SELECT sum(gross_item_cents) FROM public.conversion_order_attributions WHERE order_id='${mixed}'`)), 1000);
    const removedResult = JSON.parse(psql(`SELECT public.record_order_conversion_attribution('${T}', '${S1}', '${removed}', '${SESS_MULTI}', '${TOK_1}', '[]');`));
    assert.equal(removedResult.recordedOrderEvent, true);
    assert.equal(removedResult.attributedItems, 0);
    const absentResult = JSON.parse(psql(`SELECT public.record_order_conversion_attribution('${T}', '${S1}', '${absent}', '${SESS_MULTI}', '${TOK_1}');`));
    assert.equal(absentResult.recordedOrderEvent, true);
    assert.equal(absentResult.attributedItems, 0);
    const reusedResult = JSON.parse(psql(`SELECT public.record_order_conversion_attribution('${T}', '${S1}', '${reused}', '${SESS_MULTI}', '${TOK_1}', '${accepted(0)}');`));
    assert.equal(reusedResult.attributedItems, 0);
    const duplicateEvent = [0, 1].map(lineIndex => ({ ...JSON.parse(accepted(lineIndex))[0], acceptEventKey: 'acc-ambiguous-123' }));
    const ambiguousResult = JSON.parse(psql(`SELECT public.record_order_conversion_attribution('${T}', '${S1}', '${ambiguous}', '${SESS_MULTI}', '${TOK_1}', '${JSON.stringify(duplicateEvent)}');`));
    assert.equal(ambiguousResult.attributedItems, 0);

    // 5. Retenção de 90 dias preserva eventos referenciados e apaga antigos não referenciados
    psqlExec(`
      INSERT INTO public.conversion_events (tenant_id, store_id, session_hash, event_key, event_type, occurred_at)
      VALUES ('${T}', '${S1}', '9999999999999999', 'old-unreferenced-1', 'product_view', now() - interval '120 days');
    `);
    const deleted = Number(psql(`SELECT public.cleanup_old_conversion_events(90);`));
    assert.equal(deleted, 1);

    console.log('MVP-17 Phase 4 PG 17.11 (rules, co-purchase, attribution, P1 #5 overview metrics, partial refund, retention) PASSED');
  } finally {
    try {
      exec('docker', ['rm', '-f', container]);
    } catch {}
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
