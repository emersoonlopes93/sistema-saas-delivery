const { spawnSync } = require('node:child_process');
const { resolve } = require('node:path');
const guard = resolve(__dirname, '../apps/api/scripts/block-remote-network.cjs').replaceAll('\\', '/');
const pnpm = process.env.npm_execpath;
if (!pnpm) throw new Error('Execute os testes offline com pnpm test.');
const env = { ...process.env, NODE_OPTIONS: `--require="${guard}"` };
delete env.CONNECTED_FIXTURE_PROJECT;
delete env.CONNECTED_FIXTURE_CONFIRM;
const native = /\.exe$/i.test(pnpm);
const result = spawnSync(native ? pnpm : process.execPath, native ? ['-r', 'run', 'test'] : [pnpm, '-r', 'run', 'test'], { env, stdio: 'inherit' });
if (result.status !== 0) {
  process.exit(result.status ?? 1);
}
const gateTest = spawnSync(process.execPath, ['--test', resolve(__dirname, 'migration-gate.test.cjs')], { stdio: 'inherit' });
if (gateTest.status !== 0) {
  process.exit(gateTest.status ?? 1);
}
const envDocsTest = spawnSync(process.execPath, ['--test', resolve(__dirname, 'check-env-docs.test.cjs')], { stdio: 'inherit' });
if (envDocsTest.status !== 0) {
  process.exit(envDocsTest.status ?? 1);
}
const mvp16aScriptsTest = spawnSync(
  process.execPath,
  ['--test', resolve(__dirname, 'backup-manifest.test.cjs'), resolve(__dirname, 'security-headers-sync.test.cjs')],
  { stdio: 'inherit' },
);
process.exit(mvp16aScriptsTest.status ?? 0);
