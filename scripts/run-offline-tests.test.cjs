'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isNativeBinaryMagic, resolvePnpmInvocation } = require('./run-offline-tests.cjs');

test('resolvePnpmInvocation handles Windows native (.exe/.cmd), Linux/macOS native (ELF/Mach-O) and JS pnpm', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pnpm-resolve-'));
  const nodeBin = '/usr/bin/node';

  const linuxElf = path.join(dir, 'pnpm-linux');
  fs.writeFileSync(linuxElf, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01]));
  assert.deepEqual(resolvePnpmInvocation(linuxElf, ['-r', 'run', 'test'], nodeBin), {
    command: linuxElf,
    args: ['-r', 'run', 'test'],
    shell: false,
  });

  const macMachO = path.join(dir, 'pnpm-macos');
  fs.writeFileSync(macMachO, Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x07, 0x00]));
  assert.equal(isNativeBinaryMagic(fs.readFileSync(macMachO)), true);
  assert.deepEqual(resolvePnpmInvocation(macMachO, ['-r', 'run', 'test'], nodeBin), {
    command: macMachO,
    args: ['-r', 'run', 'test'],
    shell: false,
  });

  assert.deepEqual(resolvePnpmInvocation('C:\\pnpm\\pnpm.exe', ['-r', 'run', 'test'], nodeBin), {
    command: 'C:\\pnpm\\pnpm.exe',
    args: ['-r', 'run', 'test'],
    shell: false,
  });

  assert.deepEqual(resolvePnpmInvocation('C:\\pnpm\\pnpm.cmd', ['-r', 'run', 'test'], nodeBin), {
    command: 'C:\\pnpm\\pnpm.cmd',
    args: ['-r', 'run', 'test'],
    shell: true,
  });

  for (const ext of ['.cjs', '.mjs', '.js']) {
    const jsPnpm = `C:\\pnpm\\pnpm${ext}`;
    assert.deepEqual(resolvePnpmInvocation(jsPnpm, ['-r', 'run', 'test'], nodeBin), {
      command: nodeBin,
      args: [jsPnpm, '-r', 'run', 'test'],
      shell: false,
    });
  }

  const nodeShebang = path.join(dir, 'pnpm-node-shim');
  fs.writeFileSync(nodeShebang, '#!/usr/bin/env node\nconsole.log(1);\n');
  assert.deepEqual(resolvePnpmInvocation(nodeShebang, ['-r', 'run', 'test'], nodeBin), {
    command: nodeBin,
    args: [nodeShebang, '-r', 'run', 'test'],
    shell: false,
  });

  const shShim = path.join(dir, 'pnpm-sh-shim');
  fs.writeFileSync(shShim, '#!/bin/sh\nexec pnpm "$@"\n');
  assert.deepEqual(resolvePnpmInvocation(shShim, ['-r', 'run', 'test'], nodeBin), {
    command: shShim,
    args: ['-r', 'run', 'test'],
    shell: false,
  });

  assert.throws(() => resolvePnpmInvocation('', ['-r', 'run', 'test']), /pnpm test/);
  fs.rmSync(dir, { recursive: true, force: true });
});
