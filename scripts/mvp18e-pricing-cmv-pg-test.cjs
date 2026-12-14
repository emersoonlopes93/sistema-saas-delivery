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

    // 6. get_profitability_analytics: denominadores coerentes para CMV completo, parcial e ausente
    const todayDate = new Date().toISOString().slice(0, 10);
    const mkOrder = (num) => {
      const payload = JSON.stringify({
        customerName: `Cliente ${num}`,
        customerPhone: '11999999999',
        fulfillmentType: 'pickup',
        paymentMethod: 'card',
        items: [{
          productId: P1,
          productName: 'X-Burger',
          variantId: V1,
          variantName: 'Padrão',
          quantity: 1,
          unitPriceCents: 3000,
          extrasCents: 0,
          totalCents: 3000,
          modifiers: [],
        }],
      });
      return json(
        db,
        `SELECT public.create_public_order(${q(T)}, ${q(S1)}, ${q(randomUUID())}, ${q(createHash('sha256').update(`ord-${num}`).digest('hex'))}, ${q(payload)}::jsonb)`,
      ).id;
    };
    const O1 = mkOrder(1);
    const O2 = mkOrder(2);
    const O3 = mkOrder(3);
    sql(
      db,
      `
      UPDATE public.orders SET operational_status = 'delivered' WHERE id IN (${q(O1)}, ${q(O2)}, ${q(O3)});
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
         5000, 'known', 5000, 'known', 4500, 'known', 2000, 'known', 2500, 'known', 'sha-o1'),
        (${q(T)}, ${q(S1)}, ${q(O2)}, 'storefront', 'pickup', ${q(todayDate)}::date, 'delivered', 'partial', 'known',
         4000, 'known', 4000, 'known', 3600, 'known', 1000, 'partial', NULL, 'partial', 'sha-o2'),
        (${q(T)}, ${q(S1)}, ${q(O3)}, 'storefront', 'pickup', ${q(todayDate)}::date, 'delivered', 'unavailable', 'known',
         3000, 'known', 3000, 'known', 2700, 'known', NULL, 'unavailable', NULL, 'unavailable', 'sha-o3');
      `,
    );

    const periodStart = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    const periodEnd = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const profAnalytics = json(
      db,
      `SELECT public.get_profitability_analytics(${q(T)}, ${q(S1)}, ${q(periodStart)}::date, ${q(periodEnd)}::date, NULL, NULL, NULL, 20, 0)`,
    );
    ok(profAnalytics.summary.effectiveGrossSaleCents, 12000, 'total effective gross sale');
    ok(profAnalytics.summary.coveredEffectiveGrossSaleCents, 5000, 'only fully covered order enters covered gross denominator');
    ok(profAnalytics.summary.uncoveredEffectiveGrossSaleCents, 7000, 'partial + unavailable orders separated as uncovered gross');
    ok(profAnalytics.summary.coveredNetReceivableTotalCents, 4500, 'covered net receivable denominator');
    ok(profAnalytics.summary.historicalCmvTotalCents, 2000, 'historical CMV excludes partial/unavailable');
    ok(profAnalytics.summary.partialCmvKnownSubtotalCents, 1000, 'partial CMV known subtotal preserved separately');
    ok(profAnalytics.summary.grossMarginBeforeChannelFeesCents, 3000, 'coherent gross margin = 5000 - 2000');
    ok(profAnalytics.summary.contributionMarginAfterCmvCents, 2500, 'coherent contribution margin = 4500 - 2000');
    ok(profAnalytics.coverage.isPartial, true, 'isPartial true when partial or unavailable CMV exists');
    ok(profAnalytics.coverage.partialCmvOrdersCount, 1, 'partialCmvOrdersCount = 1');
    ok(profAnalytics.coverage.unavailableCmvOrdersCount, 1, 'unavailableCmvOrdersCount = 1');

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
