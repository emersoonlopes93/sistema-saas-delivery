// Offline smoke against the already-built Next server; all connections use loopback.
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { resolve } = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');

async function reservePort() {
  const socket = net.createServer();
  await new Promise((ok, fail) => socket.once('error', fail).listen(0, '127.0.0.1', ok));
  const port = socket.address().port;
  await new Promise(ok => socket.close(ok));
  return port;
}

function request(port, host, path, method = 'GET') {
  return new Promise((ok, fail) => {
    const req = http.request({ hostname: '127.0.0.1', port, path, method, headers: { Host: host } }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => ok({ status: res.statusCode, location: res.headers.location, headers: res.headers, body }));
      res.on('error', fail);
    });
    req.setTimeout(10000, () => req.destroy(new Error('Local HTTP timeout')));
    req.on('error', fail);
    req.end();
  });
}

async function run(environment) {
  const port = await reservePort();
  const child = spawn(process.execPath, [require.resolve('next/dist/bin/next'), 'start', '-p', String(port), '-H', '127.0.0.1'], {
    cwd: resolve(__dirname, '..'),
    env: { ...process.env, VERCEL_ENV: environment, PEDEHUB_CANONICAL_DOMAINS_ENABLED: 'true', NEXT_TELEMETRY_DISABLED: '1', NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:9', NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_offline_test' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.on('data', x => { logs += x; });
  child.stderr.on('data', x => { logs += x; });
  try {
    for (let attempt = 0; ; attempt++) {
      try { await request(port, 'pedehub.com', '/'); break; } catch (e) {
        if (attempt === 39 || child.exitCode !== null) throw e;
        await sleep(250);
      }
    }
    const checks = environment === 'production' ? [
      ['pedehub.com', '/', 'GET', 200],
      ['www.pedehub.com', '/?utm=x', 'GET', 307, 'https://pedehub.com/?utm=x'],
      ['pedehub.com', '/login', 'GET', 307, 'https://app.pedehub.com/login'],
      ['pedehub.com', '/auth/callback?next=%2Freset-password&code=localtest', 'GET', 307, 'https://app.pedehub.com/auth/callback?next=%2Freset-password&code=localtest'],
      ['app.pedehub.com', '/', 'GET', 307, 'https://app.pedehub.com/login'],
      ['app.pedehub.com', '/login', 'GET', 200],
      ['pedehub.com', '/api/assistance/session', 'POST', 404],
      ['pedehub.com', '/sw.js', 'GET', 404],
      ['pedehub.com', '/manifest.webmanifest', 'GET', 404],
      ['pedehub.com', '/.well-known/assetlinks.json', 'GET', 404],
      ['app.pedehub.com', '/.well-known/assetlinks.json', 'GET', 404],
      ['pedehub.vercel.app', '/.well-known/assetlinks.json', 'GET', 404],
      ['pedehub.vercel.app', '/login', 'GET', 404],
      ['app.pedehub.com', '/manifest.webmanifest', 'GET', 200],
      ['branch-preview.vercel.app', '/', 'GET', 200],
    ] : [
      ['pedehub.vercel.app', '/.well-known/assetlinks.json', 'GET', 200],
      ['pedehub.vercel.app', '/login', 'GET', 200],
      ['pedehub.com', '/', 'GET', 200],
      ['app.pedehub.com', '/', 'GET', 200],
    ];
    for (const [host, path, method, status, location] of checks) {
      const response = await request(port, host, path, method);
      assert.equal(response.status, status, `${host}${path}`);
      assert.equal(response.location, location, `${host}${path} redirect`);
      if (location) assert.match(response.headers['cache-control'], /no-store/);
      if (environment === 'production' && host === 'pedehub.com' && path === '/') {
        assert.match(response.body, /href="https:\/\/app\.pedehub\.com\/login"/);
        assert.match(response.body, /href="https:\/\/app\.pedehub\.com\/signup"/);
        assert.doesNotMatch(response.body, /rel="manifest"/);
        assert.equal(response.headers['set-cookie'], undefined);
      }
      if (environment === 'preview' && host === 'pedehub.vercel.app' && path === '/.well-known/assetlinks.json') assert.match(response.body, /com\.pedehub\.gestor\.dev/);
      if (host === 'app.pedehub.com' && path === '/manifest.webmanifest') assert.equal(JSON.parse(response.body).start_url, '/dashboard');
      console.log(`PASS ${method} ${host}${path} → ${status}`);
    }
  } catch (error) {
    console.error(logs);
    throw error;
  } finally {
    child.kill();
  }
}
run('production').then(() => run('preview')).catch(error => { console.error(error); process.exitCode = 1; });
