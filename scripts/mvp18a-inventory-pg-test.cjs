'use strict';
// MVP-18A — validação em PostgreSQL 17.11 descartável (Supabase image, sem rede, tmpfs).
//   node scripts/mvp18a-inventory-pg-test.cjs
// Cobre: instalação limpa (64), upgrade 63 -> 64 com fixtures legadas, atomicidade, abertura única concorrente,
// idempotência, conversões, valorização (conhecido/desconhecido/zero), duas lojas, inventário físico,
// consumo/estorno/DRE, imutabilidade, RLS/ACL.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const bootstrapSql = require('./lib/supabase-reference-bootstrap.cjs');
const { startDisposable, stopDisposable, psql, applyRepositoryMigrations } = require('./lib/disposable-db.cjs');

const root = path.resolve(__dirname, '..');
const container = `pedehub-mvp18a-${process.pid}`;
const migrationsDir = path.join(root, 'supabase', 'migrations');
let checks = 0;
const q = (v) => (v === null || v === undefined ? 'NULL' : `'${String(v).replaceAll("'", "''")}'`);
const lit = (v) => `${q(JSON.stringify(v))}::jsonb`;
const sql = (db, text) => psql(container, db, text).trim();
const ok = (actual, expected, label) => { assert.deepEqual(actual, expected, label); checks++; };
const fails = (db, statement, message) => {
  assert.throws(() => sql(db, statement), (err) => String(err.stderr || err.message || err).includes(message), `expected failure: ${message}`);
  checks++;
};
const json = (db, text) => JSON.parse(sql(db, text));
const sqlAsync = (db, text) => new Promise((resolve) => {
  const child = spawn('docker', ['exec', '-i', container, 'psql', '-X', '-At', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', db], { stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = ''; let stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  child.on('close', (code) => resolve({ code, stdout: stdout.trim(), stderr }));
  child.stdin.end(text);
});
const hash = (s) => s.padEnd(64, '0');

function fixtureTenant(db, { tenant, stores, actor, slug }) {
  sql(db, `INSERT INTO auth.users(id,email) VALUES(${q(actor)},${q(slug + '@test.local')}) ON CONFLICT DO NOTHING;
    INSERT INTO public.tenants(id,name,slug,status) VALUES(${q(tenant)},${q(slug)},${q(slug)},'active');
    ${stores.map((s, i) => `INSERT INTO public.stores(id,tenant_id,name,slug,status) VALUES(${q(s)},${q(tenant)},${q('Loja ' + i)},${q(slug + '-' + i)},'active');`).join('\n')}
    UPDATE public.store_operating_status SET manual_override = 'open';`);
}

function fixtureCatalog(db, { tenant, stores, category, product, variant, slug = 'cat' }) {
  sql(db, `INSERT INTO public.catalog_categories(id,tenant_id,name,slug,active) VALUES(${q(category)},${q(tenant)},'Cat',${q(slug)},true);
    INSERT INTO public.catalog_products(id,tenant_id,category_id,name,status) VALUES(${q(product)},${q(tenant)},${q(category)},'Produto','active');
    INSERT INTO public.catalog_variants(id,tenant_id,product_id,name,price_cents,active) VALUES(${q(variant)},${q(tenant)},${q(product)},'Única',2500,true);
    ${stores.map((s) => `INSERT INTO public.catalog_store_variants(tenant_id,store_id,product_id,variant_id,available) VALUES(${q(tenant)},${q(s)},${q(product)},${q(variant)},true) ON CONFLICT(tenant_id,store_id,variant_id) DO UPDATE SET available=true;
    INSERT INTO public.store_order_settings(tenant_id,store_id,pickup_enabled,card_enabled) VALUES(${q(tenant)},${q(s)},true,true) ON CONFLICT DO NOTHING;`).join('\n')}`);
}

function publicOrder(db, { tenant, store, product, variant }) {
  const payload = { customerName: 'Cliente', customerPhone: '11900001111', fulfillmentType: 'pickup', paymentMethod: 'card',
    items: [{ productId: product, productName: 'Produto', variantId: variant, variantName: 'Única', quantity: 1, unitPriceCents: 2500, extrasCents: 0, totalCents: 2500, modifiers: [] }] };
  return json(db, `SELECT public.create_public_order(${q(tenant)},${q(store)},${q(randomUUID())},${q(hash('0'))},${lit(payload)})`);
}

async function main() {
  try {
    await startDisposable(container);
    const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
    assert.ok(files.length >= 64, `Expected >= 64 migrations, found ${files.length}`);
    const idx64 = files.indexOf('20261211090000_mvp18a_inventory_opening_foundation.sql');
    assert.equal(idx64, 63);

    // ------------------------------------------------------------------ clean install
    assert.equal(applyRepositoryMigrations(container, 'clean', { bootstrapSql }), files.length); checks++;

    // ------------------------------------------------------------------ upgrade 63 -> 64 (legacy fixtures)
    assert.equal(applyRepositoryMigrations(container, 'upgrade', { limit: 63, bootstrapSql }), 63); checks++;
    const L = { tenant: randomUUID(), s1: randomUUID(), s2: randomUUID(), actor: randomUUID(), ingA: randomUUID(), ingB: randomUUID(), ingC: randomUUID(),
      category: randomUUID(), product: randomUUID(), variant: randomUUID(), recipe: randomUUID() };
    fixtureTenant('upgrade', { tenant: L.tenant, stores: [L.s1, L.s2], actor: L.actor, slug: 'legacy' });
    fixtureCatalog('upgrade', { tenant: L.tenant, stores: [L.s1, L.s2], category: L.category, product: L.product, variant: L.variant });
    sql('upgrade', `INSERT INTO public.inventory_ingredients(id,tenant_id,name,unit,unit_family,unit_cost_cents,active) VALUES
      (${q(L.ingA)},${q(L.tenant)},'Farinha legado','kg','mass',1200,true),
      (${q(L.ingB)},${q(L.tenant)},'Sal legado','g','mass',50,true),
      (${q(L.ingC)},${q(L.tenant)},'Açúcar legado','kg','mass',900,false);
      INSERT INTO public.inventory_recipes(id,tenant_id,target_type,variant_id) VALUES(${q(L.recipe)},${q(L.tenant)},'variant',${q(L.variant)});
      INSERT INTO public.inventory_recipe_items(tenant_id,recipe_id,ingredient_id,quantity_milli,unit) VALUES(${q(L.tenant)},${q(L.recipe)},${q(L.ingA)},100000,'g');`);
    const oldMove = (store, ing, type, delta, unitCost, totalCost) => sql('upgrade', `SELECT public.record_inventory_movement(${q(L.tenant)},${q(store)},${q(ing)},${q(type)},${delta},'legacy',${unitCost},${totalCost},${q(L.actor)},NULL,NULL,NULL)`);
    oldMove(L.s1, L.ingA, 'entry', 10000000, 'NULL', 12000);   // 10 kg por R$ 120 na loja 1
    oldMove(L.s1, L.ingA, 'manual_out', -3500000, 'NULL', 'NULL'); // restam 6,5 kg
    oldMove(L.s2, L.ingA, 'entry', 2000000, 'NULL', 'NULL');    // loja 2: sem custo informado
    sql('upgrade', `INSERT INTO public.inventory_store_balances(tenant_id,store_id,ingredient_id,current_qty_milli,min_qty_milli) VALUES(${q(L.tenant)},${q(L.s1)},${q(L.ingB)},500000,0)`);
    const legacyOrder = publicOrder('upgrade', { tenant: L.tenant, store: L.s1, product: L.product, variant: L.variant });
    sql('upgrade', `SELECT public.apply_order_inventory_consumption(${q(L.tenant)},${q(L.s1)},${q(legacyOrder.id)},${q(L.actor)})`);
    ok(sql('upgrade', `SELECT current_qty_milli FROM public.inventory_store_balances WHERE store_id=${q(L.s1)} AND ingredient_id=${q(L.ingA)}`), '6400000', 'legacy consumption before upgrade');
    ok(sql('upgrade', `SELECT total_cost_cents FROM public.order_inventory_consumptions WHERE order_id=${q(legacyOrder.id)}`), '120', 'legacy snapshot used global cost');

    sql('upgrade', fs.readFileSync(path.join(migrationsDir, files[63]), 'utf8'));
    // Evidência específica da loja: S1 (10 kg R$120, -3,5 kg, -0,1 kg consumo) preservada; S2 e legado sem evidência -> desconhecido.
    ok(sql('upgrade', `SELECT known_cost_qty_milli||'|'||known_value_cents::text FROM public.inventory_store_balances WHERE store_id=${q(L.s1)} AND ingredient_id=${q(L.ingA)}`), '6400000|7680.000000', 'S1 known valuation replay');
    ok(sql('upgrade', `SELECT known_cost_qty_milli||'|'||known_value_cents::text||'|'||COALESCE(legacy_global_unit_cost_cents::text,'null') FROM public.inventory_store_balances WHERE store_id=${q(L.s2)} AND ingredient_id=${q(L.ingA)}`), '0|0.000000|1200', 'S2 unknown + legacy ref');
    ok(sql('upgrade', `SELECT known_cost_qty_milli||'|'||legacy_global_unit_cost_cents FROM public.inventory_store_balances WHERE store_id=${q(L.s1)} AND ingredient_id=${q(L.ingB)}`), '0|50', 'direct legacy balance is not confirmed cost');
    ok(sql('upgrade', `SELECT cost_coverage||'|'||total_cost_cents FROM public.order_inventory_consumptions WHERE order_id=${q(legacyOrder.id)}`), 'legacy|120', 'legacy snapshot preserved');
    ok(sql('upgrade', `SELECT count(*) FROM public.inventory_movements WHERE qty_before_milli IS NULL`), '0', 'backfilled qty_before');
    ok(sql('upgrade', `SELECT count(*) FROM public.inventory_ingredients WHERE NOT active AND archived_at IS NULL`), '0', 'archived backfill');
    // Compatibilidade com API anterior: mesma assinatura, sem corromper valorização.
    oldMove(L.s2, L.ingA, 'entry', 1000000, 'NULL', 600);
    ok(sql('upgrade', `SELECT current_qty_milli||'|'||known_cost_qty_milli||'|'||known_value_cents::text FROM public.inventory_store_balances WHERE store_id=${q(L.s2)} AND ingredient_id=${q(L.ingA)}`), '3000000|1000000|600.000000', 'old API entry -> partial coverage');
    fails('upgrade', `UPDATE public.inventory_ingredients SET unit_cost_cents=9999 WHERE id=${q(L.ingA)}`, 'global_unit_cost_edit_disabled');
    fails('upgrade', `UPDATE public.inventory_ingredients SET unit='g',unit_family='mass' WHERE id=${q(L.ingA)}`, 'ingredient_unit_locked');
    sql('upgrade', `UPDATE public.inventory_ingredients SET active=true WHERE id=${q(L.ingC)}`);
    ok(sql('upgrade', `SELECT archived_at IS NULL FROM public.inventory_ingredients WHERE id=${q(L.ingC)}`), 't', 'reactivate clears archived_at');
    sql('upgrade', `UPDATE public.inventory_ingredients SET active=false WHERE id=${q(L.ingC)}`);
    ok(sql('upgrade', `SELECT archived_at IS NOT NULL FROM public.inventory_ingredients WHERE id=${q(L.ingC)}`), 't', 'archive sets archived_at');
    // Reversão de snapshot legado após o upgrade restaura apenas quantidade.
    sql('upgrade', `SELECT public.reverse_order_inventory_consumption(${q(L.tenant)},${q(L.s1)},${q(legacyOrder.id)},${q(L.actor)},'cancelamento')`);
    ok(sql('upgrade', `SELECT current_qty_milli||'|'||known_cost_qty_milli FROM public.inventory_store_balances WHERE store_id=${q(L.s1)} AND ingredient_id=${q(L.ingA)}`), '6500000|6400000', 'legacy reversal restores qty only');

    // ------------------------------------------------------------------ main scenario on the upgraded DB
    const db = 'upgrade';
    const T = randomUUID(); const T2 = randomUUID(); const S1 = randomUUID(); const S2 = randomUUID(); const SX = randomUUID(); const A = randomUUID(); const AX = randomUUID();
    fixtureTenant(db, { tenant: T, stores: [S1, S2], actor: A, slug: 'mvp18a' });
    fixtureTenant(db, { tenant: T2, stores: [SX], actor: AX, slug: 'mvp18a-other' });
    const financeCount = () => sql(db, `SELECT (SELECT count(*) FROM public.finance_payables)||'|'||(SELECT count(*) FROM public.finance_ledger_transactions)||'|'||(SELECT count(*) FROM public.finance_manual_receivables)`);
    const financeBefore = financeCount();

    const create = (payload, key = randomUUID(), h = hash(JSON.stringify(payload)), store = S1, tenant = T) =>
      `SELECT public.create_inventory_ingredient(${q(tenant)},${q(store)},${q(A)},${lit(payload)},${q(key)},${q(h)})`;
    const flour = { name: 'Farinha de trigo', internalCode: 'FAR-01', unit: 'kg', minQtyMilli: 2000000,
      presentations: [{ name: 'Balde 10 kg', kind: 'bucket', contentAmount: '10', contentUnit: 'kg' }, { name: 'Pacote 400 g', kind: 'package', contentAmount: '400', contentUnit: 'g' }],
      opening: { qtyMilli: 6500000, costKnown: true, totalCostCents: 7800, presentationIndex: 0, presentationQty: '0.65', notes: 'Abertura' } };
    const key1 = randomUUID();
    const created = json(db, create(flour, key1));
    ok(created.replayed, false, 'create not replayed');
    ok(created.presentations.length, 2); ok(created.presentations[0].baseQtyMilli, 10000000); ok(created.presentations[1].baseQtyMilli, 400000);
    const FL = created.ingredientId;
    const bal = (store, ing) => sql(db, `SELECT current_qty_milli||'|'||known_cost_qty_milli||'|'||known_value_cents::text||'|'||min_qty_milli||'|'||version FROM public.inventory_store_balances WHERE store_id=${q(store)} AND ingredient_id=${q(ing)}`);
    ok(bal(S1, FL).split('|').slice(0, 4).join('|'), '6500000|6500000|7800.000000|2000000', 'opening 6,5 kg / R$78');
    ok(sql(db, `SELECT count(*) FROM public.inventory_movements WHERE ingredient_id=${q(FL)}`), '1', 'single opening movement');
    ok(sql(db, `SELECT movement_type||'|'||cost_status||'|'||qty_before_milli||'|'||balance_after_milli||'|'||source||'|'||total_cost_cents||'|'||unit_cost_cents FROM public.inventory_movements WHERE ingredient_id=${q(FL)}`), 'opening|known|0|6500000|opening|7800|1200', 'opening audit');
    ok(sql(db, `SELECT count(*) FROM public.inventory_openings WHERE ingredient_id=${q(FL)}`), '1');
    ok(financeCount(), financeBefore, 'opening produced no financial rows');
    ok(sql(db, `SELECT unit_cost_cents FROM public.inventory_ingredients WHERE id=${q(FL)}`), '0', 'global cost untouched');

    // idempotência
    const replay = json(db, create(flour, key1));
    ok(replay.replayed, true); ok(replay.ingredientId, FL);
    ok(sql(db, `SELECT count(*) FROM public.inventory_ingredients WHERE tenant_id=${q(T)}`), '1');
    fails(db, create({ ...flour, name: 'Outro nome' }, key1, hash('different-hash-value-for-test')), 'idempotency_key_reused');
    fails(db, create(flour, key1, hash(JSON.stringify(flour)), S2), 'idempotency_key_reused');
    fails(db, create({ ...flour }, randomUUID()), 'duplicate key value');            // código interno duplicado
    fails(db, `SELECT public.create_inventory_ingredient(${q(T)},${q(S1)},${q(A)},${lit({ name: 'x', unit: 'kg' })},NULL,NULL)`, 'idempotency_required');

    // atomicidade em falha (apresentação inválida -> nada persiste, chave reutilizável)
    const badKey = randomUUID();
    const bad = { name: 'Óleo', unit: 'l', presentations: [{ name: 'Lata 900 ml', kind: 'can', contentAmount: '900', contentUnit: 'ml' }, { name: 'Errada', kind: 'box', contentAmount: '1', contentUnit: 'kg' }] };
    fails(db, create(bad, badKey), 'incompatible_unit_family');
    ok(sql(db, `SELECT count(*) FROM public.inventory_ingredients WHERE tenant_id=${q(T)} AND name='Óleo'`), '0', 'atomic rollback');
    ok(sql(db, `SELECT count(*) FROM public.inventory_operation_requests WHERE idempotency_key=${q(badKey)}`), '0', 'request row rolled back');
    const oil = json(db, create({ name: 'Óleo', unit: 'l', presentations: [{ name: 'Lata 900 ml', kind: 'can', contentAmount: '900', contentUnit: 'ml' }] }, badKey));
    ok(oil.opening, null, 'cadastro sem abertura');
    ok(bal(S1, oil.ingredientId).split('|').slice(0, 3).join('|'), '0|0|0.000000');
    // conversões
    const conv = (amount, unit, ing = FL) => `SELECT public.upsert_inventory_presentation(${q(T)},${q(ing)},NULL,'Teste ${randomUUID().slice(0, 6)}','other',${q(amount)}::numeric,${q(unit)},${q(A)})`;
    fails(db, conv('0.0004', 'g'), 'inexact_conversion');
    fails(db, conv('0.0000001', 'kg'), 'inexact_conversion');
    fails(db, conv('1000000000000', 'kg'), 'presentation_out_of_range');
    fails(db, conv('0', 'kg'), 'invalid_presentation_amount');
    fails(db, conv('1', 'l'), 'incompatible_unit_family');
    fails(db, conv('1', 'unit'), 'incompatible_unit_family');
    ok(json(db, conv('0.0005', 'kg')).baseQtyMilli, 500, '0,5 g exact');
    fails(db, `SELECT public.upsert_inventory_presentation(${q(T2)},${q(FL)},NULL,'x','other',1,'kg',${q(A)})`, 'ingredient_not_found');
    fails(db, `INSERT INTO public.inventory_ingredient_presentations(tenant_id,ingredient_id,name,content_amount,content_unit,base_qty_milli) VALUES(${q(T)},${q(FL)},'Fraude',1,'kg',1)`, 'inventory_presentations_exact_conversion_chk');
    fails(db, `SELECT public.upsert_inventory_presentation(${q(T)},${q(FL)},NULL,'Balde 10 KG','bucket',10,'kg',${q(A)})`, 'inventory_presentations_active_name_uidx');

    // regras de abertura
    const open = (store, ing, { qty, known, total = null, pres = null, presQty = null, min = null, key = randomUUID(), tenant = T }) => `SELECT public.open_inventory_stock(${q(tenant)},${q(store)},${q(ing)},${qty},${known},${total === null ? 'NULL' : total},${q(pres)},${presQty === null ? 'NULL' : q(presQty) + '::numeric'},'nota',${min === null ? 'NULL' : min},${q(A)},${q(key)},${q(hash('open' + key))})`;
    fails(db, open(S1, FL, { qty: 1000, known: true, total: 10 }), 'opening_already_exists');
    ok(json(db, open(S2, FL, { qty: 3000000, known: false })).movementType, 'opening', 'abertura em outra loja do mesmo tenant');
    ok(bal(S2, FL).split('|').slice(0, 3).join('|'), '3000000|0|0.000000', 'custo desconhecido != zero');
    const mk = (name, unit = 'kg') => json(db, create({ name, unit })).ingredientId;
    const ZERO = mk('Zero explícito');
    const zeroOpen = json(db, open(S1, ZERO, { qty: 0, known: true }));
    ok(zeroOpen.costStatus, 'not_applicable', 'zero conhecido'); ok(zeroOpen.balanceAfterMilli, 0);
    fails(db, open(S1, ZERO, { qty: 5, known: true, total: 0 }), 'opening_already_exists');
    const FREE = mk('Doado');
    ok(json(db, open(S1, FREE, { qty: 2000000, known: true, total: 0 })).costStatus, 'known', 'custo zero conhecido');
    ok(bal(S1, FREE).split('|').slice(0, 3).join('|'), '2000000|2000000|0.000000');
    const UNK = mk('Desconhecido');
    ok(json(db, open(S1, UNK, { qty: 2000000, known: false })).costStatus, 'unknown');
    fails(db, open(S2, UNK, { qty: 1, known: false, total: 5 }), 'opening_cost_conflict');
    fails(db, open(S2, UNK, { qty: 1, known: true }), 'invalid_opening_cost');
    fails(db, open(S2, UNK, { qty: -1, known: false }), 'invalid_opening_quantity');
    fails(db, open(S2, UNK, { qty: 1, known: false, pres: created.presentations[0].id, presQty: '1' }), 'presentation_not_found');
    fails(db, open(S2, FL, { qty: 1, known: false, pres: created.presentations[0].id, presQty: '1' }), 'presentation_quantity_mismatch');
    const PK = mk('Pacote teste');
    const pkPres = json(db, `SELECT public.upsert_inventory_presentation(${q(T)},${q(PK)},NULL,'Caixa 20 kg','box',20,'kg',${q(A)})`);
    fails(db, open(S1, PK, { qty: 1, known: false, pres: pkPres.id, presQty: '1' }), 'presentation_quantity_mismatch');
    fails(db, open(S1, PK, { qty: 20000000, known: false, pres: pkPres.id }), 'invalid_presentation_quantity');
    fails(db, open(SX, PK, { qty: 1, known: false }), 'store_not_found');            // loja de outro tenant
    fails(db, open(S1, PK, { qty: 1, known: false, tenant: T2 }), 'ingredient_not_found'); // insumo de outro tenant
    ok(json(db, open(S1, PK, { qty: 40000000, known: true, total: 24000, pres: pkPres.id, presQty: '2', min: 5000000 })).minQtyMilli, 5000000);
    ok(sql(db, `SELECT count(*) FROM public.inventory_movements WHERE presentation_id=${q(pkPres.id)}`), '1');
    fails(db, `UPDATE public.inventory_ingredient_presentations SET content_amount=30,base_qty_milli=30000000 WHERE id=${q(pkPres.id)}`, 'presentation_content_locked');
    sql(db, `UPDATE public.inventory_ingredient_presentations SET name='Caixa 20 kg (renomeada)' WHERE id=${q(pkPres.id)}`);
    sql(db, `UPDATE public.inventory_ingredient_presentations SET active=false WHERE id=${q(pkPres.id)}`);
    ok(sql(db, `SELECT archived_at IS NOT NULL FROM public.inventory_ingredient_presentations WHERE id=${q(pkPres.id)}`), 't', 'archive presentation');
    fails(db, `DELETE FROM public.inventory_ingredient_presentations WHERE id=${q(pkPres.id)}`, 'violates foreign key');
    // abertura sobre histórico incompatível
    const HIST = mk('Com histórico');
    sql(db, `SELECT public.record_inventory_movement(${q(T)},${q(S1)},${q(HIST)},'entry',1000000,'x',NULL,500,${q(A)},NULL,NULL,NULL)`);
    sql(db, `SELECT public.record_inventory_movement(${q(T)},${q(S1)},${q(HIST)},'loss',-1000000,'zerou',NULL,NULL,${q(A)},NULL,NULL,NULL)`);
    ok(bal(S1, HIST).split('|')[0], '0', 'saldo zero com histórico');
    fails(db, open(S1, HIST, { qty: 1000, known: false }), 'opening_history_exists');
    const ARCH = mk('Arquivado');
    sql(db, `UPDATE public.inventory_ingredients SET active=false WHERE id=${q(ARCH)}`);
    fails(db, open(S1, ARCH, { qty: 1, known: false }), 'ingredient_archived');

    // abertura única concorrente (chaves diferentes) e reenvio concorrente (mesma chave)
    const CONC = mk('Concorrente');
    const results = await Promise.all([1, 2, 3, 4].map(() => sqlAsync(db, open(S1, CONC, { qty: 1000000, known: true, total: 500 }))));
    ok(results.filter((r) => r.code === 0).length, 1, 'exactly one concurrent opening wins');
    ok(results.filter((r) => /opening_already_exists/.test(r.stderr)).length, 3);
    ok(sql(db, `SELECT count(*) FROM public.inventory_movements WHERE ingredient_id=${q(CONC)}`), '1');
    const CONC2 = mk('Concorrente mesma chave');
    const sameKey = randomUUID();
    const sameSql = open(S1, CONC2, { qty: 2000000, known: false, key: sameKey });
    const same = await Promise.all([1, 2, 3].map(() => sqlAsync(db, sameSql)));
    ok(same.every((r) => r.code === 0), true, 'same key concurrent all succeed');
    ok(same.filter((r) => JSON.parse(r.stdout).replayed === false).length, 1, 'exactly one real execution');
    ok(sql(db, `SELECT count(*) FROM public.inventory_movements WHERE ingredient_id=${q(CONC2)}`), '1');
    const sameBad = await sqlAsync(db, `SELECT public.open_inventory_stock(${q(T)},${q(S1)},${q(CONC2)},2000000,false,NULL,NULL,NULL,'nota',NULL,${q(A)},${q(sameKey)},${q(hash('altered-payload-hash'))})`);
    ok(/idempotency_key_reused/.test(sameBad.stderr), true, 'payload change conflicts');

    // movimentações: valorização, parcial, média ponderada e lojas independentes
    const move = (store, ing, type, delta, total = null, key = null, h = null, min = null, reason = 'motivo') =>
      `SELECT public.record_inventory_movement(${q(T)},${q(store)},${q(ing)},${q(type)},${delta},${q(reason)},NULL,${total === null ? 'NULL' : total},${q(A)},${q(key)},${q(h)},${min === null ? 'NULL' : min})`;
    // parcial: saldo desconhecido 2 kg + entrada de 1 kg com custo
    json(db, move(S1, UNK, 'entry', 1000000, 600));
    ok(bal(S1, UNK).split('|').slice(0, 3).join('|'), '3000000|1000000|600.000000', 'custo conhecido sobre saldo desconhecido = parcial');
    // baixa proporcional (1,5 kg): known_out = 0,5 kg => R$ 3
    const part = json(db, move(S1, UNK, 'loss', -1500000));
    ok(part.costStatus, 'partial'); ok(part.totalCostCents, 300);
    ok(bal(S1, UNK).split('|').slice(0, 3).join('|'), '1500000|500000|300.000000');
    // média ponderada
    const WA = mk('Média');
    json(db, move(S1, WA, 'entry', 1000000, 1000)); json(db, move(S1, WA, 'entry', 3000000, 6000));
    ok(bal(S1, WA).split('|').slice(0, 3).join('|'), '4000000|4000000|7000.000000', 'weighted average 1750/kg');
    const out1 = json(db, move(S1, WA, 'manual_out', -4000000));
    ok(out1.totalCostCents, 7000, 'valor residual reconciliado na baixa total'); ok(bal(S1, WA).split('|').slice(0, 3).join('|'), '0|0|0.000000');
    // duas lojas do mesmo tenant com custos independentes
    const TW = mk('Duas lojas');
    json(db, move(S1, TW, 'entry', 1000000, 1000)); json(db, move(S2, TW, 'entry', 1000000, 3000));
    ok(bal(S1, TW).split('|')[2], '1000.000000'); ok(bal(S2, TW).split('|')[2], '3000.000000');
    json(db, move(S2, TW, 'manual_out', -500000));
    ok(bal(S2, TW).split('|').slice(0, 3).join('|'), '500000|500000|1500.000000'); ok(bal(S1, TW).split('|').slice(0, 3).join('|'), '1000000|1000000|1000.000000');
    // saldo negativo bloqueado nas operações administrativas, idempotência manual com hash completo
    fails(db, move(S1, TW, 'loss', -9000000), 'insufficient_inventory');
    const idemKey = randomUUID(); const idemHash = hash('manual-1');
    json(db, move(S1, TW, 'entry', 100000, null, idemKey, idemHash, 7000000));
    ok(json(db, move(S1, TW, 'entry', 100000, null, idemKey, idemHash, 7000000)).replayed, true, 'manual replay');
    ok(bal(S1, TW).split('|')[0], '1100000');
    fails(db, move(S1, TW, 'entry', 100000, null, idemKey, hash('manual-2-minqty-changed')), 'idempotency_key_reused');
    fails(db, move(S1, TW, 'adjustment', 5, 10), 'cost_requires_entry');
    fails(db, move(S1, ARCH, 'entry', 1000), 'ingredient_archived');
    fails(db, move(SX, TW, 'entry', 1000), 'store_not_found');

    // ---- valorização posterior sem movimentação física/financeira
    const verOf = (store, ing) => Number(bal(store, ing).split('|')[4]);
    const valKey = randomUUID();
    const val = (store, ing, total, version, reason = 'Compra anterior localizada', key = valKey, h = hash('val' + total)) =>
      `SELECT public.correct_inventory_valuation(${q(T)},${q(store)},${q(ing)},${total},${version},${q(reason)},${q(A)},${q(key)},${q(h)})`;
    const beforeVal = bal(S1, UNK);
    fails(db, val(S1, UNK, 900, verOf(S1, UNK) - 1), 'balance_version_conflict');
    fails(db, val(S1, UNK, 900, 'NULL'), 'expected_version_required');
    fails(db, val(S1, UNK, 900, verOf(S1, UNK), 'x'), 'reason_required');
    fails(db, val(S1, ZERO, 900, verOf(S1, ZERO)), 'valuation_requires_positive_balance');
    fails(db, val(S1, UNK, -1, verOf(S1, UNK)), 'invalid_cost');
    const valRes = json(db, val(S1, UNK, 900, verOf(S1, UNK)));
    ok(valRes.movementType, 'valuation_correction'); ok(valRes.qtyDeltaMilli, 0); ok(valRes.costStatus, 'known');
    ok(bal(S1, UNK).split('|').slice(0, 3).join('|'), '1500000|1500000|900.000000', 'valuation covers entire physical balance');
    ok(beforeVal.split('|')[0], '1500000', 'physical quantity untouched');
    ok(sql(db, `SELECT value_delta_cents::text FROM public.inventory_movements WHERE id=${q(valRes.movementId)}`), '600.000000');
    ok(json(db, val(S1, UNK, 900, verOf(S1, UNK) - 1)).replayed, true, 'valuation replay');
    fails(db, val(S1, UNK, 901, verOf(S1, UNK), 'Compra anterior localizada'), 'idempotency_key_reused');
    ok(financeCount(), financeBefore, 'valuation produced no financial rows');

    // ---- imutabilidade de eventos
    fails(db, `UPDATE public.inventory_movements SET reason='alterado' WHERE id=${q(valRes.movementId)}`, 'inventory_movement_immutable');
    fails(db, `DELETE FROM public.inventory_movements WHERE id=${q(valRes.movementId)}`, 'inventory_movement_immutable');
    fails(db, `UPDATE public.inventory_store_balances SET store_id=${q(S2)} WHERE store_id=${q(S1)} AND ingredient_id=${q(UNK)}`, 'inventory_balance_scope_immutable');
    fails(db, `UPDATE public.inventory_store_balances SET known_cost_qty_milli=999999999 WHERE store_id=${q(S1)} AND ingredient_id=${q(UNK)}`, 'inventory_store_balances_known_le_qty_chk');
    fails(db, `UPDATE public.inventory_store_balances SET known_value_cents=5 WHERE store_id=${q(S1)} AND ingredient_id=${q(ZERO)}`, 'inventory_store_balances_known_value_chk');
    fails(db, `UPDATE public.inventory_ingredients SET unit='g',unit_family='mass' WHERE id=${q(FL)}`, 'ingredient_unit_locked');
    ok(sql(db, `UPDATE public.inventory_ingredients SET unit='g',unit_family='mass' WHERE id=${q(mk('Sem dependências', 'kg'))} RETURNING unit`).split('\n')[0], 'g', 'unit change allowed without dependencies');
    // consistência tenant/loja/insumo via FKs compostas
    fails(db, `INSERT INTO public.inventory_store_balances(tenant_id,store_id,ingredient_id,current_qty_milli) VALUES(${q(T2)},${q(S2)},${q(ZERO)},0)`, 'violates foreign key');
    fails(db, `INSERT INTO public.inventory_store_balances(tenant_id,store_id,ingredient_id,current_qty_milli) VALUES(${q(T)},${q(SX)},${q(ZERO)},0)`, 'violates foreign key');

    // ---- inventário físico
    const countKey = () => randomUUID();
    const newCount = (ids, key = countKey(), store = S1, h = null) => `SELECT public.create_inventory_count_session(${q(T)},${q(store)},${q('{' + ids.join(',') + '}')}::uuid[],'Contagem','obs',${q(A)},${q(key)},${q(h || hash('c' + key))})`;
    const countItem = (session, ing, qty, reason = null, store = S1) => `SELECT public.record_inventory_count_item(${q(T)},${q(store)},${q(session)},${q(ing)},${qty},${q(reason)},NULL,${q(A)})`;
    const closeCount = (session, key = randomUUID(), h = null, store = S1) => `SELECT public.close_inventory_count_session(${q(T)},${q(store)},${q(session)},${q(A)},${q(key)},${q(h || hash('close' + key))})`;
    fails(db, newCount([]), 'invalid_count_selection');
    fails(db, newCount([ARCH]), 'count_ingredient_invalid');
    fails(db, newCount([FL, randomUUID()]), 'count_ingredient_invalid');
    const c1k = countKey();
    const c1 = json(db, newCount([FL, UNK, TW, TW], c1k));
    ok(c1.itemsCount, 3, 'duplicates collapsed');
    ok(json(db, newCount([FL, UNK, TW, TW], c1k)).replayed, true, 'count create replay');
    ok(sql(db, `SELECT count(*) FROM public.inventory_count_items WHERE session_id=${q(c1.sessionId)} AND counted_qty_milli IS NULL`), '3');
    sql(db, countItem(c1.sessionId, FL, 6200000, 'quebra'));
    sql(db, countItem(c1.sessionId, UNK, 1500000));
    fails(db, closeCount(c1.sessionId), 'count_incomplete:1');
    fails(db, countItem(c1.sessionId, TW, -5), 'invalid_counted_quantity');
    sql(db, countItem(c1.sessionId, TW, 1300000, 'sobra'));
    const flBefore = bal(S1, FL);
    const closeKey = randomUUID();
    const closed = json(db, closeCount(c1.sessionId, closeKey));
    ok(closed.adjustedCount, 2); ok(closed.unchangedCount, 1);
    ok(bal(S1, FL).split('|').slice(0, 3).join('|'), '6200000|6200000|7440.000000', 'count loss valued proportionally');
    ok(sql(db, `SELECT movement_type||'|'||qty_delta_milli||'|'||qty_before_milli||'|'||cost_status||'|'||source||'|'||count_session_id FROM public.inventory_movements WHERE ingredient_id=${q(FL)} AND movement_type='physical_count'`), `physical_count|-300000|6500000|known|count|${c1.sessionId}`);
    ok(bal(S1, TW).split('|').slice(0, 3).join('|'), '1300000|1000000|1000.000000', 'count gain has unknown cost (partial coverage)');
    ok(sql(db, `SELECT count(*) FROM public.inventory_movements WHERE count_session_id=${q(c1.sessionId)}`), '2', 'zero diff creates no movement');
    ok(json(db, closeCount(c1.sessionId, closeKey)).replayed, true, 'close replay');
    ok(sql(db, `SELECT count(*) FROM public.inventory_movements WHERE count_session_id=${q(c1.sessionId)}`), '2', 'no duplicated adjustments');
    fails(db, closeCount(c1.sessionId), 'count_session_not_open');
    fails(db, countItem(c1.sessionId, FL, 1), 'count_session_not_open');
    fails(db, `UPDATE public.inventory_count_items SET counted_qty_milli=1 WHERE session_id=${q(c1.sessionId)}`, 'count_session_not_open');
    fails(db, `UPDATE public.inventory_count_sessions SET status='open',closed_at=NULL WHERE id=${q(c1.sessionId)}`, 'count_session_not_open');
    fails(db, `DELETE FROM public.inventory_count_sessions WHERE id=${q(c1.sessionId)}`, 'count_session_immutable');
    ok(flBefore.split('|')[0], '6500000');
    // motivo obrigatório para divergência
    const c2 = json(db, newCount([HIST]));
    sql(db, countItem(c2.sessionId, HIST, 250000));
    fails(db, closeCount(c2.sessionId), 'count_reason_required');
    ok(sql(db, `SELECT status FROM public.inventory_count_sessions WHERE id=${q(c2.sessionId)}`), 'open');
    sql(db, countItem(c2.sessionId, HIST, 250000, 'encontrado'));
    json(db, closeCount(c2.sessionId));
    ok(bal(S1, HIST).split('|')[0], '250000');
    // conflito: saldo retorna à quantidade original mas houve movimentos após o snapshot
    const c3 = json(db, newCount([UNK, TW]));
    sql(db, countItem(c3.sessionId, UNK, 1400000, 'avaria')); sql(db, countItem(c3.sessionId, TW, 1300000));
    json(db, move(S1, UNK, 'entry', 1000000, 500)); json(db, move(S1, UNK, 'loss', -1000000));
    ok(bal(S1, UNK).split('|')[0], '1500000', 'saldo voltou ao original');
    const movCountBefore = sql(db, `SELECT count(*) FROM public.inventory_movements WHERE tenant_id=${q(T)}`);
    fails(db, closeCount(c3.sessionId), `count_conflict:${UNK}`);
    ok(sql(db, `SELECT count(*) FROM public.inventory_movements WHERE tenant_id=${q(T)}`), movCountBefore, 'conflict rolled back without adjustments');
    ok(sql(db, `SELECT status FROM public.inventory_count_sessions WHERE id=${q(c3.sessionId)}`), 'open');
    ok(json(db, `SELECT public.refresh_inventory_count_items(${q(T)},${q(S1)},${q(c3.sessionId)},${q(A)})`).refreshedIngredientIds, [UNK], 'only stale item refreshed');
    fails(db, closeCount(c3.sessionId), 'count_incomplete:1');
    sql(db, countItem(c3.sessionId, UNK, 1400000, 'avaria'));
    ok(json(db, closeCount(c3.sessionId)).adjustedCount, 1);
    ok(bal(S1, UNK).split('|')[0], '1400000');
    // cancelamento
    const c4 = json(db, newCount([TW]));
    ok(json(db, `SELECT public.cancel_inventory_count_session(${q(T)},${q(S1)},${q(c4.sessionId)},${q(A)},'engano')`).status, 'canceled');
    ok(json(db, `SELECT public.cancel_inventory_count_session(${q(T)},${q(S1)},${q(c4.sessionId)},${q(A)},'engano')`).replayed, true);
    fails(db, closeCount(c4.sessionId), 'count_session_not_open');
    fails(db, countItem(c4.sessionId, TW, 1), 'count_session_not_open');
    fails(db, closeCount(c1.sessionId, randomUUID(), null, S2), 'count_session_not_found');   // escopo de loja
    fails(db, `SELECT public.cancel_inventory_count_session(${q(T)},${q(S1)},${q(c1.sessionId)},${q(A)},'x')`, 'count_session_not_open'); // encerrado não cancela
    // fechamento concorrente
    const c5 = json(db, newCount([HIST]));
    sql(db, countItem(c5.sessionId, HIST, 300000, 'achado'));
    const closes = await Promise.all([1, 2, 3].map(() => sqlAsync(db, closeCount(c5.sessionId))));
    ok(closes.filter((r) => r.code === 0).length, 1, 'only one concurrent close wins');
    ok(sql(db, `SELECT count(*) FROM public.inventory_movements WHERE count_session_id=${q(c5.sessionId)}`), '1');
    const c6 = json(db, newCount([HIST]));
    sql(db, countItem(c6.sessionId, HIST, 100000, 'perda'));
    const sk = randomUUID(); const sh = hash('same-close');
    const sc = await Promise.all([1, 2, 3].map(() => sqlAsync(db, closeCount(c6.sessionId, sk, sh))));
    ok(sc.every((r) => r.code === 0), true, 'same key concurrent close all succeed');
    ok(sql(db, `SELECT count(*) FROM public.inventory_movements WHERE count_session_id=${q(c6.sessionId)}`), '1', 'single adjustment');

    // ---- consumo por pedido por loja, cobertura de custo e estorno
    const cat = { category: randomUUID(), product: randomUUID(), variant: randomUUID(), recipe: randomUUID() };
    fixtureCatalog(db, { tenant: T, stores: [S1, S2], ...cat });
    const SAL = mk('Sal', 'g');
    json(db, open(S1, SAL, { qty: 1000000, known: false }));
    json(db, open(S2, SAL, { qty: 1000000, known: false }));
    sql(db, `INSERT INTO public.inventory_recipes(id,tenant_id,target_type,variant_id) VALUES(${q(cat.recipe)},${q(T)},'variant',${q(cat.variant)});
      INSERT INTO public.inventory_recipe_items(tenant_id,recipe_id,ingredient_id,quantity_milli,unit) VALUES(${q(T)},${q(cat.recipe)},${q(FL)},100000,'g');`);
    const consume = (store, order) => sql(db, `SELECT public.apply_order_inventory_consumption(${q(T)},${q(store)},${q(order)},${q(A)})`);
    const reverse = (store, order) => sql(db, `SELECT public.reverse_order_inventory_consumption(${q(T)},${q(store)},${q(order)},${q(A)},'cancelado')`);
    const consumption = (order) => sql(db, `SELECT cost_coverage||'|'||total_cost_cents||'|'||unknown_cost_items||'|'||status FROM public.order_inventory_consumptions WHERE order_id=${q(order)}`);
    const o1 = publicOrder(db, { tenant: T, store: S1, ...cat });
    const valueFlS1 = bal(S1, FL);
    consume(S1, o1.id); consume(S1, o1.id);
    ok(consumption(o1.id), 'complete|120|0|consumed', 'store valuation used (R$12/kg * 100g)');
    ok(bal(S1, FL).split('|').slice(0, 3).join('|'), '6100000|6100000|7320.000000');
    ok(sql(db, `SELECT count(*) FROM public.inventory_movements WHERE order_id=${q(o1.id)}`), '1', 'consumption idempotent');
    ok(sql(db, `SELECT cost_status||'|'||total_cost_cents||'|'||unit_cost_cents FROM public.inventory_movements WHERE order_id=${q(o1.id)}`), 'known|120|1200');
    const snap = json(db, `SELECT snapshot_json->0 FROM public.order_inventory_consumptions WHERE order_id=${q(o1.id)}`);
    ok([snap.costStatus, snap.coveredQuantityMilli, snap.quantityMilli, snap.totalCostCents], ['known', 100000, 100000, 120]);
    const o2 = publicOrder(db, { tenant: T, store: S2, ...cat });
    consume(S2, o2.id);
    ok(consumption(o2.id), 'unavailable|0|1|consumed', 'sem custo conhecido na loja 2: indisponível, não zero');
    ok(sql(db, `SELECT cost_status||'|'||COALESCE(total_cost_cents::text,'null') FROM public.inventory_movements WHERE order_id=${q(o2.id)}`), 'unknown|null');
    ok(bal(S2, FL).split('|')[0], '2900000'); ok(bal(S1, FL).split('|')[0], '6100000', 'S1 untouched by S2 consumption');
    sql(db, `INSERT INTO public.inventory_recipe_items(tenant_id,recipe_id,ingredient_id,quantity_milli,unit) VALUES(${q(T)},${q(cat.recipe)},${q(SAL)},5000,'g')`);
    const o3 = publicOrder(db, { tenant: T, store: S1, ...cat });
    consume(S1, o3.id);
    ok(consumption(o3.id), 'partial|120|1|consumed', 'cobertura parcial explícita');
    // DRE: somente cobertura completa/legado entra no CMV; pedidos parciais ficam descobertos
    const dre = (store) => json(db, `SELECT public.get_dre_analytics(${q(T)},${q(store)},now()-interval '1 day',now()+interval '1 day',current_date-1,current_date+1)`);
    ok([dre(S1).cmvCents, dre(S1).cmvCostedOrdersCount], [120, 1], 'DRE cmv ignores partial');
    ok([dre(S2).cmvCents, dre(S2).cmvCostedOrdersCount], [0, 0], 'DRE cmv ignores unavailable');
    reverse(S1, o3.id); reverse(S1, o3.id); reverse(S1, o1.id); reverse(S2, o2.id);
    ok(bal(S1, FL).split('|').slice(0, 3).join('|'), '6200000|6200000|7440.000000', 'reversal restores physical qty and known value');
    ok(bal(S2, FL).split('|')[0], '3000000'); ok(bal(S2, FL).split('|')[1], '0');
    ok(bal(S1, SAL).split('|')[0], '1000000');
    ok(consumption(o1.id), 'complete|120|0|reversed', 'historical snapshot preserved');
    ok(sql(db, `SELECT count(*) FROM public.inventory_movements WHERE order_id=${q(o1.id)} AND movement_type='order_reversal'`), '1');
    // bloqueio por estoque insuficiente preservado
    sql(db, `UPDATE public.store_order_settings SET inventory_block_on_insufficient=true WHERE store_id=${q(S2)}`);
    sql(db, `UPDATE public.inventory_store_balances SET current_qty_milli=1000 WHERE store_id=${q(S2)} AND ingredient_id=${q(FL)}`);
    const o4 = publicOrder(db, { tenant: T, store: S2, ...cat });
    fails(db, `SELECT public.apply_order_inventory_consumption(${q(T)},${q(S2)},${q(o4.id)},${q(A)})`, 'insufficient_inventory:');
    sql(db, `UPDATE public.store_order_settings SET inventory_block_on_insufficient=false WHERE store_id=${q(S2)}`);
    consume(S2, o4.id);
    ok(bal(S2, FL).split('|')[0], '-99000', 'consumo operacional pode negativar quando o bloqueio está desligado');
    ok(bal(S2, FL).split('|').slice(1, 3).join('|'), '0|0.000000');
    // 5.1 regularização de saldo negativo existente (inventário/entrada)
    json(db, move(S2, FL, 'entry', 199000, 200));
    ok(bal(S2, FL).split('|').slice(0, 3).join('|'), '100000|100000|100.502513', 'entrada sobre negativo valoriza apenas a sobra positiva');
    // 5.2 cenário obrigatório: 10 kg R$120 -> consumo 2 kg -> entrada 5 kg R$100 -> cancelamento -> 15 kg e R$220
    const REV = mk('Reversão exata', 'kg');
    const revCat = { category: randomUUID(), product: randomUUID(), variant: randomUUID(), recipe: randomUUID(), slug: 'cat-rev' };
    fixtureCatalog(db, { tenant: T, stores: [S1], ...revCat });
    sql(db, `INSERT INTO public.inventory_recipes(id,tenant_id,target_type,variant_id) VALUES(${q(revCat.recipe)},${q(T)},'variant',${q(revCat.variant)});
      INSERT INTO public.inventory_recipe_items(tenant_id,recipe_id,ingredient_id,quantity_milli,unit) VALUES(${q(T)},${q(revCat.recipe)},${q(REV)},2000000,'g');`);
    json(db, open(S1, REV, { qty: 10000000, known: true, total: 12000 }));
    const revOrder = publicOrder(db, { tenant: T, store: S1, ...revCat });
    consume(S1, revOrder.id);
    ok(bal(S1, REV).split('|').slice(0, 3).join('|'), '8000000|8000000|9600.000000', 'consumo de 2 kg (R$ 24)');
    json(db, move(S1, REV, 'entry', 5000000, 10000));
    ok(bal(S1, REV).split('|').slice(0, 3).join('|'), '13000000|13000000|19600.000000', 'entrada de 5 kg (R$ 100) -> 13 kg / R$ 196');
    reverse(S1, revOrder.id);
    ok(bal(S1, REV).split('|').slice(0, 3).join('|'), '15000000|15000000|22000.000000', 'reversão usa snapshot original (R$ 24) -> 15 kg / R$ 220');
    // cancelamento pós-preparo: não reverte consumo
    const postPrepOrder = publicOrder(db, { tenant: T, store: S1, ...revCat });
    sql(db, `SELECT public.transition_order_status(${q(T)},${q(S1)},${q(postPrepOrder.id)},'pending','accepted',${q(A)},NULL)`);
    sql(db, `SELECT public.transition_order_status(${q(T)},${q(S1)},${q(postPrepOrder.id)},'accepted','preparing',${q(A)},NULL)`);
    fails(db, `SELECT public.transition_order_status(${q(T)},${q(S1)},${q(postPrepOrder.id)},'preparing','canceled',${q(A)},'pós preparo')`, 'invalid_order_transition');
    ok(bal(S1, REV).split('|')[0], '13000000', 'consumo pós-preparo preservado');
    // 5.4 idempotência de movimento anterior à migration (sem minQtyMilli no hash)
    const legacyMovKey = randomUUID();
    const legacyMovHash = hash('legacy-mov-hash');
    sql(db, `INSERT INTO public.inventory_movements(tenant_id,store_id,ingredient_id,movement_type,qty_delta_milli,balance_after_milli,qty_before_milli,idempotency_key,request_hash,source)
      VALUES(${q(T)},${q(S1)},${q(REV)},'entry',1000000,14000000,13000000,${q(legacyMovKey)},${q(legacyMovHash)},'manual')`);
    ok(json(db, move(S1, REV, 'entry', 1000000, null, legacyMovKey, legacyMovHash)).replayed, true, 'pre-migration movement replays on exact hash');
    fails(db, move(S1, REV, 'entry', 1000000, null, legacyMovKey, hash('new-hash-with-minqty')), 'idempotency_key_reused');
    ok(financeCount(), financeBefore, 'orders/inventory produced no manual financial rows');

    // ---- REV-03 & REV-04: arredondamento de cobertura parcial + DRE com cobertura incompleta + cancelamento pós-preparo parcial (R$8 + R$2 + desconhecido = R$10 conhecido)
    const stepEdge = json(db, `SELECT row_to_json(s) FROM public.inventory_valuation_step(1000, 999, 999, -1, 0, 0) s`);
    ok(Number(stepEdge.covered_qty), 0, 'pool parcial com qty pequena nunca arredonda covered_qty para v_out');
    const ingA = mk('Insumo A R$8', 'unit');
    const ingB = mk('Insumo B R$2', 'unit');
    const ingC = mk('Insumo C Desc', 'unit');
    json(db, open(S1, ingA, { qty: 1000, known: true, total: 800 }));
    json(db, open(S1, ingB, { qty: 1000, known: true, total: 200 }));
    json(db, open(S1, ingC, { qty: 1000, known: false, total: null }));
    const partCat = { category: randomUUID(), product: randomUUID(), variant: randomUUID(), recipe: randomUUID(), slug: 'cat-part' };
    fixtureCatalog(db, { tenant: T, stores: [S1], ...partCat });
    sql(db, `INSERT INTO public.inventory_recipes(id,tenant_id,target_type,variant_id) VALUES(${q(partCat.recipe)},${q(T)},'variant',${q(partCat.variant)});
      INSERT INTO public.inventory_recipe_items(tenant_id,recipe_id,ingredient_id,quantity_milli,unit) VALUES
        (${q(T)},${q(partCat.recipe)},${q(ingA)},1000,'unit'),
        (${q(T)},${q(partCat.recipe)},${q(ingB)},1000,'unit'),
        (${q(T)},${q(partCat.recipe)},${q(ingC)},1000,'unit');`);
    const partCancelOrder = publicOrder(db, { tenant: T, store: S1, ...partCat });
    consume(S1, partCancelOrder.id);
    const partCons = json(db, `SELECT row_to_json(c) FROM public.order_inventory_consumptions c WHERE order_id=${q(partCancelOrder.id)}`);
    ok([Number(partCons.total_cost_cents), partCons.cost_coverage], [1000, 'partial'], 'R$8 + R$2 + desconhecido = R$10 parcela conhecida com cost_coverage=partial');
    sql(db, `UPDATE public.orders SET operational_status='canceled' WHERE id=${q(partCancelOrder.id)}`);
    // pedido ativo parcial adicional para validar cmvUncostedRevenueCents e cmvPartialOrdersCount no DRE
    json(db, move(S1, ingA, 'entry', 1000, 800));
    json(db, move(S1, ingB, 'entry', 1000, 200));
    json(db, move(S1, ingC, 'entry', 1000, null));
    const partActiveOrder = publicOrder(db, { tenant: T, store: S1, ...partCat });
    consume(S1, partActiveOrder.id);
    const dreRes = json(db, `SELECT public.get_dre_analytics(${q(T)},${q(S1)},now()-interval '1 day',now()+interval '1 day',(now() AT TIME ZONE 'UTC')::date - 1,(now() AT TIME ZONE 'UTC')::date + 1)`);
    ok(Number(dreRes.unrecoverableCancelledCmvCents), 1000, 'DRE preserva parcela conhecida (R$10) de cancelamento pós-preparo parcial');
    ok(Number(dreRes.unrecoverableCancelledCmvPartialCount), 1, 'DRE sinaliza contagem parcial de cancelamento pós-preparo');
    ok(Number(dreRes.cmvPartialOrdersCount) >= 1, true, 'DRE contabiliza pedidos ativos com CMV parcial');
    ok(Number(dreRes.cmvUncostedRevenueCents) > 0, true, 'DRE apura cmvUncostedRevenueCents para receita sem cobertura integral');

    // ---- RLS / ACL / segurança
    const newTables = ['inventory_ingredient_presentations', 'inventory_operation_requests', 'inventory_openings', 'inventory_count_sessions', 'inventory_count_items'];
    for (const t of newTables) {
      ok(sql(db, `SELECT relrowsecurity FROM pg_class WHERE oid='public.${t}'::regclass`), 't', `RLS ${t}`);
      ok(sql(db, `SELECT (has_table_privilege('anon','public.${t}','SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('authenticated','public.${t}','SELECT,INSERT,UPDATE,DELETE'))::text||'|'||has_table_privilege('service_role','public.${t}','SELECT,INSERT,UPDATE,DELETE')::text`), 'false|true', `ACL ${t}`);
      ok(sql(db, `SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename=${q(t)}`), '0', 'deny-by-default');
    }
    fails(db, `SET ROLE authenticated; SELECT count(*) FROM public.inventory_openings`, 'permission denied');
    ok(sql(db, `SET ROLE authenticated; SELECT count(*) FROM public.inventory_store_balances`).split('\n').pop(), '0', 'RLS isolates inventory_store_balances');
    fails(db, `SET ROLE anon; SELECT count(*) FROM public.inventory_count_items`, 'permission denied');
    ok(sql(db, `SET ROLE service_role; SELECT count(*) > 0 FROM public.inventory_openings`).split('\n').pop(), 't');
    const fnSigs = sql(db, `SELECT p.oid::regprocedure::text FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND (p.proname LIKE '%inventory%' OR p.proname IN ('get_dre_analytics')) ORDER BY 1`).split('\n');
    const publicApi = ['record_inventory_movement', 'open_inventory_stock', 'create_inventory_ingredient', 'correct_inventory_valuation', 'create_inventory_count_session', 'record_inventory_count_item', 'refresh_inventory_count_items', 'close_inventory_count_session', 'cancel_inventory_count_session', 'set_inventory_min_qty', 'upsert_inventory_presentation', 'apply_order_inventory_consumption', 'reverse_order_inventory_consumption', 'get_dre_analytics'];
    for (const sig of fnSigs) {
      const name = sig.split('(')[0].replace('public.', '');
      const row = sql(db, `SELECT has_function_privilege('anon',${q(sig)},'EXECUTE')::text||'|'||has_function_privilege('authenticated',${q(sig)},'EXECUTE')::text||'|'||has_function_privilege('service_role',${q(sig)},'EXECUTE')::text`);
      const [anon, auth, service] = row.split('|');
      ok([name, anon, auth], [name, 'false', 'false'], `no client execute: ${sig}`);
      if (publicApi.includes(name)) ok([name, service], [name, 'true'], `service execute: ${sig}`);
    }
    for (const name of ['inventory_post_movement', 'inventory_open_stock_internal', 'inventory_request_begin', 'inventory_request_finish']) {
      ok(sql(db, `SELECT has_function_privilege('service_role',p.oid,'EXECUTE')::text FROM pg_proc p WHERE proname=${q(name)}`), 'false', `internal ${name} not directly callable`);
    }
    ok(sql(db, `SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.prosecdef AND (p.proname LIKE '%inventory%') AND NOT EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig,'{}')) c WHERE c LIKE 'search_path=%')`), '0', 'search_path pinned');
    fails(db, `SET ROLE service_role; SELECT public.inventory_post_movement(${q(T)},${q(S1)},${q(FL)},'adjustment',1,'x',NULL,NULL,NULL,NULL,NULL,'manual',NULL,NULL,NULL,NULL,false,NULL)`, 'permission denied');
    // instalação limpa e upgrade convergem nas funções/tabelas de estoque
    const shape = (d) => sql(d, `SELECT string_agg(x,',' ORDER BY x) FROM (SELECT p.oid::regprocedure::text x FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname LIKE '%inventory%' UNION ALL SELECT 'T:'||c.relname||':'||c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r' AND c.relname LIKE '%inventory%') s`);
    // The historical upgrade is deliberately stopped at #64; advance it only
    // after the #64 assertions before comparing with the current clean schema.
    for (const file of files.slice(64)) sql('upgrade', fs.readFileSync(path.join(migrationsDir, file), 'utf8'));
    ok(shape('clean'), shape('upgrade'), 'clean install == upgrade (inventory schema)');
    console.log(JSON.stringify({ result: 'PASS', postgres: '17.11', migrations: files.length, checks }));
  } catch (e) {
    console.error(String(e.stderr || e.stack || e.message));
    process.exitCode = 1;
  } finally {
    stopDisposable(container);
  }
}
main();
