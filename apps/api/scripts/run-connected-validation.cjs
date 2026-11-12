const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const { requireWriteConfirmation } = require('./connected-write-guard.cjs');
let confirmation;
try { confirmation = requireWriteConfirmation(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exit(1); }

const root = path.resolve(__dirname, '..');
const envContent = fs.readFileSync(path.join(root, '.env'), 'utf8');
const configuredUrl = envContent.split(/\r?\n/).find(line => /^\s*SUPABASE_URL\s*=/.test(line))?.split(/=(.*)/s)[1]?.trim().replace(/^["']|["']$/g, '');
require('../dist/fixture-authorization.js').assertFixtureDestination({ ...confirmation, SUPABASE_URL: process.env.SUPABASE_URL || configuredUrl });
require('../dist/fixture-authorization.js').assertFixtureDestination({ ...confirmation, SUPABASE_URL: configuredUrl });
const api = spawn(process.execPath, ['dist/main.js'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
let output = '';
for (const stream of [api.stdout, api.stderr]) stream.on('data', chunk => { output += chunk; process.stdout.write(chunk); });

async function ready() {
  await new Promise(resolve => setTimeout(resolve, 300));
  if (output.includes('EADDRINUSE')) throw new Error('API port 3001 is already in use; refusing to validate against a stale process');
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (api.exitCode !== null) throw new Error(`API exited during startup: ${api.exitCode}`);
    if (output.includes('EADDRINUSE')) throw new Error('API port 3001 is already in use; refusing to validate against a stale process');
    try { if ((await fetch('http://127.0.0.1:3001/api/health')).ok) return; } catch {}
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`API readiness timeout. ${output.slice(-1000)}`);
}

(async () => {
  try {
    await ready();
    const test = spawn(process.execPath, ['scripts/validate-supabase-dev.cjs', ...process.argv.slice(2)], { cwd: root, stdio: 'inherit' });
    const code = await new Promise(resolve => test.once('exit', value => resolve(value ?? 1)));
    process.exitCode = code;
  } catch (error) {
    console.error(`FAIL ${error.message}`);
    process.exitCode = 1;
  } finally {
    if (api.exitCode === null) api.kill('SIGTERM');
  }
})();
