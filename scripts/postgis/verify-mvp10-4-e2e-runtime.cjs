// E2E local do runtime MarketplaceStatementsService integrado às RPCs da Migration #32
// em PostgreSQL 17.11 descartável (sem conexão com DEV).
const { execFileSync } = require('node:child_process');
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
    const historyQuery = `SELECT jsonb_agg(to_jsonb(e) ORDER BY id)::text FROM public.marketplace_settlement_entries e WHERE statement_id='${partial.statementId}' AND logical_entry_key IS NOT NULL`;
    const history = sql(targetDb, historyQuery);
    const replay = await instance2.confirmFromHttpRequest(tenA, stoA, usrA, lateBody);
    require('node:assert/strict').deepEqual(replay, { ...partial, idempotentHit: true });
    sql(targetDb, `INSERT INTO public.orders (tenant_id, store_id, order_number, idempotency_key, request_hash, fulfillment_type, customer_name, customer_phone, payment_method, operational_status, source, external_provider, external_order_id, subtotal_cents, total_cents)
      VALUES ('${tenA}', '${stoA}', 102, '${crypto.randomUUID()}', '${reqHash}', 'delivery', 'Cliente tardio', '11999999999', 'pix', 'delivered', '99food', '99food', '${row[5]}', 3599, 3599)`);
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
    console.log('ALL MVP10.4 RUNTIME E2E POSTGRESQL 17.11 CHECKS PASSED');
  } finally {
    try { run('docker', ['rm', '-f', dbContainer]); } catch {}
    try { run('docker', ['network', 'rm', network]); } catch {}
  }
})();
