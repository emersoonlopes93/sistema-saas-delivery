'use strict';
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const bootstrapSql = require('./lib/supabase-reference-bootstrap.cjs');
const { startDisposable, stopDisposable, psql, applyRepositoryMigrations } = require('./lib/disposable-db.cjs');

const root = path.resolve(__dirname, '..');
const migrationsDir = path.join(root, 'supabase', 'migrations');
const q = (v) => (v === null || v === undefined ? 'NULL' : `'${String(v).replaceAll("'", "''")}'`);

const container = `pedehub-mvp18e-${process.pid}`;
const sql = (db, s) => psql(container, db, s).trim();
const json = (db, s) => JSON.parse(sql(db, s));
const fails = (db, s, msg) =>
  assert.throws(
    () => sql(db, s),
    (e) => String(e.stderr || e.message).includes(msg),
    `Expected error containing "${msg}"`,
  );

let checks = 0;
const ok = (a, b, msg) => {
  assert.deepEqual(a, b, msg ?? `Mismatch: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`);
  checks++;
};

async function main() {
  try {
    await startDisposable(container);
    const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
    assert.ok(files.length >= 68, `Expected >= 68 migrations, found ${files.length}`);
    const idx68 = files.indexOf('20261214100000_mvp18e_cmv_and_smart_pricing.sql');
    assert.ok(idx68 >= 67, 'MVP-18E migration not found in expected position');

    // 1. Instalação limpa e upgrade 67 -> 68
    ok(applyRepositoryMigrations(container, 'clean', { bootstrapSql }), files.length, 'clean install count');
    ok(applyRepositoryMigrations(container, 'upgrade', { limit: idx68, bootstrapSql }), idx68, 'upgrade pre-68 count');
    sql('upgrade', fs.readFileSync(path.join(migrationsDir, files[idx68]), 'utf8'));
    checks++;

    // 2. Coexistência nas duas ordens com migrations reservadas da PR #75 (MVP-21B)
    const pr75Files = [
      'supabase/migrations/20261211090100_mvp21b_storefront_minimum_order.sql',
      'supabase/migrations/20261211090200_mvp21b_atomic_conversion_rule_stores.sql',
    ];
    let hasPr75 = true;
    const pr75Sqls = [];
    for (const p of pr75Files) {
      try {
        pr75Sqls.push(
          execFileSync('git', ['show', `origin/feat/mvp21b-mobile-first-catalog-and-store-management:${p}`], {
            cwd: root,
            encoding: 'utf8',
          }),
        );
      } catch {
        hasPr75 = false;
      }
    }
    if (hasPr75) {
      applyRepositoryMigrations(container, 'order_a', { bootstrapSql });
      for (const s of pr75Sqls) sql('order_a', s);
      applyRepositoryMigrations(container, 'order_b', { limit: idx68, bootstrapSql });
      for (const s of pr75Sqls) sql('order_b', s);
      sql('order_b', fs.readFileSync(path.join(migrationsDir, files[idx68]), 'utf8'));
      checks += 2;
    }

    const db = 'upgrade';
    const T = randomUUID();
    const S1 = randomUUID();
    const S2 = randomUUID();
    const U1 = randomUUID();
    const CAT = randomUUID();
    const P1 = randomUUID();
    const V1 = randomUUID();

    sql(
      db,
      `
      INSERT INTO auth.users(id, email) VALUES (${q(U1)}, 'owner@mvp18e.local');
      INSERT INTO public.tenants(id, name, slug, status) VALUES (${q(T)}, 'Tenant 18E', 'tenant-18e', 'active');
      INSERT INTO public.stores(id, tenant_id, name, slug, status) VALUES
        (${q(S1)}, ${q(T)}, 'Loja 1', 'loja-1', 'active'),
        (${q(S2)}, ${q(T)}, 'Loja 2', 'loja-2', 'active');
      UPDATE public.store_operating_status SET manual_override = 'open';
      INSERT INTO public.store_order_settings(tenant_id, store_id, pickup_enabled, card_enabled) VALUES
        (${q(T)}, ${q(S1)}, true, true),
        (${q(T)}, ${q(S2)}, true, true)
      ON CONFLICT DO NOTHING;
      INSERT INTO public.catalog_categories(id, tenant_id, name, slug, active) VALUES (${q(CAT)}, ${q(T)}, 'Burgers', 'burgers', true);
      INSERT INTO public.catalog_products(id, tenant_id, category_id, name, status) VALUES (${q(P1)}, ${q(T)}, ${q(CAT)}, 'X-Burger', 'active');
      INSERT INTO public.catalog_variants(id, tenant_id, product_id, name, price_cents, active) VALUES (${q(V1)}, ${q(T)}, ${q(P1)}, 'Padrão', 3000, true);
      `,
    );

    // 3. Perfis de canal: distinção NULL vs 0, revision trigger, unique active scope e arquivamento
    const profId = sql(
      db,
      `INSERT INTO public.pricing_channel_profiles(
         tenant_id, store_id, channel, delivery_mode, payment_mode, name,
         commission_bps, payment_fee_bps, estimated_tax_bps, fixed_fee_per_order_cents,
         target_contribution_margin_bps, created_by
       ) VALUES (
         ${q(T)}, ${q(S1)}, 'ifood', 'marketplace_delivery', 'online', 'iFood Parceira',
         2300, 0, NULL, 100, 3000, ${q(U1)}
       ) RETURNING id`,
    );
    const profRow = json(
      db,
      `SELECT json_build_object(
         'commissionBps', commission_bps,
         'paymentFeeBps', payment_fee_bps,
         'estimatedTaxBps', estimated_tax_bps,
         'revision', revision
       ) FROM public.pricing_channel_profiles WHERE id = ${q(profId)}`,
    );
    ok(profRow.commissionBps, 2300, 'commission_bps persisted');
    ok(profRow.paymentFeeBps, 0, 'explicit 0 bps preserved');
    ok(profRow.estimatedTaxBps, null, 'NULL (unknown) tax preserved distinctly from 0');
    ok(profRow.revision, 1, 'initial revision = 1');

    // Duplicata ativa no mesmo escopo deve falhar
    fails(
      db,
      `INSERT INTO public.pricing_channel_profiles(tenant_id, store_id, channel, delivery_mode, payment_mode, name)
       VALUES (${q(T)}, ${q(S1)}, 'ifood', 'marketplace_delivery', 'online', 'Duplicado')`,
      'duplicate key',
    );

    // Update incrementa revision automaticamente
    const revAfter = Number(
      sql(
        db,
        `UPDATE public.pricing_channel_profiles SET commission_bps = 2500 WHERE id = ${q(profId)} RETURNING revision`,
      ),
    );
    ok(revAfter, 2, 'revision incremented on update');

    // Arquivar libera criação de novo perfil ativo para a mesma chave
    sql(db, `UPDATE public.pricing_channel_profiles SET active = false, archived_at = now() WHERE id = ${q(profId)}`);
    const profId2 = sql(
      db,
      `INSERT INTO public.pricing_channel_profiles(tenant_id, store_id, channel, delivery_mode, payment_mode, name, commission_bps)
       VALUES (${q(T)}, ${q(S1)}, 'ifood', 'marketplace_delivery', 'online', 'iFood Novo', 2700) RETURNING id`,
    );
    assert.ok(profId2 && profId2 !== profId);
    checks++;

    // 4. Imutabilidade de pricing_simulations e pricing_price_applications
    const simId = sql(
      db,
      `INSERT INTO public.pricing_simulations(
         tenant_id, store_id, simulation_kind, channel, channel_profile_snapshot,
         cost_reference_mode, input_snapshot, result_snapshot, created_by
       ) VALUES (
         ${q(T)}, ${q(S1)}, 'unit', 'ifood', '{}'::jsonb,
         'store_average_cost', '{"a":1}'::jsonb, '{"b":2}'::jsonb, ${q(U1)}
       ) RETURNING id`,
    );
    fails(
      db,
      `UPDATE public.pricing_simulations SET channel = 'pos' WHERE id = ${q(simId)}`,
      'pricing_audit_record_immutable',
    );
    fails(
      db,
      `DELETE FROM public.pricing_simulations WHERE id = ${q(simId)}`,
      'pricing_audit_record_immutable',
    );

    const appId = sql(
      db,
      `INSERT INTO public.pricing_price_applications(
         tenant_id, store_id, product_id, variant_id, channel, price_scope,
         previous_price_cents, applied_price_cents, actor_user_id
       ) VALUES (
         ${q(T)}, ${q(S1)}, ${q(P1)}, ${q(V1)}, 'storefront', 'store_override',
         3000, 3290, ${q(U1)}
       ) RETURNING id`,
    );
    fails(
      db,
      `UPDATE public.pricing_price_applications SET applied_price_cents = 9999 WHERE id = ${q(appId)}`,
      'pricing_audit_record_immutable',
    );
    fails(
      db,
      `DELETE FROM public.pricing_price_applications WHERE id = ${q(appId)}`,
      'pricing_audit_record_immutable',
    );

    // 5. sync_pricing_margin_alert: opt-in, tolerância, escalonamento sem duplicar e auto-resolução
    // Por padrão margin_alerts_enabled = false => não cria alerta
    const rDisabled = json(
      db,
      `SELECT public.sync_pricing_margin_alert(${q(T)}, ${q(S1)}, ${q(P1)}, ${q(V1)}, 'ifood', 'X-Burger', 'below_target', 1500, 3000, 450)`,
    );
    ok(rDisabled.action, 'noop', 'margin alerts opt-in disabled by default');

    // Habilita na loja S1 com tolerância de 200 bps (2%)
    sql(
      db,
      `INSERT INTO public.store_operational_alert_settings(tenant_id, store_id, margin_alerts_enabled, margin_alert_tolerance_bps)
       VALUES (${q(T)}, ${q(S1)}, true, 200)
       ON CONFLICT (tenant_id, store_id) DO UPDATE SET margin_alerts_enabled = true, margin_alert_tolerance_bps = 200`,
    );

    // Dentro da tolerância (2850 bps vs meta 3000 bps -> diferença 150 <= 200) => não alerta
    const rTol = json(
      db,
      `SELECT public.sync_pricing_margin_alert(${q(T)}, ${q(S1)}, ${q(P1)}, ${q(V1)}, 'ifood', 'X-Burger', 'below_target', 2850, 3000, 855)`,
    );
    ok(rTol.action, 'noop', 'within tolerance does not trigger alert');

    // Abaixo da meta além da tolerância (2500 vs 3000) => cria pricing.margin_below_target
    const rBelow = json(
      db,
      `SELECT public.sync_pricing_margin_alert(${q(T)}, ${q(S1)}, ${q(P1)}, ${q(V1)}, 'ifood', 'X-Burger', 'below_target', 2500, 3000, 750)`,
    );
    ok(rBelow.action, 'opened', 'below target creates alert');
    ok(rBelow.eventType, 'pricing.margin_below_target', 'event type below target');

    // Chamada repetida com mesmo estado => deduplicada (não cria 2a linha)
    const rDup = json(
      db,
      `SELECT public.sync_pricing_margin_alert(${q(T)}, ${q(S1)}, ${q(P1)}, ${q(V1)}, 'ifood', 'X-Burger', 'below_target', 2500, 3000, 750)`,
    );
    ok(rDup.action, 'deduplicated', 'repeated alert deduplicated');

    // Piora para margem negativa => escala para pricing.negative_contribution sem deixar pendente duplicado
    const rNeg = json(
      db,
      `SELECT public.sync_pricing_margin_alert(${q(T)}, ${q(S1)}, ${q(P1)}, ${q(V1)}, 'ifood', 'X-Burger', 'negative_contribution', -500, 3000, -150)`,
    );
    ok(rNeg.eventType, 'pricing.negative_contribution', 'escalates to negative_contribution');
    const activeCount = Number(
      sql(
        db,
        `SELECT count(*) FROM public.operational_notifications
         WHERE tenant_id = ${q(T)} AND store_id = ${q(S1)} AND product_id = ${q(P1)} AND channel_key = 'ifood' AND resolved_at IS NULL`,
      ),
    );
    ok(activeCount, 1, 'only 1 active pricing alert per product+channel');

    // Regulariza margem => resolve automaticamente
    const rRes = json(
      db,
      `SELECT public.sync_pricing_margin_alert(${q(T)}, ${q(S1)}, ${q(P1)}, ${q(V1)}, 'ifood', 'X-Burger', 'ok', 3200, 3000, 960)`,
    );
    ok(rRes.action, 'resolved', 'auto-resolves when margin recovers');

    // 6. get_profitability_analytics: denominadores coerentes para CMV completo, parcial (consumption), recebível ausente e rateio exato
    const todayDate = new Date().toISOString().slice(0, 10);
    const P2 = randomUUID();
    const V2 = randomUUID();
    sql(
      db,
      `INSERT INTO public.catalog_products(id, tenant_id, category_id, name, status) VALUES (${q(P2)}, ${q(T)}, ${q(CAT)}, 'Batata', 'active');
       INSERT INTO public.catalog_variants(id, tenant_id, product_id, name, price_cents, active) VALUES (${q(V2)}, ${q(T)}, ${q(P2)}, 'Padrão', 1000, true);`,
    );
    const mkOrder = (num, twoItems = false) => {
      const items = twoItems
        ? [
            { productId: P1, productName: 'X-Burger', variantId: V1, variantName: 'Padrão', quantity: 1, unitPriceCents: 3000, extrasCents: 0, totalCents: 3000, modifiers: [] },
            { productId: P2, productName: 'Batata', variantId: V2, variantName: 'Padrão', quantity: 1, unitPriceCents: 1000, extrasCents: 0, totalCents: 1000, modifiers: [] },
          ]
        : [
            { productId: P1, productName: 'X-Burger', variantId: V1, variantName: 'Padrão', quantity: 1, unitPriceCents: 3000, extrasCents: 0, totalCents: 3000, modifiers: [] },
          ];
      const payload = JSON.stringify({
        customerName: `Cliente ${num}`,
        customerPhone: '11999999999',
        fulfillmentType: 'pickup',
        paymentMethod: 'card',
        items,
      });
      return json(
        db,
        `SELECT public.create_public_order(${q(T)}, ${q(S1)}, ${q(randomUUID())}, ${q(createHash('sha256').update(`ord-${num}`).digest('hex'))}, ${q(payload)}::jsonb)`,
      ).id;
    };
    const O1 = mkOrder(1, true); // 2 itens (3000 + 1000) com rateio residual
    const O2 = mkOrder(2, false); // CMV parcial (historical_cmv_cents NULL, consumo com subtotal 1000)
    const O3 = mkOrder(3, false); // CMV indisponível
    const O4 = mkOrder(4, false); // Financeiro indisponível (recebível NULL nunca convertido em 0 para margem)
    sql(
      db,
      `
      UPDATE public.orders SET operational_status = 'delivered' WHERE id IN (${q(O1)}, ${q(O2)}, ${q(O3)}, ${q(O4)});
      INSERT INTO public.order_inventory_consumptions(
        tenant_id, store_id, order_id, status, total_cost_cents, cost_coverage, snapshot_json
      ) VALUES
        (${q(T)}, ${q(S1)}, ${q(O2)}, 'consumed', 1000, 'partial', '[]'::jsonb);

      INSERT INTO public.order_financial_projections(
        tenant_id, store_id, order_id, sales_channel, delivery_mode, competence_date,
        operational_status, cmv_state, financial_state,
        announced_price_cents, announced_price_state,
        effective_gross_sale_cents, effective_gross_sale_state,
        calculated_receivable_cents, calculated_receivable_state,
        historical_cmv_cents, historical_cmv_state,
        contribution_margin_cents, contribution_margin_state,
        facts_sha256
      ) VALUES
        (${q(T)}, ${q(S1)}, ${q(O1)}, 'storefront', 'pickup', ${q(todayDate)}::date, 'delivered', 'known', 'known',
         4000, 'known', 4000, 'known', 3555, 'known', 1001, 'known', 2554, 'known', 'sha-o1'),
        (${q(T)}, ${q(S1)}, ${q(O2)}, 'storefront', 'pickup', ${q(todayDate)}::date, 'delivered', 'partial', 'known',
         3000, 'known', 3000, 'known', 2700, 'known', NULL, 'partial', NULL, 'partial', 'sha-o2'),
        (${q(T)}, ${q(S1)}, ${q(O3)}, 'storefront', 'pickup', ${q(todayDate)}::date, 'delivered', 'unavailable', 'known',
         3000, 'known', 3000, 'known', 2700, 'known', NULL, 'unavailable', NULL, 'unavailable', 'sha-o3'),
        (${q(T)}, ${q(S1)}, ${q(O4)}, 'storefront', 'pickup', ${q(todayDate)}::date, 'delivered', 'known', 'unavailable',
         3000, 'known', 3000, 'known', NULL, 'unavailable', 1200, 'known', NULL, 'unavailable', 'sha-o4');
      `,
    );

    const periodStart = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    const periodEnd = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const profAnalytics = json(
      db,
      `SELECT public.get_profitability_analytics(${q(T)}, ${q(S1)}, ${q(periodStart)}::date, ${q(periodEnd)}::date, NULL, NULL, NULL, 20, 0)`,
    );
    ok(profAnalytics.summary.effectiveGrossSaleCents, 13000, 'total effective gross sale');
    ok(profAnalytics.summary.coveredEffectiveGrossSaleCents, 7000, 'orders with known CMV (O1+O4)');
    ok(profAnalytics.summary.uncoveredEffectiveGrossSaleCents, 6000, 'partial + unavailable CMV (O2+O3)');
    ok(profAnalytics.summary.coveredNetReceivableTotalCents, 3555, 'only O1 has BOTH known CMV and known financial');
    ok(profAnalytics.summary.historicalCmvTotalCents, 2201, 'historical CMV (O1 1001 + O4 1200)');
    ok(profAnalytics.summary.partialCmvKnownSubtotalCents, 1000, 'partial CMV known subtotal pulled from order_inventory_consumptions');
    ok(profAnalytics.summary.contributionMarginAfterCmvCents, 2554, 'contribution excludes O4 with unavailable receivable');
    ok(profAnalytics.coverage.isPartial, true, 'isPartial true when partial or unavailable exists');
    ok(profAnalytics.coverage.partialCmvOrdersCount, 1, 'partialCmvOrdersCount = 1');

    // Rateio exato de centavos em byProduct (O1: 3555 líquido e 1001 CMV entre P1 e P2, soma exata)
    const p1Row = profAnalytics.byProduct.find((r) => r.product_id === P1);
    const p2Row = profAnalytics.byProduct.find((r) => r.product_id === P2);
    ok(p2Row.is_allocated_by_revenue_share, true, 'multi-item allocation flagged');
    // O1=4000 (3/4 P1, 1/4 P2): net 3555 -> P1=2667, P2=888 (2667+888=3555); cmv 1001 -> P1=751, P2=250 (751+250=1001)
    ok(p2Row.estimated_net_receivable_cents, 888, 'exact residual net allocation for P2');
    ok(p2Row.historical_cmv_cents, 250, 'exact residual cmv allocation for P2');

    // 7. Regressões P1.2 (0,1 kg = 100 g via quote_inventory_components) + P1.4 (apply_catalog_price) + P1.7 (evaluate_store_pricing_margin_alerts)
    const ingAcai = json(
      db,
      `SELECT public.create_inventory_ingredient(${q(T)},${q(S1)},${q(U1)},${q(JSON.stringify({ name: 'Açaí', unit: 'kg', itemKind: 'raw', minQtyMilli: 1000000, opening: { qtyMilli: 10000000, costKnown: true, totalCostCents: 20000 } }))}::jsonb,${q(randomUUID())},${q(createHash('sha256').update('acai').digest('hex'))})`,
    ).ingredientId;
    const qKg = json(db, `SELECT public.quote_inventory_components(${q(T)}, ${q(S1)}, ${q(JSON.stringify([{ ingredientId: ingAcai, quantity: 0.1, unit: 'kg' }]))}::jsonb)`);
    const qG = json(db, `SELECT public.quote_inventory_components(${q(T)}, ${q(S1)}, ${q(JSON.stringify([{ ingredientId: ingAcai, quantity: 100, unit: 'g' }]))}::jsonb)`);
    ok(Number(qKg.totalCostCents), 200, '0.1 kg of R$20/kg = 200 cents');
    ok(Number(qG.totalCostCents), 200, '100 g of R$20/kg = 200 cents');

    // P1.4: apply_catalog_price preserva available=false, bloqueia simulationId de outra loja e aplica atomicamente
    sql(db, `INSERT INTO public.catalog_store_variants(tenant_id, store_id, product_id, variant_id, available, price_override_cents) VALUES (${q(T)}, ${q(S1)}, ${q(P1)}, ${q(V1)}, false, NULL) ON CONFLICT DO NOTHING`);
    const simS2 = sql(
      db,
      `INSERT INTO public.pricing_simulations(tenant_id, store_id, simulation_kind, channel, channel_profile_snapshot, cost_reference_mode, input_snapshot, result_snapshot, created_by)
       VALUES (${q(T)}, ${q(S2)}, 'unit', 'storefront', '{}'::jsonb, 'store_average_cost', ${q(JSON.stringify({ productId: P1, variantId: V1 }))}::jsonb, '{}'::jsonb, ${q(U1)}) RETURNING id`,
    );
    fails(
      db,
      `SELECT public.apply_catalog_price(${q(T)}, ${q(S1)}, ${q(U1)}, ${q(JSON.stringify({ productId: P1, variantId: V1, channel: 'storefront', scope: 'store_override', newPriceCents: 3190, expectedCurrentPriceCents: 3000, simulationId: simS2 }))}::jsonb)`,
      'pricing_simulation_not_found',
    );
    const appRes = json(
      db,
      `SELECT public.apply_catalog_price(${q(T)}, ${q(S1)}, ${q(U1)}, ${q(JSON.stringify({ productId: P1, variantId: V1, channel: 'storefront', scope: 'store_override', newPriceCents: 3190, expectedCurrentPriceCents: 3000, reason: 'Teste transacional' }))}::jsonb)`,
    );
    ok(appRes.appliedPriceCents, 3190, 'apply_catalog_price updates store override');
    const availPreserved = sql(db, `SELECT available FROM public.catalog_store_variants WHERE tenant_id = ${q(T)} AND store_id = ${q(S1)} AND variant_id = ${q(V1)}`);
    ok(availPreserved, 'f', 'apply_catalog_price never restores available=true over available=false');
    fails(
      db,
      `SELECT public.apply_catalog_price(${q(T)}, ${q(S1)}, ${q(U1)}, ${q(JSON.stringify({ productId: P1, variantId: V1, channel: 'storefront', scope: 'store_override', newPriceCents: 3290, expectedCurrentPriceCents: 3000 }))}::jsonb)`,
      'pricing_price_stale_conflict',
    );

    // P1.7: evaluate_store_pricing_margin_alerts autônomo sem UI
    sql(
      db,
      `INSERT INTO public.pricing_channel_profiles(
         tenant_id, store_id, channel, delivery_mode, payment_mode, name,
         commission_bps, payment_fee_bps, estimated_tax_bps, other_variable_bps, merchant_discount_bps,
         fixed_fee_per_order_cents, merchant_delivery_subsidy_cents, other_fixed_per_order_cents, target_contribution_margin_bps
       )
       VALUES (${q(T)}, ${q(S1)}, 'storefront', 'any', 'any', 'Storefront Auto', 0, 0, 0, 0, 0, 0, 0, 0, 5000);
       INSERT INTO public.inventory_recipes(tenant_id, target_type, variant_id) VALUES (${q(T)}, 'variant', ${q(V2)});
       INSERT INTO public.inventory_recipe_items(tenant_id, recipe_id, ingredient_id, quantity_milli, unit)
       SELECT ${q(T)}, id, ${q(ingAcai)}, 400000, 'g' FROM public.inventory_recipes WHERE tenant_id=${q(T)} AND variant_id=${q(V2)};`,
    );
    // V2 preço 1000, custo 400g açaí = 800 => margem 20% < meta 50% => worker abre alerta!
    const evalWorker = json(db, `SELECT public.evaluate_store_pricing_margin_alerts(${q(T)}, ${q(S1)}, 100)`);
    ok(evalWorker.enabled, true, 'worker evaluated enabled store');
    ok(evalWorker.opened >= 1, true, 'worker opened alert autonomously without UI');
    // Arquiva P2 => worker auto-resolve!
    sql(db, `UPDATE public.catalog_products SET status = 'archived' WHERE id = ${q(P2)}`);
    json(db, `SELECT public.evaluate_store_pricing_margin_alerts(${q(T)}, ${q(S1)}, 100)`);
    const p2OpenAlerts = Number(sql(db, `SELECT count(*) FROM public.operational_notifications WHERE tenant_id = ${q(T)} AND store_id = ${q(S1)} AND product_id = ${q(P2)} AND resolved_at IS NULL`));
    ok(p2OpenAlerts, 0, 'archived product alert auto-resolved by worker');

    // P1.8: Worker fórmula unificada (preço 2000, custo 1000, embalagem 200, taxa 1000 bps, meta 3500 bps => contrib 600 / 30% => below_target) + desconto lojista + cursor > 200 variantes
    const P_PARITY = '00000000-0000-0000-0000-000000000310';
    const V_PARITY = '00000000-0000-0000-0000-000000000311';
    sql(
      db,
      `UPDATE public.pricing_channel_profiles
       SET commission_bps = 1000, payment_fee_bps = 0, estimated_tax_bps = 0, fixed_fee_per_order_cents = 0,
           merchant_discount_bps = 0, target_contribution_margin_bps = 3500
       WHERE tenant_id = ${q(T)} AND store_id = ${q(S1)} AND channel = 'storefront';
       INSERT INTO public.catalog_products(id, tenant_id, category_id, name, status, product_kind)
       VALUES (${q(P_PARITY)}, ${q(T)}, (SELECT id FROM public.catalog_categories WHERE tenant_id = ${q(T)} LIMIT 1), 'Paridade Worker', 'active', 'simple');
       INSERT INTO public.catalog_variants(id, tenant_id, product_id, name, price_cents, active) VALUES (${q(V_PARITY)}, ${q(T)}, ${q(P_PARITY)}, 'Padrão', 2000, true);
       INSERT INTO public.pricing_product_settings(tenant_id, store_id, product_id, variant_id, extra_packaging_cents, estimated_loss_bps, other_variable_unit_cents)
       VALUES (${q(T)}, ${q(S1)}, ${q(P_PARITY)}, ${q(V_PARITY)}, 200, 0, 0);
       INSERT INTO public.inventory_recipes(tenant_id, target_type, variant_id) VALUES (${q(T)}, 'variant', ${q(V_PARITY)});
       INSERT INTO public.inventory_recipe_items(tenant_id, recipe_id, ingredient_id, quantity_milli, unit)
       SELECT ${q(T)}, id, ${q(ingAcai)}, 500000, 'g' FROM public.inventory_recipes WHERE tenant_id=${q(T)} AND variant_id=${q(V_PARITY)};
       UPDATE public.store_operational_alert_settings SET pricing_margin_cursor_variant_id = NULL WHERE tenant_id = ${q(T)} AND store_id = ${q(S1)};`,
    );
    const parityEval = json(db, `SELECT public.evaluate_store_pricing_margin_alerts(${q(T)}, ${q(S1)}, 100)`);
    ok(parityEval.enabled, true, 'parity worker run enabled');
    const parityAlertMeta = json(
      db,
      `SELECT metadata_sanitized FROM public.operational_notifications WHERE tenant_id = ${q(T)} AND store_id = ${q(S1)} AND metadata_sanitized->>'variantId' = ${q(V_PARITY)} AND resolved_at IS NULL LIMIT 1`,
    );
    ok(Number(parityAlertMeta.contributionCents), 600, 'worker unified formula computes contribution=600 cents');
    ok(Number(parityAlertMeta.marginBps), 3000, 'worker unified formula computes margin=3000 bps (30%)');

    // Desconto financiado pelo lojista (1000 bps sobre 2000 => receita efetiva 1800) com taxa sobre net_after_merchant_discount
    sql(
      db,
      `UPDATE public.pricing_channel_profiles
       SET merchant_discount_bps = 1000, commission_base = 'net_after_merchant_discount'
       WHERE tenant_id = ${q(T)} AND store_id = ${q(S1)} AND channel = 'storefront';
       UPDATE public.store_operational_alert_settings SET pricing_margin_cursor_variant_id = NULL WHERE tenant_id = ${q(T)} AND store_id = ${q(S1)};`,
    );
    json(db, `SELECT public.evaluate_store_pricing_margin_alerts(${q(T)}, ${q(S1)}, 100)`);
    const discAlertMeta = json(
      db,
      `SELECT metadata_sanitized FROM public.operational_notifications WHERE tenant_id = ${q(T)} AND store_id = ${q(S1)} AND metadata_sanitized->>'variantId' = ${q(V_PARITY)} AND resolved_at IS NULL LIMIT 1`,
    );
    // 1800 - (1000 + 200 + 180) = 420; round(420*10000/1800) = 2333 bps
    ok(Number(discAlertMeta.contributionCents), 420, 'worker discount formula computes contribution=420 cents');
    ok(Number(discAlertMeta.marginBps), 2333, 'worker discount formula computes margin=2333 bps on net revenue');

    // Cursor persistente para > 200 variantes elegíveis (205 variantes adicionais)
    sql(
      db,
      `WITH gen AS (
         SELECT i,
                ('00000000-0000-0000-1000-' || lpad(i::text, 12, '0'))::uuid AS pid,
                ('00000000-0000-0000-2000-' || lpad(i::text, 12, '0'))::uuid AS vid
         FROM generate_series(1, 205) AS s(i)
       ),
       ins_p AS (
         INSERT INTO public.catalog_products(id, tenant_id, category_id, name, status, product_kind)
         SELECT pid, ${q(T)}, (SELECT id FROM public.catalog_categories WHERE tenant_id = ${q(T)} LIMIT 1), 'Bulk ' || i, 'active', 'simple' FROM gen
       )
       INSERT INTO public.catalog_variants(id, tenant_id, product_id, name, price_cents, active)
       SELECT vid, ${q(T)}, pid, 'Padrao', 3000, true FROM gen;
       UPDATE public.store_operational_alert_settings SET pricing_margin_cursor_variant_id = NULL WHERE tenant_id = ${q(T)} AND store_id = ${q(S1)};`,
    );
    const c1 = json(db, `SELECT public.evaluate_store_pricing_margin_alerts(${q(T)}, ${q(S1)}, 100)`);
    const c2 = json(db, `SELECT public.evaluate_store_pricing_margin_alerts(${q(T)}, ${q(S1)}, 100)`);
    const c3 = json(db, `SELECT public.evaluate_store_pricing_margin_alerts(${q(T)}, ${q(S1)}, 100)`);
    ok(c1.processed, 100, 'worker cursor cycle 1 processed 100');
    ok(Boolean(c1.nextCursorVariantId), true, 'worker cursor cycle 1 set nextCursorVariantId');
    ok(c2.processed, 100, 'worker cursor cycle 2 processed 100');
    ok(c3.processed >= 5 && c3.processed < 100, true, 'worker cursor cycle 3 processed tail');
    ok(c3.nextCursorVariantId, null, 'worker cursor cycle 3 reset cursor to null at end');

    // P1.9: Coerência de cobertura financeira em resumo, canal, modalidade e produto (cmv_state='known' com financial_state='unavailable')
    const ORD_UNAVAIL_FIN = mkOrder(909, false);
    sql(
      db,
      `INSERT INTO public.order_financial_projections(
         tenant_id, store_id, order_id, competence_date, sales_channel, delivery_mode, operational_status,
         effective_gross_sale_cents, calculated_receivable_cents, historical_cmv_cents, cmv_state, financial_state, facts_sha256
       ) VALUES (
         ${q(T)}, ${q(S1)}, ${q(ORD_UNAVAIL_FIN)}, '2026-12-12', 'ifood', 'marketplace_delivery', 'completed',
         3000, NULL, 1200, 'known', 'unavailable', 'sha256-test-unavail-fin'
       );`,
    );
    const profUnavailFin = json(
      db,
      `SELECT public.get_profitability_analytics(${q(T)}, ${q(S1)}, '2026-12-12'::date, '2026-12-12'::date, 'ifood', NULL, NULL, 20, 0)`,
    );
    ok(Number(profUnavailFin.summary.contributionCoveredOrdersCount), 0, 'summary contributionCoveredOrdersCount=0 when financial_state=unavailable');
    ok(Number(profUnavailFin.byChannel[0].contribution_covered_orders_count), 0, 'byChannel contribution_covered_orders_count=0 when financial_state=unavailable');
    ok(profUnavailFin.byDeliveryMode[0].has_contribution_coverage, false, 'byDeliveryMode has_contribution_coverage=false when financial_state=unavailable');
    ok(Number(profUnavailFin.byProduct[0].contribution_covered_count), 0, 'byProduct contribution_covered_count=0 when financial_state=unavailable');

    // P1.10: apply_catalog_price rejeita simulação incompleta/hipotética e simulação desatualizada após mudança de perfil ou compra
    const simIncomplete = sql(
      db,
      `INSERT INTO public.pricing_simulations(tenant_id, store_id, simulation_kind, channel, channel_profile_snapshot, cost_reference_mode, is_incomplete_or_hypothetical, input_snapshot, result_snapshot)
       VALUES (${q(T)}, ${q(S1)}, 'unit', 'storefront', '{}'::jsonb, 'manual_simulation', true,
               ${q(JSON.stringify({ productId: P1, variantId: V1 }))}::jsonb, '{}'::jsonb)
       RETURNING id`,
    );
    fails(
      db,
      `SELECT public.apply_catalog_price(${q(T)}, ${q(S1)}, ${q(U1)}, ${q(JSON.stringify({ productId: P1, variantId: V1, channel: 'storefront', scope: 'store_override', newPriceCents: 3390, expectedCurrentPriceCents: 3190, simulationId: simIncomplete }))}::jsonb)`,
      'pricing_simulation_incomplete_or_hypothetical',
    );
    const profS1Id = sql(
      db,
      `SELECT id FROM public.pricing_channel_profiles WHERE tenant_id = ${q(T)} AND store_id = ${q(S1)} AND channel = 'storefront' LIMIT 1`,
    );
    const simStaleProf = sql(
      db,
      `INSERT INTO public.pricing_simulations(tenant_id, store_id, simulation_kind, channel, channel_profile_id, channel_profile_revision, channel_profile_snapshot, cost_reference_mode, is_incomplete_or_hypothetical, input_snapshot, result_snapshot, created_at)
       VALUES (${q(T)}, ${q(S1)}, 'unit', 'storefront', ${q(profS1Id)}, 1, '{}'::jsonb, 'store_average_cost', false,
               ${q(JSON.stringify({ productId: P1, variantId: V1 }))}::jsonb,
               ${q(JSON.stringify({ cost: { components: [{ ingredientId: ingAcai }] } }))}::jsonb,
               now() + interval '1 second')
       RETURNING id`,
    );
    // Perfil já foi editado acima (revision > 1) => pricing_simulation_stale
    fails(
      db,
      `SELECT public.apply_catalog_price(${q(T)}, ${q(S1)}, ${q(U1)}, ${q(JSON.stringify({ productId: P1, variantId: V1, channel: 'storefront', scope: 'store_override', newPriceCents: 3390, expectedCurrentPriceCents: 3190, simulationId: simStaleProf }))}::jsonb)`,
      'pricing_simulation_stale',
    );
    const curProfRev = Number(sql(db, `SELECT revision FROM public.pricing_channel_profiles WHERE id = ${q(profS1Id)}`));
    const simStaleCost = sql(
      db,
      `INSERT INTO public.pricing_simulations(tenant_id, store_id, simulation_kind, channel, channel_profile_id, channel_profile_revision, channel_profile_snapshot, cost_reference_mode, is_incomplete_or_hypothetical, input_snapshot, result_snapshot, created_at)
       VALUES (${q(T)}, ${q(S1)}, 'unit', 'storefront', ${q(profS1Id)}, ${curProfRev}, '{}'::jsonb, 'store_average_cost', false,
               ${q(JSON.stringify({ productId: P1, variantId: V1 }))}::jsonb,
               ${q(JSON.stringify({ cost: { components: [{ ingredientId: ingAcai }] } }))}::jsonb,
               now() - interval '1 hour')
       RETURNING id`,
    );
    sql(db, `UPDATE public.inventory_store_balances SET valuation_updated_at = now() WHERE tenant_id = ${q(T)} AND store_id = ${q(S1)} AND ingredient_id = ${q(ingAcai)}`);
    fails(
      db,
      `SELECT public.apply_catalog_price(${q(T)}, ${q(S1)}, ${q(U1)}, ${q(JSON.stringify({ productId: P1, variantId: V1, channel: 'storefront', scope: 'store_override', newPriceCents: 3390, expectedCurrentPriceCents: 3190, simulationId: simStaleCost }))}::jsonb)`,
      'pricing_simulation_stale',
    );

    // P1.11: Atualidade de ficha técnica e pricing_product_settings em apply_catalog_price + completude de perfil no worker
    const simFresh = sql(
      db,
      `INSERT INTO public.pricing_simulations(tenant_id, store_id, simulation_kind, channel, channel_profile_id, channel_profile_revision, channel_profile_snapshot, cost_reference_mode, is_incomplete_or_hypothetical, input_snapshot, result_snapshot, created_at)
       VALUES (${q(T)}, ${q(S1)}, 'unit', 'storefront', ${q(profS1Id)}, ${curProfRev}, '{}'::jsonb, 'store_average_cost', false,
               ${q(JSON.stringify({ productId: P1, variantId: V1 }))}::jsonb,
               ${q(JSON.stringify({ cost: { components: [{ ingredientId: ingAcai }] } }))}::jsonb,
               now())
       RETURNING id`,
    );
    sql(
      db,
      `INSERT INTO public.pricing_product_settings(tenant_id, store_id, product_id, variant_id, extra_packaging_cents, estimated_loss_bps, other_variable_unit_cents, updated_at)
       VALUES (${q(T)}, ${q(S1)}, ${q(P1)}, ${q(V1)}, 150, 0, 0, now() + interval '1 second')`,
    );
    fails(
      db,
      `SELECT public.apply_catalog_price(${q(T)}, ${q(S1)}, ${q(U1)}, ${q(JSON.stringify({ productId: P1, variantId: V1, channel: 'storefront', scope: 'store_override', newPriceCents: 3390, expectedCurrentPriceCents: 3190, simulationId: simFresh }))}::jsonb)`,
      'pricing_simulation_stale',
    );
    const simFresh2 = sql(
      db,
      `INSERT INTO public.pricing_simulations(tenant_id, store_id, simulation_kind, channel, channel_profile_id, channel_profile_revision, channel_profile_snapshot, cost_reference_mode, is_incomplete_or_hypothetical, input_snapshot, result_snapshot, created_at)
       VALUES (${q(T)}, ${q(S1)}, 'unit', 'storefront', ${q(profS1Id)}, ${curProfRev}, '{}'::jsonb, 'store_average_cost', false,
               ${q(JSON.stringify({ productId: P1, variantId: V1 }))}::jsonb,
               ${q(JSON.stringify({ cost: { components: [{ ingredientId: ingAcai }] } }))}::jsonb,
               now())
       RETURNING id`,
    );
    sql(
      db,
      `UPDATE public.inventory_recipes SET updated_at = now() + interval '1 second' WHERE tenant_id = ${q(T)} AND variant_id = ${q(V1)}`,
    );
    fails(
      db,
      `SELECT public.apply_catalog_price(${q(T)}, ${q(S1)}, ${q(U1)}, ${q(JSON.stringify({ productId: P1, variantId: V1, channel: 'storefront', scope: 'store_override', newPriceCents: 3390, expectedCurrentPriceCents: 3190, simulationId: simFresh2 }))}::jsonb)`,
      'pricing_simulation_stale',
    );
    // Perfil incompleto (other_variable_bps = NULL) faz worker pular com incomplete_authoritative_profile
    sql(db, `UPDATE public.pricing_channel_profiles SET other_variable_bps = NULL WHERE id = ${q(profS1Id)}`);
    const skippedIncomplete = json(db, `SELECT public.evaluate_store_pricing_margin_alerts(${q(T)}, ${q(S1)}, 100)`);
    ok(skippedIncomplete.skipped, 'incomplete_authoritative_profile', 'worker skips incomplete profile with NULL other_variable_bps');

    // 7. RLS e ACL fail-closed
    const rlsTables = [
      'pricing_channel_profiles',
      'pricing_product_settings',
      'pricing_simulations',
      'pricing_price_applications',
    ];
    for (const tbl of rlsTables) {
      const rlsEnabled = sql(db, `SELECT relrowsecurity FROM pg_class WHERE relname = ${q(tbl)} AND relnamespace = 'public'::regnamespace`);
      ok(rlsEnabled, 't', `RLS enabled on ${tbl}`);
      const anonPriv = sql(db, `SELECT has_table_privilege('anon', 'public.${tbl}', 'SELECT')`);
      const authPriv = sql(db, `SELECT has_table_privilege('authenticated', 'public.${tbl}', 'SELECT')`);
      const svcPriv = sql(db, `SELECT has_table_privilege('service_role', 'public.${tbl}', 'SELECT')`);
      ok(anonPriv, 'f', `anon blocked on ${tbl}`);
      ok(authPriv, 'f', `authenticated blocked on ${tbl}`);
      ok(svcPriv, 't', `service_role granted on ${tbl}`);
    }

    const rpcSig = 'public.sync_pricing_margin_alert(uuid,uuid,uuid,uuid,text,text,text,integer,integer,integer)';
    const rpcAnon = sql(db, `SELECT has_function_privilege('anon', ${q(rpcSig)}, 'EXECUTE')`);
    const rpcAuth = sql(db, `SELECT has_function_privilege('authenticated', ${q(rpcSig)}, 'EXECUTE')`);
    const rpcSvc = sql(db, `SELECT has_function_privilege('service_role', ${q(rpcSig)}, 'EXECUTE')`);
    ok(rpcAnon, 'f', 'anon cannot execute sync_pricing_margin_alert');
    ok(rpcAuth, 'f', 'authenticated cannot execute sync_pricing_margin_alert');
    ok(rpcSvc, 't', 'service_role can execute sync_pricing_margin_alert');

    console.log(`MVP-18E PostgreSQL 17.11 checks PASSED (${checks} assertions, clean=68, upgrade=67->68, PR#75 coexistence=${hasPr75}).`);
  } finally {
    stopDisposable(container);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
