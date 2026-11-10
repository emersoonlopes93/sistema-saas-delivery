const { spawnSync } = require('node:child_process');
const { resolve } = require('node:path');
const { requireWriteConfirmation } = require('./connected-write-guard.cjs');
let confirmation;
try { confirmation = requireWriteConfirmation(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exit(1); }
const env = { ...process.env, ...confirmation };
const result = spawnSync(process.execPath, ['--test', resolve(__dirname, '../dist/catalog-connected.connected.js'), resolve(__dirname, '../dist/settings-connected.connected.js')], { stdio: 'inherit', env });
process.exit(result.status ?? 1);
