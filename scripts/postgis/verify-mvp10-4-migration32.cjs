// Verificação real de upgrade da 32ª migration (MVP-10.4 Fase 2C.3.2 Hardened)
// sobre as 31 migrations anteriores em PostgreSQL/PostGIS 17.11 descartável (sem DEV).
const { execFileSync, spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const suffix = `${process.pid}-${Date.now()}`;
const network = `saas-mvp104-m32-net-${suffix}`;
const dbContainer = `saas-mvp104-m32-db-${suffix}`;
const password = crypto.randomBytes(16).toString('hex');
const targetDb = 'saas_mvp104_m32_verify';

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

function sqlAsRole(database, role, statement) {
  return sql(database, `BEGIN;\nSET LOCAL ROLE ${role};\n${statement}\nCOMMIT;`);
}

function sqlAsync(database, statement) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'docker',
      ['exec', '-i', dbContainer, 'psql', '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', database],
      { cwd: root, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    let out = '';
    let err = '';
    child.stdout.on('data', (c) => { out += c.toString(); });
    child.stderr.on('data', (c) => { err += c.toString(); });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code === 0) resolve(out.trim());
      else reject(new Error(`psql failed (${code}): ${err}`));
    });
    child.stdin.end(statement);
  });
}

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

function assertThrows(fn, substr, msg) {
  let failed = false;
  try {
    fn();
  } catch (err) {
    failed = true;
    const text = String(err?.stderr || err?.message || err);
    if (substr && !text.includes(substr)) {
      throw new Error(`${msg}: expected error containing "${substr}", got: ${text}`);
    }
  }
  if (!failed) throw new Error(`${msg}: expected error but succeeded`);
}

async function waitReady() {
  for (let i = 0; i < 90; i += 1) {
    try {
      const comm = run('docker', ['exec', dbContainer, 'cat', '/proc/1/comm']).trim();
      const ready = run('docker', ['exec', dbContainer, 'pg_isready', '-U', 'supabase_admin', '-d', 'postgres']);
      if (comm === '.postgres-wrapp' && ready.includes('accepting connections')) return;
    } catch {
      // aguarda
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('PostgreSQL container did not become ready in time');
}

function sha256(str) {
  return crypto.createHash('sha256').update(str).digest('hex');
}

(async () => {
  try {
    run('docker', ['network', 'create', '--internal', network]);
    run('docker', [
      'run',
      '-d',
      '--name',
      dbContainer,
      '--network',
      network,
      '--memory',
      '1g',
      '--tmpfs',
      '/var/lib/postgresql/data:rw,size=512m',
      '-e',
      `POSTGRES_PASSWORD=${password}`,
      'supabase/postgres:17.11.0.011',
    ]);
    await waitReady();

    run('docker', [
      'exec',
      dbContainer,
      'psql',
      '-X',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      'supabase_admin',
      '-d',
      'template1',
      '-c',
      `CREATE DATABASE ${targetDb} TEMPLATE template0`,
    ]);

    const authSchema = run('docker', [
      'exec',
      dbContainer,
      'pg_dump',
      '-s',
      '-U',
      'supabase_admin',
      '-n',
      'auth',
      'postgres',
    ]);
    sql(targetDb, authSchema);
    sql(
      targetDb,
      `
      CREATE SCHEMA IF NOT EXISTS storage;
      CREATE TABLE IF NOT EXISTS storage.buckets (
        id text PRIMARY KEY,
        name text,
        public boolean,
        file_size_limit bigint,
        allowed_mime_types text[]
      );
      CREATE SCHEMA IF NOT EXISTS extensions;
      ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON TABLES TO service_role;
      `,
    );

    const migDir = path.join(root, 'supabase', 'migrations');
    const allMigs = fs
      .readdirSync(migDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    // This regression suite exercises the historical #32 baseline; later
    // migrations are verified separately by the current runtime E2E.
    allMigs.splice(32);
    assert(allMigs.length === 32, `Expected 32 migrations, found ${allMigs.length}`);
    for (const mig of allMigs) {
      const content = fs.readFileSync(path.join(migDir, mig), 'utf8');
      sql(targetDb, content);
    }
    console.log(`OK: Applied all ${allMigs.length} migrations cleanly in PostgreSQL 17.11`);

    const tenA = '11111111-1111-4111-8111-111111111111';
    const tenB = '22222222-2222-4222-8222-222222222222';
    const stoA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const stoB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const usrA = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const usrB = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const ordA = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const ordSettled = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeef';
    const extId = '7999000000000000101';
    const extSettledId = '7999000000000000202';

    sql(
      targetDb,
      `
      INSERT INTO auth.users (id, email) VALUES
        ('${usrA}', 'a@test.local'),
        ('${usrB}', 'b@test.local');
      INSERT INTO public.tenants (id, name, slug) VALUES
        ('${tenA}', 'Tenant A', 'tenant-a'),
        ('${tenB}', 'Tenant B', 'tenant-b');
      INSERT INTO public.stores (id, tenant_id, name, slug) VALUES
        ('${stoA}', '${tenA}', 'Store A', 'store-a'),
        ('${stoB}', '${tenB}', 'Store B', 'store-b');
      INSERT INTO public.orders (
        id, tenant_id, store_id, order_number, idempotency_key, request_hash,
        fulfillment_type, customer_name, customer_phone, payment_method, operational_status, source,
        external_provider, external_order_id, subtotal_cents, total_cents
      ) VALUES (
        '${ordA}', '${tenA}', '${stoA}', 101, 'ffffffff-ffff-4fff-8fff-ffffffffffff', '${sha256('req-101')}',
        'delivery', 'Cliente Teste', '11999999999', 'pix', 'delivered', '99food',
        '99food', '${extId}', 3599, 3599
      ), (
        '${ordSettled}', '${tenA}', '${stoA}', 102, 'ffffffff-ffff-4fff-8fff-fffffffffffe', '${sha256('req-102')}',
        'delivery', 'Cliente 2', '11999999998', 'pix', 'delivered', '99food',
        '99food', '${extSettledId}', 5000, 5000
      );
      `,
    );

    // 1. RLS & Data API lockdown
    for (const role of ['anon', 'authenticated']) {
      assertThrows(
        () => sqlAsRole(targetDb, role, 'SELECT count(*) FROM public.marketplace_statement_import_sessions;'),
        'permission denied',
        `${role} must not read import sessions`,
      );
      assertThrows(
        () =>
          sqlAsRole(
            targetDb,
            role,
            `SELECT public.transition_marketplace_import_session_state('${ordA}', '${tenA}', '${stoA}', '${usrA}', '${sha256('t')}', 'processing');`,
          ),
        'permission denied',
        `${role} must not execute session transition RPC`,
      );
    }
    console.log('OK: RLS & Data API lockdown verified');

    // 2. Durable expiration without rollback + strict terminal states
    const tokHash = sha256('secret-preview-token');
    const expSessId = '99999999-9999-4999-8999-999999999992';
    const sessId = '99999999-9999-4999-8999-999999999991';
    const durableStmtId = '77777777-7777-4777-8777-777777777701';

    sql(
      targetDb,
      `
      INSERT INTO public.marketplace_settlement_statements (
        id, tenant_id, store_id, provider, statement_ref, document_revision,
        source, reference_origin, trust_level, file_sha256, status
      ) VALUES (
        '${durableStmtId}', '${tenA}', '${stoA}', '99food', 'SAAS-99FOOD-XLSX-SNAP1', 1,
        'official_statement_import', 'saas_internal_file_hash', 'user_uploaded_validated_layout', '${sha256('file1')}', 'reconciled'
      );
      INSERT INTO public.marketplace_statement_import_sessions (
        id, tenant_id, store_id, provider, adapter_kind, actor_user_id,
        file_sha256, payload_sha256, preview_token_hash, internal_statement_ref,
        frozen_payload, expires_at
      ) VALUES (
        '${sessId}', '${tenA}', '${stoA}', '99food', '99food_xlsx', '${usrA}',
        '${sha256('file1')}', '${sha256('payload1')}', '${tokHash}', 'SAAS-99FOOD-XLSX-SNAP1',
        '{"ok":true}'::jsonb, now() + interval '15 minutes'
      ), (
        '${expSessId}', '${tenA}', '${stoA}', '99food', '99food_xlsx', '${usrA}',
        '${sha256('file2')}', '${sha256('payload2')}', '${tokHash}', 'SAAS-99FOOD-XLSX-EXP',
        '{"ok":true}'::jsonb, now() - interval '1 minute'
      );
      `,
    );

    const expRes = JSON.parse(
      sqlAsRole(
        targetDb,
        'service_role',
        `SELECT public.transition_marketplace_import_session_state('${expSessId}', '${tenA}', '${stoA}', '${usrA}', '${tokHash}', 'processing')::text;`,
      ),
    );
    assert(expRes.expired === true && expRes.status === 'expired', `Expected expired payload, got ${JSON.stringify(expRes)}`);
    const persistedExp = sql(targetDb, `SELECT import_status FROM public.marketplace_statement_import_sessions WHERE id='${expSessId}';`);
    assert(persistedExp === 'expired', `Expected persisted status=expired, got ${persistedExp}`);
    assertThrows(
      () =>
        sqlAsRole(
          targetDb,
          'service_role',
          `SELECT public.transition_marketplace_import_session_state('${expSessId}', '${tenA}', '${stoA}', '${usrA}', '${tokHash}', 'processing');`,
        ),
      'import_session_expired',
      'Already-expired session must reject processing',
    );
    console.log('OK: Durable expiration persisted without rollback verified');

    // 3. Fencing token: Worker 1 loses lease -> Worker 2 recovers -> Worker 1 rejected on completed/failed!
    const claim1 = JSON.parse(
      sqlAsRole(
        targetDb,
        'service_role',
        `SELECT public.transition_marketplace_import_session_state('${sessId}', '${tenA}', '${stoA}', '${usrA}', '${tokHash}', 'processing')::text;`,
      ),
    );
    assert(claim1.attemptCount === 1 && claim1.attemptToken, 'First claim must issue attemptToken');

    // Parallel second claim while lease active -> blocked (55P03)
    assertThrows(
      () =>
        sqlAsRole(
          targetDb,
          'service_role',
          `SELECT public.transition_marketplace_import_session_state('${sessId}', '${tenA}', '${stoA}', '${usrA}', '${tokHash}', 'processing');`,
        ),
      'import_session_already_processing',
      'Active lease must block concurrent worker',
    );

    // Simulate process crash (lease expired) and Worker 2 steals lease
    sql(targetDb, `UPDATE public.marketplace_statement_import_sessions SET processing_lease_expires_at = now() - interval '5 seconds' WHERE id='${sessId}';`);
    const claim2 = JSON.parse(
      sqlAsRole(
        targetDb,
        'service_role',
        `SELECT public.transition_marketplace_import_session_state('${sessId}', '${tenA}', '${stoA}', '${usrA}', '${tokHash}', 'processing')::text;`,
      ),
    );
    assert(claim2.recoveredFromStaleProcessing === true && claim2.attemptCount === 2 && claim2.attemptToken !== claim1.attemptToken, 'Recovered worker must receive new fencing token');

    // Worker 1 (stale attemptToken) tries to complete OR fail -> REJECTED!
    assertThrows(
      () =>
        sqlAsRole(
          targetDb,
          'service_role',
          `SELECT public.transition_marketplace_import_session_state('${sessId}', '${tenA}', '${stoA}', '${usrA}', NULL, 'completed', '${durableStmtId}', '{"imported":1}'::jsonb, NULL, '${claim1.attemptToken}');`,
        ),
      'stale_attempt_fencing_token',
      'Old worker must not complete after lease recovery',
    );
    assertThrows(
      () =>
        sqlAsRole(
          targetDb,
          'service_role',
          `SELECT public.transition_marketplace_import_session_state('${sessId}', '${tenA}', '${stoA}', '${usrA}', NULL, 'failed', NULL, NULL, 'late_fail', '${claim1.attemptToken}');`,
        ),
      'stale_attempt_fencing_token',
      'Old worker must not fail after lease recovery',
    );

    // Completion without durable statement_id or result_summary -> REJECTED!
    assertThrows(
      () =>
        sqlAsRole(
          targetDb,
          'service_role',
          `SELECT public.transition_marketplace_import_session_state('${sessId}', '${tenA}', '${stoA}', '${usrA}', NULL, 'completed', NULL, '{"imported":1}'::jsonb, NULL, '${claim2.attemptToken}');`,
        ),
      'durable_statement_and_summary_required',
      'Cannot complete without durable statement_id',
    );

    // Worker 2 completes legitimately -> completed is terminal
    const doneRes = JSON.parse(
      sqlAsRole(
        targetDb,
        'service_role',
        `SELECT public.transition_marketplace_import_session_state('${sessId}', '${tenA}', '${stoA}', '${usrA}', NULL, 'completed', '${durableStmtId}', '{"imported":1}'::jsonb, NULL, '${claim2.attemptToken}')::text;`,
      ),
    );
    assert(doneRes.status === 'completed', 'Worker 2 completion must succeed');

    for (const forbiddenTarget of ['failed', 'expired', 'completed']) {
      assertThrows(
        () =>
          sqlAsRole(
            targetDb,
            'service_role',
            `SELECT public.transition_marketplace_import_session_state('${sessId}', '${tenA}', '${stoA}', '${usrA}', '${tokHash}', '${forbiddenTarget}', '${durableStmtId}', '{"x":1}'::jsonb, 'err', '${claim2.attemptToken}');`,
          ),
        'completed_session_is_terminal',
        `completed -> ${forbiddenTarget} must be rejected`,
      );
    }

    // Idempotent replay requires valid preview_token_hash
    assertThrows(
      () =>
        sqlAsRole(
          targetDb,
          'service_role',
          `SELECT public.transition_marketplace_import_session_state('${sessId}', '${tenA}', '${stoA}', '${usrA}', '${sha256('wrong')}', 'processing');`,
        ),
      'invalid_preview_token',
      'Idempotent replay must still verify preview token',
    );
    const replayOk = JSON.parse(
      sqlAsRole(
        targetDb,
        'service_role',
        `SELECT public.transition_marketplace_import_session_state('${sessId}', '${tenA}', '${stoA}', '${usrA}', '${tokHash}', 'processing')::text;`,
      ),
    );
    assert(replayOk.idempotentHit === true && replayOk.status === 'completed', 'Valid idempotent replay must succeed');
    console.log('OK: Session fencing token, strict terminal state machine, and durable completion verified');

    // 4. Upsert entry revision: forbid confirmed_payout, validate params, component granularity, A->B->A
    assertThrows(
      () =>
        sqlAsRole(
          targetDb,
          'service_role',
          `SELECT public.upsert_marketplace_settlement_entry_revision(
            '${tenA}', '${stoA}', '${ordA}', '${durableStmtId}', '99food', '${extId}',
            'SAAS-99FOOD-XLSX-SNAP1', 'confirmed_payout', 1955, 'official_statement_import',
            '${sha256('cp1')}', '99food::confirmed::${extId}', '${sha256('cp-fp')}',
            'Ganhos do pedido', 'bank_receipt_verified', 'verified', '${usrA}'
          );`,
        ),
      'confirmed_payout_forbidden_in_entry_revision_rpc',
      'confirmed_payout must be forbidden even if bank_receipt_verified is claimed',
    );

    assertThrows(
      () =>
        sqlAsRole(
          targetDb,
          'service_role',
          `SELECT public.upsert_marketplace_settlement_entry_revision(
            '${tenA}', '${stoA}', '${ordA}', '${durableStmtId}', '99food', '${extId}',
            'WRONG-REF', 'commission', 235, 'official_statement_import',
            '${sha256('wr')}', '99food::comm::${extId}', '${sha256('wr-fp')}',
            'Ganhos do pedido', 'user_uploaded_validated_layout', 'verified', '${usrA}'
          );`,
        ),
      'statement_ref_mismatch',
      'Mismatched statement_ref must fail',
    );

    assertThrows(
      () =>
        sqlAsRole(
          targetDb,
          'service_role',
          `SELECT public.upsert_marketplace_settlement_entry_revision(
            '${tenA}', '${stoA}', '${ordA}', '${durableStmtId}', '99food', 'WRONG-EXT-ID',
            'SAAS-99FOOD-XLSX-SNAP1', 'commission', 235, 'official_statement_import',
            '${sha256('wo')}', '99food::comm::${extId}', '${sha256('wo-fp')}',
            'Ganhos do pedido', 'user_uploaded_validated_layout', 'verified', '${usrA}'
          );`,
        ),
      'order_external_id_mismatch',
      'Mismatched external_order_id for order_id must fail',
    );

    // Same order: commission + logistics_cost coexist without superseding each other
    const commKey = `99food::Ganhos do pedido::${extId}::2026-11-09::910001::commission`;
    const logKey = `99food::Ganhos do pedido::${extId}::2026-11-09::910001::logistics_cost`;
    sqlAsRole(
      targetDb,
      'service_role',
      `SELECT public.upsert_marketplace_settlement_entry_revision(
        '${tenA}', '${stoA}', '${ordA}', '${durableStmtId}', '99food', '${extId}',
        'SAAS-99FOOD-XLSX-SNAP1', 'commission', 235, 'official_statement_import',
        '${sha256('c1')}', '${commKey}', '${sha256('comm-235')}',
        'Ganhos do pedido', 'user_uploaded_validated_layout', 'verified', '${usrA}'
      );
      SELECT public.upsert_marketplace_settlement_entry_revision(
        '${tenA}', '${stoA}', '${ordA}', '${durableStmtId}', '99food', '${extId}',
        'SAAS-99FOOD-XLSX-SNAP1', 'logistics_cost', 349, 'official_statement_import',
        '${sha256('l1')}', '${logKey}', '${sha256('log-349')}',
        'Ganhos do pedido', 'user_uploaded_validated_layout', 'verified', '${usrA}'
      );`,
    );
    const bothEffective = Number(sql(targetDb, `SELECT count(*) FROM public.marketplace_settlement_entries WHERE tenant_id='${tenA}' AND logical_entry_key IN ('${commKey}', '${logKey}') AND is_effective=true;`));
    assert(bothEffective === 2, `Commission and logistics_cost must both remain effective, got ${bothEffective}`);

    // Revision A -> B -> A across 3 valid documents
    const stmtRev2Id = '77777777-7777-4777-8777-777777777702';
    const stmtRev3Id = '77777777-7777-4777-8777-777777777703';
    sql(
      targetDb,
      `INSERT INTO public.marketplace_settlement_statements (
        id, tenant_id, store_id, provider, statement_ref, document_revision,
        source, reference_origin, trust_level, previous_statement_id, file_sha256, status
      ) VALUES (
        '${stmtRev2Id}', '${tenA}', '${stoA}', '99food', 'SAAS-99FOOD-XLSX-SNAP2', 1,
        'official_statement_import', 'saas_internal_file_hash', 'user_uploaded_validated_layout', '${durableStmtId}', '${sha256('file-aba-2')}', 'reconciled'
      ), (
        '${stmtRev3Id}', '${tenA}', '${stoA}', '99food', 'SAAS-99FOOD-XLSX-SNAP3', 1,
        'official_statement_import', 'saas_internal_file_hash', 'user_uploaded_validated_layout', '${stmtRev2Id}', '${sha256('file-aba-3')}', 'reconciled'
      );`,
    );

    const revB = JSON.parse(
      sqlAsRole(
        targetDb,
        'service_role',
        `SELECT public.upsert_marketplace_settlement_entry_revision(
          '${tenA}', '${stoA}', '${ordA}', '${stmtRev2Id}', '99food', '${extId}',
          'SAAS-99FOOD-XLSX-SNAP2', 'commission', 300, 'official_statement_import',
          '${sha256('c-b')}', '${commKey}', '${sha256('comm-300')}',
          'Ganhos do pedido', 'user_uploaded_validated_layout', 'verified', '${usrA}'
        )::text;`,
      ),
    );
    assert(revB.action === 'superseded_revision' && revB.entryRevision === 2, 'A -> B must supersede to rev 2');

    const revBackToA = JSON.parse(
      sqlAsRole(
        targetDb,
        'service_role',
        `SELECT public.upsert_marketplace_settlement_entry_revision(
          '${tenA}', '${stoA}', '${ordA}', '${stmtRev3Id}', '99food', '${extId}',
          'SAAS-99FOOD-XLSX-SNAP3', 'commission', 235, 'official_statement_import',
          '${sha256('c-a2')}', '${commKey}', '${sha256('comm-235')}',
          'Ganhos do pedido', 'user_uploaded_validated_layout', 'verified', '${usrA}'
        )::text;`,
      ),
    );
    assert(revBackToA.action === 'superseded_revision' && revBackToA.entryRevision === 3 && revBackToA.isEffective === true, `B -> A must succeed as rev 3 effective, got ${JSON.stringify(revBackToA)}`);

    // Re-importing Doc 3 is idempotent
    const repeatDoc3 = JSON.parse(
      sqlAsRole(
        targetDb,
        'service_role',
        `SELECT public.upsert_marketplace_settlement_entry_revision(
          '${tenA}', '${stoA}', '${ordA}', '${stmtRev3Id}', '99food', '${extId}',
          'SAAS-99FOOD-XLSX-SNAP3', 'commission', 235, 'official_statement_import',
          '${sha256('c-a2')}', '${commKey}', '${sha256('comm-235')}',
          'Ganhos do pedido', 'user_uploaded_validated_layout', 'verified', '${usrA}'
        )::text;`,
      ),
    );
    assert(repeatDoc3.action === 'skipped_duplicate', 'Re-importing Doc 3 must return skipped_duplicate');

    const commHistCount = Number(sql(targetDb, `SELECT count(*) FROM public.marketplace_settlement_entries WHERE tenant_id='${tenA}' AND logical_entry_key='${commKey}';`));
    const commEffSum = Number(sql(targetDb, `SELECT COALESCE(SUM(amount_cents),0) FROM public.marketplace_settlement_entries WHERE tenant_id='${tenA}' AND logical_entry_key='${commKey}' AND is_effective=true;`));
    assert(commHistCount === 3 && commEffSum === 235, `Expected 3 historical rows & effective sum 235, got count=${commHistCount}, sum=${commEffSum}`);
    console.log('OK: Component granularity, strict param checks, and A->B->A revision history verified');

    // 5. Precedence in reconcile_external_order_financials: official_api > user_uploaded_validated_layout, & settled order preserved
    const apiStmtId = '77777777-7777-4777-8777-777777777709';
    const settledBatchId = '88888888-8888-4888-8888-888888888801';
    sql(
      targetDb,
      `INSERT INTO public.marketplace_settlement_statements (
        id, tenant_id, store_id, provider, statement_ref, document_revision,
        source, reference_origin, trust_level, status
      ) VALUES (
        '${apiStmtId}', '${tenA}', '${stoA}', '99food', 'OFFICIAL-API-99-1', 1,
        'official_financial_api', 'platform_issued', 'official_api', 'reconciled'
      );
      INSERT INTO public.marketplace_payout_batches (
        id, tenant_id, store_id, statement_id, provider, batch_ref, statement_ref,
        source, net_transfer_cents, transfer_status, transferred_at
      ) VALUES (
        '${settledBatchId}', '${tenA}', '${stoA}', '${apiStmtId}', '99food', 'BANK-BATCH-1', 'OFFICIAL-API-99-1',
        'official_financial_api', 4500, 'transferred', '2026-11-16T02:00:00Z'
      );`,
    );

    // Apply official_api commission (235) and settled confirmed_payout (4500) on ordSettled
    sqlAsRole(
      targetDb,
      'service_role',
      `SELECT public.reconcile_external_order_financials(
        '${tenA}', '${stoA}', '99food', '${extSettledId}',
        jsonb_build_object(
          'source', 'official_financial_api',
          'statementId', '${apiStmtId}',
          'statementRef', 'OFFICIAL-API-99-1',
          'batchId', '${settledBatchId}',
          'batchRef', 'BANK-BATCH-1',
          'settledAt', '2026-11-16T02:00:00Z',
          'platformCommissionCents', 235,
          'confirmedPayoutCents', 4500
        )
      );`,
    );

    // User-uploaded XLSX attempts to overwrite official_api commission (235 -> 999) AND settle ordA -> skipped/rejected!
    const uploadTry = JSON.parse(
      sqlAsRole(
        targetDb,
        'service_role',
        `SELECT public.reconcile_external_order_financials(
          '${tenA}', '${stoA}', '99food', '${extSettledId}',
          jsonb_build_object(
            'source', 'official_statement_import',
            'statementId', '${durableStmtId}',
            'statementRef', 'SAAS-99FOOD-XLSX-SNAP1',
            'documentRevision', 1,
            'forceCorrection', true,
            'platformCommissionCents', 999,
            'confirmedPayoutCents', 1000
          )
        )::text;`,
      ),
    );
    assert(uploadTry.decisions.platform_commission === 'skipped_precedence', `Upload must not override official_api commission, got ${JSON.stringify(uploadTry.decisions)}`);
    assert(uploadTry.decisions.confirmed_payout === 'rejected_unverified_source', `Upload must not settle confirmed_payout, got ${JSON.stringify(uploadTry.decisions)}`);

    const settledCheck = sql(targetDb, `SELECT platform_commission_cents || '|' || confirmed_payout_cents || '|' || subtotal_cents || '|' || total_cents FROM public.orders WHERE id='${ordSettled}';`);
    assert(settledCheck === '235|4500|5000|5000', `Settled order and commercial totals must be preserved: ${settledCheck}`);
    console.log('OK: Trust-level precedence & settled payout preservation in reconcile_external_order_financials verified');

    // Parallel race test on a fresh session
    const raceSessId = '99999999-9999-4999-8999-999999999993';
    sql(
      targetDb,
      `INSERT INTO public.marketplace_statement_import_sessions (
        id, tenant_id, store_id, provider, adapter_kind, actor_user_id,
        file_sha256, payload_sha256, preview_token_hash, internal_statement_ref,
        frozen_payload, expires_at
      ) VALUES (
        '${raceSessId}', '${tenA}', '${stoA}', '99food', '99food_xlsx', '${usrA}',
        '${sha256('race')}', '${sha256('racep')}', '${tokHash}', 'SAAS-99FOOD-RACE',
        '{}'::jsonb, now() + interval '15 minutes'
      );`,
    );
    const raceQuery = `BEGIN; SET LOCAL ROLE service_role; SELECT public.transition_marketplace_import_session_state('${raceSessId}', '${tenA}', '${stoA}', '${usrA}', '${tokHash}', 'processing'); COMMIT;`;
    const [r1, r2] = await Promise.allSettled([sqlAsync(targetDb, raceQuery), sqlAsync(targetDb, raceQuery)]);
    const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled').length;
    const rejected = [r1, r2].filter((r) => r.status === 'rejected').length;
    assert(fulfilled === 1 && rejected === 1, `Expected 1 winner & 1 loser in parallel session race, got ${fulfilled}/${rejected}`);
    console.log('OK: Parallel connection race verified (1 winner, 1 blocked)');

    console.log('ALL MIGRATION #32 HARDENED POSTGRESQL 17.11 CHECKS PASSED');
  } finally {
    try { run('docker', ['rm', '-f', dbContainer]); } catch {}
    try { run('docker', ['network', 'rm', network]); } catch {}
  }
})();
