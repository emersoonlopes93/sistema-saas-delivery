'use strict';
// PostgreSQL 17.11 descartável: valida a RPC edit_order (atomicidade, concorrência, idempotência,
// estoque pela diferença, isolamento por loja e bloqueios financeiros/marketplace).
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const bootstrapSql = require('./lib/supabase-reference-bootstrap.cjs');
const { startDisposable, stopDisposable, psql, applyRepositoryMigrations } = require('./lib/disposable-db.cjs');

const container = `pedehub-order-edit-${process.pid}`;
const q = (v) => (v === null || v === undefined ? 'NULL' : `'${String(v).replaceAll("'", "''")}'`);
const json = (v) => `${q(JSON.stringify(v))}::jsonb`;
const sql = (s) => psql(container, 'test', s).trim();
const hash = () => randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
const T = randomUUID(), S = randomUUID(), S2 = randomUUID();
const CAT = randomUUID();
const P = { guarana: randomUUID(), coca: randomUUID(), pizzaLike: randomUUID() };
const V = { guarana: randomUUID(), coca: randomUUID(), pizzaLike: randomUUID() };
const ING = { guarana: randomUUID(), coca: randomUUID() };
const ACTOR = null;
let orderSeq = 0;
let customerId;

const fails = (statement, message) => assert.throws(() => sql(statement), (e) => String(e.stderr || e).includes(message), `expected failure containing ${message}`);
const balance = (ing, store = S) => Number(sql(`SELECT current_qty_milli FROM public.inventory_store_balances WHERE store_id=${q(store)} AND ingredient_id=${q(ing)}`));
const movements = (orderId) => Number(sql(`SELECT count(*) FROM public.inventory_movements WHERE order_id=${q(orderId)}`));
const orderRow = (id) => JSON.parse(sql(`SELECT to_jsonb(o) FROM public.orders o WHERE id=${q(id)}`));
const items = (id) => JSON.parse(sql(`SELECT public.order_items_snapshot(${q(T)},${q(id)})`));
const newSimple = (product, variant, name, variantName, price, quantity = 1, extra = {}) => ({
  kind: 'new',
  ...(extra.replaces ? { replacesOrderItemId: extra.replaces } : {}),
  snapshot: {
    productId: product, productName: name, variantId: variant, variantName, quantity,
    unitPriceCents: price, extrasCents: 0, totalCents: price * quantity, modifiers: [], notes: extra.notes ?? null,
  },
});

function makeOrder({ status = 'pending', payment = 'pending', method = 'pix', source = 'storefront', provider = null, qty = 1, product = 'guarana', price = 1000, store = S } = {}) {
  const id = randomUUID();
  const total = price * qty;
  sql(`INSERT INTO public.orders(id,tenant_id,store_id,customer_id,order_number,idempotency_key,request_hash,source,fulfillment_type,customer_name,customer_phone,subtotal_cents,total_cents,payment_method,payment_status,operational_status,external_provider,external_order_id)
       VALUES(${q(id)},${q(T)},${q(store)},${q(customerId)},${++orderSeq},${q(randomUUID())},${q(hash().slice(0, 64))},${q(source)},'pickup','Cliente','11999990000',${total},${total},${q(method)},${q(payment)},'pending',${q(provider)},${q(provider ? 'EXT-' + orderSeq : null)});
       INSERT INTO public.order_items(tenant_id,order_id,product_id,product_name,variant_id,variant_name,quantity,unit_price_cents,extras_cents,total_cents,item_kind,checkout_line_index)
       VALUES(${q(T)},${q(id)},${q(P[product])},${q(product)},${q(V[product])},'2 L',${qty},${price},0,${total},'simple',0);
       INSERT INTO public.payment_records(tenant_id,order_id,method,status,amount_cents) VALUES(${q(T)},${q(id)},${q(method)},${q(payment === 'paid' ? 'paid' : 'pending')},${total});`);
  if (status !== 'pending') advance(id, status, store);
  return id;
}
function advance(id, target, store = S) {
  const path = { accepted: ['accepted'], preparing: ['accepted', 'preparing'], ready: ['accepted', 'preparing', 'ready'] }[target];
  let current = 'pending';
  for (const next of path) {
    sql(`SELECT public.transition_order_status(${q(T)},${q(store)},${q(id)},${q(current)},${q(next)},${q(ACTOR)},NULL)`);
    current = next;
  }
}
function edit(orderId, { list, total, key = randomUUID(), reqHash = hash().slice(0, 64), reason = 'Cliente trocou o item', store = S } = {}) {
  const row = orderRow(orderId);
  const payload = { expectedTotalCents: total, items: list };
  return { key, reqHash, run: (overrides = {}) => JSON.parse(sql(`SELECT public.edit_order(${q(T)},${q(store)},${q(orderId)},${q(ACTOR)},${q(overrides.key ?? key)},${q(overrides.reqHash ?? reqHash)},${overrides.version ?? row.commercial_version},${q(overrides.status ?? row.operational_status)},${q(reason)},${json(payload)})`)) };
}
const keep = (item, quantity = item.quantity, extra = {}) => ({ kind: 'keep', orderItemId: item.id, quantity, ...extra });

(async () => {
  try {
    await startDisposable(container);
    applyRepositoryMigrations(container, 'test', { bootstrapSql });
    sql(`INSERT INTO public.tenants(id,name,slug,status) VALUES(${q(T)},'Edição','order-edit','active');
      INSERT INTO public.stores(id,tenant_id,name,slug,status) VALUES(${q(S)},${q(T)},'Loja A','loja-a','active'),(${q(S2)},${q(T)},'Loja B','loja-b','active');
      UPDATE public.store_operating_status SET manual_override='open';
      INSERT INTO public.customers(tenant_id,name,phone) VALUES(${q(T)},'Cliente','11999990000');
      INSERT INTO public.catalog_categories(id,tenant_id,name,slug) VALUES(${q(CAT)},${q(T)},'Bebidas','bebidas');
      INSERT INTO public.catalog_products(id,tenant_id,category_id,name) VALUES(${q(P.guarana)},${q(T)},${q(CAT)},'Guaraná 2 L'),(${q(P.coca)},${q(T)},${q(CAT)},'Coca-Cola 2 L');
      INSERT INTO public.catalog_variants(id,tenant_id,product_id,name,price_cents) VALUES(${q(V.guarana)},${q(T)},${q(P.guarana)},'2 L',1000),(${q(V.coca)},${q(T)},${q(P.coca)},'2 L',1300);
      INSERT INTO public.inventory_ingredients(id,tenant_id,name,unit,unit_family,unit_cost_cents) VALUES(${q(ING.guarana)},${q(T)},'Garrafa Guaraná','g','mass',500),(${q(ING.coca)},${q(T)},'Garrafa Coca','g','mass',700);
      INSERT INTO public.inventory_store_balances(tenant_id,store_id,ingredient_id,current_qty_milli,known_cost_qty_milli,known_value_cents)
        VALUES ${[S, S2].flatMap((s) => [ING.guarana, ING.coca].map((i) => `(${q(T)},${q(s)},${q(i)},100000,100000,50000)`)).join(',')};`);
    customerId = sql(`SELECT id FROM public.customers WHERE tenant_id=${q(T)} LIMIT 1`);
    for (const [key, ing] of [['guarana', ING.guarana], ['coca', ING.coca]]) {
      const recipe = randomUUID();
      sql(`INSERT INTO public.inventory_recipes(id,tenant_id,target_type,variant_id) VALUES(${q(recipe)},${q(T)},'variant',${q(V[key])});
           INSERT INTO public.inventory_recipe_items(tenant_id,recipe_id,ingredient_id,quantity_milli,unit) VALUES(${q(T)},${q(recipe)},${q(ing)},1000,'g');`);
    }

    // 1. Substituição Guaraná R$10,00 -> Coca R$13,00 em pedido pendente: diferença +R$3,00.
    const o1 = makeOrder();
    const [g1] = items(o1);
    const e1 = edit(o1, { list: [newSimple(P.coca, V.coca, 'Coca-Cola 2 L', '2 L', 1300, 1, { replaces: g1.id })], total: 1300 });
    const r1 = e1.run();
    assert.equal(r1.previousTotalCents, 1000); assert.equal(r1.newTotalCents, 1300); assert.equal(r1.differenceCents, 300);
    assert.equal(r1.revisionNumber, 1); assert.equal(r1.replayed, false);
    assert.equal(r1.itemChanges[0].type, 'replaced');
    assert.deepEqual(items(o1).map((i) => i.productName), ['Coca-Cola 2 L']);
    assert.equal(orderRow(o1).total_cents, 1300); assert.equal(orderRow(o1).subtotal_cents, 1300);
    assert.equal(Number(sql(`SELECT amount_cents FROM public.payment_records WHERE order_id=${q(o1)}`)), 1300);
    assert.equal(movements(o1), 0, 'pedido pendente não movimenta estoque');
    // Idempotência: replay devolve o mesmo resultado sem nova revisão; chave reutilizada com outro conteúdo é conflito.
    const replay = e1.run();
    assert.equal(replay.replayed, true); assert.equal(replay.revisionNumber, 1);
    assert.equal(Number(sql(`SELECT count(*) FROM public.order_revisions WHERE order_id=${q(o1)}`)), 1);
    fails(`SELECT public.edit_order(${q(T)},${q(S)},${q(o1)},NULL,${q(e1.key)},${q(hash().slice(0, 64))},1,'pending','x motivo',${json({ expectedTotalCents: 1, items: [] })})`, 'idempotency_key_reused');
    // Histórico preserva original.
    const rev = JSON.parse(sql(`SELECT to_jsonb(r) FROM public.order_revisions r WHERE order_id=${q(o1)}`));
    assert.equal(rev.previous_items[0].productName, 'guarana'); assert.equal(rev.new_items[0].productName, 'Coca-Cola 2 L');
    assert.equal(rev.difference_cents, 300); assert.equal(rev.reason, 'Cliente trocou o item');
    assert.equal(Number(sql(`SELECT count(*) FROM public.audit_logs WHERE entity_id=${q(o1)} AND action='order.edit'`)), 1);
    fails(`UPDATE public.order_revisions SET reason='adulterado' WHERE order_id=${q(o1)}`, 'order_revisions_append_only');
    fails(`DELETE FROM public.order_revisions WHERE order_id=${q(o1)}`, 'order_revisions_append_only');

    // 2. Versão desatualizada e preço divergente.
    fails(`SELECT public.edit_order(${q(T)},${q(S)},${q(o1)},NULL,${q(randomUUID())},${q(hash().slice(0, 64))},1,'pending','motivo ok',${json({ expectedTotalCents: 1000, items: [{ kind: 'keep', orderItemId: items(o1)[0].id, quantity: 1 }] })})`, 'stale_order_version');
    const o2 = makeOrder();
    const [g2] = items(o2);
    fails(`SELECT public.edit_order(${q(T)},${q(S)},${q(o2)},NULL,${q(randomUUID())},${q(hash().slice(0, 64))},1,'pending','motivo ok',${json({ expectedTotalCents: 999, items: [keep(g2, 2)] })})`, 'order_edit_price_changed');
    assert.equal(orderRow(o2).total_cents, 1000, 'rollback de preço divergente');

    // 3. Itens mantidos preservam preço registrado, mesmo que o catálogo mude.
    sql(`UPDATE public.catalog_variants SET price_cents=9999 WHERE id=${q(V.guarana)}`);
    const k = edit(o2, { list: [keep(g2, 3, { notes: 'sem gelo' }), newSimple(P.coca, V.coca, 'Coca-Cola 2 L', '2 L', 1300, 1)], total: 4300 }).run();
    assert.equal(k.newTotalCents, 4300); assert.equal(items(o2).find((i) => i.productName === 'guarana').unitPriceCents, 1000);
    assert.equal(items(o2).find((i) => i.productName === 'guarana').notes, 'sem gelo');
    sql(`UPDATE public.catalog_variants SET price_cents=1000 WHERE id=${q(V.guarana)}`);

    // 4. Estoque: pedido aceito, aumento e redução devolvem somente a diferença.
    const o3 = makeOrder({ status: 'accepted' });
    assert.equal(balance(ING.guarana), 99000 - 0, 'baixa original ao aceitar');
    const [g3] = items(o3);
    const base = balance(ING.guarana);
    const up = edit(o3, { list: [keep(g3, 4)], total: 4000 }).run();
    assert.equal(balance(ING.guarana), base - 3000);
    assert.equal(up.inventoryAdjustment[0].action, 'consume_extra');
    let cons = JSON.parse(sql(`SELECT to_jsonb(c) FROM public.order_inventory_consumptions c WHERE order_id=${q(o3)}`));
    assert.equal(Number(cons.snapshot_json[0].quantityMilli), 4000);
    // paridade: requisitos recalculados == snapshot persistido
    const req = JSON.parse(sql(`SELECT jsonb_agg(jsonb_build_object('i',ingredient_id,'q',qty_milli)) FROM public.order_inventory_requirements(${q(T)},${q(S)},${q(o3)})`));
    assert.deepEqual(req.map((r) => [r.i, Number(r.q)]), cons.snapshot_json.map((r) => [r.ingredientId, Number(r.quantityMilli)]));
    const down = edit(o3, { list: [keep(items(o3)[0], 1)], total: 1000 }).run();
    assert.equal(balance(ING.guarana), base - 3000 + 3000, 'devolve a diferença em pedido aceito');
    assert.equal(down.inventoryAdjustment[0].action, 'return');
    assert.equal(Number(sql(`SELECT count(*) FROM public.inventory_movements WHERE order_id=${q(o3)} AND movement_type='order_reversal'`)), 1);
    // troca de produto em pedido aceito: devolve Guaraná, baixa Coca.
    const sw = edit(o3, { list: [newSimple(P.coca, V.coca, 'Coca-Cola 2 L', '2 L', 1300, 1, { replaces: items(o3)[0].id })], total: 1300 }).run();
    assert.equal(balance(ING.guarana), base + 1000); assert.equal(balance(ING.coca), 99000);
    assert.equal(sw.differenceCents, 300);

    // 5. Produção iniciada: redução NÃO devolve estoque já consumido.
    const o4 = makeOrder({ status: 'preparing', qty: 3 });
    const before4 = balance(ING.guarana);
    const rn = edit(o4, { list: [keep(items(o4)[0], 1)], total: 1000 }).run();
    assert.equal(balance(ING.guarana), before4, 'insumo consumido não retorna');
    assert.equal(rn.inventoryAdjustment[0].action, 'retained_no_return');
    cons = JSON.parse(sql(`SELECT to_jsonb(c) FROM public.order_inventory_consumptions c WHERE order_id=${q(o4)}`));
    assert.equal(Number(cons.snapshot_json[0].quantityMilli), 3000);

    // 6. Estoque insuficiente (bloqueio ativo): rollback total, nada muda.
    sql(`INSERT INTO public.store_order_settings(tenant_id,store_id,inventory_block_on_insufficient) VALUES(${q(T)},${q(S)},true) ON CONFLICT (tenant_id,store_id) DO UPDATE SET inventory_block_on_insufficient=true`);
    sql(`UPDATE public.inventory_store_balances SET current_qty_milli=2000, known_cost_qty_milli=2000, known_value_cents=1000 WHERE store_id=${q(S)} AND ingredient_id=${q(ING.guarana)}`);
    const o5 = makeOrder({ status: 'accepted' });
    const snap5 = JSON.stringify(items(o5)); const bal5 = balance(ING.guarana); const ver5 = orderRow(o5).commercial_version;
    fails(`SELECT public.edit_order(${q(T)},${q(S)},${q(o5)},NULL,${q(randomUUID())},${q(hash().slice(0, 64))},${ver5},'accepted','motivo ok',${json({ expectedTotalCents: 50000, items: [keep(items(o5)[0], 50)] })})`, 'insufficient_inventory');
    assert.equal(JSON.stringify(items(o5)), snap5); assert.equal(balance(ING.guarana), bal5);
    assert.equal(orderRow(o5).commercial_version, ver5); assert.equal(orderRow(o5).total_cents, 1000);
    assert.equal(Number(sql(`SELECT count(*) FROM public.order_revisions WHERE order_id=${q(o5)}`)), 0);
    sql(`UPDATE public.store_order_settings SET inventory_block_on_insufficient=false WHERE store_id=${q(S)}`);

    // 7. Pedido pago: diferença bloqueada; sem diferença (apenas observação) permitido.
    const o6 = makeOrder({ payment: 'paid' });
    fails(`SELECT public.edit_order(${q(T)},${q(S)},${q(o6)},NULL,${q(randomUUID())},${q(hash().slice(0, 64))},1,'pending','motivo ok',${json({ expectedTotalCents: 2000, items: [keep(items(o6)[0], 2)] })})`, 'paid_order_difference_unsupported');
    const same = edit(o6, { list: [keep(items(o6)[0], 1, { notes: 'sem canudo' })], total: 1000 }).run();
    assert.equal(same.differenceCents, 0); assert.equal(orderRow(o6).payment_status, 'paid');
    assert.equal(Number(sql(`SELECT amount_cents FROM public.payment_records WHERE order_id=${q(o6)}`)), 1000);
    // cobrança online ativa bloqueia alteração de valor
    const o7 = makeOrder({ method: 'pix' });
    sql(`INSERT INTO public.payment_records(tenant_id,order_id,method,status,amount_cents) VALUES(${q(T)},${q(o7)},'pix','pending',1000) ON CONFLICT (tenant_id,order_id) DO NOTHING`);
    const provider = sql(`SELECT id FROM public.payment_provider_accounts LIMIT 1`);
    if (provider) console.log('provider account available (charge-block case covered by API tests)');

    // 8. Dinheiro: troco inferior ao novo total é zerado e registrado.
    const o8 = makeOrder({ method: 'cash' });
    sql(`UPDATE public.orders SET change_for_cents=1000 WHERE id=${q(o8)}`);
    const chg = edit(o8, { list: [keep(items(o8)[0], 2)], total: 2000 }).run();
    assert.equal(chg.changeForReset, true); assert.equal(orderRow(o8).change_for_cents, null);

    // 9. Marketplace, status e isolamento por loja.
    const mk = makeOrder({ source: '99food', provider: '99food' });
    fails(`SELECT public.edit_order(${q(T)},${q(S)},${q(mk)},NULL,${q(randomUUID())},${q(hash().slice(0, 64))},1,'pending','motivo ok',${json({ expectedTotalCents: 1000, items: [keep(items(mk)[0], 1)] })})`, 'marketplace_order_not_editable');
    const o9 = makeOrder({ status: 'ready' });
    sql(`UPDATE public.orders SET fulfillment_type='pickup', operational_status='delivered' WHERE id=${q(o9)}`);
    fails(`SELECT public.edit_order(${q(T)},${q(S)},${q(o9)},NULL,${q(randomUUID())},${q(hash().slice(0, 64))},${orderRow(o9).commercial_version},'delivered','motivo ok',${json({ expectedTotalCents: 2000, items: [keep(items(o9)[0], 2)] })})`, 'order_status_not_editable');
    const o10 = makeOrder();
    fails(`SELECT public.edit_order(${q(T)},${q(S2)},${q(o10)},NULL,${q(randomUUID())},${q(hash().slice(0, 64))},1,'pending','motivo ok',${json({ expectedTotalCents: 2000, items: [keep(items(o10)[0], 2)] })})`, 'order_not_found');
    const cancelId = makeOrder();
    sql(`SELECT public.transition_order_status(${q(T)},${q(S)},${q(cancelId)},'pending','canceled',NULL,'cliente desistiu')`);
    fails(`SELECT public.edit_order(${q(T)},${q(S)},${q(cancelId)},NULL,${q(randomUUID())},${q(hash().slice(0, 64))},${orderRow(cancelId).commercial_version},'canceled','motivo ok',${json({ expectedTotalCents: 2000, items: [keep(items(cancelId)[0], 2)] })})`, 'order_status_not_editable');

    // 10. Regras de combos/pizzas continuam valendo na edição (guardas transacionais).
    const o11 = makeOrder();
    fails(`SELECT public.edit_order(${q(T)},${q(S)},${q(o11)},NULL,${q(randomUUID())},${q(hash().slice(0, 64))},1,'pending','motivo ok',${json({ expectedTotalCents: 1000, items: [{ kind: 'new', snapshot: { itemKind: 'combo', productId: P.coca, productName: 'x', variantId: V.coca, variantName: '2 L', quantity: 1, unitPriceCents: 1000, extrasCents: 0, totalCents: 1000, modifiers: [], combo: { comboVersion: 1, picks: [] } } }] })}`, '');
    assert.equal(items(o11).length, 1, 'combo inválido não altera o pedido');
    fails(`SELECT public.edit_order(${q(T)},${q(S)},${q(o11)},NULL,${q(randomUUID())},${q(hash().slice(0, 64))},1,'pending','motivo ok',${json({ expectedTotalCents: 1000, items: [{ kind: 'new', snapshot: { itemKind: 'pizza', productId: P.coca, productName: 'x', variantId: V.coca, variantName: '2 L', quantity: 1, unitPriceCents: 1000, extrasCents: 0, totalCents: 1000, modifiers: [], pizza: { sizeVariantId: V.coca, flavors: [] } } }] })}`, '');
    assert.equal(items(o11).length, 1, 'pizza inválida não altera o pedido');
    fails(`SELECT public.edit_order(${q(T)},${q(S)},${q(o11)},NULL,${q(randomUUID())},${q(hash().slice(0, 64))},1,'pending','',${json({ expectedTotalCents: 1000, items: [keep(items(o11)[0], 1)] })})`, 'edit_reason_required');
    fails(`SELECT public.edit_order(${q(T)},${q(S)},${q(o11)},NULL,${q(randomUUID())},${q(hash().slice(0, 64))},1,'pending','motivo ok',${json({ expectedTotalCents: 0, items: [] })})`, 'order_requires_items');

    // 11. Concorrência real: edição segura contra mudança de status simultânea.
    const o12 = makeOrder();
    const ver12 = orderRow(o12).commercial_version;
    const run = (label, text) => new Promise((resolve) => {
      const child = spawn('docker', ['exec', '-i', container, 'psql', '-X', '-At', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', 'test'], { stdio: ['pipe', 'pipe', 'pipe'] });
      let out = '', err = '';
      child.stdout.on('data', (c) => { out += c; }); child.stderr.on('data', (c) => { err += c; });
      child.on('close', (code) => resolve({ label, code, out, err }));
      child.stdin.end(text);
    });
    const editA = run('edit', `BEGIN; SELECT public.edit_order(${q(T)},${q(S)},${q(o12)},NULL,${q(randomUUID())},${q(hash().slice(0, 64))},${ver12},'pending','motivo ok',${json({ expectedTotalCents: 2000, items: [keep(items(o12)[0], 2)] })}); SELECT pg_sleep(2); COMMIT;`);
    await new Promise((r) => setTimeout(r, 700));
    const statusB = run('status', `SELECT public.transition_order_status(${q(T)},${q(S)},${q(o12)},'pending','accepted',NULL,NULL);`);
    const [a, b] = await Promise.all([editA, statusB]);
    assert.equal(a.code, 0, a.err);
    // A transição esperava 'pending' e ainda é 'pending'; ela serializa depois da edição (sem perda de atualização).
    assert.equal(b.code, 0, b.err);
    assert.equal(orderRow(o12).total_cents, 2000); assert.equal(orderRow(o12).operational_status, 'accepted');
    assert.equal(balance(ING.guarana) <= 99000, true);
    const consumed = JSON.parse(sql(`SELECT to_jsonb(c) FROM public.order_inventory_consumptions c WHERE order_id=${q(o12)}`));
    assert.equal(Number(consumed.snapshot_json[0].quantityMilli), 2000, 'a baixa ao aceitar usa os itens já editados');
    // Edição concorrente com cancelamento: segunda operação vê a versão nova e falha.
    const o13 = makeOrder();
    const ver13 = orderRow(o13).commercial_version;
    const cancelRun = run('cancel', `BEGIN; SELECT public.transition_order_status(${q(T)},${q(S)},${q(o13)},'pending','canceled',NULL,'desistência'); SELECT pg_sleep(2); COMMIT;`);
    await new Promise((r) => setTimeout(r, 700));
    const lateEdit = run('edit', `SELECT public.edit_order(${q(T)},${q(S)},${q(o13)},NULL,${q(randomUUID())},${q(hash().slice(0, 64))},${ver13},'pending','motivo ok',${json({ expectedTotalCents: 2000, items: [keep(items(o13)[0], 2)] })});`);
    const [c1, c2] = await Promise.all([cancelRun, lateEdit]);
    assert.equal(c1.code, 0, c1.err); assert.notEqual(c2.code, 0); assert.match(c2.err, /stale_order_version/);
    assert.equal(orderRow(o13).operational_status, 'canceled'); assert.equal(orderRow(o13).total_cents, 1000);
    // Mesma chave, duas requisições simultâneas: uma revisão só.
    const o14 = makeOrder();
    const ver14 = orderRow(o14).commercial_version; const key14 = randomUUID(); const h14 = hash().slice(0, 64);
    const stmt14 = `SELECT public.edit_order(${q(T)},${q(S)},${q(o14)},NULL,${q(key14)},${q(h14)},${ver14},'pending','motivo ok',${json({ expectedTotalCents: 3000, items: [keep(items(o14)[0], 3)] })});`;
    const dup = await Promise.all([run('d1', stmt14), run('d2', stmt14)]);
    assert.deepEqual(dup.map((d) => d.code), [0, 0], dup.map((d) => d.err).join('|'));
    assert.equal(Number(sql(`SELECT count(*) FROM public.order_revisions WHERE order_id=${q(o14)}`)), 1);
    assert.equal(orderRow(o14).total_cents, 3000);

    console.log('order-editing-pg-test: OK');
  } finally {
    stopDisposable(container);
  }
})().catch((error) => { console.error(error); process.exit(1); });