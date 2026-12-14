'use strict';

const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');

const suffix = `${process.pid}-${Date.now().toString(36)}`;
const network = `mvp21b-cursor-${suffix}`;
const pg = `${network}-db`;
const rest = `${network}-rest`;
function docker(...args) {
  let input;
  if (Array.isArray(args[0])) {
    input = args[1];
    args = args[0];
  }
  return execFileSync('docker', args, { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const resources = { network: false, pg: false, rest: false };

function sql(text) {
  return docker(['exec', '-i', pg, 'psql', '-X', '-At', '-q', '-h', '127.0.0.1', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1'], text).trim();
}

async function waitForStableSql() {
  const deadline = Date.now() + 60_000;
  let consecutive = 0;
  while (Date.now() < deadline) {
    try {
      if (docker('inspect', '-f', '{{.State.Running}}', pg) !== 'true') throw new Error('container stopped');
      docker('exec', pg, 'pg_isready', '-h', '127.0.0.1', '-p', '5432', '-U', 'postgres', '-d', 'postgres');
      consecutive = sql('SELECT 1') === '1' ? consecutive + 1 : 0;
      if (consecutive >= 3) return;
    } catch {
      consecutive = 0;
    }
    await sleep(500);
  }
  const logs = (() => {
    try { return docker('logs', '--tail', '80', pg); } catch { return 'unavailable'; }
  })();
  throw new Error(`PostgreSQL readiness timed out after 60s; sanitized logs:\n${logs}`);
}

async function waitForPostgrest(port) {
  const deadline = Date.now() + 60_000;
  let consecutive = 0;
  while (Date.now() < deadline) {
    try {
      if (docker('inspect', '-f', '{{.State.Running}}', rest) !== 'true') throw new Error('container stopped');
      const response = await fetch(`http://127.0.0.1:${port}/orders?select=id&limit=1`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = await response.json();
      if (!Array.isArray(body)) throw new Error('unexpected response');
      consecutive += 1;
      if (consecutive >= 3) return;
    } catch {
      consecutive = 0;
    }
    await sleep(500);
  }
  const logs = (() => {
    try { return docker('logs', '--tail', '80', rest); } catch { return 'unavailable'; }
  })();
  throw new Error(`PostgREST readiness timed out after 60s; sanitized logs:\n${logs}`);
}

function uuidFor(index) {
  return require('node:crypto').createHash('md5').update(String(index)).digest('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

function buildFixtureSql() {
  const rows = [];
  const add = (index, tenant, store, createdAt, source, externalProvider, status) =>
    rows.push(`('${uuidFor(index)}','${tenant}','${store}','${createdAt}','${source}',${externalProvider ? `'${externalProvider}'` : 'NULL'},'${status}')`);

  for (let i = 1; i <= 600; i++) {
    const group = Math.floor((i - 1) / 12);
    const createdAt = `2026-12-10T12:${String(10 - Math.floor(group / 60)).padStart(2, '0')}:${String(59 - (group % 60)).padStart(2, '0')}.000Z`;
    const source = i <= 300 ? '99food' : 'marketplace';
    const externalProvider = i <= 300 ? null : '99food';
    add(i, 't1', 's1', createdAt, source, externalProvider, 'pending');
  }
  for (let i = 601; i <= 700; i++) add(i, 't1', 's1', '2026-12-10T11:00:00.000Z', 'ifood', 'ifood', 'pending');
  for (let i = 701; i <= 800; i++) add(i, 't1', 's1', '2026-12-10T11:00:00.000Z', 'storefront', null, 'pending');
  for (let i = 801; i <= 900; i++) add(i, 't1', 's1', '2026-12-10T11:00:00.000Z', 'pos', null, 'pending');
  for (let i = 901; i <= 1000; i++) add(i, 't1', 's1', '2026-12-10T11:00:00.000Z', '99food', null, 'delivered');
  for (let i = 1001; i <= 1100; i++) add(i, 't1', 's2', '2026-12-10T11:00:00.000Z', '99food', null, 'pending');
  for (let i = 1101; i <= 1200; i++) add(i, 't2', 's1', '2026-12-10T11:00:00.000Z', '99food', null, 'pending');

  return `CREATE TABLE public.orders(
    id uuid PRIMARY KEY,
    tenant_id text NOT NULL,
    store_id text NOT NULL,
    created_at timestamptz NOT NULL,
    source text NOT NULL,
    external_provider text,
    operational_status text NOT NULL
  );
  INSERT INTO public.orders(id,tenant_id,store_id,created_at,source,external_provider,operational_status)
  VALUES ${rows.join(',')};`;
}

async function main() {
  let port;
  try {
    docker('network', 'create', network);
    resources.network = true;
    docker('run', '-d', '--name', pg, '--network', network, '-e', 'POSTGRES_PASSWORD=synthetic-test-password', 'postgres:17.11');
    resources.pg = true;
    if (process.env.MVP21B_FORCE_POSTGRES_READINESS_FAILURE === '1') {
      throw new Error('Forced PostgreSQL readiness failure for cleanup validation');
    }
    await waitForStableSql();
    sql(buildFixtureSql());

    docker('run', '-d', '--name', rest, '--network', network, '-p', '127.0.0.1::3000',
      '-e', `PGRST_DB_URI=postgres://postgres:synthetic-test-password@${pg}:5432/postgres?sslmode=disable`,
      '-e', 'PGRST_DB_SCHEMAS=public', '-e', 'PGRST_DB_ANON_ROLE=postgres',
      'postgrest/postgrest:v14.18');
    resources.rest = true;
    const binding = docker('port', rest, '3000/tcp');
    port = Number(binding.match(/:(\d+)$/)?.[1]);
    assert.ok(port > 0, 'PostgREST must bind to a local port');
    assert.match(binding, /^127\.0\.0\.1:/, 'PostgREST must bind only to loopback');
    await waitForPostgrest(port);

    const expected = Array.from({ length: 600 }, (_, index) => {
      const i = index + 1;
      const group = Math.floor((i - 1) / 12);
      const createdAt = `2026-12-10T12:${String(10 - Math.floor(group / 60)).padStart(2, '0')}:${String(59 - (group % 60)).padStart(2, '0')}.000Z`;
      return { id: uuidFor(i), created_at: createdAt };
    }).sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));

    const getPage = async (cursor) => {
      const params = new URLSearchParams({
        select: 'id,created_at,source,external_provider',
        tenant_id: 'eq.t1',
        store_id: 'eq.s1',
        operational_status: 'eq.pending',
        order: 'created_at.desc,id.desc',
        limit: '50',
      });
      const sourceFilter = 'source.eq.99food,external_provider.eq.99food';
      params.append('or', cursor
        ? `(and(or(${sourceFilter}),or(created_at.lt.${cursor.created_at},and(created_at.eq.${cursor.created_at},id.lt.${cursor.id}))))`
        : `(${sourceFilter})`);
      const response = await fetch(`http://127.0.0.1:${port}/orders?${params}`);
      if (!response.ok) throw new Error(`PostgREST HTTP ${response.status}`);
      return response.json();
    };

    const pages = [];
    let cursor;
    do {
      const page = await getPage(cursor);
      assert.ok(page.length > 0 && page.length <= 50);
      pages.push(...page);
      cursor = page.at(-1);
    } while (pages.length < expected.length);

    const returnedIds = pages.map((row) => row.id);
    assert.deepEqual(returnedIds, expected.map((row) => row.id), 'pagination must return the exact eligible set');
    assert.equal(new Set(returnedIds).size, 600, 'pagination must not duplicate IDs');
    assert.ok(pages.every((row) => row.source === '99food' || row.external_provider === '99food'));
    assert.equal(pages.filter((row) => row.created_at === pages[0].created_at).length, 12);
    assert.ok(pages.slice(0, 50).some((row) => row.created_at === pages[49].created_at), 'equal timestamps must cross the first page boundary');

    const removedIds = expected.slice(50, 60).map((row) => row.id);
    sql(`UPDATE public.orders SET operational_status='delivered' WHERE id IN (${removedIds.map((id) => `'${id}'`).join(',')})`);
    const afterRemoval = [];
    cursor = pages[49];
    do {
      const page = await getPage(cursor);
      afterRemoval.push(...page);
      cursor = page.at(-1);
    } while (afterRemoval.length < 540);

    assert.deepEqual(afterRemoval.map((row) => row.id), expected.slice(50).filter((row) => !removedIds.includes(row.id)).map((row) => row.id));
    assert.equal(new Set(afterRemoval.map((row) => row.id)).size, 540);
    assert.equal(sql("SELECT count(*) FROM public.orders WHERE tenant_id='t1' AND store_id='s1' AND operational_status='pending' AND (source='99food' OR external_provider='99food')"), '590');
    assert.equal(sql("SELECT count(*) FROM public.orders WHERE tenant_id='t1' AND store_id='s1' AND operational_status='pending' AND source='99food'"), '290');
    assert.equal(sql("SELECT count(*) FROM public.orders WHERE tenant_id='t1' AND store_id='s1' AND operational_status='pending' AND external_provider='99food'"), '300');

    console.log('POSTGREST_CURSOR_INTEGRATION_PASS: 600 eligible, 12 equal-timestamp rows per group, exact cursor continuity, tenant/store/source isolation, and concurrent removals');
  } finally {
    const cleanupErrors = [];
    for (const name of [rest, pg]) {
      try {
        if (docker('ps', '-aq', '--filter', `name=^/${name}$`).trim()) docker('rm', '-f', '-v', name);
      } catch (error) {
        cleanupErrors.push(`${name}: ${error.message}`);
      }
    }
    if (resources.network) {
      try { docker('network', 'rm', network); } catch (error) { cleanupErrors.push(`${network}: ${error.message}`); }
    }
    for (const name of [rest, pg]) {
      if (docker('ps', '-aq', '--filter', `name=^/${name}$`).trim()) cleanupErrors.push(`${name}: residual container`);
    }
    try { docker('network', 'inspect', network); cleanupErrors.push(`${network}: residual network`); } catch {}
    if (cleanupErrors.length) throw new Error(`Disposable cleanup failed: ${cleanupErrors.join('; ')}`);
  }
}

main().catch((error) => {
  console.error('ISOLATED_TEST_FAILURE:', error.message);
  process.exitCode = 1;
});
