const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const { resolve } = require('node:path');

function isNativeBinaryMagic(buf) {
  if (!buf || buf.length < 2) return false;
  // Windows PE (MZ), Linux ELF (\x7fELF), macOS Mach-O (FEEDFACE/FEEDFACF/CAFEBABE/CEFAEDFE/CFFAEDFE)
  if (buf[0] === 0x4d && buf[1] === 0x5a) return true;
  if (buf.length >= 4 && buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) return true;
  if (buf.length >= 4) {
    const u32 = buf.readUInt32BE(0);
    if ([0xfeedface, 0xfeedfacf, 0xcafebabe, 0xcefaedfe, 0xcffaedfe].includes(u32)) return true;
  }
  return false;
}

/**
 * Resolves how to invoke pnpm across Windows native (.exe/.cmd), Linux/macOS native (ELF/Mach-O
 * without extension) and JS-based distributions (.cjs/.mjs/.js or `#!/usr/bin/env node`).
 */
function resolvePnpmInvocation(pnpmPath, args, nodeExecPath = process.execPath) {
  if (!pnpmPath) throw new Error('Execute os testes offline com pnpm test.');
  if (/\.(c|m)?js$/i.test(pnpmPath)) {
    return { command: nodeExecPath, args: [pnpmPath, ...args], shell: false };
  }
  if (/\.(cmd|bat)$/i.test(pnpmPath)) {
    return { command: pnpmPath, args, shell: true };
  }
  if (/\.exe$/i.test(pnpmPath)) {
    return { command: pnpmPath, args, shell: false };
  }
  try {
    const fd = fs.openSync(pnpmPath, 'r');
    try {
      const buf = Buffer.allocUnsafe(128);
      const read = fs.readSync(fd, buf, 0, buf.length, 0);
      const head = buf.subarray(0, read);
      if (!isNativeBinaryMagic(head)) {
        const firstLine = head.toString('utf8').split(/\r?\n/, 1)[0] || '';
        if (/^#!.*\bnode\b/i.test(firstLine)) {
          return { command: nodeExecPath, args: [pnpmPath, ...args], shell: false };
        }
      }
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    // Unreadable or virtual path: fall back to direct execution instead of feeding a binary to Node.
  }
  return { command: pnpmPath, args, shell: false };
}

function main() {
  const guard = resolve(__dirname, '../apps/api/scripts/block-remote-network.cjs').replaceAll('\\', '/');
  const pnpm = process.env.npm_execpath;
  if (!pnpm) throw new Error('Execute os testes offline com pnpm test.');
  const env = { ...process.env, NODE_OPTIONS: `--require="${guard}"` };
  delete env.CONNECTED_FIXTURE_PROJECT;
  delete env.CONNECTED_FIXTURE_CONFIRM;

  const invocation = resolvePnpmInvocation(pnpm, ['-r', 'run', 'test']);
  const result = spawnSync(invocation.command, invocation.args, { env, stdio: 'inherit', shell: invocation.shell });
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
    [
      '--test',
      resolve(__dirname, 'backup-manifest.test.cjs'),
      resolve(__dirname, 'security-headers-sync.test.cjs'),
      resolve(__dirname, 'run-offline-tests.test.cjs'),
      resolve(__dirname, 'merchant-performance.test.cjs'),
      resolve(__dirname, 'mvp21a-applinks.test.cjs'),
      resolve(__dirname, 'ci-classify-changes.test.cjs'),
    ],
    { stdio: 'inherit' },
  );
  process.exit(mvp16aScriptsTest.status ?? 0);
}

if (require.main === module) {
  main();
}

module.exports = { isNativeBinaryMagic, resolvePnpmInvocation };
