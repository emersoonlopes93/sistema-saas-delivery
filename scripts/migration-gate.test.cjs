const test = require('node:test');
const assert = require('node:assert/strict');
const { compareMigrations, sanitize, selfHostedSshArgs } = require('./migration-gate.cjs');

test('Self-Hosted DEV gate pins SSH host, requires known hosts and rejects shell metacharacters', () => {
  assert.throws(() => selfHostedSshArgs(), /requires existing/);
  const args = selfHostedSshArgs({ keyPath: __filename, knownHostsPath: __filename });
  assert.ok(args.includes('StrictHostKeyChecking=yes'));
  assert.ok(args.includes('BatchMode=yes'));
  assert.ok(args.includes('root@dokploy.kigula.dpdns.org'));
  assert.equal(args.at(-1), 'bash -s');
  assert.throws(() => selfHostedSshArgs({ keyPath: __filename, knownHostsPath: __filename, user: 'root;echo unsafe' }), /Invalid SSH user/);
});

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

test('migration-gate CLI: fails with exit code 1 when --target is missing', () => {
  const { spawnSync } = require('node:child_process');
  const path = require('node:path');
  const script = path.resolve(__dirname, 'migration-gate.cjs');

  const res = spawnSync(process.execPath, [script], { encoding: 'utf8' });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /Alvo de verificação não especificado/);
});

test('migration-gate CLI: fails with exit code 1 when target is unknown', () => {
  const { spawnSync } = require('node:child_process');
  const path = require('node:path');
  const script = path.resolve(__dirname, 'migration-gate.cjs');

  const res = spawnSync(process.execPath, [script, '--target=homolog'], { encoding: 'utf8' });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /Target desconhecido "homolog"/);
});

test('migration-gate: JSON mode exit code rule is deterministic', () => {
  // Cenário 1: Sincronizado
  const syncResult = compareMigrations([{ version: '001', filename: '001.sql' }], ['001']);
  assert.equal(syncResult.isSynchronized, true);
  const exitCodeSync = syncResult.isSynchronized ? 0 : 1;
  assert.equal(exitCodeSync, 0);

  // Cenário 2: Migration pendente
  const pendingResult = compareMigrations([{ version: '001', filename: '001.sql' }, { version: '002', filename: '002.sql' }], ['001']);
  assert.equal(pendingResult.isSynchronized, false);
  const exitCodePending = pendingResult.isSynchronized ? 0 : 1;
  assert.equal(exitCodePending, 1);

  // Cenário 3: Migration desconhecida (drift)
  const driftResult = compareMigrations([{ version: '001', filename: '001.sql' }], ['001', '999']);
  assert.equal(driftResult.isSynchronized, false);
  const exitCodeDrift = driftResult.isSynchronized ? 0 : 1;
  assert.equal(exitCodeDrift, 1);
});

