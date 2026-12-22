'use strict';
// MVP-18A — Teste real de compatibilidade Banco (#64) <-> API anterior (85aae52) e Idempotência Cross-Version (REV-02 / REV-05)
// Executa o InventoryService REAL compilado da baseline 85aae52 e o InventoryService atual contra PostgreSQL 17.11 + PostgREST.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const ts = require(path.join(root, 'node_modules/typescript'));
const nestCommon = require(path.join(root, 'apps/api/node_modules/@nestjs/common'));
const { createClient } = require(path.join(root, 'apps/api/node_modules/@supabase/supabase-js'));
const currentContracts = require(path.join(root, 'packages/contracts/dist/index.js'));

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

function transpileAndLoadService({ serviceTs, contractsObj, tmpDir, label }) {
  const dir = path.join(tmpDir, label);
  fs.mkdirSync(dir, { recursive: true });
  const js = ts.transpileModule(serviceTs, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
      experimentalDecorators: true,
    },
  }).outputText;
  const serviceFile = path.join(dir, 'inventory.service.cjs');
  fs.writeFileSync(serviceFile, js, 'utf8');
  const mod = { exports: {} };
  const fn = new Function('exports', 'require', 'module', '__filename', '__dirname', js);
  const customRequire = (id) => {
    if (id === '@nestjs/common') return nestCommon;
    if (id === '@saas/contracts') return contractsObj;
    if (id.includes('supabase.service')) return { SupabaseService: class {} };
    return require(id);
  };
  fn(mod.exports, customRequire, mod, serviceFile, dir);
  return mod.exports.InventoryService;
}

function transpileLegacyContracts(contractsTs, tmpDir) {
  const js = ts.transpileModule(contractsTs, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  const file = path.join(tmpDir, 'legacy-contracts.cjs');
  fs.writeFileSync(file, js, 'utf8');
  const mod = { exports: {} };
  const fn = new Function('exports', 'require', 'module', '__filename', '__dirname', js);
  const zodMod = require(path.join(root, 'packages/contracts/node_modules/zod'));
  const customRequire = (id) => (id === 'zod' ? zodMod : require(id));
  fn(mod.exports, customRequire, mod, file, tmpDir);
  return mod.exports;
}

async function main() {
  const PORT_PGRST = await getFreePort();
  const netName = `mvp18a-compat-net-${process.pid}`;
  const pgContainer = `mvp18a-compat-pg-${process.pid}`;
  const pgrstContainer = `mvp18a-compat-pgrst-${process.pid}`;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mvp18a-compat-'));
  let proxy;

  const psql = (sql) =>
    exec('docker', ['exec', '-i', pgContainer, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'], { input: sql }).trim();

  try {
    // Compilar InventoryService REAL da baseline oficial 85aae52 e o InventoryService atual
    const baseRev = process.env.MVP18A_BASE_SHA || '85aae52';
    const oldContractsTs = exec('git', ['show', `${baseRev}:packages/contracts/src/inventory.ts`], { cwd: root });
    const oldServiceTs = exec('git', ['show', `${baseRev}:apps/api/src/modules/inventory/inventory.service.ts`], { cwd: root });
    const curServiceTs = fs.readFileSync(path.join(root, 'apps/api/src/modules/inventory/inventory.service.ts'), 'utf8');
    assert.ok(oldServiceTs.includes('unit_cost_cents: input.unitCostCents'), 'Must load legacy 85aae52 InventoryService');

    const legacyContracts = transpileLegacyContracts(oldContractsTs, tmpDir);
    const LegacyInventoryService = transpileAndLoadService({ serviceTs: oldServiceTs, contractsObj: legacyContracts, tmpDir, label: 'legacy' });
    const CurrentInventoryService = transpileAndLoadService({ serviceTs: curServiceTs, contractsObj: currentContracts, tmpDir, label: 'current' });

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
    assert.ok(files.length >= 64, `Expected >= 64 migrations, found ${files.length}`);

    // Subir baseline 63 migrations primeiro para testar idempotência cross-version (REV-05)
    for (const f of files.slice(0, 63)) psql(fs.readFileSync(path.join(migDir, f), 'utf8'));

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
      UPDATE public.store_operating_status SET manual_override='open';
      INSERT INTO public.store_order_settings(tenant_id,store_id,pickup_enabled,card_enabled) VALUES('${T}','${S1}',true,true) ON CONFLICT DO NOTHING;
      INSERT INTO public.catalog_categories(id,tenant_id,name,slug,active) VALUES('${CAT}','${T}','Cat','cat',true);
      INSERT INTO public.catalog_products(id,tenant_id,category_id,name,status) VALUES('${PROD}','${T}','${CAT}','Prod','active');
      INSERT INTO public.catalog_variants(id,tenant_id,product_id,name,price_cents,active) VALUES('${VAR}','${T}','${PROD}','Padrão',2000,true);
    `);

    const PORT_PROXY = await getFreePort();
    proxy = http.createServer(async (req, res) => {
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
    const legacySvc = new LegacyInventoryService({ getAdminClient: () => db });
    const currentSvc = new CurrentInventoryService({ getAdminClient: () => db });

    // =========================================================================
    // FASE 1 (REV-05): Idempotência real cross-version (85aae52 -> #64 -> nova API)
    // =========================================================================
    const crossIng = await legacySvc.createIngredient(T, S1, {
      name: 'Insumo Cross-Version',
      internalCode: 'CV-01',
      unit: 'kg',
      unitCostCents: 2000,
      minQty: 1,
    });
    const crossKey = crypto.randomUUID();
    const preMov = await legacySvc.recordMovement(T, S1, A, {
      ingredientId: crossIng.id,
      movementType: 'entry',
      quantity: 5,
      reason: 'Entrada pré-migration',
      idempotencyKey: crossKey,
    });
    assert.equal(preMov.balanceAfterMilli, 5_000_000);

    // Aplicar migration #64 e recarregar schema do PostgREST
    for (const f of files.slice(63)) psql(fs.readFileSync(path.join(migDir, f), 'utf8'));
    psql("NOTIFY pgrst, 'reload schema';");
    await new Promise((r) => setTimeout(r, 1200));

    // Reenviar a mesma operação pela nova API: como o algoritmo de hash foi corrigido (novos campos canônicos),
    // o sistema deve rejeitar de forma controlada sem duplicação física ou financeira.
    await assert.rejects(
      () => currentSvc.recordMovement(T, S1, A, {
        ingredientId: crossIng.id,
        movementType: 'entry',
        quantity: 5,
        reason: 'Entrada pré-migration',
        idempotencyKey: crossKey,
      }),
      (err) => err instanceof nestCommon.ConflictException,
      'Cross-version resend with changed canonical hash must reject cleanly without duplicating stock',
    );
    await assert.rejects(
      () => currentSvc.recordMovement(T, S1, A, {
        ingredientId: crossIng.id,
        movementType: 'entry',
        quantity: 9,
        reason: 'Payload divergente',
        idempotencyKey: crossKey,
      }),
      (err) => err instanceof nestCommon.ConflictException,
    );
    assert.equal(
      psql(`SELECT current_qty_milli||'|'||(SELECT count(*) FROM public.inventory_movements WHERE ingredient_id='${crossIng.id}') FROM public.inventory_store_balances WHERE store_id='${S1}' AND ingredient_id='${crossIng.id}'`),
      '5000000|1',
      'Cross-version idempotency caused zero physical or movement duplication',
    );

    // Idempotência da nova API para operações novas: replay exato OK, divergente rejeita
    const newKey = crypto.randomUUID();
    const mNew1 = await currentSvc.recordMovement(T, S1, A, {
      ingredientId: crossIng.id,
      movementType: 'entry',
      quantity: 2,
      totalCostCents: 4000,
      reason: 'Entrada nova API',
      idempotencyKey: newKey,
    });
    assert.equal(mNew1.replayed, false);
    const mNew2 = await currentSvc.recordMovement(T, S1, A, {
      ingredientId: crossIng.id,
      movementType: 'entry',
      quantity: 2,
      totalCostCents: 4000,
      reason: 'Entrada nova API',
      idempotencyKey: newKey,
    });
    assert.equal(mNew2.replayed, true);
    assert.equal(mNew2.id, mNew1.id);
    await assert.rejects(
      () => currentSvc.recordMovement(T, S1, A, {
        ingredientId: crossIng.id,
        movementType: 'entry',
        quantity: 2,
        totalCostCents: 4000,
        minQty: 1,
        reason: 'Entrada nova API',
        idempotencyKey: newKey,
      }),
      (err) => err instanceof nestCommon.ConflictException,
    );

    // =========================================================================
    // FASE 2 (REV-02): Serviço REAL da baseline 85aae52 contra Banco (#64) + PostgREST
    // =========================================================================
    // 1. Cadastro legado
    const created = await legacySvc.createIngredient(T, S1, {
      name: 'Queijo legado',
      internalCode: 'Q-01',
      unit: 'kg',
      unitCostCents: 2500,
      minQty: 1,
    });
    assert.equal(created.name, 'Queijo legado');

    // 2. Edição de nome/código funciona; edição de unitCostCents é bloqueada pelo banco
    const updatedOk = await legacySvc.updateIngredient(T, S1, created.id, { name: 'Queijo legado editado' });
    assert.equal(updatedOk.name, 'Queijo legado editado');
    await assert.rejects(
      () => legacySvc.updateIngredient(T, S1, created.id, { unitCostCents: 3000 }),
      /global_unit_cost_edit_disabled|Não foi possível atualizar o ingrediente/,
    );

    // 3. Listagem de insumos e fichas técnicas funciona
    const listIng = await legacySvc.listIngredients(T, S1, {});
    assert.ok((listIng.items || listIng).some((x) => x.id === created.id));
    const listRec = await legacySvc.listRecipes(T);
    assert.ok(listRec && Array.isArray(listRec.variants));

    // 4. Listagem de movimentações da API antiga REPRODUZ PGRST201 (ambiguous embed devido à nova FK composta)
    await assert.rejects(
      () => legacySvc.listMovements(T, S1, { limit: 20, offset: 0 }),
      (err) => err instanceof nestCommon.BadRequestException && String(err?.message || '').includes('Não foi possível carregar o histórico de movimentações'),
    );

    // 5. Estoque mínimo pela API antiga funciona e preserva version
    const verBefore = psql(`SELECT version FROM public.inventory_store_balances WHERE store_id='${S1}' AND ingredient_id='${created.id}'`);
    const minRes = await legacySvc.updateStoreIngredientMinQty(T, S1, created.id, { minQty: 2 });
    assert.equal(minRes.minQty, 2);
    assert.equal(psql(`SELECT version FROM public.inventory_store_balances WHERE store_id='${S1}' AND ingredient_id='${created.id}'`), verBefore);

    // 6. Movimentação pela API antiga + bloqueio de saldo negativo
    const legEntry = await legacySvc.recordMovement(T, S1, A, {
      ingredientId: created.id,
      movementType: 'entry',
      quantity: 5,
      reason: 'legacy entry',
      idempotencyKey: crypto.randomUUID(),
    });
    assert.equal(legEntry.balanceAfterMilli, 5_000_000);
    await assert.rejects(
      () => legacySvc.recordMovement(T, S1, A, {
        ingredientId: created.id,
        movementType: 'loss',
        quantity: 9,
        reason: 'perda excessiva',
      }),
      /insufficient_inventory|Estoque insuficiente|Não foi possível registrar movimentação/,
    );

    // 7. Valorização por loja via nova API + consumo/reversão de pedidos (não usa unit_cost_cents global 2500!)
    const verAfterEntry = Number(psql(`SELECT version FROM public.inventory_store_balances WHERE store_id='${S1}' AND ingredient_id='${created.id}'`));
    await currentSvc.correctValuation(T, S1, created.id, A, {
      totalValueCents: 10000, // R$ 20/kg (diferente do unit_cost_cents legado de R$ 25/kg)
      expectedVersion: verAfterEntry,
      reason: 'Valorização por loja',
      idempotencyKey: crypto.randomUUID(),
    });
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
      baselineChecked: baseRev,
      realLegacyServiceExecuted: true,
      crossVersionIdempotencyTested: true,
      postgrest: true,
      postgres: '17.11',
      migrations: files.length,
      findings: {
        createIngredient: 'compatible (global unit_cost_cents ignored for store valuation)',
        updateIngredientWithoutCostChange: 'compatible',
        updateIngredientWithCostChange: 'blocked_by_db_trigger (global_unit_cost_edit_disabled) — requires coordinated API deploy',
        listIngredientsAndRecipes: 'compatible (legacy reads deprecated global field until API deploy)',
        listMovements: 'incompatible_PGRST201 (ambiguous FK embed) — requires coordinated API deploy',
        minQtyAndMovements: 'compatible (valuation and version preserved)',
        crossVersionIdempotency: 'old_hash_vs_new_hash_rejected_safely (zero duplication)',
        consumptionAndReversal: 'compatible (uses store valuation)',
      },
    }));
  } finally {
    try { if (proxy?.closeAllConnections) proxy.closeAllConnections(); if (proxy) proxy.close(); } catch {}
    try { exec('docker', ['rm', '-f', pgrstContainer, pgContainer]); } catch {}
    try { exec('docker', ['network', 'rm', netName]); } catch {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}
main().catch((e) => { console.error(e.stack || e.message); process.exitCode = 1; });
