'use strict';
// PostgreSQL 17.11 descartável: valida edit_order, find_order_edit_replay, proveniência histórica de estoque,
// separação consumo ativo vs retido (CMV), combos e pizzas fracionadas válidas, corrida com Pix/caixa e ACL.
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
const T = randomUUID(), T2 = randomUUID(), S = randomUUID(), S2 = randomUUID(), ACTOR = randomUUID();
const CAT = randomUUID();
const P = { guarana: randomUUID(), coca: randomUUID(), partial: randomUUID() };
const V = { guarana: randomUUID(), coca: randomUUID(), partial: randomUUID() };
const ING = { guarana: randomUUID(), coca: randomUUID(), dough: randomUUID(), cheese: randomUUID(), partial: randomUUID() };
const REC = { guarana: randomUUID(), coca: randomUUID(), partial: randomUUID() };
let orderSeq = 0;
let customerId;

const fails = (statement, message) =>
  assert.throws(() => sql(statement), (e) => String(e.stderr || e).includes(message), `expected failure containing ${message}`);
const balance = (ing, store = S) =>
  Number(sql(`SELECT current_qty_milli FROM public.inventory_store_balances WHERE store_id=${q(store)} AND ingredient_id=${q(ing)}`));
const movements = (orderId) => Number(sql(`SELECT count(*) FROM public.inventory_movements WHERE order_id=${q(orderId)}`));
const orderRow = (id) => JSON.parse(sql(`SELECT to_jsonb(o) FROM public.orders o WHERE id=${q(id)}`));
const items = (id) => JSON.parse(sql(`SELECT public.order_items_snapshot(${q(T)},${q(id)})`));
const newSimple = (product, variant, name, variantName, price, quantity = 1, extra = {}) => ({
  kind: 'new',
  ...(extra.replaces ? { replacesOrderItemId: extra.replaces } : {}),
  snapshot: {
    productId: product,
    productName: name,
    variantId: variant,
    variantName,
    quantity,
    unitPriceCents: price,
    extrasCents: 0,
    totalCents: price * quantity,
    modifiers: [],
    notes: extra.notes ?? null,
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
  return {
    key,
    reqHash,
    run: (overrides = {}) =>
      JSON.parse(
        sql(
          `SELECT public.edit_order(${q(T)},${q(store)},${q(orderId)},${q(ACTOR)},${q(overrides.key ?? key)},${q(overrides.reqHash ?? reqHash)},${overrides.version ?? row.commercial_version},${q(overrides.status ?? row.operational_status)},${q(reason)},${json(payload)})`,
        ),
      ),
  };
}
const keep = (item, quantity = item.quantity, extra = {}) => ({ kind: 'keep', orderItemId: item.id, quantity, ...extra });

(async () => {
  try {
    await startDisposable(container);
    const applied = applyRepositoryMigrations(container, 'test', { bootstrapSql: bootstrapSql + '\nCREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;' });
    assert.ok(applied >= 98, `Expected >= 98 migrations, applied ${applied}`);

    sql(`INSERT INTO auth.users(id,email) VALUES(${q(ACTOR)},'gestor@pedehub.local'); INSERT INTO public.profiles(id,email,full_name) VALUES(${q(ACTOR)},'gestor@pedehub.local','Gestor Teste') ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.tenants(id,name,slug,status) VALUES(${q(T)},'Edição','order-edit','active'),(${q(T2)},'Outro','other-tenant','active');
      INSERT INTO public.stores(id,tenant_id,name,slug,status) VALUES(${q(S)},${q(T)},'Loja A','loja-a','active'),(${q(S2)},${q(T)},'Loja B','loja-b','active');
      UPDATE public.store_operating_status SET manual_override='open';
      INSERT INTO public.customers(tenant_id,name,phone) VALUES(${q(T)},'Cliente','11999990000');
      INSERT INTO public.catalog_categories(id,tenant_id,name,slug,active) VALUES(${q(CAT)},${q(T)},'Bebidas','bebidas',true);
      INSERT INTO public.catalog_products(id,tenant_id,category_id,name,status) VALUES
        (${q(P.guarana)},${q(T)},${q(CAT)},'Guaraná 2 L','active'),
        (${q(P.coca)},${q(T)},${q(CAT)},'Coca-Cola 2 L','active'),
        (${q(P.partial)},${q(T)},${q(CAT)},'Sobremesa Especial','active');
      INSERT INTO public.catalog_variants(id,tenant_id,product_id,name,price_cents,active) VALUES
        (${q(V.guarana)},${q(T)},${q(P.guarana)},'2 L',1000,true),
        (${q(V.coca)},${q(T)},${q(P.coca)},'2 L',1300,true),
        (${q(V.partial)},${q(T)},${q(P.partial)},'Única',1500,true);
      INSERT INTO public.catalog_store_variants(tenant_id,store_id,product_id,variant_id,available) VALUES
        (${q(T)},${q(S)},${q(P.guarana)},${q(V.guarana)},true),
        (${q(T)},${q(S)},${q(P.coca)},${q(V.coca)},true),
        (${q(T)},${q(S)},${q(P.partial)},${q(V.partial)},true)
      ON CONFLICT (tenant_id,store_id,variant_id) DO UPDATE SET available=true;
      INSERT INTO public.inventory_ingredients(id,tenant_id,name,unit,unit_family,unit_cost_cents) VALUES
        (${q(ING.guarana)},${q(T)},'Garrafa Guaraná','g','mass',500),
        (${q(ING.coca)},${q(T)},'Garrafa Coca','g','mass',700),
        (${q(ING.dough)},${q(T)},'Massa Pizza','g','mass',400),
        (${q(ING.cheese)},${q(T)},'Muçarela','g','mass',800),
        (${q(ING.partial)},${q(T)},'Calda Parcial','g','mass',600);
      INSERT INTO public.inventory_store_balances(tenant_id,store_id,ingredient_id,current_qty_milli,known_cost_qty_milli,known_value_cents)
        VALUES ${[S, S2].flatMap((s) => [ING.guarana, ING.coca, ING.dough, ING.cheese].map((i) => `(${q(T)},${q(s)},${q(i)},100000,100000,50000)`)).join(',')},
               (${q(T)},${q(S)},${q(ING.partial)},10000,4000,2400);`);
    customerId = sql(`SELECT id FROM public.customers WHERE tenant_id=${q(T)} LIMIT 1`);
    for (const [key, ing] of [['guarana', ING.guarana], ['coca', ING.coca]]) {
      sql(`INSERT INTO public.inventory_recipes(id,tenant_id,target_type,variant_id) VALUES(${q(REC[key])},${q(T)},'variant',${q(V[key])});
           INSERT INTO public.inventory_recipe_items(tenant_id,recipe_id,ingredient_id,quantity_milli,unit) VALUES(${q(T)},${q(REC[key])},${q(ing)},1000,'g');`);
    }

    // 1. Substituição Guaraná R$10 -> Coca R$13 (+R$3) + replay via find_order_edit_replay.
    const o1 = makeOrder();
    const [g1] = items(o1);
    const e1 = edit(o1, { list: [newSimple(P.coca, V.coca, 'Coca-Cola 2 L', '2 L', 1300, 1, { replaces: g1.id })], total: 1300 });
    const r1 = e1.run();
    assert.equal(r1.previousTotalCents, 1000);
    assert.equal(r1.newTotalCents, 1300);
    assert.equal(r1.differenceCents, 300);
    assert.equal(r1.revisionNumber, 1);
    assert.equal(r1.replayed, false);
    assert.equal(r1.itemChanges[0].type, 'replaced');
    assert.deepEqual(items(o1).map((i) => i.productName), ['Coca-Cola 2 L']);
    assert.equal(movements(o1), 0, 'pedido pendente não movimenta estoque');

    // Replay direto na RPC find_order_edit_replay (mesmo após o item substituído não existir mais!)
    const foundReplay = JSON.parse(sql(`SELECT public.find_order_edit_replay(${q(T)},${q(S)},${q(o1)},${q(e1.key)},${q(e1.reqHash)})`));
    assert.equal(foundReplay.replayed, true);
    assert.equal(foundReplay.revisionNumber, 1);
    assert.equal(foundReplay.newTotalCents, 1300);
    assert.equal(sql(`SELECT COALESCE(public.find_order_edit_replay(${q(T)},${q(S2)},${q(o1)},${q(e1.key)},${q(e1.reqHash)})::text,'NULL')`), 'NULL', 'isolamento por loja no replay');
    assert.equal(sql(`SELECT COALESCE(public.find_order_edit_replay(${q(T2)},${q(S)},${q(o1)},${q(e1.key)},${q(e1.reqHash)})::text,'NULL')`), 'NULL', 'isolamento por tenant no replay');
    fails(`SELECT public.find_order_edit_replay(${q(T)},${q(S)},${q(o1)},${q(e1.key)},${q(hash().slice(0, 64))})`, 'idempotency_key_reused');

    const replay = e1.run();
    assert.equal(replay.replayed, true);
    assert.equal(Number(sql(`SELECT count(*) FROM public.order_revisions WHERE order_id=${q(o1)}`)), 1);
    fails(`UPDATE public.order_revisions SET reason='adulterado' WHERE order_id=${q(o1)}`, 'order_revisions_append_only');
    fails(`DELETE FROM public.order_revisions WHERE order_id=${q(o1)}`, 'order_revisions_append_only');

    // 2. Versão desatualizada, preço divergente e preservação de preço de itens mantidos.
    fails(`SELECT public.edit_order(${q(T)},${q(S)},${q(o1)},${q(ACTOR)},${q(randomUUID())},${q(hash().slice(0, 64))},1,'pending','motivo ok',${json({ expectedTotalCents: 1300, items: [{ kind: 'keep', orderItemId: items(o1)[0].id, quantity: 1 }] })})`, 'stale_order_version');
    const o2 = makeOrder();
    const [g2] = items(o2);
    fails(`SELECT public.edit_order(${q(T)},${q(S)},${q(o2)},${q(ACTOR)},${q(randomUUID())},${q(hash().slice(0, 64))},1,'pending','motivo ok',${json({ expectedTotalCents: 999, items: [keep(g2, 2)] })})`, 'order_edit_price_changed');
    sql(`UPDATE public.catalog_variants SET price_cents=9999 WHERE id=${q(V.guarana)}`);
    const k = edit(o2, { list: [keep(g2, 3, { notes: 'sem gelo' }), newSimple(P.coca, V.coca, 'Coca-Cola 2 L', '2 L', 1300, 1)], total: 4300 }).run();
    assert.equal(k.newTotalCents, 4300);
    assert.equal(items(o2).find((i) => i.productName === 'guarana').unitPriceCents, 1000);
    sql(`UPDATE public.catalog_variants SET price_cents=1000 WHERE id=${q(V.guarana)}`);

    // 3. Estoque em pedido aceito: aumento, redução e troca pela diferença exata.
    const o3 = makeOrder({ status: 'accepted' });
    const base = balance(ING.guarana);
    const up = edit(o3, { list: [keep(items(o3)[0], 4)], total: 4000 }).run();
    assert.equal(balance(ING.guarana), base - 3000);
    assert.equal(up.inventoryAdjustment[0].action, 'consume_extra');
    const down = edit(o3, { list: [keep(items(o3)[0], 1)], total: 1000 }).run();
    assert.equal(balance(ING.guarana), base);
    assert.equal(down.inventoryAdjustment[0].action, 'return');
    const sw = edit(o3, { list: [newSimple(P.coca, V.coca, 'Coca-Cola 2 L', '2 L', 1300, 1, { replaces: items(o3)[0].id })], total: 1300 }).run();
    assert.equal(balance(ING.guarana), base + 1000);
    assert.equal(balance(ING.coca), 99000);
    assert.equal(sw.differenceCents, 300);
    // 4. P0 — Ficha técnica alterada APÓS o aceite:
    //    (a) edição apenas de observação NÃO altera estoque, movimentos, snapshot nem CMV;
    //    (b) incluir outro item preserva a receita congelada do item mantido;
    //    (c) remover o item mantido devolve o insumo HISTÓRICO consumido no aceite (não a ficha nova).
    const oFreeze = makeOrder({ status: 'accepted', qty: 2 });
    const gFreezeBefore = balance(ING.guarana);
    const cFreezeBefore = balance(ING.coca);
    const consFreezeBefore = sql(`SELECT snapshot_json::text || '|' || total_cost_cents || '|' || cost_coverage FROM public.order_inventory_consumptions WHERE order_id=${q(oFreeze)}`);
    const movFreezeBefore = movements(oFreeze);

    // Muda ficha técnica do Guaraná no catálogo para 5000g de Coca!
    sql(`UPDATE public.inventory_recipe_items SET ingredient_id=${q(ING.coca)}, quantity_milli=5000 WHERE recipe_id=${q(REC.guarana)}`);

    // (a) Edição apenas de observação no Guaraná mantido -> ZERO impacto em estoque/CMV!
    edit(oFreeze, { list: [keep(items(oFreeze)[0], 2, { notes: 'Entregar com guardanapo' })], total: 2000 }).run();
    assert.equal(balance(ING.guarana), gFreezeBefore, 'notes-only não toca saldo antigo');
    assert.equal(balance(ING.coca), cFreezeBefore, 'notes-only não consome ficha nova');
    assert.equal(movements(oFreeze), movFreezeBefore, 'notes-only não gera movimentos');
    assert.equal(
      sql(`SELECT snapshot_json::text || '|' || total_cost_cents || '|' || cost_coverage FROM public.order_inventory_consumptions WHERE order_id=${q(oFreeze)}`),
      consFreezeBefore,
      'notes-only preserva snapshot e CMV idênticos',
    );

    // (b) Adiciona 1x Coca mantendo os 2x Guaraná intactos -> consome apenas 1000g de Coca (NÃO 5000g*2 da ficha nova do Guaraná!).
    edit(oFreeze, {
      list: [keep(items(oFreeze)[0], 2, { notes: 'Entregar com guardanapo' }), newSimple(P.coca, V.coca, 'Coca-Cola 2 L', '2 L', 1300, 1)],
      total: 3300,
    }).run();
    assert.equal(balance(ING.guarana), gFreezeBefore, 'item mantido congela baixa original');
    assert.equal(balance(ING.coca), cFreezeBefore - 1000, 'consome apenas o novo item adicionado');

    // (c) Remove o Guaraná em 'accepted' -> devolve os 2000g históricos de ING.guarana (e NÃO ING.coca!).
    const cocaItem = items(oFreeze).find((i) => i.productName === 'Coca-Cola 2 L');
    edit(oFreeze, { list: [keep(cocaItem, 1)], total: 1300 }).run();
    assert.equal(balance(ING.guarana), gFreezeBefore + 2000, 'devolve exatamente o insumo histórico consumido no aceite');
    assert.equal(balance(ING.coca), cFreezeBefore - 1000, 'não devolve insumo da ficha nova');

    // Restaura ficha técnica original do Guaraná.
    sql(`UPDATE public.inventory_recipe_items SET ingredient_id=${q(ING.guarana)}, quantity_milli=1000 WHERE recipe_id=${q(REC.guarana)}`);

    // 5. P0 — Preparo/pronto: redução separa ativo vs retido, nova inclusão NÃO usa retido como crédito,
    //    e reversão posterior devolve apenas o consumo ativo preservando CMV irrecuperável!
    const oPrep = makeOrder({ status: 'preparing', qty: 3 }); // consumiu 3000g (custo 1500)
    const balPrep0 = balance(ING.guarana);
    // Reduz 3 -> 1 em preparing: 0 devolvido, ativo=1000g (500), retido=2000g (1000), CMV total=1500.
    const rPrep1 = edit(oPrep, { list: [keep(items(oPrep)[0], 1)], total: 1000 }).run();
    assert.equal(balance(ING.guarana), balPrep0, 'insumo consumido em preparo não retorna');
    assert.equal(rPrep1.inventoryAdjustment[0].action, 'retained_no_return');
    let consPrep = JSON.parse(sql(`SELECT to_jsonb(c) FROM public.order_inventory_consumptions c WHERE order_id=${q(oPrep)}`));
    assert.equal(Number(consPrep.snapshot_json[0].quantityMilli), 1000, 'consumo ativo caiu para 1000g');
    assert.equal(Number(consPrep.retained_snapshot_json[0].quantityMilli), 2000, 'consumo retido registrou 2000g');
    assert.equal(Number(consPrep.total_cost_cents), 1500, 'CMV total preserva ativo + retido');

    // Nova inclusão 1 -> 2 em preparing: DEVE consumir +1000g novos do estoque (NÃO reutiliza crédito retido!).
    const rPrep2 = edit(oPrep, { list: [keep(items(oPrep)[0], 2)], total: 2000 }).run();
    assert.equal(balance(ING.guarana), balPrep0 - 1000, 'reinclusão em preparo consome estoque novo');
    assert.equal(rPrep2.inventoryAdjustment[0].action, 'consume_extra');
    consPrep = JSON.parse(sql(`SELECT to_jsonb(c) FROM public.order_inventory_consumptions c WHERE order_id=${q(oPrep)}`));
    assert.equal(Number(consPrep.snapshot_json[0].quantityMilli), 2000, 'ativo agora 2000g');
    assert.equal(Number(consPrep.retained_snapshot_json[0].quantityMilli), 2000, 'retido permanece 2000g');
    assert.equal(Number(consPrep.total_cost_cents), 2000, 'CMV total = 4 unidades efetivamente saídas do estoque');

    // Se ocorrer reversão explícita após retenção, apenas os 2000g ativos voltam ao saldo; os 2000g retidos ficam irrecuperáveis!
    sql(`SELECT public.reverse_order_inventory_consumption(${q(T)},${q(S)},${q(oPrep)},${q(ACTOR)},'Teste reversão após retenção')`);
    assert.equal(balance(ING.guarana), balPrep0 - 1000 + 2000, 'reversão devolve somente o consumo ativo (2000g), nunca o retido');
    consPrep = JSON.parse(sql(`SELECT to_jsonb(c) FROM public.order_inventory_consumptions c WHERE order_id=${q(oPrep)}`));
    assert.equal(consPrep.status, 'reversed');
    assert.equal(consPrep.unrecoverable_on_cancel, true);
    assert.equal(Number(consPrep.total_cost_cents), 1000, 'CMV irrecuperável retido preservado após reversão');

    // 6. P0 — Receitas expandidas (preparações/sub-receitas) + cobertura parcial de custo.
    const prepId = sql(`SELECT public.save_inventory_preparation(${q(T)},${json({
      name: 'Base Especial',
      yieldQuantity: 1000,
      yieldUnit: 'g',
      components: [{ ingredientId: ING.partial, quantity: 1000, unit: 'g' }],
    })})`);
    sql(`SELECT public.save_inventory_advanced_sheet(${q(T)},${json({ targetType: 'variant', variantId: V.partial, items: [{ preparationId: prepId, quantity: 6, unit: 'g' }] })})`);
    const oPart = makeOrder({ status: 'accepted' }); // 1x Guaraná (known)
    // Adiciona Sobremesa Especial que consome 6000g via sub-receita, mas ING.partial só tem 4000g com custo conhecido!
    edit(oPart, {
      list: [keep(items(oPart)[0], 1), newSimple(P.partial, V.partial, 'Sobremesa Especial', 'Única', 1500, 1)],
      total: 2500,
    }).run();
    assert.equal(balance(ING.partial), 4000, 'sub-receita expandida consumiu 6000g');
    const consPart = JSON.parse(sql(`SELECT to_jsonb(c) FROM public.order_inventory_consumptions c WHERE order_id=${q(oPart)}`));
    assert.equal(consPart.cost_coverage, 'partial', 'cobertura parcial calculada corretamente');
    assert.equal(Number(consPart.unknown_cost_items), 1);

    // 7. P1 — Inclusão e substituição VÁLIDAS de Combo publicado e Pizza fracionada em edit_order (com baixa de estoque)!
    const comboDraft = JSON.parse(sql(`SELECT public.create_combo_draft(${q(T)}::uuid,${q(CAT)}::uuid,'Combo Família',NULL,2200,'fixed_plus_surcharges',0)`));
    const C_ID = comboDraft.productId;
    const C_VAR = comboDraft.variantId;
    sql(`INSERT INTO public.catalog_store_variants(tenant_id,store_id,product_id,variant_id,available) VALUES(${q(T)},${q(S)},${q(C_ID)},${q(C_VAR)},true) ON CONFLICT (tenant_id,store_id,variant_id) DO UPDATE SET available=true;
         SELECT public.save_combo_draft(${q(T)}::uuid,${q(C_ID)}::uuid,1,${json({
           pricingMode: 'fixed_plus_surcharges',
           discountValue: 0,
           groups: [
             {
               name: 'Bebida à escolha',
               kind: 'choice',
               minQuantity: 1,
               maxQuantity: 1,
               items: [
                 { componentProductId: P.guarana, componentVariantId: V.guarana, quantity: 1, surchargeCents: 0, maxPicks: 1, isDefault: true, modifiersIncluded: false },
                 { componentProductId: P.coca, componentVariantId: V.coca, quantity: 1, surchargeCents: 200, maxPicks: 1, isDefault: false, modifiersIncluded: false },
               ],
             },
           ],
         })});
         SELECT public.publish_combo(${q(T)}::uuid,${q(C_ID)}::uuid,2,${q(ACTOR)}::uuid);`);
    const comboSnap = JSON.parse(sql(`SELECT published_snapshot FROM public.catalog_combo_definitions WHERE product_id=${q(C_ID)}`));
    const comboGroup = comboSnap.groups[0];
    const comboCocaItem = comboGroup.items.find((i) => i.componentProductId === P.coca);

    // Pizza fracionada 1/2 Muçarela + 1/2 Calabresa (média proporcional: (4800+5600)/2 = 5200)
    const [flavA, flavB, pzVar, pzSize, recPzVar, recFlavA, flavProd, flavAVarId] = Array.from({ length: 8 }, randomUUID);
    sql(`INSERT INTO public.catalog_pizza_flavors(id,tenant_id,name) VALUES(${q(flavA)},${q(T)},'Muçarela'),(${q(flavB)},${q(T)},'Calabresa');
         INSERT INTO public.catalog_products(id,tenant_id,category_id,name,status) VALUES(${q(flavProd)},${q(T)},${q(CAT)},'Ficha Muçarela','draft');
         INSERT INTO public.catalog_variants(id,tenant_id,product_id,name,price_cents,active) VALUES(${q(flavAVarId)},${q(T)},${q(flavProd)},'Sabor integral',0,true);`);
    const pzCreated = JSON.parse(sql(`SELECT public.pizza_create_draft(${q(T)},${q(CAT)},'Pizza Grande Artesanal',NULL,${q(ACTOR)})`));
    const PZ_ID = pzCreated.productId;
    sql(`INSERT INTO public.catalog_variants(id,tenant_id,product_id,name,price_cents,active) VALUES(${q(pzVar)},${q(T)},${q(PZ_ID)},'Grande 8 fatias',0,true);`);
    const pzDef = {
      sizes: [
        {
          id: pzSize,
          variantId: pzVar,
          name: 'Grande 8 fatias',
          divisions: [1, 2],
          modifierProductId: null,
          flavors: [
            { flavorId: flavA, priceCents: 4800, recipeVariantId: flavAVarId },
            { flavorId: flavB, priceCents: 5600 },
          ],
        },
      ],
    };
    sql(`SELECT public.pizza_save_definition(${q(T)},${q(PZ_ID)},0,${json(pzDef)},${q(ACTOR)},true);
         INSERT INTO public.catalog_pizza_stores(tenant_id,store_id,product_id,available,pricing_policy) VALUES(${q(T)},${q(S)},${q(PZ_ID)},true,'proportional');`);
    sql(`INSERT INTO public.inventory_recipes(id,tenant_id,target_type,variant_id) VALUES(${q(recPzVar)},${q(T)},'variant',${q(pzVar)}),(${q(recFlavA)},${q(T)},'variant',${q(flavAVarId)});
         INSERT INTO public.inventory_recipe_items(tenant_id,recipe_id,ingredient_id,quantity_milli,unit) VALUES
           (${q(T)},${q(recPzVar)},${q(ING.dough)},350,'g'),
           (${q(T)},${q(recFlavA)},${q(ING.cheese)},300,'g');`);

    const oComboPizza = makeOrder({ status: 'accepted' });
    const doughBefore = balance(ING.dough);
    const cheeseBefore = balance(ING.cheese);
    const cocaBefore = balance(ING.coca);
    const guarBefore = balance(ING.guarana);
    const pzSel = { pizzaVersion: 1, sizeId: pzSize, parts: 2, flavorIds: [flavA, flavB], selections: [] };
    const comboPicks = [{ groupId: comboGroup.id, itemId: comboCocaItem.id, selections: [] }];
    const comboQuote = JSON.parse(sql(`SELECT public.resolve_combo_sale(${q(T)},${q(S)},${json({ comboProductId: C_ID, comboVersion: 1, picks: comboPicks })})`));
    const pzQuote = JSON.parse(sql(`SELECT public.resolve_pizza_sale(${q(T)},${q(S)},${q(PZ_ID)},${json(pzSel)})`));
    assert.equal(Number(pzQuote.unitTotalCents), 5200);
    const expectedCPTotal = Number(comboQuote.unitTotalCents) + Number(pzQuote.unitTotalCents);

    // Substitui Guaraná pelo Combo Família (com escolha Coca: 2200 + 200 = 2400) E adiciona Pizza 1/2 Muçarela 1/2 Calabresa (5200) -> total 7600!
    const rCP = edit(oComboPizza, {
      list: [
        {
          kind: 'new',
          replacesOrderItemId: items(oComboPizza)[0].id,
          snapshot: {
            itemKind: 'combo',
            productId: C_ID,
            productName: 'Combo Família',
            variantId: C_VAR,
            variantName: 'Combo',
            quantity: 1,
            unitPriceCents: Number(comboQuote.baseCents),
            extrasCents: Number(comboQuote.extrasCents),
            totalCents: Number(comboQuote.unitTotalCents),
            modifiers: [],
            combo: { comboVersion: 1, picks: comboPicks },
          },
        },
        {
          kind: 'new',
          snapshot: {
            itemKind: 'pizza',
            productId: PZ_ID,
            productName: 'Pizza Grande Artesanal',
            variantId: pzVar,
            variantName: 'Grande 8 fatias',
            quantity: 1,
            unitPriceCents: Number(pzQuote.baseCents),
            extrasCents: Number(pzQuote.extrasCents),
            totalCents: Number(pzQuote.unitTotalCents),
            notes: 'Borda bem assada',
            modifiers: [],
            pizza: pzSel,
          },
        },
      ],
      total: expectedCPTotal,
      reason: 'Troca por combo e inclusão de pizza meio a meio',
    }).run();
    assert.equal(rCP.newTotalCents, 7600);
    assert.equal(rCP.differenceCents, 6600);
    const cpItems = items(oComboPizza);
    assert.deepEqual(cpItems.map((i) => i.itemKind), ['combo', 'pizza']);
    assert.equal(cpItems[1].notes, 'Borda bem assada');
    // Estoque: devolveu 1000g Guaraná, baixou 1000g Coca (componente do combo), 350g massa (tamanho pizza) e 150g queijo (1/2 de 300g)!
    assert.equal(balance(ING.guarana), guarBefore + 1000);
    assert.equal(balance(ING.coca), cocaBefore - 1000);
    assert.equal(balance(ING.dough), doughBefore - 350);
    assert.equal(balance(ING.cheese), cheeseBefore - 150);

    // 8. Estoque insuficiente, pedido pago, troco, marketplace, status e isolamento por loja.
    sql(`INSERT INTO public.store_order_settings(tenant_id,store_id,inventory_block_on_insufficient) VALUES(${q(T)},${q(S)},true) ON CONFLICT (tenant_id,store_id) DO UPDATE SET inventory_block_on_insufficient=true`);
    sql(`UPDATE public.inventory_store_balances SET current_qty_milli=2000, known_cost_qty_milli=2000, known_value_cents=1000 WHERE store_id=${q(S)} AND ingredient_id=${q(ING.guarana)}`);
    const o5 = makeOrder({ status: 'accepted' });
    const snap5 = JSON.stringify(items(o5));
    const bal5 = balance(ING.guarana);
    const ver5 = orderRow(o5).commercial_version;
    fails(`SELECT public.edit_order(${q(T)},${q(S)},${q(o5)},${q(ACTOR)},${q(randomUUID())},${q(hash().slice(0, 64))},${ver5},'accepted','motivo ok',${json({ expectedTotalCents: 50000, items: [keep(items(o5)[0], 50)] })})`, 'insufficient_inventory');
    assert.equal(JSON.stringify(items(o5)), snap5);
    assert.equal(balance(ING.guarana), bal5);
    assert.equal(orderRow(o5).commercial_version, ver5);
    sql(`UPDATE public.store_order_settings SET inventory_block_on_insufficient=false WHERE store_id=${q(S)}`);

    const o6 = makeOrder({ payment: 'paid' });
    fails(`SELECT public.edit_order(${q(T)},${q(S)},${q(o6)},${q(ACTOR)},${q(randomUUID())},${q(hash().slice(0, 64))},1,'pending','motivo ok',${json({ expectedTotalCents: 2000, items: [keep(items(o6)[0], 2)] })})`, 'paid_order_difference_unsupported');
    const same = edit(o6, { list: [keep(items(o6)[0], 1, { notes: 'sem canudo' })], total: 1000 }).run();
    assert.equal(same.differenceCents, 0);

    const o8 = makeOrder({ method: 'cash' });
    sql(`UPDATE public.orders SET change_for_cents=1000 WHERE id=${q(o8)}`);
    const chg = edit(o8, { list: [keep(items(o8)[0], 2)], total: 2000 }).run();
    assert.equal(chg.changeForReset, true);
    assert.equal(orderRow(o8).change_for_cents, null);

    const mk = makeOrder({ source: '99food', provider: '99food' });
    fails(`SELECT public.edit_order(${q(T)},${q(S)},${q(mk)},${q(ACTOR)},${q(randomUUID())},${q(hash().slice(0, 64))},1,'pending','motivo ok',${json({ expectedTotalCents: 1000, items: [keep(items(mk)[0], 1)] })})`, 'marketplace_order_not_editable');

    // 9. P0 — Corrida real entre edit_order e criação de cobrança Pix (payment_charges_guard_order_snapshot) + caixa manual.
    const run = (label, text) =>
      new Promise((resolve) => {
        const child = spawn('docker', ['exec', '-i', container, 'psql', '-X', '-At', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', 'test'], { stdio: ['pipe', 'pipe', 'pipe'] });
        let out = '', err = '';
        child.stdout.on('data', (c) => { out += c; });
        child.stderr.on('data', (c) => { err += c; });
        child.on('close', (code) => resolve({ label, code, out, err }));
        child.stdin.end(text);
      });

    const oPix = makeOrder({ method: 'pix' });
    const payrecPix = sql(`SELECT id FROM public.payment_records WHERE order_id=${q(oPix)}`);
    const verPix = orderRow(oPix).commercial_version;

    // Sessão A inicia edit_order (1000 -> 1300) e segura lock; Sessão B tenta inserir payment_charges com versão/valor lidos antes!
    const pixEditA = run(
      'pix-edit',
      `BEGIN; SELECT public.edit_order(${q(T)},${q(S)},${q(oPix)},${q(ACTOR)},${q(randomUUID())},${q(hash().slice(0, 64))},${verPix},'pending','Troca antes do Pix',${json({ expectedTotalCents: 1300, items: [newSimple(P.coca, V.coca, 'Coca-Cola 2 L', '2 L', 1300, 1, { replaces: items(oPix)[0].id })] })}); SELECT pg_sleep(1.5); COMMIT;`,
    );
    await new Promise((r) => setTimeout(r, 500));
    const pixChargeB = run(
      'pix-charge-stale',
      `INSERT INTO public.payment_charges(tenant_id,store_id,order_id,payment_record_id,provider_code,idempotency_key,gross_cents,status,split_strategy,commission_cents,merchant_net_cents,commission_snapshot,provider_request)
       VALUES(${q(T)},${q(S)},${q(oPix)},${q(payrecPix)},'mercado_pago',${q('pix-stale-' + randomUUID())},1000,'created','none',0,1000,'{}'::jsonb,${json({ expectedOrderVersion: Number(verPix) })});`,
    );
    const [pA, pB] = await Promise.all([pixEditA, pixChargeB]);
    assert.equal(pA.code, 0, pA.err);
    assert.notEqual(pB.code, 0, 'cobrança Pix com versão/valor obsoleto deve ser bloqueada no banco antes do provedor');
    assert.match(pB.err, /stale_order_version_for_charge|order_amount_changed_before_charge/);
    assert.equal(Number(sql(`SELECT count(*) FROM public.payment_charges WHERE order_id=${q(oPix)}`)), 0);

    // Quando a cobrança Pix é criada com a versão/valor atuais (1300), qualquer edição comercial subsequente é bloqueada!
    const verPix2 = orderRow(oPix).commercial_version;
    sql(`INSERT INTO public.payment_charges(tenant_id,store_id,order_id,payment_record_id,provider_code,idempotency_key,gross_cents,status,split_strategy,commission_cents,merchant_net_cents,commission_snapshot,provider_request)
         VALUES(${q(T)},${q(S)},${q(oPix)},${q(payrecPix)},'mercado_pago',${q('pix-ok-' + randomUUID())},1300,'created','none',0,1300,'{}'::jsonb,${json({ expectedOrderVersion: Number(verPix2) })})`);
    fails(`SELECT public.edit_order(${q(T)},${q(S)},${q(oPix)},${q(ACTOR)},${q(randomUUID())},${q(hash().slice(0, 64))},${verPix2},'pending','Tentativa durante lease Pix',${json({ expectedTotalCents: 1300, items: [keep(items(oPix)[0], 1, { notes: 'obs durante lease' })] })})`, 'payment_charge_active');

    // Corrida com confirm_order_payment (pagamento manual em cartão): serializa no lock de orders e bloqueia diferença após pago!
    const oCard = makeOrder({ method: 'card' });
    const verCard = orderRow(oCard).commercial_version;
    const payCard = run('pay-card', `BEGIN; SELECT public.confirm_order_payment(${q(T)},${q(S)},${q(oCard)},${q(ACTOR)},${q(randomUUID())},'NSU-123'); SELECT pg_sleep(1.5); COMMIT;`);
    await new Promise((r) => setTimeout(r, 500));
    const editAfterPay = run('edit-card', `SELECT public.edit_order(${q(T)},${q(S)},${q(oCard)},${q(ACTOR)},${q(randomUUID())},${q(hash().slice(0, 64))},${verCard},'pending','Troca concorrente ao pagamento',${json({ expectedTotalCents: 2000, items: [keep(items(oCard)[0], 2)] })});`);
    const [pc1, pc2] = await Promise.all([payCard, editAfterPay]);
    assert.equal(pc1.code, 0, pc1.err);
    assert.notEqual(pc2.code, 0);
    assert.match(pc2.err, /stale_order_version/);
    assert.equal(orderRow(oCard).payment_status, 'paid');
    assert.equal(orderRow(oCard).total_cents, 1000);

    // 10. Concorrência com mudança de status, cancelamento e duplo clique idempotente.
    const o12 = makeOrder();
    const ver12 = orderRow(o12).commercial_version;
    const editA = run('edit', `BEGIN; SELECT public.edit_order(${q(T)},${q(S)},${q(o12)},${q(ACTOR)},${q(randomUUID())},${q(hash().slice(0, 64))},${ver12},'pending','motivo ok',${json({ expectedTotalCents: 2000, items: [keep(items(o12)[0], 2)] })}); SELECT pg_sleep(1.5); COMMIT;`);
    await new Promise((r) => setTimeout(r, 500));
    const statusB = run('status', `SELECT public.transition_order_status(${q(T)},${q(S)},${q(o12)},'pending','accepted',${q(ACTOR)},NULL);`);
    const [a, b] = await Promise.all([editA, statusB]);
    assert.equal(a.code, 0, a.err);
    assert.equal(b.code, 0, b.err);
    assert.equal(orderRow(o12).total_cents, 2000);
    assert.equal(orderRow(o12).operational_status, 'accepted');
    const consumed12 = JSON.parse(sql(`SELECT to_jsonb(c) FROM public.order_inventory_consumptions c WHERE order_id=${q(o12)}`));
    assert.equal(Number(consumed12.snapshot_json[0].quantityMilli), 2000);

    const o14 = makeOrder();
    const ver14 = orderRow(o14).commercial_version;
    const key14 = randomUUID();
    const h14 = hash().slice(0, 64);
    const stmt14 = `SELECT public.edit_order(${q(T)},${q(S)},${q(o14)},${q(ACTOR)},${q(key14)},${q(h14)},${ver14},'pending','motivo ok',${json({ expectedTotalCents: 3000, items: [keep(items(o14)[0], 3)] })});`;
    const dup = await Promise.all([run('d1', stmt14), run('d2', stmt14)]);
    assert.deepEqual(dup.map((d) => d.code), [0, 0], dup.map((d) => d.err).join('|'));
    assert.equal(Number(sql(`SELECT count(*) FROM public.order_revisions WHERE order_id=${q(o14)}`)), 1);

    // 10b. P0 residual — (1) Pedido aceito SEM receita (nenhum consumption), ficha cadastrada depois,
    //      inclusão de item B consumindo X, e remoção de A mantendo B NÃO pode devolver X de B!
    const [pNoRec, vNoRec, recNoRec] = Array.from({ length: 3 }, randomUUID);
    sql(`INSERT INTO public.catalog_products(id,tenant_id,category_id,name,status) VALUES(${q(pNoRec)},${q(T)},${q(CAT)},'Item Sem Ficha','active');
         INSERT INTO public.catalog_variants(id,tenant_id,product_id,name,price_cents,active) VALUES(${q(vNoRec)},${q(T)},${q(pNoRec)},'Unica',900,true);
         INSERT INTO public.catalog_store_variants(tenant_id,store_id,product_id,variant_id,available) VALUES(${q(T)},${q(S)},${q(pNoRec)},${q(vNoRec)},true) ON CONFLICT (tenant_id,store_id,variant_id) DO UPDATE SET available=true;`);
    const oNoRec = randomUUID();
    const itNoRec = randomUUID();
    sql(`INSERT INTO public.orders(id,tenant_id,store_id,customer_id,order_number,idempotency_key,request_hash,source,fulfillment_type,customer_name,customer_phone,subtotal_cents,total_cents,payment_method,payment_status,operational_status)
         VALUES(${q(oNoRec)},${q(T)},${q(S)},${q(customerId)},9901,${q(randomUUID())},${q(hash().slice(0, 64))},'storefront','pickup','Cliente Sem Ficha','11999990001',900,900,'pix','pending','pending');
         INSERT INTO public.order_items(id,tenant_id,order_id,product_id,product_name,variant_id,variant_name,quantity,unit_price_cents,extras_cents,total_cents,item_kind,checkout_line_index)
         VALUES(${q(itNoRec)},${q(T)},${q(oNoRec)},${q(pNoRec)},'Item Sem Ficha',${q(vNoRec)},'Unica',1,900,0,900,'simple',0);
         INSERT INTO public.payment_records(tenant_id,order_id,method,status,amount_cents) VALUES(${q(T)},${q(oNoRec)},'pix','pending',900);`);
    advance(oNoRec, 'accepted', S);
    assert.equal(sql(`SELECT count(*) FROM public.order_inventory_consumptions WHERE order_id=${q(oNoRec)}`), '0', 'nenhum consumo inicial');
    // Agora cadastra receita para Item A apontando para o MESMO ingrediente X (ING.coca)!
    sql(`INSERT INTO public.inventory_recipes(id,tenant_id,target_type,variant_id) VALUES(${q(recNoRec)},${q(T)},'variant',${q(vNoRec)});
         INSERT INTO public.inventory_recipe_items(tenant_id,recipe_id,ingredient_id,quantity_milli,unit) VALUES(${q(T)},${q(recNoRec)},${q(ING.coca)},2000,'g');`);
    const cocaNoRec0 = balance(ING.coca);
    // Adiciona Item B (Coca-Cola 2 L -> 1000g de ING.coca) mantendo Item A intacto.
    edit(oNoRec, {
      list: [keep(items(oNoRec)[0], 1), newSimple(P.coca, V.coca, 'Coca-Cola 2 L', '2 L', 1300, 1)],
      total: 2200,
      reason: 'Adicionar Coca mantendo item sem ficha',
    }).run();
    assert.equal(balance(ING.coca), cocaNoRec0 - 1000, 'baixou SOMENTE B (1000g), nunca A');
    const provA = JSON.parse(sql(`SELECT to_jsonb(p) FROM public.order_item_inventory_consumptions p WHERE order_id=${q(oNoRec)} AND order_item_id=${q(itNoRec)}`));
    assert.equal(provA.provenance_status, 'none', 'item A registrado explicitamente como sem consumo');
    assert.equal(Number(provA.consumed_quantity), 0);
    assert.deepEqual(provA.requirements_json, []);
    // Remove A mantendo B: saldo de ING.coca NÃO pode mudar (não pode devolver o consumo de B!).
    const itemBNoRec = items(oNoRec).find((i) => i.productName === 'Coca-Cola 2 L');
    edit(oNoRec, {
      list: [keep(itemBNoRec, 1)],
      total: 1300,
      reason: 'Remover item sem ficha mantendo Coca',
    }).run();
    assert.equal(balance(ING.coca), cocaNoRec0 - 1000, 'remover A não devolve estoque de B');
    const consNoRec = JSON.parse(sql(`SELECT to_jsonb(c) FROM public.order_inventory_consumptions c WHERE order_id=${q(oNoRec)}`));
    assert.equal(Number(consNoRec.snapshot_json[0].quantityMilli), 1000, 'snapshot ativo preserva B (1000g)');

    // 10c. P0 residual — (2) Pedido legado com receitas PERMUTADAS mantendo agregado EXATAMENTE igual!
    const oLeg = randomUUID();
    const itLegA = randomUUID();
    const itLegB = randomUUID();
    sql(`INSERT INTO public.orders(id,tenant_id,store_id,customer_id,order_number,idempotency_key,request_hash,source,fulfillment_type,customer_name,customer_phone,subtotal_cents,total_cents,payment_method,payment_status,operational_status)
         VALUES(${q(oLeg)},${q(T)},${q(S)},${q(customerId)},9902,${q(randomUUID())},${q(hash().slice(0, 64))},'storefront','pickup','Cliente Legado','11999990002',2300,2300,'pix','pending','pending');
         INSERT INTO public.order_items(id,tenant_id,order_id,product_id,product_name,variant_id,variant_name,quantity,unit_price_cents,extras_cents,total_cents,item_kind,checkout_line_index)
         VALUES(${q(itLegA)},${q(T)},${q(oLeg)},${q(P.guarana)},'Guaraná 2 L',${q(V.guarana)},'2 L',1,1000,0,1000,'simple',0),
               (${q(itLegB)},${q(T)},${q(oLeg)},${q(P.coca)},'Coca-Cola 2 L',${q(V.coca)},'2 L',1,1300,0,1300,'simple',1);
         INSERT INTO public.payment_records(tenant_id,order_id,method,status,amount_cents) VALUES(${q(T)},${q(oLeg)},'pix','pending',2300);`);
    advance(oLeg, 'accepted', S);
    // Simula pedido legado pré-#98 apagando apenas as linhas de proveniência por item.
    sql(`DELETE FROM public.order_item_inventory_consumptions WHERE order_id=${q(oLeg)}`);
    // Permuta as receitas de Guaraná (X=1000g) e Coca (Y=1000g) no catálogo -> AGREGADO DO PEDIDO CONTINUA IDÊNTICO (X=1000g, Y=1000g)!
    sql(`UPDATE public.inventory_recipe_items SET ingredient_id=${q(ING.coca)} WHERE recipe_id=${q(REC.guarana)};
         UPDATE public.inventory_recipe_items SET ingredient_id=${q(ING.guarana)} WHERE recipe_id=${q(REC.coca)};`);
    const legGuar0 = balance(ING.guarana);
    const legCoca0 = balance(ING.coca);
    const legMov0 = movements(oLeg);
    // Edição somente de observação no legado: PERMITIDA.
    edit(oLeg, {
      list: [keep(items(oLeg)[0], 1, { notes: 'bem gelado' }), keep(items(oLeg)[1], 1)],
      total: 2300,
      reason: 'Apenas observação em legado',
    }).run();
    // Remover item legado OU alterar quantidade de item legado: BLOQUEADO (nunca reconstrói por agregado)!
    const legVer = orderRow(oLeg).commercial_version;
    fails(`SELECT public.edit_order(${q(T)},${q(S)},${q(oLeg)},${q(ACTOR)},${q(randomUUID())},${q(hash().slice(0, 64))},${legVer},'accepted','tentativa remover legado',${json({ expectedTotalCents: 1300, items: [keep(items(oLeg)[1], 1)] })})`, 'inventory_provenance_unavailable');
    fails(`SELECT public.edit_order(${q(T)},${q(S)},${q(oLeg)},${q(ACTOR)},${q(randomUUID())},${q(hash().slice(0, 64))},${legVer},'accepted','tentativa qtd legado',${json({ expectedTotalCents: 3300, items: [keep(items(oLeg)[0], 2), keep(items(oLeg)[1], 1)] })})`, 'inventory_provenance_unavailable');
    assert.equal(balance(ING.guarana), legGuar0, 'rollback preserva saldo guarana');
    assert.equal(balance(ING.coca), legCoca0, 'rollback preserva saldo coca');
    assert.equal(movements(oLeg), legMov0, 'rollback não gera movimentos');
    assert.equal(sql(`SELECT count(*) FROM public.order_item_inventory_consumptions WHERE order_id=${q(oLeg)}`), '0', 'não fabrica histórico legado');
    // Restaura receitas originais.
    sql(`UPDATE public.inventory_recipe_items SET ingredient_id=${q(ING.guarana)} WHERE recipe_id=${q(REC.guarana)};
         UPDATE public.inventory_recipe_items SET ingredient_id=${q(ING.coca)} WHERE recipe_id=${q(REC.coca)};`);

    // 10d. P0 residual — Conservação exata da baixa fracionada de pizzas reais (receitas não divisíveis 1001/2 e 1000/3):
    //      (a) Duas linhas 1/2 pizza com ficha 1001 milli (baixa = 1001; alocação = 501 + 500 = 1001).
    const [ingOdd, recFlavOdd, pzOddVar, pzOddSize, flavOddA, flavOddB, flavOddProd, flavOddVarId] = Array.from({ length: 8 }, randomUUID);
    sql(`INSERT INTO public.inventory_ingredients(id,tenant_id,name,unit,unit_family,unit_cost_cents) VALUES(${q(ingOdd)},${q(T)},'Truffa Odd','g','mass',1000);
         INSERT INTO public.inventory_store_balances(tenant_id,store_id,ingredient_id,current_qty_milli,known_cost_qty_milli,known_value_cents) VALUES(${q(T)},${q(S)},${q(ingOdd)},10000,10000,10000);
         INSERT INTO public.catalog_pizza_flavors(id,tenant_id,name) VALUES(${q(flavOddA)},${q(T)},'Truffa'),(${q(flavOddB)},${q(T)},'Simples');
         INSERT INTO public.catalog_products(id,tenant_id,category_id,name,status) VALUES(${q(flavOddProd)},${q(T)},${q(CAT)},'Ficha Truffa','draft');
         INSERT INTO public.catalog_variants(id,tenant_id,product_id,name,price_cents,active) VALUES(${q(flavOddVarId)},${q(T)},${q(flavOddProd)},'Sabor Odd',0,true);
         INSERT INTO public.inventory_recipes(id,tenant_id,target_type,variant_id) VALUES(${q(recFlavOdd)},${q(T)},'variant',${q(flavOddVarId)});
         INSERT INTO public.inventory_recipe_items(tenant_id,recipe_id,ingredient_id,quantity_milli,unit) VALUES(${q(T)},${q(recFlavOdd)},${q(ingOdd)},1001,'g');`);
    const pzOddCreated = JSON.parse(sql(`SELECT public.pizza_create_draft(${q(T)},${q(CAT)},'Pizza Fracionada Odd',NULL,${q(ACTOR)})`));
    const PZ_ODD_ID = pzOddCreated.productId;
    sql(`INSERT INTO public.catalog_variants(id,tenant_id,product_id,name,price_cents,active) VALUES(${q(pzOddVar)},${q(T)},${q(PZ_ODD_ID)},'Grande',0,true);`);
    const pzOddDef = {
      sizes: [{
        id: pzOddSize, variantId: pzOddVar, name: 'Grande', divisions: [1, 2, 3], modifierProductId: null,
        flavors: [
          { flavorId: flavOddA, priceCents: 6000, recipeVariantId: flavOddVarId },
          { flavorId: flavOddB, priceCents: 4000 },
        ],
      }],
    };
    sql(`SELECT public.pizza_save_definition(${q(T)},${q(PZ_ODD_ID)},0,${json(pzOddDef)},${q(ACTOR)},true);
         INSERT INTO public.catalog_pizza_stores(tenant_id,store_id,product_id,available,pricing_policy) VALUES(${q(T)},${q(S)},${q(PZ_ODD_ID)},true,'proportional');`);

    const oFrac2 = randomUUID();
    const frac2Snap = (num, den, flavs) => ({
      pizzaProductId: PZ_ODD_ID, variantId: pzOddVar, productName: 'Pizza Fracionada Odd', sizeId: pzOddSize, sizeName: 'Grande',
      parts: den, pizzaVersion: 1,
      flavors: flavs.map((f) => ({ flavorId: f.id, name: f.name, numerator: num, denominator: den, recipeVariantId: f.rec ?? null })),
    });
    const oddBefore = balance(ingOdd);
    sql(`INSERT INTO public.orders(id,tenant_id,store_id,customer_id,order_number,idempotency_key,request_hash,source,fulfillment_type,customer_name,customer_phone,subtotal_cents,total_cents,payment_method,payment_status,operational_status)
         VALUES(${q(oFrac2)},${q(T)},${q(S)},${q(customerId)},9910,${q(randomUUID())},${q(hash().slice(0, 64))},'storefront','pickup','Cliente Frac2','11999990010',10000,10000,'pix','pending','pending');
         INSERT INTO public.order_items(tenant_id,order_id,product_id,product_name,variant_id,variant_name,quantity,unit_price_cents,extras_cents,total_cents,item_kind,composition_snapshot,composition_hash,pizza_version,checkout_line_index)
         VALUES
           (${q(T)},${q(oFrac2)},${q(PZ_ODD_ID)},'Pizza Fracionada Odd',${q(pzOddVar)},'Grande',1,5000,0,5000,'pizza',${json(frac2Snap(1, 2, [{ id: flavOddA, name: 'Truffa', rec: flavOddVarId }, { id: flavOddB, name: 'Simples' }]))},${q(hash().slice(0, 64))},1,0),
           (${q(T)},${q(oFrac2)},${q(PZ_ODD_ID)},'Pizza Fracionada Odd',${q(pzOddVar)},'Grande',1,5000,0,5000,'pizza',${json(frac2Snap(1, 2, [{ id: flavOddA, name: 'Truffa', rec: flavOddVarId }, { id: flavOddB, name: 'Simples' }]))},${q(hash().slice(0, 64))},1,1);
         INSERT INTO public.payment_records(tenant_id,order_id,method,status,amount_cents) VALUES(${q(T)},${q(oFrac2)},'pix','pending',10000);`);
    advance(oFrac2, 'accepted', S);
    assert.equal(balance(ingOdd), oddBefore - 1001, 'baixa original exata de 2x(1001/2) = 1001');
    const prov2 = JSON.parse(sql(`SELECT jsonb_agg((e->>'quantityMilli')::bigint ORDER BY oiic.order_item_id) FROM public.order_item_inventory_consumptions oiic, LATERAL jsonb_array_elements(oiic.requirements_json) e WHERE oiic.order_id=${q(oFrac2)}`));
    assert.equal(prov2.reduce((a, b) => a + Number(b), 0), 1001, 'alocação determinística conserva 1001 exato');
    assert.deepEqual(prov2.map(Number).sort((a, b) => a - b), [500, 501]);
    // Remove linha 1 mantendo linha 2: invariante preserva soma ativa = proveniência restante; depois remove linha 2 -> saldo volta exato!
    edit(oFrac2, { list: [keep(items(oFrac2)[1], 1)], total: 5000, reason: 'Remover primeira pizza 1/2' }).run();
    const afterRem1 = JSON.parse(sql(`SELECT to_jsonb(c) FROM public.order_inventory_consumptions c WHERE order_id=${q(oFrac2)}`));
    const provRem1 = JSON.parse(sql(`SELECT to_jsonb(p) FROM public.order_item_inventory_consumptions p WHERE order_id=${q(oFrac2)}`));
    assert.equal(Number(afterRem1.snapshot_json[0].quantityMilli), Number(provRem1.requirements_json[0].quantityMilli), 'ativo === proveniência após remoção 1');
    // Adiciona Guaraná e remove segunda pizza -> saldo de ingOdd volta EXATAMENTE ao inicial (0 fantasma)!
    edit(oFrac2, { list: [newSimple(P.guarana, V.guarana, 'Guaraná 2 L', '2 L', 1000, 1)], total: 1000, reason: 'Remover segunda pizza 1/2' }).run();
    assert.equal(balance(ingOdd), oddBefore, 'saldo volta exatamente ao inicial sem fantasma (2x 1/2 de 1001)');

    //      (b) Três linhas 1/3 pizza com ficha 1000 milli (baixa = 1000; alocação = 334 + 333 + 333 = 1000).
    sql(`UPDATE public.inventory_recipe_items SET quantity_milli=1000 WHERE recipe_id=${q(recFlavOdd)};`);
    const oFrac3 = randomUUID();
    const thirdBefore = balance(ingOdd);
    const snap3 = frac2Snap(1, 3, [{ id: flavOddA, name: 'Truffa', rec: flavOddVarId }, { id: flavOddB, name: 'Simples' }, { id: flavOddB, name: 'Simples' }]);
    sql(`INSERT INTO public.orders(id,tenant_id,store_id,customer_id,order_number,idempotency_key,request_hash,source,fulfillment_type,customer_name,customer_phone,subtotal_cents,total_cents,payment_method,payment_status,operational_status)
         VALUES(${q(oFrac3)},${q(T)},${q(S)},${q(customerId)},9911,${q(randomUUID())},${q(hash().slice(0, 64))},'storefront','pickup','Cliente Frac3','11999990011',15000,15000,'pix','pending','pending');
         INSERT INTO public.order_items(tenant_id,order_id,product_id,product_name,variant_id,variant_name,quantity,unit_price_cents,extras_cents,total_cents,item_kind,composition_snapshot,composition_hash,pizza_version,checkout_line_index)
         VALUES
           (${q(T)},${q(oFrac3)},${q(PZ_ODD_ID)},'Pizza Fracionada Odd',${q(pzOddVar)},'Grande',1,5000,0,5000,'pizza',${json(snap3)},${q(hash().slice(0, 64))},1,0),
           (${q(T)},${q(oFrac3)},${q(PZ_ODD_ID)},'Pizza Fracionada Odd',${q(pzOddVar)},'Grande',1,5000,0,5000,'pizza',${json(snap3)},${q(hash().slice(0, 64))},1,1),
           (${q(T)},${q(oFrac3)},${q(PZ_ODD_ID)},'Pizza Fracionada Odd',${q(pzOddVar)},'Grande',1,5000,0,5000,'pizza',${json(snap3)},${q(hash().slice(0, 64))},1,2);
         INSERT INTO public.payment_records(tenant_id,order_id,method,status,amount_cents) VALUES(${q(T)},${q(oFrac3)},'pix','pending',15000);`);
    advance(oFrac3, 'accepted', S);
    assert.equal(balance(ingOdd), thirdBefore - 1000, 'baixa original exata de 3x(1000/3) = 1000');
    const prov3 = JSON.parse(sql(`SELECT jsonb_agg((e->>'quantityMilli')::bigint ORDER BY oiic.order_item_id) FROM public.order_item_inventory_consumptions oiic, LATERAL jsonb_array_elements(oiic.requirements_json) e WHERE oiic.order_id=${q(oFrac3)}`));
    assert.equal(prov3.reduce((a, b) => a + Number(b), 0), 1000, 'alocação determinística conserva 1000 exato');
    assert.deepEqual(prov3.map(Number).sort((a, b) => a - b), [333, 333, 334]);
    // Remove sequencialmente 2 linhas e depois substitui a última -> saldo volta EXATAMENTE ao inicial!
    edit(oFrac3, { list: [keep(items(oFrac3)[1], 1), keep(items(oFrac3)[2], 1)], total: 10000, reason: 'Remover 1/3' }).run();
    edit(oFrac3, { list: [keep(items(oFrac3)[1], 1)], total: 5000, reason: 'Remover 2/3' }).run();
    edit(oFrac3, { list: [newSimple(P.guarana, V.guarana, 'Guaraná 2 L', '2 L', 1000, 1)], total: 1000, reason: 'Remover 3/3' }).run();
    assert.equal(balance(ingOdd), thirdBefore, 'saldo volta exatamente ao inicial sem fantasma (3x 1/3 de 1000)');

    // 11. Segurança ACL/RLS das novas tabelas e funções (anon/authenticated bloqueados).
    assert.equal(
      sql(`SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
           WHERE n.nspname='public' AND c.relname IN ('order_revisions','order_item_inventory_consumptions')
             AND (NOT c.relrowsecurity OR has_table_privilege('anon',c.oid,'SELECT') OR has_table_privilege('authenticated',c.oid,'SELECT'))`),
      '0',
      'RLS e bloqueio anon/authenticated obrigatórios nas novas tabelas',
    );
    assert.equal(
      sql(`SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
           WHERE n.nspname='public' AND p.proname IN ('edit_order','find_order_edit_replay','order_edit_adjust_inventory_delta','order_single_item_inventory_requirements','payment_charges_guard_order_snapshot')
             AND (has_function_privilege('anon',p.oid,'EXECUTE') OR has_function_privilege('authenticated',p.oid,'EXECUTE'))`),
      '0',
      'Funções novas bloqueadas para anon/authenticated',
    );

    console.log('order-editing-pg-test: OK');
  } finally {
    stopDisposable(container);
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});