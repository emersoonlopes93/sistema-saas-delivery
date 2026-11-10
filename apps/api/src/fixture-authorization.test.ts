import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { assertFixtureDestination, assertFixtureIntent } from './fixture-authorization.js';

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
