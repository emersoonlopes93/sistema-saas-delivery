import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { assertFixtureDestination, assertFixtureIntent } from './fixture-authorization.js';

const { createFixtureLedger, readFixtureLedger } = require('../scripts/remote-fixture-ledger.cjs');
const { cleanupRemoteFixtures, requireCleanupArguments } = require('../scripts/remote-fixture-cleanup.cjs');

const project = 'zuysaglsyixtxszmrlex';
test('remote fixtures require explicit write intent even when credentials are present', () => {
  const env = { SUPABASE_URL: `https://${project}.supabase.co`, SUPABASE_SECRET_KEY: 'test-secret' };
  assert.throws(() => assertFixtureIntent(env));
  assert.throws(() => assertFixtureDestination(env));
  assert.throws(() => assertFixtureDestination({ ...env, CONNECTED_FIXTURE_PROJECT: project }));
});
test('fixture destination is pinned to the authorized development project', () => {
  const env = { CONNECTED_FIXTURE_PROJECT: project, CONNECTED_FIXTURE_CONFIRM: `WRITE_FIXTURES:${project}` };
  assert.doesNotThrow(() => assertFixtureDestination({ ...env, SUPABASE_URL: `https://${project}.supabase.co` }));
  for (const url of ['https://other.supabase.co', `https://${project}.supabase.co.attacker.invalid`, `https://user:password@${project}.supabase.co`, `http://${project}.supabase.co`, '']) {
    assert.throws(() => assertFixtureDestination({ ...env, SUPABASE_URL: url }));
  }
});
test('remote write guard requires a cleanup authorization too', () => {
  const { requireWriteConfirmation } = require('../scripts/connected-write-guard.cjs');
  assert.throws(() => requireWriteConfirmation(['--project', project, `--confirm-write=${project}`]));
  assert.doesNotThrow(() => requireWriteConfirmation(['--project', project, `--confirm-write=${project}`, '--cleanup-fixtures']));
});
test('both compiled connected suites fail closed before loading local credentials', () => {
  const env: NodeJS.ProcessEnv = { ...process.env, SUPABASE_URL: `https://${project}.supabase.co`, SUPABASE_SECRET_KEY: 'credential-present-for-test' };
  delete env.CONNECTED_FIXTURE_PROJECT;
  delete env.CONNECTED_FIXTURE_CONFIRM;
  for (const name of ['catalog-connected.connected.js', 'settings-connected.connected.js']) {
    const result = spawnSync(process.execPath, [resolve(__dirname, name)], { cwd: resolve(__dirname, '..'), env, encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stdout + result.stderr, /confirmação explícita/);
    const wrongProject = spawnSync(process.execPath, [resolve(__dirname, name)], { cwd: resolve(__dirname, '..'), env: { ...env, SUPABASE_URL: 'https://other.supabase.co', CONNECTED_FIXTURE_PROJECT: project, CONNECTED_FIXTURE_CONFIRM: `WRITE_FIXTURES:${project}` }, encoding: 'utf8' });
    assert.notEqual(wrongProject.status, 0);
    assert.match(wrongProject.stdout + wrongProject.stderr, /não corresponde ao projeto DEV autorizado/);
  }
});
test('offline network guard rejects outbound remote sockets', () => {
  const guard = resolve(__dirname, '../scripts/block-remote-network.cjs');
  const child = spawnSync(process.execPath, ['--require', guard, '-e', "try { require('node:net').connect({host:'example.invalid',port:443}); process.exit(2) } catch(e) { if (!e.message.includes('blocked')) process.exit(3) }"], { encoding: 'utf8' });
  assert.equal(child.status, 0);
});
test('fixture ledger persists exact identifiers for interrupted remote runs', () => {
  const directory = mkdtempSync(resolve(tmpdir(), 'saas-fixture-ledger-'));
  try {
    const ledger = createFixtureLedger({ projectId: project, root: directory, runId: 'run-safe' });
    ledger.track('authUsers', '11111111-1111-4111-8111-111111111111');
    ledger.track('tenants', '22222222-2222-4222-8222-222222222222');
    ledger.track('stores', '33333333-3333-4333-8333-333333333333');
    ledger.finish('interrupted', { signal: 'SIGINT' });
    const persisted = readFixtureLedger(ledger.file);
    assert.equal(persisted.status, 'interrupted');
    assert.deepEqual(persisted.fixtures.tenants, ['22222222-2222-4222-8222-222222222222']);
    assert.throws(() => requireCleanupArguments(['--manifest', ledger.file, '--confirm-cleanup=other-run'], project));
    assert.doesNotThrow(() => requireCleanupArguments(['--manifest', ledger.file, '--confirm-cleanup=run-safe'], project));
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
test('cleanup reports residuals instead of claiming success', async () => {
  const deleted: string[] = [];
  const query = (table: string) => ({
    delete: () => ({ in: async (_column: string, _values: string[]) => { deleted.push(table); return { error: null }; } }),
    select: (_columns: string, options?: { head?: boolean }) => options?.head ? ({ in: async () => ({ count: 1, error: null }) }) : ({ eq() { return this; }, like: async () => ({ data: [], error: null }) }),
  });
  const admin = { from: query, schema: () => ({ from: query }), storage: { from: () => ({ remove: async () => ({ error: null }) }) }, auth: { admin: { deleteUser: async () => ({ error: null }), getUserById: async () => ({ data: { user: null }, error: { status: 404 } }) } } };
  const result = await cleanupRemoteFixtures({ admin, ledger: { fixtures: { tenants: ['22222222-2222-4222-8222-222222222222'], stores: [], authUsers: [], plans: [] } } });
  assert.equal(result.cleaned, false);
  assert.ok(result.failures.some((message: string) => message.startsWith('residual fixtures:')));
  assert.ok(deleted.includes('catalog_products'));
});
