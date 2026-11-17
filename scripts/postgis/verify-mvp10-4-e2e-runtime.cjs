// E2E local do runtime MarketplaceStatementsService integrado às RPCs da Migration #32
// em PostgreSQL 17.11 descartável (sem conexão com DEV).
const { execFileSync, spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const root = path.resolve(__dirname, '../..');
const suffix = `${process.pid}-${Date.now()}`;
const network = `saas-mvp104-e2e-net-${suffix}`;
const dbContainer = `saas-mvp104-e2e-db-${suffix}`;
const password = crypto.randomBytes(16).toString('hex');
const targetDb = 'saas_mvp104_e2e_runtime';

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    ...opts,
  });
}

function sql(database, statement) {
  return run(
    'docker',
    ['exec', '-i', dbContainer, 'psql', '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', database],
    { input: statement },
  ).trim();
}

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

function concurrentRecovery() {
  return new Promise((resolve, reject) => {
    const p = spawn('docker', ['exec','-i',dbContainer,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','supabase_admin','-d',targetDb]);
    let out='',err=''; p.stdout.on('data',c=>out+=c); p.stderr.on('data',c=>err+=c);
    p.on('error',reject); p.on('close',code=>code===0 ? resolve(JSON.parse(out.trim().split(/\r?\n/).find(line=>line.startsWith('{')))) : reject(new Error(err)));
    p.stdin.end('BEGIN; SET LOCAL ROLE service_role; SELECT public.recover_marketplace_statement_orders(1); SELECT pg_sleep(0.5); COMMIT;');
  });
}

async function waitReady() {
  for (let i = 0; i < 90; i += 1) {
    try {
      const comm = run('docker', ['exec', dbContainer, 'cat', '/proc/1/comm']).trim();
      const ready = run('docker', ['exec', dbContainer, 'pg_isready', '-U', 'supabase_admin', '-d', 'postgres']);
      if (comm === '.postgres-wrapp' && ready.includes('accepting connections')) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('PostgreSQL container did not become ready in time');
}

function lit(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (typeof v === 'object') return `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`;
  return `'${String(v).replace(/'/g, "''")}'`;
}

// Adaptador mínimo Supabase Admin -> psql (PostgreSQL 17.11 real)
function createPsqlSupabaseAdapter(database, faults = {}) {
  function makeBuilder(table) {
    const wheres = [];
    let selectCols = '*';
    let insertObj = null;
    let updateObj = null;
    let orderClause = '';
    let limitCount = null;

    const buildWhere = () => (wheres.length ? `WHERE ${wheres.join(' AND ')}` : '');

    const exec = async (singleMode) => {
      try {
        if (insertObj) {
          const cols = Object.keys(insertObj);
          const vals = cols.map((c) => lit(insertObj[c]));
          const q = `INSERT INTO public.${table} (${cols.join(',')}) VALUES (${vals.join(',')}) RETURNING row_to_json(${table}.*);`;
          const raw = sql(database, `BEGIN; SET LOCAL ROLE service_role; ${q} COMMIT;`);
          const rows = raw ? raw.split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)) : [];
          return { data: singleMode ? (rows[0] ?? null) : rows, error: null };
        }
        if (updateObj) {
          if (table === 'marketplace_settlement_statements' && faults.statementUpdate) {
            return { data: null, error: faults.statementUpdate === 'empty' ? null : { message: 'injected_statement_update_failure' } };
          }
          const sets = Object.keys(updateObj).map((c) => `${c} = ${lit(updateObj[c])}`);
          const q = `UPDATE public.${table} SET ${sets.join(', ')} ${buildWhere()} RETURNING row_to_json(${table}.*);`;
          const raw = sql(database, `BEGIN; SET LOCAL ROLE service_role; ${q} COMMIT;`);
          const rows = raw ? raw.split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)) : [];
          return { data: singleMode ? (rows[0] ?? null) : rows, error: null };
        }
        const lim = limitCount !== null ? `LIMIT ${limitCount}` : '';
        const q = `SELECT row_to_json(t.*) FROM (SELECT ${selectCols} FROM public.${table} ${buildWhere()} ${orderClause} ${lim}) t;`;
        const raw = sql(database, `BEGIN; SET LOCAL ROLE service_role; ${q} COMMIT;`);
        const rows = raw ? raw.split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)) : [];
        if (singleMode === 'single' && !rows[0]) return { data: null, error: { message: 'not_found' } };
        return { data: singleMode ? (rows[0] ?? null) : rows, error: null };
      } catch (err) {
        return { data: null, error: { message: String(err?.stderr || err?.message || err) } };
      }
    };

    const builder = {
      select: (cols = '*') => { selectCols = cols === '*' ? '*' : cols; return builder; },
      insert: (obj) => { insertObj = obj; return builder; },
      update: (obj) => { updateObj = obj; return builder; },
      eq: (col, val) => { wheres.push(`${col} = ${lit(val)}`); return builder; },
      in: (col, vals) => {
        if (!vals.length) wheres.push('FALSE');
        else wheres.push(`${col} IN (${vals.map((v) => lit(v)).join(',')})`);
        return builder;
      },
      order: (col, opts) => { orderClause = `ORDER BY ${col} ${opts?.ascending === false ? 'DESC' : 'ASC'}`; return builder; },
      limit: (n) => { limitCount = n; return builder; },
      maybeSingle: () => exec('maybe'),
      single: () => exec('single'),
      then: (res, rej) => exec(null).then(res, rej),
    };
    return builder;
  }

  return {
    getAdminClient: () => ({
      from: (table) => makeBuilder(table),
      rpc: async (fnName, params) => {
        if (fnName === 'reconcile_external_order_financials' && faults.reconcile) {
          return { data: null, error: { message: 'injected_reconciliation_failure' } };
        }
        try {
          const args = Object.entries(params).map(([k, v]) => `${k} => ${lit(v)}`).join(', ');
          const raw = sql(database, `BEGIN; SET LOCAL ROLE service_role; SELECT public.${fnName}(${args})::text; COMMIT;`);
          return { data: raw ? JSON.parse(raw) : null, error: null };
        } catch (err) {
          return { data: null, error: { message: String(err?.stderr || err?.message || err) } };
        }
      },
    }),
  };
}

function buildSynthetic99FoodXlsx(headers, row) {
  const crc32 = (buf) => {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      crc ^= buf[i];
      for (let j = 0; j < 8; j++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    return (crc ^ 0xffffffff) >>> 0;
  };
  const col = (idx0) => {
    let n = idx0 + 1, out = '';
    while (n > 0) { const r = (n - 1) % 26; out = String.fromCharCode(65 + r) + out; n = Math.floor((n - 1) / 26); }
    return out;
  };
  const rowXml = (num, vals) =>
    `<x:row r="${num}">${vals.map((v, i) => `<x:c r="${col(i)}${num}" t="str"><x:v>${String(v).replace(/&/g, '&amp;')}</x:v></x:c>`).join('')}</x:row>`;

  const sheet2 =
    '<?xml version="1.0" encoding="utf-8"?><x:worksheet xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><x:sheetData>' +
    rowXml(1, new Array(45).fill('')) +
    rowXml(2, headers) +
    rowXml(3, row) +
    '</x:sheetData></x:worksheet>';

  const entries = [
    { name: '[Content_Types].xml', content: Buffer.from('<Types/>', 'utf8') },
    {
      name: 'xl/workbook.xml',
      content: Buffer.from(
        '<?xml version="1.0" encoding="utf-8"?><x:workbook xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><x:sheets><x:sheet name="Descrição da taxa" sheetId="1" r:id="rId1" /><x:sheet name="Detalhes da fatura" sheetId="2" r:id="rId2" /><x:sheet name="Detalhes da taxa mensal" sheetId="3" r:id="rId3" /></x:sheets></x:workbook>',
        'utf8',
      ),
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      content: Buffer.from(
        '<?xml version="1.0" encoding="utf-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/sheet1.xml" /><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/sheet2.xml" /><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/sheet3.xml" /></Relationships>',
        'utf8',
      ),
    },
    { name: 'xl/worksheets/sheet1.xml', content: Buffer.from('<x:worksheet><x:sheetData/></x:worksheet>', 'utf8') },
    { name: 'xl/worksheets/sheet2.xml', content: Buffer.from(sheet2, 'utf8') },
    { name: 'xl/worksheets/sheet3.xml', content: Buffer.from('<x:worksheet><x:sheetData/></x:worksheet>', 'utf8') },
  ];

  const localParts = [], centralParts = [];
  let offset = 0;
  for (const e of entries) {
    const nb = Buffer.from(e.name, 'utf8');
    const db = zlib.deflateRawSync(e.content);
    const c = crc32(e.content);
    const l = Buffer.alloc(30);
    l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(20, 4); l.writeUInt16LE(8, 8);
    l.writeUInt32LE(c, 14); l.writeUInt32LE(db.length, 18); l.writeUInt32LE(e.content.length, 22); l.writeUInt16LE(nb.length, 26);
    localParts.push(l, nb, db);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(c, 16); cd.writeUInt32LE(db.length, 20); cd.writeUInt32LE(e.content.length, 24); cd.writeUInt16LE(nb.length, 28); cd.writeUInt32LE(offset, 42);
    centralParts.push(cd, nb);
    offset += l.length + nb.length + db.length;
  }
  const cdBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, cdBuf, eocd]);
}

(async () => {
  try {
    run('docker', ['network', 'create', '--internal', network]);
    run('docker', [
      'run', '-d', '--name', dbContainer, '--network', network,
      '--memory', '1g', '--tmpfs', '/var/lib/postgresql/data:rw,size=512m',
      '-e', `POSTGRES_PASSWORD=${password}`, 'supabase/postgres:17.11.0.011',
    ]);
    await waitReady();
    run('docker', ['exec', dbContainer, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', 'template1', '-c', `CREATE DATABASE ${targetDb} TEMPLATE template0`]);
    const authSchema = run('docker', ['exec', dbContainer, 'pg_dump', '-s', '-U', 'supabase_admin', '-n', 'auth', 'postgres']);
    sql(targetDb, authSchema);
    sql(targetDb, `CREATE SCHEMA IF NOT EXISTS storage; CREATE TABLE IF NOT EXISTS storage.buckets (id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]); CREATE SCHEMA IF NOT EXISTS extensions; ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON TABLES TO service_role;`);

    const migDir = path.join(root, 'supabase', 'migrations');
    for (const mig of fs.readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort()) {
      sql(targetDb, fs.readFileSync(path.join(migDir, mig), 'utf8'));
    }

    const tenA = '11111111-1111-4111-8111-111111111111';
    const stoA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const usrA = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const ordA = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const extId = '7999000000000000101';

    const reqHash = crypto.createHash('sha256').update('req101').digest('hex');

    sql(targetDb, `
      INSERT INTO auth.users (id, email) VALUES ('${usrA}', 'a@test.local');
      INSERT INTO public.tenants (id, name, slug) VALUES ('${tenA}', 'Tenant A', 'tenant-a');
      INSERT INTO public.stores (id, tenant_id, name, slug) VALUES ('${stoA}', '${tenA}', 'Store A', 'store-a');
      INSERT INTO public.orders (id, tenant_id, store_id, order_number, idempotency_key, request_hash, fulfillment_type, customer_name, customer_phone, payment_method, operational_status, source, external_provider, external_order_id, subtotal_cents, total_cents)
      VALUES ('${ordA}', '${tenA}', '${stoA}', 101, 'ffffffff-ffff-4fff-8fff-ffffffffffff', '${reqHash}', 'delivery', 'Cliente', '11999999999', 'pix', 'delivered', '99food', '99food', '${extId}', 3599, 3599);
    `);

    const { MarketplaceStatementsService } = require(path.join(root, 'apps/api/dist/modules/finance/marketplace-statements.service.js'));
    const { NINETY_NINE_FOOD_DETAIL_HEADERS } = require(path.join(root, 'apps/api/dist/modules/finance/99food-xlsx-parser.js'));

    const row = new Array(45).fill('0,00');
    row[0] = '09/11/2026'; row[1] = '73.900.123/0001-52'; row[2] = '7999000000000000001';
    row[3] = 'Loja Teste'; row[4] = '18/11/2026'; row[5] = extId;
    row[6] = '09/11/2026 00:19'; row[7] = '-'; row[8] = '910001'; row[9] = 'Ganhos do pedido';
    row[10] = 'Entrega da plataforma'; row[11] = 'Pagamento online'; row[12] = 'Pix';
    row[13] = '35,99'; row[17] = '-10,80'; row[18] = '1,72'; row[21] = '-6,99'; row[22] = '3,99';
    row[23] = '26,91'; row[24] = '0.00%'; row[27] = '-0,87'; row[28] = '-3,49'; row[29] = '2,4 km';
    row[30] = '-'; row[31] = '-'; row[39] = '19,55'; row[43] = '19,55'; row[44] = '73.900.123/0001-52';

    const xlsxBuf = buildSynthetic99FoodXlsx(NINETY_NINE_FOOD_DETAIL_HEADERS, row);
    const faults = {};
    const supabaseAdapter = createPsqlSupabaseAdapter(targetDb, faults);
    for (const query of [
      'SELECT * FROM public.marketplace_statement_recovery',
      'SELECT * FROM public.marketplace_effective_settlement_entries',
      'SELECT public.recover_marketplace_statement_orders()',
      `SELECT public.marketplace_statement_detail('${tenA}','${stoA}','${crypto.randomUUID()}')`,
    ]) {
      let denied = false;
      try { sql(targetDb, `BEGIN; SET LOCAL ROLE anon; ${query}; ROLLBACK;`); } catch (error) {
        denied = String(error.stderr ?? error.message).includes('permission denied');
      }
      assert(denied, 'Canonical finance data/RPCs must be inaccessible to anon');
    }

    // Instância 1: Upload + Preview
    const instance1 = new MarketplaceStatementsService(supabaseAdapter);
    const preview = await instance1.previewNinetyNineFoodXlsxUpload(tenA, stoA, usrA, {
      originalname: '99food-test.xlsx',
      buffer: xlsxBuf,
    });
    assert(preview.sessionState === 'previewed' && preview.canConfirmPersistence === true, 'Preview must create distributed session');

    // Simula reinício / outra instância da API confirmando a sessão!
    const instance2 = new MarketplaceStatementsService(supabaseAdapter);
    const confirmBody = { importSessionId: preview.importSessionId, previewToken: preview.previewToken, confirm: true };
    const entryCount = () => sql(targetDb, 'SELECT count(*) FROM public.marketplace_settlement_entries');
    let reconciledEntryCount;
    for (const fault of ['reconcile', 'statementUpdate', 'emptyUpdate']) {
      faults.reconcile = fault === 'reconcile';
      faults.statementUpdate = fault === 'emptyUpdate' ? 'empty' : fault === 'statementUpdate';
      await require('node:assert/strict').rejects(() => instance2.confirmFromHttpRequest(tenA, stoA, usrA, confirmBody));
      const failed = await instance2.getImportSessionStatus(tenA, stoA, usrA, preview.importSessionId);
      assert(failed.status === 'failed', `${fault} must leave a retryable failed session`);
      assert(sql(targetDb, 'SELECT count(*) FROM public.marketplace_settlement_entries WHERE logical_entry_key IS NOT NULL') === '3', `${fault} retry must not duplicate document entries`);
      if (fault === 'reconcile') assert(entryCount() === '3', 'Failed reconciliation must not write reconciliation entries');
      if (fault === 'statementUpdate') reconciledEntryCount = entryCount();
      if (fault === 'emptyUpdate') assert(entryCount() === reconciledEntryCount, 'Retry must not duplicate reconciliation entries');
    }
    faults.statementUpdate = false;
    const confirmRes = await instance2.confirmFromHttpRequest(tenA, stoA, usrA, {
      importSessionId: preview.importSessionId,
      previewToken: preview.previewToken,
      confirm: true,
    });
    assert(confirmRes.status === 'reconciled' && entryCount() === reconciledEntryCount && confirmRes.bankSettlementVerified === false, `Unexpected confirmRes: ${JSON.stringify(confirmRes)}`);
    assert(entryCount() === '3', 'XLSX reconciliation must not create a second representation');
    const detail = await instance2.getMarketplaceStatementDetail(tenA, stoA, confirmRes.statementId, 2, 0);
    assert(detail.entries.length === 2 && detail.total === 3 && detail.totals.demonstrated_payout === 1955, 'Canonical paginated detail must sum each event once');
    await require('node:assert/strict').rejects(() => instance2.getMarketplaceStatementDetail(tenA, crypto.randomUUID(), confirmRes.statementId));
    assert(!JSON.stringify(detail).includes('fingerprint') && !JSON.stringify(detail).includes('token'), 'Detail must not expose hashes or tokens');
    assert(!('attemptToken' in confirmRes), 'attemptToken must never be exposed in HTTP response');

    // Consulta posterior de status da sessão
    const statusRes = await instance2.getImportSessionStatus(tenA, stoA, usrA, preview.importSessionId);
    assert(statusRes.status === 'completed' && statusRes.statementId === confirmRes.statementId, 'Session status must be completed');

    // Reenvio idempotente da confirmação
    const repeatConfirm = await instance2.confirmFromHttpRequest(tenA, stoA, usrA, {
      importSessionId: preview.importSessionId,
      previewToken: preview.previewToken,
      confirm: true,
    });
    assert(repeatConfirm.idempotentHit === true, 'Repeat confirm must return idempotentHit=true');

    // Reenvio do mesmo arquivo no preview -> duplicate_completed
    const dupPreview = await instance2.previewNinetyNineFoodXlsxUpload(tenA, stoA, usrA, {
      originalname: '99food-test.xlsx',
      buffer: xlsxBuf,
    });
    assert(dupPreview.sessionState === 'duplicate_completed' && dupPreview.canConfirmPersistence === false, 'Duplicate file must be flagged');

    // Confirma que confirmed_payout_cents e settled_at permanecem NULL no pedido!
    const ordCheck = sql(targetDb, `SELECT subtotal_cents || '|' || total_cents || '|' || COALESCE(demonstrated_payout_cents::text,'NULL') || '|' || COALESCE(confirmed_payout_cents::text,'NULL') || '|' || COALESCE(settled_at::text,'NULL') FROM public.orders WHERE id='${ordA}';`);
    assert(ordCheck === '3599|3599|1955|NULL|NULL', `Order financial state invalid: ${ordCheck}`);

    // The financial document arrives before its order. Replay stays immutable;
    // a new preview later reuses the document and its original ledger history.
    row[5] = '7999000000000000102';
    const lateFile = { originalname: 'late-order.xlsx', buffer: buildSynthetic99FoodXlsx(NINETY_NINE_FOOD_DETAIL_HEADERS, row) };
    const latePreview = await instance2.previewNinetyNineFoodXlsxUpload(tenA, stoA, usrA, lateFile);
    const lateBody = { importSessionId: latePreview.importSessionId, previewToken: latePreview.previewToken, confirm: true };
    const partial = await instance2.confirmFromHttpRequest(tenA, stoA, usrA, lateBody);
    assert(partial.status === 'partially_reconciled' && partial.unmatchedOrdersCount === 1, 'Missing order must be partial');
    const historyQuery = `SELECT jsonb_agg(to_jsonb(e)-'order_id' ORDER BY id)::text FROM public.marketplace_settlement_entries e WHERE statement_id='${partial.statementId}' AND logical_entry_key IS NOT NULL`;
    const history = sql(targetDb, historyQuery);
    const replay = await instance2.confirmFromHttpRequest(tenA, stoA, usrA, lateBody);
    require('node:assert/strict').deepEqual(replay, { ...partial, idempotentHit: true });
    sql(targetDb, `INSERT INTO public.orders (tenant_id, store_id, order_number, idempotency_key, request_hash, fulfillment_type, customer_name, customer_phone, payment_method, operational_status, source, external_provider, external_order_id, subtotal_cents, total_cents)
      VALUES ('${tenA}', '${stoA}', 102, '${crypto.randomUUID()}', '${reqHash}', 'delivery', 'Cliente tardio', '11999999999', 'pix', 'delivered', '99food', '99food', '${row[5]}', 3599, 3599)`);
    // Simulate a restarted worker. No new preview or upload is involved.
    const wrongScope = JSON.parse(sql(targetDb, `SELECT public.recover_marketplace_statement_orders(25,'${crypto.randomUUID()}','${stoA}','${row[5]}')::text`));
    assert(wrongScope.processed === 0, 'A different tenant must never recover this financial evidence');
    const approximateId = JSON.parse(sql(targetDb, `SELECT public.recover_marketplace_statement_orders(25,'${tenA}','${stoA}','${row[5]} ')::text`));
    assert(approximateId.processed === 0, 'External identifiers must match exactly');
    sql(targetDb, `CREATE FUNCTION public.inject_recovery_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.external_order_id='${row[5]}' THEN RAISE EXCEPTION 'injected_recovery_failure'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER inject_recovery_failure BEFORE UPDATE ON public.orders FOR EACH ROW EXECUTE FUNCTION public.inject_recovery_failure();`);
    const failedAutomatic = JSON.parse(sql(targetDb, `SELECT public.recover_marketplace_statement_orders(25,'${tenA}','${stoA}','${row[5]}')::text`));
    assert(failedAutomatic.failed === 1, 'Technical recovery failure must remain retryable');
    assert(sql(targetDb, `SELECT coalesce(demonstrated_payout_cents::text,'NULL') FROM public.orders WHERE external_order_id='${row[5]}'`) === 'NULL', 'Failed recovery must roll back partial financial state');
    sql(targetDb, `DROP TRIGGER inject_recovery_failure ON public.orders; DROP FUNCTION public.inject_recovery_failure();
      UPDATE public.marketplace_statement_recovery SET next_retry_at=now() WHERE external_order_id='${row[5]}';`);
    const automatic = sql(targetDb, `SELECT public.recover_marketplace_statement_orders(25)::text`);
    assert(JSON.parse(automatic).processed === 1 && JSON.parse(automatic).failed === 0, 'Late order must reconcile from durable queue without upload');
    assert(sql(targetDb, `SELECT demonstrated_payout_cents::text FROM public.orders WHERE external_order_id='${row[5]}'`) === '1955', 'Automatic recovery must apply the existing financial evidence');
    const automaticCount = entryCount();
    sql(targetDb, `SELECT public.recover_marketplace_statement_orders(25,'${tenA}','${stoA}','${row[5]}')`);
    assert(entryCount() === automaticCount, 'Worker replay must not duplicate components');
    const retryPreview = await instance2.previewNinetyNineFoodXlsxUpload(tenA, stoA, usrA, lateFile);
    assert(retryPreview.canConfirmPersistence && retryPreview.importSessionId !== latePreview.importSessionId, 'Partial document must allow a new session');
    const recovered = await instance2.confirmFromHttpRequest(tenA, stoA, usrA, { importSessionId: retryPreview.importSessionId, previewToken: retryPreview.previewToken, confirm: true });
    assert(recovered.status === 'reconciled' && recovered.statementId === partial.statementId && recovered.reconciledOrdersCount === 1, 'Late order must reconcile using the same document');
    assert(history === sql(targetDb, historyQuery), 'Original financial history must remain unchanged');
    assert(sql(targetDb, 'SELECT count(*) FROM public.marketplace_settlement_statements') === '2', 'Late order retry must not duplicate the document');
    const lateEntryCount = entryCount();
    await instance2.confirmFromHttpRequest(tenA, stoA, usrA, { importSessionId: retryPreview.importSessionId, previewToken: retryPreview.previewToken, confirm: true });
    assert(entryCount() === lateEntryCount, 'Recovered session replay must not duplicate financial entries');
    assert(sql(targetDb, `SELECT demonstrated_payout_cents || '|' || COALESCE(confirmed_payout_cents::text,'NULL') FROM public.orders WHERE external_order_id='${row[5]}'`) === '1955|NULL', 'Late order must receive financials without bank confirmation');
    require('node:assert/strict').deepEqual(await instance2.confirmFromHttpRequest(tenA, stoA, usrA, lateBody), replay);

    // Preserve a legacy #31 materialization as history; it must not double totals.
    sql(targetDb, `ALTER TABLE public.marketplace_settlement_entries DISABLE TRIGGER prevent_xlsx_reconciliation_materialization;
      INSERT INTO public.marketplace_settlement_entries(tenant_id,store_id,provider,external_order_id,statement_id,statement_ref,component_type,amount_cents,source,idempotency_hash)
      SELECT tenant_id,store_id,provider,external_order_id,statement_id,statement_ref,component_type,amount_cents,source,
        encode(sha256(convert_to(tenant_id::text||'|'||store_id::text||'|'||provider||'|'||external_order_id||'|'||statement_ref||'|'||document_revision::text||'|'||component_type||'|'||amount_cents::text,'UTF8')),'hex')
      FROM public.marketplace_settlement_entries WHERE statement_id='${confirmRes.statementId}' AND component_type='demonstrated_payout' AND logical_entry_key IS NOT NULL;
      ALTER TABLE public.marketplace_settlement_entries ENABLE TRIGGER prevent_xlsx_reconciliation_materialization;`);
    const historical = await instance2.getMarketplaceStatementDetail(tenA, stoA, confirmRes.statementId);
    assert(historical.totals.demonstrated_payout === 1955 && historical.total === 4 && historical.counts.historicalEntries === 1, 'Legacy materialization must remain auditable without double counting');
    // Same amount is insufficient evidence to discard an independent event.
    sql(targetDb, `INSERT INTO public.marketplace_settlement_entries(tenant_id,store_id,provider,external_order_id,statement_id,statement_ref,component_type,amount_cents,source,idempotency_hash)
      SELECT tenant_id,store_id,provider,external_order_id,statement_id,statement_ref,component_type,amount_cents,source,repeat('b',64)
      FROM public.marketplace_settlement_entries WHERE statement_id='${confirmRes.statementId}' AND component_type='demonstrated_payout' AND logical_entry_key IS NOT NULL;`);
    const independent = await instance2.getMarketplaceStatementDetail(tenA, stoA, confirmRes.statementId);
    assert(independent.totals.demonstrated_payout === 3910 && independent.counts.historicalEntries === 1, 'Unknown identity must remain distinct from a proven RPC materialization');
    sql(targetDb, `INSERT INTO public.marketplace_settlement_entries(tenant_id,store_id,provider,external_order_id,statement_id,statement_ref,component_type,amount_cents,source,idempotency_hash,entry_trust_level)
      SELECT tenant_id,store_id,provider,external_order_id,statement_id,statement_ref,component_type,amount_cents,'official_financial_api',repeat('c',64),'official_api'
      FROM public.marketplace_settlement_entries WHERE statement_id='${confirmRes.statementId}' AND component_type='demonstrated_payout' AND logical_entry_key IS NOT NULL;`);
    const otherSource = await instance2.getMarketplaceStatementDetail(tenA, stoA, confirmRes.statementId);
    assert(otherSource.totals.demonstrated_payout === 5865 && otherSource.counts.historicalEntries === 1, 'Independent provenance must not be collapsed');
    const original = JSON.parse(sql(targetDb, `SELECT row_to_json(e)::text FROM public.marketplace_settlement_entries e WHERE statement_id='${confirmRes.statementId}' AND component_type='demonstrated_payout' AND logical_entry_key IS NOT NULL`));
    async function revision(ref, amount, key = original.logical_entry_key) {
      const stmt = sql(targetDb, `INSERT INTO public.marketplace_settlement_statements(tenant_id,store_id,provider,statement_ref,source,trust_level,reference_origin,status)
        VALUES('${tenA}','${stoA}','99food','${ref}','official_statement_import','user_uploaded_validated_layout','saas_internal_file_hash','imported') RETURNING id`);
      const result = await supabaseAdapter.getAdminClient().rpc('upsert_marketplace_settlement_entry_revision', {
        p_tenant_id: tenA, p_store_id: stoA, p_order_id: ordA, p_statement_id: stmt,
        p_provider: '99food', p_external_order_id: extId, p_statement_ref: ref,
        p_component_type: 'demonstrated_payout', p_amount_cents: amount, p_source: 'official_statement_import',
        p_idempotency_hash: crypto.createHash('sha256').update(ref).digest('hex'),
        p_logical_entry_key: key, p_content_fingerprint_sha256: crypto.createHash('sha256').update(String(amount)).digest('hex'),
        p_document_type: 'Ganhos do pedido', p_entry_trust_level: 'user_uploaded_validated_layout',
        p_review_status: 'verified', p_actor_user_id: usrA,
      });
      assert(!result.error, `Revision must persist: ${JSON.stringify(result.error)}`);
      const recovered = JSON.parse(sql(targetDb, `SELECT public.recover_marketplace_statement_orders(25,'${tenA}','${stoA}','${extId}')::text`));
      assert(recovered.failed === 0, 'Revision recovery must succeed');
    }
    await revision('revision-B', 2100);
    await revision('revision-A-return', 1955);
    assert(sql(targetDb, `SELECT demonstrated_payout_cents::text FROM public.orders WHERE id='${ordA}'`) === '1955', 'A to B to A must restore the effective value');
    assert(sql(targetDb, `SELECT count(*) FROM public.marketplace_settlement_entries WHERE logical_entry_key=${lit(original.logical_entry_key)}`) === '3', 'All three revisions must remain in history');
    await revision('second-financial-event', 100, original.logical_entry_key + ':second-event');
    assert(sql(targetDb, `SELECT demonstrated_payout_cents::text FROM public.orders WHERE id='${ordA}'`) === '2055', 'Multiple events must aggregate, rather than last-event wins');
    sql(targetDb, `SELECT public.reconcile_external_order_financials('${tenA}','${stoA}','99food','${extId}','{"source":"official_order_api","logisticsCostCents":999}'::jsonb);
      SELECT public.recover_marketplace_statement_orders(25,'${tenA}','${stoA}','${extId}');`);
    assert(sql(targetDb, `SELECT platform_logistics_cost_cents::text FROM public.orders WHERE id='${ordA}'`) === '999', 'XLSX recovery must preserve higher source confidence');
    const refundRow = [...row];
    for (let i = 13; i <= 43; i++) refundRow[i] = '0,00';
    refundRow[5] = extId; refundRow[9] = 'Reembolsos de pedido';
    refundRow[13] = '-1,00'; refundRow[39] = '-1,00'; refundRow[43] = '-1,00';
    const refundPreview = await instance2.previewNinetyNineFoodXlsxUpload(tenA, stoA, usrA, { originalname: 'refund.xlsx', buffer: buildSynthetic99FoodXlsx(NINETY_NINE_FOOD_DETAIL_HEADERS, refundRow) });
    assert(refundPreview.canConfirmPersistence, 'Synthetic refund must pass workbook validation');
    const refundConfirm = await instance2.confirmFromHttpRequest(tenA, stoA, usrA, { importSessionId: refundPreview.importSessionId, previewToken: refundPreview.previewToken, confirm: true });
    assert(refundConfirm.reconciledOrdersCount === 1, 'A refund-only document must reconcile its existing order on confirmation');
    assert(sql(targetDb, `SELECT demonstrated_payout_cents::text FROM public.orders WHERE id='${ordA}'`) === '1955', 'Refund event must affect the aggregate exactly once');
    assert(sql(targetDb, 'SELECT count(*) FROM public.orders WHERE confirmed_payout_cents IS NOT NULL OR settled_at IS NOT NULL') === '0', 'No XLSX recovery may confirm bank settlement');
    sql(targetDb, `UPDATE public.marketplace_statement_recovery SET state='pending',next_retry_at=now() WHERE external_order_id='${extId}';`);
    const beforeRace = entryCount();
    const racers = await Promise.all([concurrentRecovery(),concurrentRecovery()]);
    assert(racers.reduce((sum,r)=>sum+r.processed,0)===1 && racers.every(r=>r.failed===0), 'Only one concurrent worker may consume the pending item');
    assert(entryCount()===beforeRace, 'Concurrent workers must never duplicate financial components');
    for (const query of ['SELECT public.recover_marketplace_statement_orders(NULL)', `SELECT public.marketplace_statement_detail('${tenA}','${stoA}','${confirmRes.statementId}',NULL,0)`]) {
      let rejected=false; try { sql(targetDb, query); } catch { rejected=true; }
      assert(rejected, 'NULL pagination must never turn into an unbounded operation');
    }
    const fingerprintQuery = `SELECT md5(coalesce((SELECT string_agg(row_to_json(e)::text,'' ORDER BY id) FROM public.marketplace_settlement_entries e),'') || coalesce((SELECT string_agg(row_to_json(o)::text,'' ORDER BY id) FROM public.orders o),''))`;
    const beforeRollback = sql(targetDb, fingerprintQuery);
    const baselineSql = fs.readFileSync(path.join(migDir, '20261116075914_mvp10_4_distributed_statement_sessions_and_incremental_dedup.sql'),'utf8');
    const baselineFunction = baselineSql.slice(baselineSql.indexOf('CREATE OR REPLACE FUNCTION public.reconcile_external_order_financials'), baselineSql.lastIndexOf('COMMIT;'));
    sql(targetDb, `BEGIN;
      DROP TRIGGER queue_statement_order ON public.orders;
      DROP TRIGGER queue_statement_entry ON public.marketplace_settlement_entries;
      DROP TRIGGER prevent_xlsx_reconciliation_materialization ON public.marketplace_settlement_entries;
      DROP FUNCTION public.queue_marketplace_statement_recovery();
      DROP FUNCTION public.prevent_xlsx_reconciliation_materialization();
      DROP FUNCTION public.recover_marketplace_statement_orders(integer,uuid,uuid,text,text);
      DROP FUNCTION public.marketplace_statement_detail(uuid,uuid,uuid,integer,integer);
      DROP VIEW public.marketplace_effective_settlement_entries;
      ${baselineFunction} COMMIT;`);
    assert(sql(targetDb, fingerprintQuery) === beforeRollback, 'Rollback must preserve financial history and all order values');
    assert(sql(targetDb, `SELECT to_regclass('public.marketplace_statement_recovery') IS NOT NULL`) === 't', 'Rollback must preserve durable recovery evidence');
    console.log('ALL MVP10.4 RUNTIME E2E POSTGRESQL 17.11 CHECKS PASSED');
  } finally {
    try { run('docker', ['rm', '-f', dbContainer]); } catch {}
    try { run('docker', ['network', 'rm', network]); } catch {}
  }
})();
