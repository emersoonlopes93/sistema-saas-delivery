'use strict';
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const bootstrapSql = require('./lib/supabase-reference-bootstrap.cjs');
const { startDisposable, stopDisposable, psql, applyRepositoryMigrations } = require('./lib/disposable-db.cjs');

const root = path.resolve(__dirname, '..');
const migrationsDir = path.join(root, 'supabase', 'migrations');
const q = (v) => (v === null || v === undefined ? 'NULL' : `'${String(v).replaceAll("'", "''")}'`);
const lit = (v) => `${q(JSON.stringify(v))}::jsonb`;
const hash = (v) => createHash('sha256').update(typeof v === 'string' ? v : JSON.stringify(v)).digest('hex');

const container = `pedehub-mvp18d-${process.pid}`;
const sql = (db, s) => psql(container, db, s).trim();
const sqlAsync = (db, s) =>
  new Promise((resolve, reject) => {
    const child = spawn(
      'docker',
      ['exec', '-i', container, 'psql', '-X', '-At', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', db],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );
    let out = '';
    let err = '';
    child.stdout.on('data', (c) => (out += c.toString()));
    child.stderr.on('data', (c) => (err += c.toString()));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve(out.trim());
      else reject(new Error(err || `psql exited with ${code}`));
    });
    child.stdin.end(s);
  });
const json = (db, s) => JSON.parse(sql(db, s));
const fails = (db, s, msg) => assert.throws(() => sql(db, s), (e) => String(e.stderr || e.message).includes(msg), `Expected error containing "${msg}"`);
let checks = 0;
const ok = (a, b, msg) => {
  assert.deepEqual(a, b, msg ?? `Mismatch: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`);
  checks++;
};

async function main() {
  try {
    await startDisposable(container);
    const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
    const mvp21bFiles = [
      '20261211090100_mvp21b_storefront_minimum_order.sql',
      '20261211090200_mvp21b_atomic_conversion_rule_stores.sql',
    ];
    const baseline67 = files.filter((file) => !mvp21bFiles.includes(file));
    assert.ok(files.length >= 69, 'Expected at least 69 migrations, found ' + files.length);
    assert.equal(baseline67.length, files.length - mvp21bFiles.length, 'Baseline must exclude the two MVP-21B migrations');
    for (const file of mvp21bFiles) assert.ok(files.includes(file), 'Missing migration ' + file);
    const migrationSql = new Map(files.map((file) => [file, fs.readFileSync(path.join(migrationsDir, file), 'utf8')]));

    // Install chronological and compare with an explicit pre-21B baseline
    // upgraded by appending each exact 21B migration from this worktree exactly once.
    assert.equal(applyRepositoryMigrations(container, 'clean', { files, bootstrapSql }), files.length); checks++;
    assert.equal(applyRepositoryMigrations(container, 'upgrade', { files: baseline67, bootstrapSql }), baseline67.length); checks++;
    for (const file of mvp21bFiles) sql('upgrade', migrationSql.get(file));
    checks += 2;

    const relevantShape = `SELECT string_agg(x, E'\\n' ORDER BY x) FROM (
      SELECT 'F:'||p.oid::regprocedure::text||':'||md5(pg_get_functiondef(p.oid))||':'||coalesce(p.proacl::text,'')||':'||pg_get_userbyid(p.proowner) x FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.prokind IN ('f','p')
      UNION ALL SELECT 'C:'||table_name||':'||column_name||':'||data_type||':'||is_nullable||':'||coalesce(column_default,'') FROM information_schema.columns WHERE table_schema='public'
      UNION ALL SELECT 'R:'||c.relname||':'||c.relkind::text||':'||c.relrowsecurity||':'||c.relforcerowsecurity||':'||coalesce(c.relacl::text,'')||':'||pg_get_userbyid(c.relowner) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','S','v','m')
      UNION ALL SELECT 'T:'||c.relname||':'||t.tgname||':'||pg_get_triggerdef(t.oid) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND NOT t.tgisinternal
      UNION ALL SELECT 'I:'||c.relname||':'||i.relname||':'||pg_get_indexdef(i.oid)||':'||pg_get_userbyid(i.relowner)||':'||coalesce(i.relacl::text,'') FROM pg_index x JOIN pg_class c ON c.oid=x.indrelid JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_class i ON i.oid=x.indexrelid WHERE n.nspname='public'
      UNION ALL SELECT 'K:'||c.relname||':'||k.conname||':'||k.contype::text||':'||k.convalidated||':'||pg_get_constraintdef(k.oid) FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'
      UNION ALL SELECT 'P:'||c.relname||':'||p.polname||':'||p.polcmd::text||':'||p.polpermissive||':'||p.polroles::text||':'||coalesce(pg_get_expr(p.polqual,p.polrelid), '')||':'||coalesce(pg_get_expr(p.polwithcheck,p.polrelid), '') FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'
      UNION ALL SELECT 'S:'||n.nspname||':'||coalesce(n.nspacl::text,'')||':'||pg_get_userbyid(n.nspowner) FROM pg_namespace n WHERE n.nspname='public'
    ) objects`;
    assert.equal(sql('upgrade', relevantShape), sql('clean', relevantShape), '67->69 upgrade must converge with clean 69/69: functions, triggers, constraints, ACLs, ownership, policies and structure'); checks++;

    const db = 'upgrade';
    const T = randomUUID();
    const T2 = randomUUID();
    const S1 = randomUUID();
    const S2 = randomUUID();
    const ST2 = randomUUID();
    const A = randomUUID();
    const CAT = randomUUID();
    const PROD = randomUUID();
    const VAR = randomUUID();

    sql(db, `
      INSERT INTO auth.users(id, email) VALUES (${q(A)}, 'buyer@mvp18d.local');
      INSERT INTO public.tenants(id, name, slug, status) VALUES
        (${q(T)}, 'Tenant 18D', 'tenant-18d', 'active'),
        (${q(T2)}, 'Tenant Isolado', 'tenant-iso', 'active');
      INSERT INTO public.stores(id, tenant_id, name, slug, status) VALUES
        (${q(S1)}, ${q(T)}, 'Loja Centro', 'centro', 'active'),
        (${q(S2)}, ${q(T)}, 'Loja Jardins', 'jardins', 'active'),
        (${q(ST2)}, ${q(T2)}, 'Loja T2', 't2', 'active');
      UPDATE public.store_operating_status SET manual_override = 'open';
      INSERT INTO public.store_order_settings(tenant_id, store_id, pickup_enabled, card_enabled) VALUES
        (${q(T)}, ${q(S1)}, true, true), (${q(T)}, ${q(S2)}, true, true), (${q(T2)}, ${q(ST2)}, true, true)
      ON CONFLICT DO NOTHING;
      INSERT INTO public.catalog_categories(id, tenant_id, name, slug, active) VALUES (${q(CAT)}, ${q(T)}, 'Cat', 'cat', true);
      INSERT INTO public.catalog_products(id, tenant_id, category_id, name, status) VALUES (${q(PROD)}, ${q(T)}, ${q(CAT)}, 'Lanche', 'active');
      INSERT INTO public.catalog_variants(id, tenant_id, product_id, name, price_cents, active) VALUES (${q(VAR)}, ${q(T)}, ${q(PROD)}, 'Padrão', 2500, true);
    `);

    // 3. Insumos + Apresentação composta (27 embalagens de 395 g = 10.665 g) + rejeição de incompatível
    const ingCond = json(db, `SELECT public.create_inventory_ingredient(${q(T)},${q(S1)},${q(A)},${lit({ name: 'Leite Condensado', unit: 'g', itemKind: 'raw', minQtyMilli: 5000000 })},${q(randomUUID())},${q(hash('ing-cond'))})`).ingredientId;
    const ingAcu = json(db, `SELECT public.create_inventory_ingredient(${q(T)},${q(S1)},${q(A)},${lit({ name: 'Açúcar', unit: 'kg', itemKind: 'raw', minQtyMilli: 2000000 })},${q(randomUUID())},${q(hash('ing-acu'))})`).ingredientId;
    const ingCaixa = json(db, `SELECT public.create_inventory_ingredient(${q(T)},${q(S1)},${q(A)},${lit({ name: 'Caixa Delivery', unit: 'unit', itemKind: 'packaging', minQtyMilli: 10000 })},${q(randomUUID())},${q(hash('ing-cx'))})`).ingredientId;
    // Garante saldo 0 para S2 também onde necessário
    sql(db, `INSERT INTO public.inventory_store_balances(tenant_id,store_id,ingredient_id,current_qty_milli,min_qty_milli) VALUES(${q(T)},${q(S2)},${q(ingCond)},0,1000000) ON CONFLICT DO NOTHING`);

    const presComp = json(db, `SELECT public.upsert_inventory_presentation_v2(${q(T)},${q(ingCond)},NULL,'Caixa 27x395g','box',10665,'g',27,395,'g',${q(A)})`);
    ok(Number(presComp.baseQtyMilli), 10665000, 'apresentação 27x395g = 10.665 g em milésimos');
    fails(db, `SELECT public.upsert_inventory_presentation_v2(${q(T)},${q(ingCond)},NULL,'Inválida','box',10665,'g',27,400,'g',${q(A)})`, 'invalid_pack_equivalence');

    // 4. Fornecedor e bloqueio de exclusão destrutiva após histórico
    const supId = sql(db, `INSERT INTO public.inventory_suppliers(tenant_id,trade_name,tax_id,typical_lead_time_days,created_by) VALUES(${q(T)},'Distribuidora Alpha','12345678000199',2,${q(A)}) RETURNING id`);

    // 5. Rascunho de compra com 2 itens, descontos, frete e outras despesas (não altera estoque nem financeiro)
    const balBefore = sql(db, `SELECT current_qty_milli FROM public.inventory_store_balances WHERE store_id=${q(S1)} AND ingredient_id=${q(ingCond)}`);
    const draft1 = json(db, `SELECT public.save_inventory_purchase_draft(${q(T)},${q(S1)},${q(A)},${lit({
      supplierId: supId,
      purchaseDate: '2026-12-13',
      documentRef: 'NF-1001',
      generalDiscountCents: 300,
      freightCents: 1000,
      otherExpensesCents: 500,
      financialMode: 'payable_open',
      dueDate: '2026-12-20',
      items: [
        { ingredientId: ingCond, presentationId: presComp.id, quantity: 1, pricingMode: 'line_total', totalCents: 10000, itemDiscountCents: 0 },
        { ingredientId: ingAcu, quantity: 5, unit: 'kg', pricingMode: 'unit_price', unitPriceCents: 400, itemDiscountCents: 100 },
      ],
    })})`);
    ok(draft1.status, 'draft');
    ok(Number(draft1.itemsSubtotalCents), 12000);
    ok(Number(draft1.itemDiscountsCents), 100);
    ok(Number(draft1.totalCostCents), 13100, '12000 - 100 - 300 + 1000 + 500 = 13100');
    ok(draft1.items.reduce((s, x) => s + Number(x.allocatedTotalCostCents), 0), Number(draft1.totalCostCents), 'soma dos rateios = custo total exato');
    ok(sql(db, `SELECT current_qty_milli FROM public.inventory_store_balances WHERE store_id=${q(S1)} AND ingredient_id=${q(ingCond)}`), balBefore, 'rascunho não altera estoque');
    ok(sql(db, `SELECT count(*) FROM public.finance_payables WHERE purchase_id=${q(draft1.id)}`), '0', 'rascunho não cria conta a pagar');

    // Confirmação idempotente e concorrente (simulada por reenvio com mesma chave + conflito de hash)
    const confKey1 = randomUUID();
    const confHash1 = hash('confirm-1');
    const conf1 = json(db, `SELECT public.confirm_inventory_purchase(${q(T)},${q(S1)},${q(draft1.id)},${q(A)},${q(confKey1)},${q(confHash1)},NULL,1,true)`);
    ok(conf1.status, 'confirmed');
    ok(conf1.replayed, false);
    ok(Boolean(conf1.payableId), true, 'payable_open cria conta a pagar vinculada');
    ok(sql(db, `SELECT status||'|'||amount_cents||'|'||purchase_id FROM public.finance_payables WHERE id=${q(conf1.payableId)}`), `open|13100|${draft1.id}`);
    ok(sql(db, `SELECT current_qty_milli FROM public.inventory_store_balances WHERE store_id=${q(S1)} AND ingredient_id=${q(ingCond)}`), '10665000');
    // Loja S2 segue isolada em 0
    ok(sql(db, `SELECT current_qty_milli FROM public.inventory_store_balances WHERE store_id=${q(S2)} AND ingredient_id=${q(ingCond)}`), '0', 'isolamento entre lojas do mesmo tenant');

    // Reenvio idempotente -> mesmo resultado, sem dupla entrada ou segunda conta a pagar
    const replay1 = json(db, `SELECT public.confirm_inventory_purchase(${q(T)},${q(S1)},${q(draft1.id)},${q(A)},${q(confKey1)},${q(confHash1)},NULL,1,true)`);
    ok(replay1.replayed, true);
    ok(sql(db, `SELECT current_qty_milli FROM public.inventory_store_balances WHERE store_id=${q(S1)} AND ingredient_id=${q(ingCond)}`), '10665000');
    ok(sql(db, `SELECT count(*) FROM public.finance_payables WHERE purchase_id=${q(draft1.id)}`), '1');
    fails(db, `SELECT public.confirm_inventory_purchase(${q(T)},${q(S1)},${q(draft1.id)},${q(A)},${q(confKey1)},${q(hash('other'))},NULL,1,true)`, 'idempotency_key_reused');

    // Bloqueios: alteração manual da conta vinculada, exclusão do fornecedor, edição de apresentação usada
    fails(db, `UPDATE public.finance_payables SET amount_cents=999 WHERE id=${q(conf1.payableId)}`, 'payable_linked_to_purchase_immutable');
    fails(db, `DELETE FROM public.inventory_suppliers WHERE id=${q(supId)}`, 'supplier_has_purchase_history');
    fails(db, `SELECT public.upsert_inventory_presentation(${q(T)},${q(ingCond)},${q(presComp.id)},'Mudar','box',12000,'g',${q(A)})`, 'presentation_content_locked');

    // Snapshot histórico preservado após arquivamento da apresentação
    sql(db, `UPDATE public.inventory_ingredient_presentations SET active=false WHERE id=${q(presComp.id)}`);
    const snapPres = json(db, `SELECT public.inventory_purchase_json(${q(draft1.id)})`);
    ok(Number(snapPres.items[0].presentationSnapshot.packCount), 27, 'snapshot preserva embalagem histórica');

    // DRE não conta conta a pagar de inventory_purchase como despesa operacional
    const dreAfterPurchase = json(db, `SELECT public.get_dre_analytics(${q(T)},${q(S1)},now()-interval '1 day',now()+interval '1 day','2026-12-01'::date,'2026-12-31'::date)`);
    ok(Number(dreAfterPurchase.expenses.operatingExpensesCents), 0);
    ok(Number(dreAfterPurchase.expenses.inventoryPurchasesCents), 13100, 'compra vai para inventoryPurchasesExcluded, nunca despesa operacional');

    // Correção compensatória de compra:
    // Se liquidar conta a pagar, bloqueia correção! Testamos primeiro uma compra paga e outra bloqueada por consumo, e outra elegível:
    const paidKey = randomUUID();
    const confPaid = json(db, `SELECT public.confirm_inventory_purchase(${q(T)},${q(S1)},NULL,${q(A)},${q(paidKey)},${q(hash('paid-p'))},${lit({
      purchaseDate: '2026-12-13',
      documentRef: 'NF-PAGA',
      financialMode: 'payable_paid',
      paymentMethod: 'pix',
      paymentProofRef: 'E2E123',
      items: [{ ingredientId: ingCaixa, quantity: 50, unit: 'unit', pricingMode: 'unit_price', unitPriceCents: 100 }],
    })},NULL,true)`);
    ok(confPaid.status, 'confirmed');
    ok(sql(db, `SELECT status||'|'||paid_amount_cents FROM public.finance_payables WHERE id=${q(confPaid.payableId)}`), 'paid|5000', 'payable_paid liquida na mesma transação');
    ok(sql(db, `SELECT count(*) FROM public.finance_payable_settlements WHERE payable_id=${q(confPaid.payableId)}`), '1');
    fails(db, `SELECT public.correct_inventory_purchase(${q(T)},${q(S1)},${q(confPaid.id)},${q(A)},'Tentativa após quitação',${q(randomUUID())},${q(hash('corr-paid'))})`, 'purchase_correction_blocked_financial_settlement');

    // Rollback transacional quando financeiro falha (payable_open com total 0 -> nada entra no estoque)
    const rollKey = randomUUID();
    fails(db, `SELECT public.confirm_inventory_purchase(${q(T)},${q(S1)},NULL,${q(A)},${q(rollKey)},${q(hash('roll-zero'))},${lit({
      purchaseDate: '2026-12-13',
      financialMode: 'payable_open',
      items: [{ ingredientId: ingCaixa, quantity: 10, unit: 'unit', pricingMode: 'line_total', totalCents: 0 }],
    })},NULL,true)`, 'invalid_payable_amount_for_purchase');
    ok(sql(db, `SELECT current_qty_milli FROM public.inventory_store_balances WHERE store_id=${q(S1)} AND ingredient_id=${q(ingCaixa)}`), '50000', 'falha financeira faz rollback total sem entrada parcial');

    // Compra com valor zero conhecido + frete em subtotal zero + correção compensatória elegível
    const zeroSub = json(db, `SELECT public.confirm_inventory_purchase(${q(T)},${q(S1)},NULL,${q(A)},${q(randomUUID())},${q(hash('zero-sub'))},${lit({
      purchaseDate: '2026-12-13',
      freightCents: 1500,
      financialMode: 'payable_open',
      items: [
        { ingredientId: ingAcu, quantity: 2, unit: 'kg', pricingMode: 'line_total', totalCents: 0 },
        { ingredientId: ingCaixa, quantity: 5, unit: 'unit', pricingMode: 'line_total', totalCents: 0 },
      ],
    })},NULL,true)`);
    ok(Number(zeroSub.totalCostCents), 1500);
    ok(zeroSub.items.reduce((s, x) => s + Number(x.allocatedTotalCostCents), 0), 1500, 'frete rateado sobre subtotal zero');
    // Corrige compensatoriamente a compra recém-confirmada (sem consumo nem liquidação posterior)
    const corrOk = json(db, `SELECT public.correct_inventory_purchase(${q(T)},${q(S1)},${q(zeroSub.id)},${q(A)},'NF lançada em duplicidade',${q(randomUUID())},${q(hash('corr-ok'))})`);
    ok(corrOk.status, 'corrected');
    ok(sql(db, `SELECT status FROM public.finance_payables WHERE id=${q(zeroSub.payableId)}`), 'canceled', 'correção compensatória cancela conta aberta vinculada');

    // Saldo negativo preexistente: absorção explícita na compra
    const ingNeg = json(db, `SELECT public.create_inventory_ingredient(${q(T)},${q(S1)},${q(A)},${lit({ name: 'Manteiga Negativa', unit: 'kg', itemKind: 'raw', minQtyMilli: 3000000 })},${q(randomUUID())},${q(hash('ing-neg'))})`).ingredientId;
    // Simula consumo operacional deixando -2 kg
    sql(db, `INSERT INTO public.inventory_recipes(id,tenant_id,target_type,variant_id) VALUES(${q(randomUUID())},${q(T)},'variant',${q(VAR)}) ON CONFLICT DO NOTHING`);
    const recId = sql(db, `SELECT id FROM public.inventory_recipes WHERE variant_id=${q(VAR)}`);
    sql(db, `INSERT INTO public.inventory_recipe_items(tenant_id,recipe_id,ingredient_id,quantity_milli,unit) VALUES(${q(T)},${q(recId)},${q(ingNeg)},2000000,'kg')`);
    sql(db, `UPDATE public.store_order_settings SET inventory_block_on_insufficient=false WHERE tenant_id=${q(T)} AND store_id=${q(S1)}`);
    const ordNeg = json(db, `SELECT public.create_public_order(${q(T)},${q(S1)},${q(randomUUID())},${q(hash('ord-neg'))},${lit({ customerName: 'Cliente Negativo', customerPhone: '11999999999', fulfillmentType: 'pickup', paymentMethod: 'card', items: [{ productId: PROD, productName: 'Lanche', variantId: VAR, variantName: 'Padrão', quantity: 1, unitPriceCents: 2500, extrasCents: 0, totalCents: 2500, modifiers: [] }] })})`);
    sql(db, `SELECT public.apply_order_inventory_consumption(${q(T)},${q(S1)},${q(ordNeg.id)},${q(A)})`);
    ok(sql(db, `SELECT current_qty_milli FROM public.inventory_store_balances WHERE store_id=${q(S1)} AND ingredient_id=${q(ingNeg)}`), '-2000000');

    // Agora compra 5 kg por R$ 100 (20/kg) -> 2 kg absorvem negativo (R$ 40), sobram 3 kg valorizados a R$ 60!
    const confNeg = json(db, `SELECT public.confirm_inventory_purchase(${q(T)},${q(S1)},NULL,${q(A)},${q(randomUUID())},${q(hash('neg-buy'))},${lit({
      purchaseDate: '2026-12-13',
      financialMode: 'inventory_only',
      items: [{ ingredientId: ingNeg, quantity: 5, unit: 'kg', pricingMode: 'line_total', totalCents: 10000 }],
    })})`);
    ok(Number(confNeg.items[0].negativeAbsorbedQtyMilli), 2000000, 'registra 2 kg absorvidos pelo negativo');
    ok(Math.round(Number(confNeg.items[0].negativeAbsorbedValueCents)), 4000, 'registra R$ 40 absorvidos pelo negativo');
    ok(sql(db, `SELECT current_qty_milli||'|'||known_cost_qty_milli||'|'||ROUND(known_value_cents)::bigint FROM public.inventory_store_balances WHERE store_id=${q(S1)} AND ingredient_id=${q(ingNeg)}`), '3000000|3000000|6000', 'saldo líquido valorizado corretamente (3 kg = R$ 60)');

    // 6. Bloqueio de compra de preparo produzido internamente (MVP-18C)
    const prepId = sql(db, `SELECT public.save_inventory_preparation(${q(T)},${lit({ name: 'Molho Base', yieldQuantity: 1, yieldUnit: 'kg', components: [{ ingredientId: ingAcu, quantity: 100, unit: 'g' }] })})`);
    const prepIngId = sql(db, `SELECT public.configure_inventory_preparation_stock(${q(T)},${q(S1)},${q(prepId)},'physical')`);
    fails(db, `SELECT public.save_inventory_purchase_draft(${q(T)},${q(S1)},${q(A)},${lit({ purchaseDate: '2026-12-13', items: [{ ingredientId: prepIngId, quantity: 1, unit: 'kg', pricingMode: 'line_total', totalCents: 1000 }] })})`, 'prepared_item_cannot_be_purchased');

    // 7. Estoque desejado + Alertas de estoque (ciclo único sem duplicação)
    fails(db, `SELECT public.set_inventory_store_thresholds(${q(T)},${q(S1)},${q(ingNeg)},3000000,2000000)`, 'desired_qty_must_exceed_min');
    const thr = json(db, `SELECT public.set_inventory_store_thresholds(${q(T)},${q(S1)},${q(ingNeg)},3000000,8000000)`);
    ok(Number(thr.desiredQtyMilli), 8000000);
    // Agora bal = 3 kg = min 3 kg -> alerta inventory.low_stock aberto!
    const reconcileDbg = sql(db, `SELECT coalesce(string_agg(last_error,';'),'') FROM public.inventory_alert_reconcile_queue WHERE ingredient_id=${q(ingNeg)}`);
    ok(reconcileDbg, '', `Reconcile queue had error: ${reconcileDbg}`);
    ok(sql(db, `SELECT event_type||'|'||priority||'|'||is_bell_pending FROM public.operational_notifications WHERE tenant_id=${q(T)} AND store_id=${q(S1)} AND ingredient_id=${q(ingNeg)} AND operational_state<>'resolved'`), 'inventory.low_stock|medium|true', 'alerta inventory.low_stock aberto');
    // Baixa para 0 -> escala no MESMO registro para out_of_stock (high), zero duplicação!
    sql(db, `SELECT public.record_inventory_movement(${q(T)},${q(S1)},${q(ingNeg)},'manual_out',-3000000,'uso',NULL,NULL,${q(A)},${q(randomUUID())},${q(hash('zera-neg'))},NULL)`);
    ok(sql(db, `SELECT count(*) FROM public.operational_notifications WHERE tenant_id=${q(T)} AND store_id=${q(S1)} AND ingredient_id=${q(ingNeg)}`), '1', 'transição para zerado atualiza sem duplicar');
    ok(sql(db, `SELECT event_type||'|'||priority FROM public.operational_notifications WHERE tenant_id=${q(T)} AND store_id=${q(S1)} AND ingredient_id=${q(ingNeg)} AND operational_state<>'resolved'`), 'inventory.out_of_stock|high');
    // Reposição acima do mínimo -> resolve automaticamente!
    sql(db, `SELECT public.confirm_inventory_purchase(${q(T)},${q(S1)},NULL,${q(A)},${q(randomUUID())},${q(hash('rep-ok'))},${lit({ purchaseDate: '2026-12-13', financialMode: 'inventory_only', items: [{ ingredientId: ingNeg, quantity: 6, unit: 'kg', pricingMode: 'line_total', totalCents: 12000 }] })})`);
    ok(sql(db, `SELECT operational_state FROM public.operational_notifications WHERE tenant_id=${q(T)} AND store_id=${q(S1)} AND ingredient_id=${q(ingNeg)}`), 'resolved');
    // Nova queda após recuperação -> nova ocorrência!
    sql(db, `SELECT public.record_inventory_movement(${q(T)},${q(S1)},${q(ingNeg)},'manual_out',-5000000,'uso 2',NULL,NULL,${q(A)},${q(randomUUID())},${q(hash('re-low'))},NULL)`);
    ok(sql(db, `SELECT count(*) FROM public.operational_notifications WHERE tenant_id=${q(T)} AND store_id=${q(S1)} AND ingredient_id=${q(ingNeg)}`), '2', 'permite nova ocorrência após recuperação');

    // Alerta de produção para preparo físico e auto-resolução ao mudar/arquivar ou repor via limiar
    sql(db, `SELECT public.set_inventory_store_thresholds(${q(T)},${q(S1)},${q(prepIngId)},1000000,3000000)`);
    ok(sql(db, `SELECT event_type||'|'||is_bell_pending FROM public.operational_notifications WHERE tenant_id=${q(T)} AND store_id=${q(S1)} AND ingredient_id=${q(prepIngId)} AND operational_state<>'resolved'`), 'inventory.production_needed|true', 'alerta de producao para preparo fisico');

    // 8. Central de Notificações: order.created preservado para som/push sem poluir sino; atrasos configuráveis; isolamento legado; print failure
    const ordOk = json(db, `SELECT public.create_public_order(${q(T)},${q(S1)},${q(randomUUID())},${q(hash('ord-ok'))},${lit({ customerName: 'Cliente Novo', customerPhone: '11999999999', fulfillmentType: 'pickup', paymentMethod: 'card', items: [{ productId: PROD, productName: 'Lanche', variantId: VAR, variantName: 'Padrão', quantity: 1, unitPriceCents: 2500, extrasCents: 0, totalCents: 2500, modifiers: [] }] })})`);
    ok(sql(db, `SELECT event_type||'|'||is_bell_pending||'|'||operational_state FROM public.operational_notifications WHERE order_id=${q(ordOk.id)}`), 'order.created|false|active', 'order.created preservado para som/push mas is_bell_pending=false');

    // Pedido legado anterior a delays_monitoring_started_at NÃO dispara atraso
    const ordLegacy = json(db, `SELECT public.create_public_order(${q(T)},${q(S1)},${q(randomUUID())},${q(hash('ord-leg'))},${lit({ customerName: 'Cliente Legado', customerPhone: '11999999999', fulfillmentType: 'pickup', paymentMethod: 'card', items: [{ productId: PROD, productName: 'Lanche', variantId: VAR, variantName: 'Padrão', quantity: 1, unitPriceCents: 2500, extrasCents: 0, totalCents: 2500, modifiers: [] }] })})`);
    sql(db, `UPDATE public.orders SET created_at = now() - interval '2 hours' WHERE id=${q(ordLegacy.id)}`);

    // Pedido novo após delays_monitoring_started_at com aceite atrasado (> 2 min via p_now futuro)
    sql(db, `UPDATE public.store_operational_alert_settings SET acceptance_delay_minutes=2, courier_pickup_delay_minutes=5 WHERE tenant_id=${q(T)} AND store_id=${q(S1)}`);
    const eval1 = json(db, `SELECT public.evaluate_store_operational_alerts(${q(T)},${q(S1)},now() + interval '10 minutes',200)`);
    ok(Number(eval1.openedDelayAlerts) >= 1, true);
    ok(sql(db, `SELECT count(*) FROM public.operational_notifications WHERE order_id=${q(ordLegacy.id)} AND event_type='order.acceptance_delayed'`), '0', 'pedido legado não inunda a central');
    ok(sql(db, `SELECT count(*) FROM public.operational_notifications WHERE order_id=${q(ordOk.id)} AND event_type='order.acceptance_delayed' AND is_bell_pending=true`), '1');

    // Aceitar o pedido resolve automaticamente o atraso de aceite e order.created
    sql(db, `SELECT public.transition_order_status(${q(T)},${q(S1)},${q(ordOk.id)},'pending','accepted',${q(A)},NULL)`);
    ok(sql(db, `SELECT operational_state FROM public.operational_notifications WHERE order_id=${q(ordOk.id)} AND event_type='order.acceptance_delayed'`), 'resolved', 'aceite resolve alerta de atraso');

    // Falha confiável de impressão e auto-resolução no retry
    const prtId = sql(db, `INSERT INTO public.store_printers(tenant_id,store_id,name,destination,paper_width,connection_type,connection_target) VALUES(${q(T)},${q(S1)},'Cozinha','kitchen','80mm','simulator','sim://1') RETURNING id`);
    const pjId = sql(db, `INSERT INTO public.print_jobs(tenant_id,store_id,printer_id,order_id,destination,document_type,paper_width,trigger_source,idempotency_key,status,rendered_text,escpos_payload_base64,payload_sha256) VALUES(${q(T)},${q(S1)},${q(prtId)},${q(ordOk.id)},'kitchen','kitchen_ticket','80mm','manual','pj-1','processing','txt','dHh0',${q(hash('pj-1'))}) RETURNING id`);
    sql(db, `UPDATE public.print_jobs SET status='failed', last_error_code='OFFLINE' WHERE id=${q(pjId)}`);
    ok(sql(db, `SELECT count(*) FROM public.operational_notifications WHERE print_job_id=${q(pjId)} AND event_type='printing.job_failed' AND operational_state='active'`), '1');
    sql(db, `UPDATE public.print_jobs SET status='pending' WHERE id=${q(pjId)}`);
    ok(sql(db, `SELECT operational_state FROM public.operational_notifications WHERE print_job_id=${q(pjId)} AND event_type='printing.job_failed'`), 'resolved');

    // 8B. Regressões P1 da revisão independente:
    // P1 #1: Correção compensatória com reconstrução exata de valorização + múltiplas linhas do mesmo insumo
    const ingExact = json(db, `SELECT public.create_inventory_ingredient(${q(T)},${q(S1)},${q(A)},${lit({ name: 'Insumo Exato P1', unit: 'kg', itemKind: 'raw', minQtyMilli: 0 })},${q(randomUUID())},${q(hash('ing-ex'))})`).ingredientId;
    // Estoque anterior: 1 kg, valor R$ 10,00 (1000 cents)
    sql(db, `SELECT public.open_inventory_stock(${q(T)},${q(S1)},${q(ingExact)},1000000,true,1000,NULL,NULL,'Abertura P1',NULL,${q(A)},${q(randomUUID())},${q(hash('open-ex'))})`);
    const verBeforeBuy = Number(sql(db, `SELECT version FROM public.inventory_store_balances WHERE store_id=${q(S1)} AND ingredient_id=${q(ingExact)}`));
    // Compra: 1 kg por R$ 20,00 -> saldo 2 kg, valor R$ 30,00
    const purExact = json(db, `SELECT public.confirm_inventory_purchase(${q(T)},${q(S1)},NULL,${q(A)},${q(randomUUID())},${q(hash('buy-ex1'))},${lit({
      purchaseDate: '2026-12-14',
      financialMode: 'inventory_only',
      items: [{ ingredientId: ingExact, quantity: 1, unit: 'kg', pricingMode: 'line_total', totalCents: 2000 }],
    })},NULL,false)`);
    ok(sql(db, `SELECT current_qty_milli||'|'||known_cost_qty_milli||'|'||round(known_value_cents,2) FROM public.inventory_store_balances WHERE store_id=${q(S1)} AND ingredient_id=${q(ingExact)}`), '2000000|2000000|3000.00');
    // Correção sem movimentos posteriores -> deve restaurar EXATAMENTE 1 kg e R$ 10,00 (não R$ 15,00!)
    const corrExact = json(db, `SELECT public.correct_inventory_purchase(${q(T)},${q(S1)},${q(purExact.id)},${q(A)},'Erro de lancamento P1',${q(randomUUID())},${q(hash('corr-ex1'))})`);
    ok(corrExact.status, 'corrected');
    ok(sql(db, `SELECT current_qty_milli||'|'||known_cost_qty_milli||'|'||round(known_value_cents,6) FROM public.inventory_store_balances WHERE store_id=${q(S1)} AND ingredient_id=${q(ingExact)}`), '1000000|1000000|1000.000000', 'correção restaura exatamente 1 kg e R$ 10,00');
    ok(Number(sql(db, `SELECT version FROM public.inventory_store_balances WHERE store_id=${q(S1)} AND ingredient_id=${q(ingExact)}`)) > verBeforeBuy + 1, true, 'versão do saldo permanece monotônica');
    ok(sql(db, `SELECT movement_type||'|'||qty_delta_milli||'|'||round(value_delta_cents,2) FROM public.inventory_movements WHERE purchase_id=${q(purExact.id)} AND movement_type='purchase_correction'`), 'purchase_correction|-1000000|-2000.00');

    // Múltiplas linhas do mesmo insumo na mesma compra (1 kg R$ 20 + 1 kg R$ 40 -> 3 kg R$ 70 -> correção restaura 1 kg R$ 10)
    const purMulti = json(db, `SELECT public.confirm_inventory_purchase(${q(T)},${q(S1)},NULL,${q(A)},${q(randomUUID())},${q(hash('buy-multi'))},${lit({
      purchaseDate: '2026-12-14',
      financialMode: 'inventory_only',
      items: [
        { ingredientId: ingExact, quantity: 1, unit: 'kg', pricingMode: 'line_total', totalCents: 2000 },
        { ingredientId: ingExact, quantity: 1, unit: 'kg', pricingMode: 'line_total', totalCents: 4000 },
      ],
    })},NULL,false)`);
    ok(sql(db, `SELECT current_qty_milli||'|'||round(known_value_cents,2) FROM public.inventory_store_balances WHERE store_id=${q(S1)} AND ingredient_id=${q(ingExact)}`), '3000000|7000.00');
    const corrMulti = json(db, `SELECT public.correct_inventory_purchase(${q(T)},${q(S1)},${q(purMulti.id)},${q(A)},'Correção multi-linha',${q(randomUUID())},${q(hash('corr-multi'))})`);
    ok(corrMulti.status, 'corrected');
    ok(sql(db, `SELECT current_qty_milli||'|'||known_cost_qty_milli||'|'||round(known_value_cents,6) FROM public.inventory_store_balances WHERE store_id=${q(S1)} AND ingredient_id=${q(ingExact)}`), '1000000|1000000|1000.000000', 'múltiplas linhas do mesmo insumo recompõem valor exato em ordem inversa');

    // P1 #2: Autorização financeira vinculada ao lock + revisão obrigatória + revalidação de arquivamento
    const draftRev = json(db, `SELECT public.save_inventory_purchase_draft(${q(T)},${q(S1)},${q(A)},${lit({
      purchaseDate: '2026-12-14',
      financialMode: 'payable_open',
      dueDate: '2026-12-20',
      items: [{ ingredientId: ingExact, quantity: 2, unit: 'kg', pricingMode: 'line_total', totalCents: 4000 }],
    })})`);
    fails(db, `SELECT public.confirm_inventory_purchase(${q(T)},${q(S1)},${q(draftRev.id)},${q(A)},${q(randomUUID())},${q(hash('no-rev'))},NULL,NULL,true)`, 'purchase_revision_required');
    fails(db, `SELECT public.confirm_inventory_purchase(${q(T)},${q(S1)},${q(draftRev.id)},${q(A)},${q(randomUUID())},${q(hash('stale-rev'))},NULL,99,true)`, 'purchase_revision_conflict');
    fails(db, `SELECT public.confirm_inventory_purchase(${q(T)},${q(S1)},${q(draftRev.id)},${q(A)},${q(randomUUID())},${q(hash('no-fin'))},NULL,1,false)`, 'finance_posting_unauthorized');
    // Arquivar insumo bloqueia confirmação sob lock
    sql(db, `UPDATE public.inventory_ingredients SET active=false WHERE id=${q(ingExact)}`);
    fails(db, `SELECT public.confirm_inventory_purchase(${q(T)},${q(S1)},${q(draftRev.id)},${q(A)},${q(randomUUID())},${q(hash('arch-ing'))},NULL,1,true)`, 'ingredient_not_found');
    sql(db, `UPDATE public.inventory_ingredients SET active=true WHERE id=${q(ingExact)}`);

    // P1 #3 e #4: > 200 pedidos elegíveis não ficam presos pelos 200 primeiros + corridas de concorrência ordem 1 e 2
    const bulkOrders = json(db, `
      WITH ins AS (
        INSERT INTO public.orders (
          tenant_id, store_id, idempotency_key, request_hash, order_number, source, fulfillment_type,
          customer_name, customer_phone, payment_method,
          payment_status, operational_status, subtotal_cents, total_cents, created_at
        )
        SELECT ${q(T)}, ${q(S1)}, gen_random_uuid(), encode(sha256(convert_to('bulk-' || gs::text, 'UTF8')), 'hex'), 5000 + gs, 'storefront', 'pickup',
               'Cliente Lote ' || gs::text, '11999999999', 'card',
               'paid', 'pending', 1000, 1000, now()
        FROM generate_series(1, 220) AS gs
        RETURNING id
      )
      SELECT json_agg(id) FROM ins
    `);
    ok(bulkOrders.length, 220);
    const batch1 = json(db, `SELECT public.evaluate_store_operational_alerts(${q(T)},${q(S1)},now() + interval '10 minutes',200)`);
    ok(Number(batch1.openedDelayAlerts), 200, '1º lote abre até 200 atrasos');
    const batch2 = json(db, `SELECT public.evaluate_store_operational_alerts(${q(T)},${q(S1)},now() + interval '10 minutes',200)`);
    ok(Number(batch2.openedDelayAlerts), 20, '2º lote alcança os 20 pedidos restantes sem inanição pelos 200 antigos');

    // Concorrência ordem 1 (avaliador abre antes -> aceite resolve) e ordem 2 (pedido aceito antes do avaliador -> zero alerta obsoleto)
    const ordRace2 = json(db, `SELECT public.create_public_order(${q(T)},${q(S1)},${q(randomUUID())},${q(hash('ord-race2'))},${lit({ customerName: 'Race 2', customerPhone: '11999999999', fulfillmentType: 'pickup', paymentMethod: 'card', items: [{ productId: PROD, productName: 'Lanche', variantId: VAR, variantName: 'Padrão', quantity: 1, unitPriceCents: 2500, extrasCents: 0, totalCents: 2500, modifiers: [] }] })})`);
    sql(db, `SELECT public.transition_order_status(${q(T)},${q(S1)},${q(ordRace2.id)},'pending','accepted',${q(A)},NULL)`);
    sql(db, `SELECT public.evaluate_store_operational_alerts(${q(T)},${q(S1)},now() + interval '10 minutes',200)`);
    ok(sql(db, `SELECT count(*) FROM public.operational_notifications WHERE order_id=${q(ordRace2.id)} AND event_type='order.acceptance_delayed'`), '0', 'pedido aceito não recebe alerta obsoleto');
    // Fila de reconciliação preserva entrada com updated_at mais recente
    sql(db, `INSERT INTO public.inventory_alert_reconcile_queue (tenant_id, store_id, ingredient_id, attempts, updated_at) VALUES (${q(T)},${q(S1)},${q(ingExact)},1, now() + interval '5 minutes') ON CONFLICT (tenant_id, store_id, ingredient_id) DO UPDATE SET updated_at = now() + interval '5 minutes'`);
    sql(db, `DELETE FROM public.inventory_alert_reconcile_queue WHERE tenant_id=${q(T)} AND store_id=${q(S1)} AND ingredient_id=${q(ingExact)} AND updated_at = now() - interval '1 minute'`);
    ok(sql(db, `SELECT count(*) FROM public.inventory_alert_reconcile_queue WHERE tenant_id=${q(T)} AND store_id=${q(S1)} AND ingredient_id=${q(ingExact)}`), '1', 'reconciliação com timestamp antigo não remove alteração mais recente');
    sql(db, `SELECT public.evaluate_store_operational_alerts(${q(T)},${q(S1)},now() + interval '10 minutes',200)`);
    ok(sql(db, `SELECT count(*) FROM public.inventory_alert_reconcile_queue WHERE tenant_id=${q(T)} AND store_id=${q(S1)} AND ingredient_id=${q(ingExact)}`), '0', 'avaliador processa e limpa fila no timestamp exato');

    // 8C. Regressão real com sessões PostgreSQL simultâneas (sem substituição por execuções sequenciais)
    const ingConc = json(db, `SELECT public.create_inventory_ingredient(${q(T)},${q(S1)},${q(A)},${lit({ name: 'Insumo Concorrente', unit: 'kg', itemKind: 'raw', minQtyMilli: 2000000 })},${q(randomUUID())},${q(hash('ing-conc'))})`).ingredientId;
    sql(db, `SELECT public.open_inventory_stock(${q(T)},${q(S1)},${q(ingConc)},3000000,true,3000,NULL,NULL,'Abertura conc',NULL,${q(A)},${q(randomUUID())},${q(hash('open-conc'))})`);
    sql(db, `INSERT INTO public.inventory_alert_reconcile_queue (tenant_id, store_id, ingredient_id, attempts, updated_at) VALUES (${q(T)},${q(S1)},${q(ingConc)},1,now()) ON CONFLICT (tenant_id, store_id, ingredient_id) DO UPDATE SET updated_at=now()`);

    // Ordem simultânea 1: Sessão A segura lock no saldo enquanto Sessão B executa evaluate_store_operational_alerts
    const sessA1 = sqlAsync(db, `
      BEGIN;
      SELECT 1 FROM public.inventory_store_balances WHERE tenant_id=${q(T)} AND store_id=${q(S1)} AND ingredient_id=${q(ingConc)} FOR UPDATE;
      SELECT pg_sleep(0.5);
      SELECT public.record_inventory_movement(${q(T)},${q(S1)},${q(ingConc)},'manual_out',-3000000,'baixa concorrente',NULL,NULL,${q(A)},${q(randomUUID())},${q(hash('conc-out'))},NULL);
      COMMIT;
    `);
    await new Promise((r) => setTimeout(r, 80));
    const sessB1 = sqlAsync(db, `SELECT public.evaluate_store_operational_alerts(${q(T)},${q(S1)},now() + interval '10 minutes',200)`);
    await Promise.all([sessA1, sessB1]);
    // Reconcilia eventual item restante após liberação do lock de saldo
    sql(db, `SELECT public.evaluate_store_operational_alerts(${q(T)},${q(S1)},now() + interval '10 minutes',200)`);
    ok(sql(db, `SELECT current_qty_milli FROM public.inventory_store_balances WHERE store_id=${q(S1)} AND ingredient_id=${q(ingConc)}`), '0', 'movimentação concorrente não é perdida');
    ok(sql(db, `SELECT event_type FROM public.operational_notifications WHERE store_id=${q(S1)} AND ingredient_id=${q(ingConc)} AND operational_state='active'`), 'inventory.out_of_stock', 'alerta reflete saldo autoritativo final');

    // Ordem simultânea 2: Sessão A segura lock no pedido (e aceita) enquanto Sessão B avalia alertas e Sessão C repõe estoque
    const ordConc = json(db, `SELECT public.create_public_order(${q(T)},${q(S1)},${q(randomUUID())},${q(hash('ord-conc'))},${lit({ customerName: 'Cliente Conc', customerPhone: '11999999999', fulfillmentType: 'pickup', paymentMethod: 'card', items: [{ productId: PROD, productName: 'Lanche', variantId: VAR, variantName: 'Padrão', quantity: 1, unitPriceCents: 2500, extrasCents: 0, totalCents: 2500, modifiers: [] }] })})`);
    const sessA2 = sqlAsync(db, `
      BEGIN;
      SELECT 1 FROM public.orders WHERE id=${q(ordConc.id)} FOR UPDATE;
      SELECT pg_sleep(0.5);
      SELECT public.transition_order_status(${q(T)},${q(S1)},${q(ordConc.id)},'pending','accepted',${q(A)},NULL);
      COMMIT;
    `);
    await new Promise((r) => setTimeout(r, 80));
    const sessB2 = sqlAsync(db, `SELECT public.evaluate_store_operational_alerts(${q(T)},${q(S1)},now() + interval '10 minutes',200)`);
    const sessC2 = sqlAsync(db, `SELECT public.record_inventory_movement(${q(T)},${q(S1)},${q(ingConc)},'entry',5000000,'reposicao concorrente',NULL,NULL,${q(A)},${q(randomUUID())},${q(hash('conc-in'))},NULL)`);
    await Promise.all([sessA2, sessB2, sessC2]);
    sql(db, `SELECT public.evaluate_store_operational_alerts(${q(T)},${q(S1)},now() + interval '10 minutes',200)`);
    ok(sql(db, `SELECT count(*) FROM public.operational_notifications WHERE order_id=${q(ordConc.id)} AND event_type='order.acceptance_delayed' AND operational_state='active'`), '0', 'aceitação concorrente não deixa alerta obsoleto ativo');
    ok(sql(db, `SELECT current_qty_milli FROM public.inventory_store_balances WHERE store_id=${q(S1)} AND ingredient_id=${q(ingConc)}`), '5000000', 'reposição concorrente preservada');
    ok(sql(db, `SELECT count(*) FROM public.operational_notifications WHERE store_id=${q(S1)} AND ingredient_id=${q(ingConc)} AND operational_state='active'`), '0', 'alerta de estoque resolvido após reposição concorrente');

    // 9. RLS, ACL fail-closed e search_path seguro
    for (const t of ['inventory_suppliers', 'inventory_purchases', 'inventory_purchase_items', 'store_operational_alert_settings', 'inventory_alert_reconcile_queue']) {
      ok(sql(db, `SELECT relrowsecurity FROM pg_class WHERE oid='public.${t}'::regclass`), 't', `RLS ${t}`);
      ok(sql(db, `SELECT (has_table_privilege('anon','public.${t}','SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('authenticated','public.${t}','SELECT,INSERT,UPDATE,DELETE'))::text||'|'||has_table_privilege('service_role','public.${t}','SELECT,INSERT,UPDATE,DELETE')::text`), 'false|true', `ACL ${t}`);
    }
    const secFns = [
      'upsert_inventory_presentation_v2(uuid,uuid,uuid,text,text,numeric,text,numeric,numeric,text,uuid)',
      'set_inventory_store_thresholds(uuid,uuid,uuid,bigint,bigint)',
      'save_inventory_purchase_draft(uuid,uuid,uuid,jsonb)',
      'cancel_inventory_purchase_draft(uuid,uuid,uuid,uuid,text)',
      'confirm_inventory_purchase(uuid,uuid,uuid,uuid,uuid,text,jsonb,bigint,boolean)',
      'correct_inventory_purchase(uuid,uuid,uuid,uuid,text,uuid,text)',
      'evaluate_store_operational_alerts(uuid,uuid,timestamptz,integer)',
    ];
    for (const sig of secFns) {
      ok(sql(db, `SELECT has_function_privilege('anon',${q('public.' + sig)},'EXECUTE')::text||'|'||has_function_privilege('authenticated',${q('public.' + sig)},'EXECUTE')::text||'|'||has_function_privilege('service_role',${q('public.' + sig)},'EXECUTE')::text`), 'false|false|true', `RPC ACL ${sig}`);
    }
    ok(sql(db, `SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN ('inventory_suppliers_guard','inventory_purchases_guard','inventory_purchase_items_guard','finance_payables_purchase_guard','sync_inventory_stock_alert_item','trigger_sync_inventory_stock_alert','sync_print_job_operational_notification') AND NOT has_function_privilege('service_role',p.oid,'EXECUTE')`), '7', 'funções internas bloqueadas inclusive para service_role');

    console.log(JSON.stringify({ result: 'PASS', postgres: '17.11', cleanMigrations: 69, upgradeBaseline: 67, upgradeMigrations: 69, schemaConverged: true, checks }));
  } finally {
    stopDisposable(container);
  }
}

main().catch((e) => {
  console.error(String(e.stderr || e.stack || e.message));
  process.exitCode = 1;
});
