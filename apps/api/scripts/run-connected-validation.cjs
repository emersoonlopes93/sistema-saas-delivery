const { spawn } = require('node:child_process');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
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
    const test = spawn(process.execPath, ['scripts/validate-supabase-dev.cjs'], { cwd: root, stdio: 'inherit' });
    const code = await new Promise(resolve => test.once('exit', value => resolve(value ?? 1)));
    process.exitCode = code;
  } catch (error) {
    console.error(`FAIL ${error.message}`);
    process.exitCode = 1;
  } finally {
    if (api.exitCode === null) api.kill('SIGTERM');
  }
})();
