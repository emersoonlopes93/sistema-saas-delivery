// Verificação real de upgrade da 32ª migration (MVP-10.4 Fase 2C.3) sobre as 31 migrations
// anteriores em PostgreSQL/PostGIS 17.11 descartável (sem conexão com DEV).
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

    assert(allMigs.length === 32, `Expected 32 migrations, found ${allMigs.length}`);
    for (const mig of allMigs) {
      const content = fs.readFileSync(path.join(migDir, mig), 'utf8');
      sql(targetDb, content);
    }
    console.log(`OK: Applied all ${allMigs.length} migrations cleanly in PostgreSQL 17.11`);

    // Seed multi-tenant fixtures
    const tenA = '11111111-1111-4111-8111-111111111111';
    const tenB = '22222222-2222-4222-8222-222222222222';
    const stoA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const stoB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const usrA = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const usrB = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const ordA = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const extId = '7999000000000000101';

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
    console.log('OK: RLS & Data API lockdown verified for anon and authenticated');

    // 2. FK integrity
    assertThrows(
      () =>
        sql(
          targetDb,
          `INSERT INTO public.marketplace_statement_import_sessions (
            tenant_id, store_id, provider, adapter_kind, actor_user_id,
            file_sha256, payload_sha256, preview_token_hash, internal_statement_ref,
            frozen_payload, expires_at
          ) VALUES (
            '${tenA}', '${stoB}', '99food', '99food_xlsx', '${usrA}',
            '${sha256('f')}', '${sha256('p')}', '${sha256('tok')}', 'SAAS-99FOOD-1',
            '{}'::jsonb, now() + interval '15 minutes'
          );`,
        ),
      'violates foreign key constraint',
      'Cross-tenant store FK must reject mismatched (tenant_id, store_id)',
    );
    console.log('OK: Composite FK integrity verified');

    // 3. Distributed session transitions, failure recovery, replay, expiration, and concurrency
    const sessId = '99999999-9999-4999-8999-999999999991';
    const tokHash = sha256('secret-preview-token');
    const expSessId = '99999999-9999-4999-8999-999999999992';

    sql(
      targetDb,
      `
      INSERT INTO public.marketplace_statement_import_sessions (
        id, tenant_id, store_id, provider, adapter_kind, actor_user_id,
        file_sha256, payload_sha256, preview_token_hash, internal_statement_ref,
        frozen_payload, expires_at
      ) VALUES (
        '${sessId}', '${tenA}', '${stoA}', '99food', '99food_xlsx', '${usrA}',
        '${sha256('file1')}', '${sha256('payload1')}', '${tokHash}', 'SAAS-99FOOD-FILE1',
        '{"ok":true}'::jsonb, now() + interval '15 minutes'
      ), (
        '${expSessId}', '${tenA}', '${stoA}', '99food', '99food_xlsx', '${usrA}',
        '${sha256('file2')}', '${sha256('payload2')}', '${tokHash}', 'SAAS-99FOOD-FILE2',
        '{"ok":true}'::jsonb, now() - interval '1 minute'
      );
      `,
    );

    // Cross-tenant / cross-user / wrong-token blocked
    assertThrows(
      () =>
        sqlAsRole(
          targetDb,
          'service_role',
          `SELECT public.transition_marketplace_import_session_state('${sessId}', '${tenB}', '${stoB}', '${usrA}', '${tokHash}', 'processing');`,
        ),
      'import_session_scope_forbidden',
      'Cross-tenant session access must fail',
    );
    assertThrows(
      () =>
        sqlAsRole(
          targetDb,
          'service_role',
          `SELECT public.transition_marketplace_import_session_state('${sessId}', '${tenA}', '${stoA}', '${usrB}', '${tokHash}', 'processing');`,
        ),
      'import_session_scope_forbidden',
      'Cross-user session access must fail',
    );
    assertThrows(
      () =>
        sqlAsRole(
          targetDb,
          'service_role',
          `SELECT public.transition_marketplace_import_session_state('${sessId}', '${tenA}', '${stoA}', '${usrA}', '${sha256('wrong')}', 'processing');`,
        ),
      'invalid_preview_token',
      'Wrong preview token must fail',
    );

    // Expired session transitions to expired and blocks processing
    assertThrows(
      () =>
        sqlAsRole(
          targetDb,
          'service_role',
          `SELECT public.transition_marketplace_import_session_state('${expSessId}', '${tenA}', '${stoA}', '${usrA}', '${tokHash}', 'processing');`,
        ),
      'import_session_expired',
      'Expired session must fail',
    );
    sqlAsRole(
      targetDb,
      'service_role',
      `SELECT public.transition_marketplace_import_session_state('${expSessId}', '${tenA}', '${stoA}', '${usrA}', NULL, 'expired');`,
    );
    const expStatus = sql(targetDb, `SELECT import_status FROM public.marketplace_statement_import_sessions WHERE id='${expSessId}';`);
    assert(expStatus === 'expired', `Expected expired, got ${expStatus}`);

    // Failure recovery: previewed -> processing -> failed -> processing -> completed -> idempotent replay
    sqlAsRole(
      targetDb,
      'service_role',
      `SELECT public.transition_marketplace_import_session_state('${sessId}', '${tenA}', '${stoA}', '${usrA}', '${tokHash}', 'processing');`,
    );
    // While processing, a concurrent caller must be blocked!
    assertThrows(
      () =>
        sqlAsRole(
          targetDb,
          'service_role',
          `SELECT public.transition_marketplace_import_session_state('${sessId}', '${tenA}', '${stoA}', '${usrA}', '${tokHash}', 'processing');`,
        ),
      'import_session_already_processing',
      'Concurrent second processing claim must fail',
    );
    // Simulate failure: consumed_at must still be NULL
    sqlAsRole(
      targetDb,
      'service_role',
      `SELECT public.transition_marketplace_import_session_state('${sessId}', '${tenA}', '${stoA}', '${usrA}', NULL, 'failed', NULL, NULL, 'mid_batch_error');`,
    );
    const consumedAfterFail = sql(targetDb, `SELECT COALESCE(consumed_at::text, 'NULL') FROM public.marketplace_statement_import_sessions WHERE id='${sessId}';`);
    assert(consumedAfterFail === 'NULL', 'consumed_at must remain NULL after failed transition');

    // Recover and complete
    sqlAsRole(
      targetDb,
      'service_role',
      `SELECT public.transition_marketplace_import_session_state('${sessId}', '${tenA}', '${stoA}', '${usrA}', '${tokHash}', 'processing');`,
    );
    sqlAsRole(
      targetDb,
      'service_role',
      `SELECT public.transition_marketplace_import_session_state('${sessId}', '${tenA}', '${stoA}', '${usrA}', NULL, 'completed', NULL, '{"imported":1}'::jsonb);`,
    );
    const replayJson = JSON.parse(
      sqlAsRole(
        targetDb,
        'service_role',
        `SELECT public.transition_marketplace_import_session_state('${sessId}', '${tenA}', '${stoA}', '${usrA}', '${tokHash}', 'processing')::text;`,
      ),
    );
    assert(replayJson.idempotentHit === true && replayJson.status === 'completed', 'Completed session replay must return idempotentHit=true');
    console.log('OK: Distributed session lifecycle, concurrency lock, failure recovery, expiration & replay verified');

    // 4. Financial Scenarios A-F: statement provenance, incremental deduplication, revisions, refunds, identical values, no bank settlement
    const stmt1Id = '77777777-7777-4777-8777-777777777701';
    const stmt2Id = '77777777-7777-4777-8777-777777777702';
    sql(
      targetDb,
      `
      INSERT INTO public.marketplace_settlement_statements (
        id, tenant_id, store_id, provider, statement_ref, document_revision,
        source, reference_origin, trust_level, file_sha256, status
      ) VALUES (
        '${stmt1Id}', '${tenA}', '${stoA}', '99food', 'SAAS-99FOOD-XLSX-SNAP1', 1,
        'official_statement_import', 'saas_internal_file_hash', 'user_uploaded_validated_layout', '${sha256('snap1')}', 'reconciled'
      ), (
        '${stmt2Id}', '${tenA}', '${stoA}', '99food', 'SAAS-99FOOD-XLSX-SNAP2', 1,
        'official_statement_import', 'saas_internal_file_hash', 'user_uploaded_validated_layout', '${sha256('snap2')}', 'reconciled'
      );
      `,
    );

    // Insert Scenario D (gain +1955 & refund -1955 sharing external_order_id) + Scenario E (two distinct entries with identical +1955) in Snap 1
    const keyGain = `99food::Ganhos do pedido::${extId}::2026-11-09T03:19:00Z::910001`;
    const fpGain = sha256('gain-1955');
    const keyRefund = `99food::Reembolsos de pedido::${extId}::2026-11-09T04:48:00Z::910001`;
    const fpRefund = sha256('refund--1955');
    const keyDistinctSameAmt = `99food::Ganhos do pedido::7999000000000000102::2026-11-09T04:08:00Z::910002`;
    const fpDistinctSameAmt = sha256('gain-1955-ord2');

    sql(
      targetDb,
      `
      INSERT INTO public.marketplace_settlement_entries (
        tenant_id, store_id, order_id, statement_id, provider, external_order_id,
        statement_ref, component_type, amount_cents, source, idempotency_hash,
        logical_entry_key, content_fingerprint_sha256, document_type, entry_trust_level
      ) VALUES (
        '${tenA}', '${stoA}', '${ordA}', '${stmt1Id}', '99food', '${extId}',
        'SAAS-99FOOD-XLSX-SNAP1', 'demonstrated_payout', 1955, 'official_statement_import', '${sha256('i1')}',
        '${keyGain}', '${fpGain}', 'Ganhos do pedido', 'user_uploaded_validated_layout'
      ), (
        '${tenA}', '${stoA}', '${ordA}', '${stmt1Id}', '99food', '${extId}',
        'SAAS-99FOOD-XLSX-SNAP1', 'refund', -1955, 'official_statement_import', '${sha256('i2')}',
        '${keyRefund}', '${fpRefund}', 'Reembolsos de pedido', 'user_uploaded_validated_layout'
      ), (
        '${tenA}', '${stoA}', NULL, '${stmt1Id}', '99food', '7999000000000000102',
        'SAAS-99FOOD-XLSX-SNAP1', 'demonstrated_payout', 1955, 'official_statement_import', '${sha256('i3')}',
        '${keyDistinctSameAmt}', '${fpDistinctSameAmt}', 'Ganhos do pedido', 'user_uploaded_validated_layout'
      );
      `,
    );

    // Scenario A & B: Overlapping Snap 2 attempts to re-insert keyGain+fpGain (must conflict/skip via ON CONFLICT DO NOTHING) + 1 new entry
    const keyNewSnap2 = `99food::Ganhos do pedido::7999000000000000103::2026-11-16T04:19:00Z::910001`;
    const fpNewSnap2 = sha256('gain-1955-snap2');
    sql(
      targetDb,
      `
      INSERT INTO public.marketplace_settlement_entries (
        tenant_id, store_id, order_id, statement_id, provider, external_order_id,
        statement_ref, component_type, amount_cents, source, idempotency_hash,
        logical_entry_key, content_fingerprint_sha256, document_type, entry_trust_level
      ) VALUES (
        '${tenA}', '${stoA}', '${ordA}', '${stmt2Id}', '99food', '${extId}',
        'SAAS-99FOOD-XLSX-SNAP2', 'demonstrated_payout', 1955, 'official_statement_import', '${sha256('s2-dup')}',
        '${keyGain}', '${fpGain}', 'Ganhos do pedido', 'user_uploaded_validated_layout'
      ), (
        '${tenA}', '${stoA}', NULL, '${stmt2Id}', '99food', '7999000000000000103',
        'SAAS-99FOOD-XLSX-SNAP2', 'demonstrated_payout', 1955, 'official_statement_import', '${sha256('s2-new')}',
        '${keyNewSnap2}', '${fpNewSnap2}', 'Ganhos do pedido', 'user_uploaded_validated_layout'
      )
      ON CONFLICT (tenant_id, store_id, provider, logical_entry_key, content_fingerprint_sha256)
      WHERE logical_entry_key IS NOT NULL AND content_fingerprint_sha256 IS NOT NULL
      DO NOTHING;
      `,
    );

    // Scenario C: Atomic supersession revision on keyGain (1955 -> 1850) via upsert_marketplace_settlement_entry_revision
    const fpGainRevised = sha256('gain-1850-revised');
    const revOut = JSON.parse(
      sqlAsRole(
        targetDb,
        'service_role',
        `SELECT public.upsert_marketplace_settlement_entry_revision(
          '${tenA}', '${stoA}', '${ordA}', '${stmt2Id}', '99food', '${extId}',
          'SAAS-99FOOD-XLSX-SNAP2', 'demonstrated_payout', 1850, 'official_statement_import',
          '${sha256('s2-rev')}', '${keyGain}', '${fpGainRevised}',
          'Ganhos do pedido', 'user_uploaded_validated_layout', 'verified', '${usrA}'
        )::text;`,
      ),
    );
    assert(revOut.action === 'superseded_revision' && revOut.entryRevision === 2, `Expected superseded_revision rev 2, got ${JSON.stringify(revOut)}`);

    // Repeat of revised document must be skipped as duplicate
    const revRepeatOut = JSON.parse(
      sqlAsRole(
        targetDb,
        'service_role',
        `SELECT public.upsert_marketplace_settlement_entry_revision(
          '${tenA}', '${stoA}', '${ordA}', '${stmt2Id}', '99food', '${extId}',
          'SAAS-99FOOD-XLSX-SNAP2', 'demonstrated_payout', 1850, 'official_statement_import',
          '${sha256('s2-rev-dup')}', '${keyGain}', '${fpGainRevised}',
          'Ganhos do pedido', 'user_uploaded_validated_layout', 'verified', '${usrA}'
        )::text;`,
      ),
    );
    assert(revRepeatOut.action === 'skipped_duplicate', `Expected skipped_duplicate on repeat, got ${JSON.stringify(revRepeatOut)}`);

    // Effective sum for keyGain must be 1850 (no double counting!), while total historical rows = 2
    const effectiveSum = Number(sql(targetDb, `SELECT COALESCE(SUM(amount_cents),0) FROM public.marketplace_settlement_entries WHERE tenant_id='${tenA}' AND logical_entry_key='${keyGain}' AND is_effective=true;`));
    assert(effectiveSum === 1850, `Expected effective sum 1850 (no double counting), got ${effectiveSum}`);

    const entryCount = Number(sql(targetDb, `SELECT count(*) FROM public.marketplace_settlement_entries WHERE tenant_id='${tenA}';`));
    assert(entryCount === 5, `Expected 5 entries (3 snap1 + 1 new snap2 + 1 revision), got ${entryCount}`);

    // Ambiguous identification must NEVER be effective
    const ambigKey = `99food::Ganhos do pedido::7999000000000000999::ambiguous`;
    const ambigOut = JSON.parse(
      sqlAsRole(
        targetDb,
        'service_role',
        `SELECT public.upsert_marketplace_settlement_entry_revision(
          '${tenA}', '${stoA}', NULL, '${stmt2Id}', '99food', '7999000000000000999',
          'SAAS-99FOOD-XLSX-SNAP2', 'demonstrated_payout', 2500, 'official_statement_import',
          '${sha256('ambig')}', '${ambigKey}', '${sha256('ambig-fp')}',
          'Ganhos do pedido', 'user_uploaded_validated_layout', 'ambiguous_review_required', '${usrA}'
        )::text;`,
      ),
    );
    assert(ambigOut.isEffective === false, 'Ambiguous entry must have is_effective = false');

    // Forged trust_level checks:
    // (a) saas_internal_file_hash cannot claim official_api
    assertThrows(
      () =>
        sql(
          targetDb,
          `INSERT INTO public.marketplace_settlement_statements (
            tenant_id, store_id, provider, statement_ref, document_revision,
            source, reference_origin, trust_level, file_sha256, status
          ) VALUES (
            '${tenA}', '${stoA}', '99food', 'SAAS-FORGED-TRUST', 1,
            'official_statement_import', 'saas_internal_file_hash', 'official_api', '${sha256('ft')}', 'imported'
          );`,
        ),
      'marketplace_stmt_internal_hash_trust_chk',
      'saas_internal_file_hash must not allow trust_level=official_api',
    );
    // (b) confirmed_payout without bank_receipt_verified blocked
    assertThrows(
      () =>
        sqlAsRole(
          targetDb,
          'service_role',
          `SELECT public.upsert_marketplace_settlement_entry_revision(
            '${tenA}', '${stoA}', '${ordA}', '${stmt2Id}', '99food', '${extId}',
            'SAAS-99FOOD-XLSX-SNAP2', 'confirmed_payout', 1850, 'official_statement_import',
            '${sha256('forged-cp')}', '99food::confirmed::${extId}', '${sha256('forged-cp-fp')}',
            'Ganhos do pedido', 'user_uploaded_validated_layout', 'verified', '${usrA}'
          );`,
        ),
      'confirmed_payout_requires_bank_receipt_verified',
      'confirmed_payout must require bank_receipt_verified',
    );

    // Precedence: official_api (rank 2) cannot be overwritten by user_uploaded_validated_layout (rank 1)
    const apiStmtId = '77777777-7777-4777-8777-777777777709';
    const apiKey = `99food::commission::${extId}::official-api`;
    sql(
      targetDb,
      `INSERT INTO public.marketplace_settlement_statements (
        id, tenant_id, store_id, provider, statement_ref, document_revision,
        source, reference_origin, trust_level, status
      ) VALUES (
        '${apiStmtId}', '${tenA}', '${stoA}', '99food', 'OFFICIAL-API-99-1', 1,
        'official_financial_api', 'platform_issued', 'official_api', 'reconciled'
      );`,
    );
    sqlAsRole(
      targetDb,
      'service_role',
      `SELECT public.upsert_marketplace_settlement_entry_revision(
        '${tenA}', '${stoA}', '${ordA}', '${apiStmtId}', '99food', '${extId}',
        'OFFICIAL-API-99-1', 'commission', 235, 'official_financial_api',
        '${sha256('api-c')}', '${apiKey}', '${sha256('api-c-fp')}',
        'Comissão API', 'official_api', 'verified', '${usrA}'
      );`,
    );
    const uploadOverwriteOut = JSON.parse(
      sqlAsRole(
        targetDb,
        'service_role',
        `SELECT public.upsert_marketplace_settlement_entry_revision(
          '${tenA}', '${stoA}', '${ordA}', '${stmt2Id}', '99food', '${extId}',
          'SAAS-99FOOD-XLSX-SNAP2', 'commission', 999, 'official_statement_import',
          '${sha256('up-c')}', '${apiKey}', '${sha256('up-c-fp')}',
          'Comissão Upload', 'user_uploaded_validated_layout', 'verified', '${usrA}'
        )::text;`,
      ),
    );
    assert(uploadOverwriteOut.action === 'skipped_trust_precedence', `Expected skipped_trust_precedence, got ${JSON.stringify(uploadOverwriteOut)}`);

    // Reconcile demonstrated_payout via #31 RPC and verify confirmed_payout_cents & settled_at remain NULL and commercial totals untouched
    sqlAsRole(
      targetDb,
      'service_role',
      `SELECT public.reconcile_external_order_financials(
        '${tenA}', '${stoA}', '99food', '${extId}',
        jsonb_build_object(
          'source', 'official_statement_import',
          'statementId', '${stmt1Id}',
          'statementRef', 'SAAS-99FOOD-XLSX-SNAP1',
          'demonstratedPayoutCents', 1955
        )
      );`,
    );

    const ordCheck = sql(
      targetDb,
      `SELECT subtotal_cents || '|' || total_cents || '|' || operational_status || '|' || COALESCE(demonstrated_payout_cents::text,'NULL') || '|' || COALESCE(confirmed_payout_cents::text,'NULL') || '|' || COALESCE(settled_at::text,'NULL')
       FROM public.orders WHERE id='${ordA}';`,
    );
    assert(
      ordCheck === '3599|3599|delivered|1955|NULL|NULL',
      `Order integrity check failed: ${ordCheck}`,
    );
    console.log('OK: Scenarios A-E, #31 RPC compatibility, NULL bank settlement, and commercial total preservation verified');

    // Parallel connection race test on session transition
    const raceSessId = '99999999-9999-4999-8999-999999999993';
    sql(
      targetDb,
      `
      INSERT INTO public.marketplace_statement_import_sessions (
        id, tenant_id, store_id, provider, adapter_kind, actor_user_id,
        file_sha256, payload_sha256, preview_token_hash, internal_statement_ref,
        frozen_payload, expires_at
      ) VALUES (
        '${raceSessId}', '${tenA}', '${stoA}', '99food', '99food_xlsx', '${usrA}',
        '${sha256('race')}', '${sha256('racep')}', '${tokHash}', 'SAAS-99FOOD-RACE',
        '{}'::jsonb, now() + interval '15 minutes'
      );
      `,
    );

    const raceQuery = `BEGIN; SET LOCAL ROLE service_role; SELECT public.transition_marketplace_import_session_state('${raceSessId}', '${tenA}', '${stoA}', '${usrA}', '${tokHash}', 'processing'); COMMIT;`;
    const [r1, r2] = await Promise.allSettled([sqlAsync(targetDb, raceQuery), sqlAsync(targetDb, raceQuery)]);
    const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled').length;
    const rejected = [r1, r2].filter((r) => r.status === 'rejected').length;
    assert(fulfilled === 1 && rejected === 1, `Expected 1 winner & 1 loser in parallel session race, got ${fulfilled}/${rejected}`);
    console.log('OK: Parallel connection race on transition_marketplace_import_session_state verified (1 winner, 1 blocked)');

    // Stale 'processing' lease recovery after simulated process crash
    sql(
      targetDb,
      `UPDATE public.marketplace_statement_import_sessions
       SET processing_lease_expires_at = now() - interval '5 seconds'
       WHERE id='${raceSessId}';`,
    );
    const staleRecoverOut = JSON.parse(
      sqlAsRole(
        targetDb,
        'service_role',
        `SELECT public.transition_marketplace_import_session_state('${raceSessId}', '${tenA}', '${stoA}', '${usrA}', '${tokHash}', 'processing')::text;`,
      ),
    );
    assert(staleRecoverOut.recoveredFromStaleProcessing === true && staleRecoverOut.attemptCount === 2, `Expected stale processing recovery, got ${JSON.stringify(staleRecoverOut)}`);
    console.log('OK: Stale processing lease recovery after process crash verified');

    console.log('ALL MIGRATION #32 POSTGRESQL 17.11 CHECKS PASSED');
  } finally {
    try { run('docker', ['rm', '-f', dbContainer]); } catch {}
    try { run('docker', ['network', 'rm', network]); } catch {}
  }
})();
