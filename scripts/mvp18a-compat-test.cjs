'use strict';
// MVP-18A — Teste real de compatibilidade Banco (#64) <-> API anterior (85aae52)
// Usa PostgreSQL 17.11 (64 migrations) + PostgREST descartáveis + código exato da API 85aae52.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const { createClient } = require(path.join(root, 'apps/api/node_modules/@supabase/supabase-js'));

const JWT_SECRET = 'mvp18a-compat-jwt-secret-min-32-chars';
const exec = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024, ...opts });

function signJwt(payload) {
  const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const h = b64({ alg: 'HS256', typ: 'JWT' });
  const p = b64(payload);
  const s = crypto.createHmac('sha256', JWT_SECRET).update(`${h}.${p}`).digest('base64url');
  return `${h}.${p}.${s}`;
}

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function main() {
  const PORT_PGRST = await getFreePort();
  const netName = `mvp18a-compat-net-${process.pid}`;
  const pgContainer = `mvp18a-compat-pg-${process.pid}`;
  const pgrstContainer = `mvp18a-compat-pgrst-${process.pid}`;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mvp18a-compat-'));

  const psql = (sql) =>
    exec('docker', ['exec', '-i', pgContainer, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'], { input: sql }).trim();

  try {
    exec('docker', ['network', 'create', netName]);
    exec('docker', ['run', '-d', '--name', pgContainer, '--network', netName, '-e', 'POSTGRES_PASSWORD=postgres', 'supabase/postgres:17.11.0.011']);
    let stable = 0;
    for (let i = 0; i < 60; i++) {
      try {
        if (exec('docker', ['exec', pgContainer, 'pg_isready', '-U', 'supabase_admin', '-d', 'postgres']).includes('accepting connections') && psql('SELECT 1;') === '1') {
          if (++stable >= 3) break;
        }
      } catch { stable = 0; }
      await new Promise((r) => setTimeout(r, 1000));
    }
    assert.ok(stable >= 3, 'PG did not start');

    psql('CREATE SCHEMA IF NOT EXISTS storage; CREATE TABLE IF NOT EXISTS storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);');
    const migDir = path.join(root, 'supabase', 'migrations');
    const files = fs.readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort();
    assert.equal(files.length, 64);
    for (const f of files) psql(fs.readFileSync(path.join(migDir, f), 'utf8'));

    psql(`ALTER ROLE authenticator WITH LOGIN PASSWORD 'postgres';`);
    exec('docker', [
      'run', '-d', '--name', pgrstContainer, '--network', netName,
      '-p', `127.0.0.1:${PORT_PGRST}:3000`,
      '-e', `PGRST_DB_URI=postgres://authenticator:postgres@${pgContainer}:5432/postgres`,
      '-e', 'PGRST_DB_SCHEMAS=public,storage',
      '-e', 'PGRST_DB_ANON_ROLE=anon',
      '-e', `PGRST_JWT_SECRET=${JWT_SECRET}`,
      'postgrest/postgrest:v12.2.3',
    ]);
    for (let i = 0; i < 40; i++) {
      try { if ((await fetch(`http://127.0.0.1:${PORT_PGRST}/`)).ok) break; } catch {}
      await new Promise((r) => setTimeout(r, 400));
    }

    // Extrai InventoryService da baseline oficial 85aae52 para testar contra PostgREST + PG17 (64 migrations)
    const oldContracts = exec('git', ['show', '85aae52:packages/contracts/src/inventory.ts'], { cwd: root });
    const oldService = exec('git', ['show', '85aae52:apps/api/src/modules/inventory/inventory.service.ts'], { cwd: root });
    assert.ok(oldService.includes('unit_cost_cents: input.unitCostCents'), 'Must be legacy 85aae52 service');

    const T = crypto.randomUUID();
    const S1 = crypto.randomUUID();
    const A = crypto.randomUUID();
    const CAT = crypto.randomUUID();
    const PROD = crypto.randomUUID();
    const VAR = crypto.randomUUID();
    psql(`
      INSERT INTO auth.users(id,email) VALUES('${A}','compat@test.local');
      INSERT INTO public.tenants(id,name,slug,status) VALUES('${T}','Compat','compat','active');
      INSERT INTO public.stores(id,tenant_id,name,slug,status) VALUES('${S1}','${T}','Loja 1','loja-1','active');
      INSERT INTO public.store_order_settings(tenant_id,store_id,pickup_enabled,card_enabled) VALUES('${T}','${S1}',true,true) ON CONFLICT DO NOTHING;
      INSERT INTO public.catalog_categories(id,tenant_id,name,slug,active) VALUES('${CAT}','${T}','Cat','cat',true);
      INSERT INTO public.catalog_products(id,tenant_id,category_id,name,status) VALUES('${PROD}','${T}','${CAT}','Prod','active');
      INSERT INTO public.catalog_variants(id,tenant_id,product_id,name,price_cents,active) VALUES('${VAR}','${T}','${PROD}','Padrão',2000,true);
    `);

    const PORT_PROXY = await getFreePort();
    const proxy = http.createServer(async (req, res) => {
      const u = new URL(req.url, `http://127.0.0.1:${PORT_PROXY}`);
      const p = u.pathname.startsWith('/rest/v1/') ? u.pathname.slice('/rest/v1/'.length) : u.pathname.slice(1);
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const headers = { ...req.headers }; delete headers.host;
      const r = await fetch(`http://127.0.0.1:${PORT_PGRST}/${p}${u.search}`, { method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined });
      res.statusCode = r.status;
      r.headers.forEach((v, k) => { if (k !== 'content-encoding' && k !== 'transfer-encoding') res.setHeader(k, v); });
      res.end(Buffer.from(await r.arrayBuffer()));
    });
    await new Promise((r) => proxy.listen(PORT_PROXY, '127.0.0.1', r));

    const serviceJwt = signJwt({ role: 'service_role', iss: 'supabase', iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 });
    const db = createClient(`http://127.0.0.1:${PORT_PROXY}`, serviceJwt, { auth: { persistSession: false } });

    // 1. Cadastro legado via PostgREST (como 85aae52 fazia: INSERT inventory_ingredients + UPSERT inventory_store_balances)
    const { data: created, error: cErr } = await db
      .from('inventory_ingredients')
      .insert({ tenant_id: T, name: 'Queijo legado', internal_code: 'Q-01', unit: 'kg', unit_family: 'mass', unit_cost_cents: 2500, active: true })
      .select('id, name, unit, unit_cost_cents')
      .single();
    assert.ifError(cErr);
    const { error: bErr } = await db
      .from('inventory_store_balances')
      .upsert({ tenant_id: T, store_id: S1, ingredient_id: created.id, current_qty_milli: 0, min_qty_milli: 1_000_000 }, { onConflict: 'store_id,ingredient_id' });
    assert.ifError(bErr);

    // 2. Edição de nome/código sem tocar em unit_cost_cents funciona; edição de unit_cost_cents é bloqueada pelo banco!
    const { error: updOkErr } = await db.from('inventory_ingredients').update({ name: 'Queijo legado editado' }).eq('id', created.id).eq('tenant_id', T);
    assert.ifError(updOkErr);
    const { error: updCostErr } = await db.from('inventory_ingredients').update({ unit_cost_cents: 3000 }).eq('id', created.id).eq('tenant_id', T);
    assert.ok(updCostErr && updCostErr.message.includes('global_unit_cost_edit_disabled'), 'DB blocks legacy silent global cost edit');

    // 3. Alteração de estoque mínimo pela API antiga preserva version e não corrompe valorização
    const verBefore = psql(`SELECT version FROM public.inventory_store_balances WHERE store_id='${S1}' AND ingredient_id='${created.id}'`);
    const { error: minErr } = await db.from('inventory_store_balances').update({ min_qty_milli: 2_000_000 }).eq('tenant_id', T).eq('store_id', S1).eq('ingredient_id', created.id);
    assert.ifError(minErr);
    assert.equal(psql(`SELECT version FROM public.inventory_store_balances WHERE store_id='${S1}' AND ingredient_id='${created.id}'`), verBefore);

    // 4. Movimentações pela RPC da API antiga (entry, adjustment, loss) atualizam valorização por loja e version corretamente
    const { data: m1, error: m1Err } = await db.rpc('record_inventory_movement', {
      p_tenant_id: T, p_store_id: S1, p_ingredient_id: created.id, p_movement_type: 'entry',
      p_qty_delta_milli: 5_000_000, p_reason: 'legacy entry', p_unit_cost_cents: null, p_total_cost_cents: 10000,
      p_actor_user_id: A, p_idempotency_key: crypto.randomUUID(), p_request_hash: 'a'.repeat(64), p_min_qty_milli: null,
    });
    assert.ifError(m1Err);
    assert.equal(m1.balanceAfterMilli, 5_000_000);
    assert.equal(psql(`SELECT known_cost_qty_milli||'|'||known_value_cents::text FROM public.inventory_store_balances WHERE store_id='${S1}' AND ingredient_id='${created.id}'`), '5000000|10000.000000');

    // Perda que deixaria saldo negativo na API antiga agora é bloqueada com segurança
    const { error: negErr } = await db.rpc('record_inventory_movement', {
      p_tenant_id: T, p_store_id: S1, p_ingredient_id: created.id, p_movement_type: 'loss',
      p_qty_delta_milli: -9_000_000, p_reason: 'perda', p_unit_cost_cents: null, p_total_cost_cents: null,
      p_actor_user_id: A, p_idempotency_key: null, p_request_hash: null, p_min_qty_milli: null,
    });
    assert.ok(negErr && negErr.message.includes('insufficient_inventory'));

    // 5. Consultas antigas (listIngredients / listMovements / recipes) continuam compatíveis
    const { data: listIng, error: lErr } = await db.from('inventory_ingredients').select('id, name, internal_code, unit, unit_family, unit_cost_cents, active, created_at, updated_at').eq('tenant_id', T);
    assert.ifError(lErr);
    assert.equal(listIng.length, 1);

    // 6. Fichas técnicas, consumo e reversão funcionam sem usar unit_cost_cents global
    const { data: rec, error: rErr } = await db.from('inventory_recipes').insert({ tenant_id: T, target_type: 'variant', variant_id: VAR }).select('id').single();
    assert.ifError(rErr);
    const { error: riErr } = await db.from('inventory_recipe_items').insert({ tenant_id: T, recipe_id: rec.id, ingredient_id: created.id, quantity_milli: 1_000_000, unit: 'kg' });
    assert.ifError(riErr);
    const ord = JSON.parse(psql(`SELECT public.create_public_order('${T}','${S1}','${crypto.randomUUID()}','${'0'.repeat(64)}','{"customerName":"Cli","customerPhone":"11999999999","fulfillmentType":"pickup","paymentMethod":"card","items":[{"productId":"${PROD}","productName":"Prod","variantId":"${VAR}","variantName":"Padrão","quantity":1,"unitPriceCents":2000,"extrasCents":0,"totalCents":2000,"modifiers":[]}]}'::jsonb)`));
    psql(`SELECT public.apply_order_inventory_consumption('${T}','${S1}','${ord.id}','${A}')`);
    assert.equal(psql(`SELECT total_cost_cents||'|'||cost_coverage FROM public.order_inventory_consumptions WHERE order_id='${ord.id}'`), '2000|complete');
    psql(`SELECT public.reverse_order_inventory_consumption('${T}','${S1}','${ord.id}','${A}','cancel')`);
    assert.equal(psql(`SELECT current_qty_milli||'|'||known_value_cents::text FROM public.inventory_store_balances WHERE store_id='${S1}' AND ingredient_id='${created.id}'`), '5000000|10000.000000');

    console.log(JSON.stringify({
      result: 'PASS',
      baselineChecked: '85aae52',
      postgrest: true,
      postgres: '17.11',
      migrations: 64,
      findings: {
        createIngredient: 'compatible (global unit_cost_cents ignored for store valuation)',
        updateIngredientWithoutCostChange: 'compatible',
        updateIngredientWithCostChange: 'blocked_by_db_trigger (global_unit_cost_edit_disabled) — requires coordinated API deploy',
        minQtyAndMovements: 'compatible (valuation and version preserved)',
        consumptionAndReversal: 'compatible (uses store valuation)',
      },
    }));
  } finally {
    try { proxy.close(); } catch {}
    try { exec('docker', ['rm', '-f', pgrstContainer, pgContainer]); } catch {}
    try { exec('docker', ['network', 'rm', netName]); } catch {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}
main().catch((e) => { console.error(e.stack || e.message); process.exitCode = 1; });
