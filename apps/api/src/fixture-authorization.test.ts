import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { assertFixtureDestination, assertFixtureIntent } from './fixture-authorization.js';

const { createFixtureLedger, readFixtureLedger, finishFixtureLedger } = require('../scripts/remote-fixture-ledger.cjs');
const { cleanupRemoteFixtures, requireCleanupArguments } = require('../scripts/remote-fixture-cleanup.cjs');
const { bootstrapRemoteValidation } = require('../scripts/remote-validation-bootstrap.cjs');
const project = 'zuysaglsyixtxszmrlex';
const url = 'https://' + project + '.supabase.co';
const args = ['--project', project, '--confirm-write=' + project, '--cleanup-fixtures'];

test('remote fixtures require explicit intent despite credentials', () => {
  const env = { SUPABASE_URL: url, SUPABASE_SECRET_KEY: 'test-secret' };
  assert.throws(() => assertFixtureIntent(env));
  assert.throws(() => assertFixtureDestination(env));
  assert.throws(() => assertFixtureDestination({ ...env, CONNECTED_FIXTURE_PROJECT: project }));
});
test('destination and cleanup confirmation are strictly pinned', () => {
  const env = { CONNECTED_FIXTURE_PROJECT: project, CONNECTED_FIXTURE_CONFIRM: 'WRITE_FIXTURES:' + project };
  assert.doesNotThrow(() => assertFixtureDestination({ ...env, SUPABASE_URL: url }));
  assert.throws(() => assertFixtureDestination({ ...env, SUPABASE_URL: 'https://other.supabase.co' }));
  const { requireWriteConfirmation } = require('../scripts/connected-write-guard.cjs');
  assert.throws(() => requireWriteConfirmation(args.slice(0, 3)));
  assert.doesNotThrow(() => requireWriteConfirmation(args));
});
test('legacy connected runner is disabled even with explicit remote flags', () => {
  const result = spawnSync(process.execPath, [resolve(__dirname, '../scripts/test-connected-write.cjs'), ...args], { cwd: resolve(__dirname, '..'), encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stdout + result.stderr, /CONNECTED_TESTS_DISABLED/);
});
test('offline network guard rejects outbound sockets', () => {
  const guard = resolve(__dirname, '../scripts/block-remote-network.cjs');
  const child = spawnSync(process.execPath, ['--require', guard, '-e', "try { require('node:net').connect({host:'example.invalid',port:443}); process.exit(2) } catch(e) { if (!e.message.includes('blocked')) process.exit(3) }"], { encoding: 'utf8' });
  assert.equal(child.status, 0);
});
test('complete bootstrap initializes signed ledger with simulated local dependencies', () => {
  const root = mkdtempSync(resolve(tmpdir(), 'saas-fixture-ledger-'));
  try {
    let seen: any;
    const boot = bootstrapRemoteValidation({ root, args: ['--ignored'], dependencies: {
      requireWriteConfirmation: () => ({ CONNECTED_FIXTURE_PROJECT: project, CONNECTED_FIXTURE_CONFIRM: 'WRITE_FIXTURES:' + project }),
      readFileSync: () => 'SUPABASE_URL=' + url + '\nSUPABASE_SECRET_KEY=never-used',
      assertFixtureDestination: (value: unknown) => { seen = value; }, createFixtureLedger,
    } });
    assert.equal(boot.confirmation.CONNECTED_FIXTURE_PROJECT, project);
    assert.equal(seen.SUPABASE_URL, url);
    assert.equal(readFixtureLedger(boot.ledger.file, { root, expectedProject: project }).status, 'running');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('partial or interrupted ledger records exact IDs and rejects altered manifest', () => {
  const root = mkdtempSync(resolve(tmpdir(), 'saas-fixture-ledger-'));
  try {
    const ledger = createFixtureLedger({ projectId: project, root, runId: 'run-safe' });
    ledger.track('authUsers', '11111111-1111-4111-8111-111111111111'); ledger.event('partial_creation_failed', { stage: 'before_tenant' });
    ledger.track('tenants', '22222222-2222-4222-8222-222222222222'); ledger.finish('interrupted', { signal: 'SIGINT' });
    const persisted = readFixtureLedger(ledger.file, { root });
    assert.equal(persisted.status, 'interrupted');
    assert.throws(() => requireCleanupArguments(['--manifest', ledger.file, '--confirm-cleanup=wrong'], project, { root }));
    assert.doesNotThrow(() => requireCleanupArguments(['--manifest', ledger.file, '--confirm-cleanup=run-safe'], project, { root }));
    assert.throws(() => readFixtureLedger(resolve(tmpdir(), 'outside-remote-fixtures.json'), { root }), /fora do diretório/);
    writeFileSync(ledger.file, JSON.stringify({ ...persisted, fixtures: { ...persisted.fixtures, tenants: ['00000000-0000-4000-8000-000000000000'] } }));
    assert.throws(() => readFixtureLedger(ledger.file, { root }), /adulterado/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('unresolved server-assigned creation intent prevents a false cleanup result', async () => {
  const root = mkdtempSync(resolve(tmpdir(), 'saas-fixture-ledger-'));
  try {
    const ledger = createFixtureLedger({ projectId: project, root, runId: 'partial-before-response' });
    ledger.track('tenants', '22222222-2222-4222-8222-222222222222');
    ledger.intent('authUsers', { email: 'known-intent@example.invalid' });
    ledger.finish('interrupted', { signal: 'SIGTERM' });
    const { admin } = mockAdmin();
    const result = await cleanupRemoteFixtures({ admin, ledger: readFixtureLedger(ledger.file, { root }) });
    assert.equal(result.cleaned, false);
    assert.ok(result.failures.some((message: string) => message.startsWith('unresolved creation intents:')));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

function mockAdmin(residual = 0, storageFailure = false) {
  const deleted: string[] = [];
  const from = (table: string) => ({ delete: () => ({ in: async () => { deleted.push(table); return { error: null }; } }), select: (_: string, options?: { head?: boolean }) => options?.head ? ({ in: async () => ({ count: residual, error: null }) }) : ({ eq() { return this; } }) });
  return { deleted, admin: { from, storage: { from: () => ({ list: async () => storageFailure ? ({ data: null, error: { message: 'storage unavailable' } }) : ({ data: [], error: null }), remove: async () => ({ error: null }) }) }, auth: { admin: { deleteUser: async () => ({ error: null }), getUserById: async () => ({ data: { user: null }, error: { status: 404 } }) } } } };
}
test('cleanup reports storage failure and every checked residual instead of claiming success', async () => {
  const { admin, deleted } = mockAdmin(1, true);
  const result = await cleanupRemoteFixtures({ admin, ledger: { fixtures: { tenants: ['22222222-2222-4222-8222-222222222222'], stores: [], authUsers: [], plans: [] } } });
  assert.equal(result.cleaned, false); assert.ok(result.failures.some((x: string) => x.startsWith('storage.list:'))); assert.ok(result.failures.some((x: string) => x.startsWith('residual fixtures:')));
  assert.ok(deleted.includes('catalog_products')); assert.ok(Object.hasOwn(result.residuals, 'catalog_categories')); assert.ok(Object.hasOwn(result.residuals, 'catalog_variants')); assert.ok(Object.hasOwn(result.residuals, 'subscriptions'));
});
test('successful recovery persists cleaned result and can safely re-run', async () => {
  const root = mkdtempSync(resolve(tmpdir(), 'saas-fixture-ledger-'));
  try {
    const ledger = createFixtureLedger({ projectId: project, root, runId: 'recover-safe' }); ledger.track('tenants', '22222222-2222-4222-8222-222222222222');
    const { admin } = mockAdmin(); const first = await cleanupRemoteFixtures({ admin, ledger: ledger.data }); assert.equal(first.cleaned, true);
    finishFixtureLedger(ledger.file, 'cleaned', first, { root, expectedProject: project });
    const persisted = readFixtureLedger(ledger.file, { root, expectedProject: project }); assert.equal(persisted.status, 'cleaned'); assert.equal(persisted.result.residuals.catalog_products, 0);
    assert.equal((await cleanupRemoteFixtures({ admin, ledger: persisted })).cleaned, true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
