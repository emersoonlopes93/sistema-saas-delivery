const test = require('node:test');
const assert = require('node:assert/strict');
const { compareMigrations, sanitize } = require('./migration-gate.cjs');

test('migration-gate: compareMigrations detecta sincronização total', () => {
  const local = [
    { version: '00001', filename: '00001_initial.sql' },
    { version: '00002', filename: '00002_rls.sql' },
  ];
  const remote = ['00001', '00002'];

  const res = compareMigrations(local, remote);
  assert.equal(res.isSynchronized, true);
  assert.equal(res.pending.length, 0);
  assert.equal(res.untracked.length, 0);
  assert.equal(res.applied.length, 2);
});

test('migration-gate: compareMigrations detecta migrations pendentes no alvo', () => {
  const local = [
    { version: '00001', filename: '00001_initial.sql' },
    { version: '00002', filename: '00002_rls.sql' },
    { version: '20261112010000', filename: '20261112010000_team.sql' },
  ];
  const remote = ['00001', '00002'];

  const res = compareMigrations(local, remote);
  assert.equal(res.isSynchronized, false);
  assert.equal(res.pending.length, 1);
  assert.equal(res.pending[0].version, '20261112010000');
  assert.equal(res.untracked.length, 0);
});

test('migration-gate: compareMigrations detecta drifts e migrations untracked no banco', () => {
  const local = [
    { version: '00001', filename: '00001_initial.sql' },
  ];
  const remote = ['00001', '99999999999999'];

  const res = compareMigrations(local, remote);
  assert.equal(res.isSynchronized, false);
  assert.equal(res.pending.length, 0);
  assert.equal(res.untracked.length, 1);
  assert.equal(res.untracked[0], '99999999999999');
});

test('migration-gate: sanitize mascara senhas e URLs com credenciais', () => {
  const pass = 'SuperSecret123!';
  const rawLog = `Connecting to postgresql://postgres:${pass}@aws-1-us-west-2.pooler.supabase.com:5432/postgres with password ${pass}`;
  const cleaned = sanitize(rawLog, [pass]);

  assert.equal(cleaned.includes(pass), false);
  assert.equal(cleaned.includes('[REDACTED]'), true);
});

