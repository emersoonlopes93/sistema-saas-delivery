'use strict';
/**
 * MVP-16D disposable integration stack for consumer phone (WhatsApp OTP) auth.
 *
 *   PostgreSQL (supabase/postgres) + GoTrue + PostgREST on an isolated docker network
 *   + local gateway (/auth/v1 -> GoTrue, /rest/v1 -> PostgREST)
 *   + fake Evolution Go provider over HTTPS (self-signed).
 *
 * Safety: unique names (pid + random), ports published only on 127.0.0.1, everything removed by stop()
 * and by an exit/signal handler. Never connects to any remote database.
 *
 * ORDERING (verified): start PG -> start GoTrue (it runs its own migrations on top of the auth schema
 * shipped in the supabase/postgres image) -> THEN apply project migrations (they reference auth.users/auth.sessions)
 * -> THEN start PostgREST (so its schema cache already contains the project schema).
 * The auth.sessions stub used by mvp24a is NOT used here (real GoTrue tables exist). storage.* is stubbed
 * (storage-api is not part of the stack).
 */
const { execFileSync, spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const REPO = path.resolve(__dirname, '..', '..');
const IMAGES = {
  postgres: 'supabase/postgres:17.6.1.136',
  gotrue: 'supabase/gotrue:v2.189.0',
  postgrest: 'postgrest/postgrest:v12.2.12',
};
const DB_PASSWORD = 'disposable-only-' + crypto.randomBytes(6).toString('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function docker(args, input) {
  return execFileSync('docker', args, { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 });
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

const b64url = (b) => Buffer.from(b).toString('base64url');
function signJwt(secret, claims) {
  const head = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify(claims));
  const sig = crypto.createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}

// ---------------------------------------------------------------- gateway
function startGateway(routes) {
  const server = http.createServer((req, res) => {
    const route = routes.find((r) => req.url === r.prefix || req.url.startsWith(r.prefix + '/') || req.url.startsWith(r.prefix + '?'));
    if (!route) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end('{"error":"no route"}');
      return;
    }
    const upstream = http.request(
      { host: '127.0.0.1', port: route.port, method: req.method, path: req.url.slice(route.prefix.length) || '/', headers: { ...req.headers, host: `127.0.0.1:${route.port}` } },
      (up) => {
        res.writeHead(up.statusCode, up.headers);
        up.pipe(res);
      },
    );
    upstream.on('error', (e) => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'gateway_upstream_error', detail: e.code || String(e) }));
    });
    req.pipe(upstream);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })));
}

// ---------------------------------------------------------------- fake Evolution Go provider
function generateCert(tmpDir) {
  const keyPath = path.join(tmpDir, 'provider-key.pem');
  const caPath = path.join(tmpDir, 'provider-ca.pem');
  const gitOpenssl = 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe';
  const opensslBin = process.platform === 'win32' && fs.existsSync(gitOpenssl) ? gitOpenssl : 'openssl';
  execFileSync(
    opensslBin,
    [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
      '-keyout', keyPath,
      '-out', caPath,
      '-days', '2',
      '-subj', '/CN=localhost',
      '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1',
      '-addext', 'basicConstraints=critical,CA:TRUE',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  const key = fs.readFileSync(keyPath, 'utf8');
  const cert = fs.readFileSync(caPath, 'utf8');
  return { key, cert, caPath };
}

async function startProvider(tmpDir) {
  const { key, cert, caPath } = generateCert(tmpDir);
  const state = { mode: 'ok', calls: [] };
  const sockets = new Set();
  const send = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  };
  const server = https.createServer({ key, cert }, (req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body = null;
      try { body = raw ? JSON.parse(raw) : null; } catch { body = { __unparsed: raw }; }
      const p = req.url.split('?')[0];
      state.calls.push({ method: req.method, path: p, apikey: req.headers.apikey ?? null, body });
      const mode = state.mode;
      if (mode === 'down') return req.socket.destroy();
      if (mode === 'slow') return; // hang beyond the 10 s client timeout
      if (mode === 'http500') return send(res, 500, { error: 'boom' });
      if (mode === 'rejected') return send(res, 401, { error: 'unauthorized' });
      if (mode === 'invalid') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('not json'); }
      if (!req.headers.apikey) return send(res, 401, { error: 'apikey required' });
      if (req.method === 'GET' && p === '/instance/status') {
        return send(res, 200, { message: 'success', data: { Connected: mode !== 'disconnected', LoggedIn: mode !== 'disconnected' } });
      }
      if (req.method === 'POST' && p === '/send/text') {
        if (mode === 'ambiguous') return send(res, 200, { message: 'success', data: {} });
        return send(res, 200, { message: 'success', data: { Info: { ID: 'MSG' + crypto.randomBytes(8).toString('hex').toUpperCase() } } });
      }
      return send(res, 404, { error: 'not found' });
    });
  });
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  return {
    url: `https://localhost:${port}/`,
    port,
    caPath,
    calls: state.calls,
    setMode(mode) {
      const allowed = ['ok', 'down', 'http500', 'rejected', 'ambiguous', 'invalid', 'disconnected', 'slow'];
      if (!allowed.includes(mode)) throw new Error('unknown provider mode ' + mode);
      state.mode = mode;
    },
    get mode() { return state.mode; },
    reset() { state.mode = 'ok'; state.calls.length = 0; },
    close() { for (const s of sockets) s.destroy(); return new Promise((r) => server.close(() => r())); },
  };
}

// ---------------------------------------------------------------- stack
const live = new Set(); // stacks needing cleanup on exit
let hooksInstalled = false;
function installExitHooks() {
  if (hooksInstalled) return;
  hooksInstalled = true;
  const cleanup = () => { for (const s of live) s._forceSync(); };
  process.on('exit', cleanup);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK']) process.on(sig, () => { cleanup(); process.exit(130); });
}

async function waitHttp(url, label, { ok = (s) => s >= 200 && s < 500, tries = 120, headers } = {}) {
  let last = '';
  for (let i = 0; i < tries; i++) {
    try {
      const status = await new Promise((resolve, reject) => {
        const r = http.get(url, { headers, timeout: 2000 }, (res) => { res.resume(); resolve(res.statusCode); });
        r.on('error', reject);
        r.on('timeout', () => r.destroy(new Error('timeout')));
      });
      if (ok(status)) return;
      last = 'status ' + status;
    } catch (e) { last = e.code || e.message; }
    await sleep(1000);
  }
  throw new Error(`${label} not healthy: ${last}`);
}

async function startStack(opts = {}) {
  installExitHooks();
  const id = `${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  const names = { network: `pedehub-16d-net-${id}`, pg: `pedehub-16d-pg-${id}`, gotrue: `pedehub-16d-auth-${id}`, rest: `pedehub-16d-rest-${id}` };
  const apiPort = opts.apiPort;
  if (!apiPort) throw new Error('startStack({apiPort}) is required: port of the API (or stub) receiving the send-sms hook');
  const t0 = Date.now();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pedehub-16d-'));
  const created = { containers: [], network: false };
  const extras = []; // async closers
  const stack = { names, tmpDir, images: IMAGES };

  const forceSync = () => {
    for (const c of [...created.containers].reverse()) { try { docker(['rm', '-f', '-v', c]); } catch { /* gone */ } }
    created.containers.length = 0;
    if (created.network) { try { docker(['network', 'rm', names.network]); } catch { /* gone */ } created.network = false; }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  };
  stack._forceSync = forceSync;
  live.add(stack);
  stack.stop = async () => {
    for (const close of extras.splice(0).reverse()) { try { await close(); } catch { /* ignore */ } }
    forceSync();
    live.delete(stack);
  };

  try {
    const jwtSecret = opts.jwtSecret || crypto.randomBytes(32).toString('hex');
    const now = Math.floor(Date.now() / 1000);
    const claims = (role) => ({ iss: 'pedehub-16d-test', role, iat: now, exp: now + 10 * 365 * 86400 });
    const hookSecretBytes = crypto.randomBytes(32);
    Object.assign(stack, {
      jwtSecret,
      anonKey: signJwt(jwtSecret, claims('anon')),
      serviceKey: signJwt(jwtSecret, claims('service_role')),
      hookSecret: 'v1,whsec_' + hookSecretBytes.toString('base64'),
      hookSecretBytes,
      hookUri: `http://host.docker.internal:${apiPort}/api/public/customer-auth/hooks/send-sms`,
    });

    // psql helpers
    const psql = (text, role) => docker(['exec', '-i', names.pg, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'], (role ? `SET ROLE ${role};\n` : '') + text).trim();
    stack.sql = (text) => psql(text);
    stack.query = (text) => psql(text);
    stack.sqlAs = (role, text) => psql(text, role);

    // network + provider (provider first: independent of docker)
    docker(['network', 'create', '--label', 'pedehub-16d=1', names.network]);
    created.network = true;

    const provider = await startProvider(tmpDir);
    extras.push(() => provider.close());
    stack.provider = provider;
    stack.caPath = provider.caPath;

    // 1. PostgreSQL
    const pgPort = await freePort();
    created.containers.push(names.pg);
    docker(['run', '-d', '--name', names.pg, '--network', names.network, '--network-alias', 'db', '-p', `127.0.0.1:${pgPort}:5432`,
      '--memory', '1500m', '--tmpfs', '/var/lib/postgresql/data:rw,size=1g', '-e', `POSTGRES_PASSWORD=${DB_PASSWORD}`, IMAGES.postgres]);
    stack.pgPort = pgPort;
    stack.pgContainer = names.pg;
    let stable = 0;
    for (let i = 0; i < 120 && stable < 3; i++) {
      try {
        const ok = psql("SELECT (SELECT count(*) FROM pg_roles WHERE rolname IN ('supabase_auth_admin','authenticator','anon','service_role'))=4 AND to_regnamespace('auth') IS NOT NULL;");
        stable = ok === 't' ? stable + 1 : 0;
      } catch { stable = 0; }
      await sleep(1000);
    }
    if (stable < 3) throw new Error('PostgreSQL did not become ready');
    psql(`ALTER ROLE supabase_auth_admin PASSWORD '${DB_PASSWORD}'; ALTER ROLE authenticator PASSWORD '${DB_PASSWORD}';`);

    // 2. GoTrue FIRST (own migrations)
    const gotruePort = await freePort();
    const rl = '100000';
    const gotrueEnv = {
      GOTRUE_DB_DRIVER: 'postgres',
      DATABASE_URL: `postgres://supabase_auth_admin:${DB_PASSWORD}@db:5432/postgres`,
      GOTRUE_DB_NAMESPACE: 'auth',
      GOTRUE_JWT_SECRET: jwtSecret,
      GOTRUE_JWT_EXP: '3600',
      GOTRUE_JWT_AUD: 'authenticated',
      GOTRUE_JWT_DEFAULT_GROUP_NAME: 'authenticated',
      GOTRUE_SITE_URL: opts.siteUrl || 'http://localhost:3000',
      API_EXTERNAL_URL: opts.apiExternalUrl || 'http://localhost:9999',
      GOTRUE_API_HOST: '0.0.0.0',
      GOTRUE_API_PORT: '9999',
      GOTRUE_EXTERNAL_PHONE_ENABLED: 'true',
      GOTRUE_EXTERNAL_EMAIL_ENABLED: 'true',
      GOTRUE_MAILER_AUTOCONFIRM: 'true',
      GOTRUE_SMS_AUTOCONFIRM: 'false',
      GOTRUE_DISABLE_SIGNUP: 'false',
      GOTRUE_HOOK_SEND_SMS_ENABLED: 'true',
      GOTRUE_HOOK_SEND_SMS_URI: stack.hookUri,
      GOTRUE_HOOK_SEND_SMS_SECRETS: stack.hookSecret,
      GOTRUE_SMS_OTP_EXP: '600',
      GOTRUE_SMS_OTP_LENGTH: '6',
      GOTRUE_SMS_MAX_FREQUENCY: '1s', // default 60s would make resend tests flaky
      GOTRUE_RATE_LIMIT_SMS_SENT: rl, // per hour, default 30
      GOTRUE_RATE_LIMIT_OTP: rl,
      GOTRUE_RATE_LIMIT_VERIFY: rl,
      GOTRUE_RATE_LIMIT_EMAIL_SENT: rl,
      GOTRUE_RATE_LIMIT_TOKEN_REFRESH: rl,
      GOTRUE_RATE_LIMIT_ANONYMOUS_USERS: rl,
      GOTRUE_RATE_LIMIT_HEADER: 'X-Forwarded-For',
      GOTRUE_LOG_LEVEL: 'info',
      ...(opts.gotrueEnv || {}),
    };
    const envArgs = Object.entries(gotrueEnv).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
    created.containers.push(names.gotrue);
    docker(['run', '-d', '--name', names.gotrue, '--network', names.network, '--add-host=host.docker.internal:host-gateway',
      '-p', `127.0.0.1:${gotruePort}:9999`, ...envArgs, IMAGES.gotrue]);
    stack.gotruePort = gotruePort;
    stack.gotrueLogs = () => docker(['logs', names.gotrue]) ;
    try {
      await waitHttp(`http://127.0.0.1:${gotruePort}/health`, 'GoTrue', { ok: (s) => s === 200, tries: 90 });
    } catch (e) {
      let logs = ''; try { logs = execFileSync('docker', ['logs', '--tail', '40', names.gotrue], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); } catch { /* */ }
      throw new Error(e.message + '\n' + logs);
    }

    // 3. Project migrations AFTER GoTrue
    psql('CREATE SCHEMA IF NOT EXISTS storage; CREATE TABLE IF NOT EXISTS storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]); ' +
      'CREATE TABLE IF NOT EXISTS storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),bucket_id text,name text,owner uuid,metadata jsonb); CREATE SCHEMA IF NOT EXISTS extensions;');
    psql(require('./supabase-reference-bootstrap.cjs'));
    const dir = path.join(REPO, 'supabase', 'migrations');
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
    for (const f of files) {
      try {
        psql(fs.readFileSync(path.join(dir, f), 'utf8').replace(/\r\n/g, '\n'));
      } catch (e) {
        throw new Error(`migration ${f} failed: ${String(e.stderr || e.message).slice(0, 800)}`);
      }
    }
    stack.migrationsApplied = files.length;

    // 4. PostgREST (after migrations => fresh schema cache)
    const restPort = await freePort();
    created.containers.push(names.rest);
    docker(['run', '-d', '--name', names.rest, '--network', names.network, '-p', `127.0.0.1:${restPort}:3000`,
      '-e', `PGRST_DB_URI=postgres://authenticator:${DB_PASSWORD}@db:5432/postgres`, '-e', 'PGRST_DB_SCHEMAS=public', '-e', 'PGRST_DB_ANON_ROLE=anon',
      '-e', `PGRST_JWT_SECRET=${jwtSecret}`, '-e', 'PGRST_DB_USE_LEGACY_GUCS=false', IMAGES.postgrest]);
    stack.restPort = restPort;
    await waitHttp(`http://127.0.0.1:${restPort}/`, 'PostgREST', { headers: { apikey: stack.anonKey, authorization: `Bearer ${stack.anonKey}` }, ok: (s) => s === 200, tries: 60 });

    // 5. gateway
    const gw = await startGateway([{ prefix: '/auth/v1', port: gotruePort }, { prefix: '/rest/v1', port: restPort }]);
    extras.push(() => new Promise((r) => { gw.server.closeAllConnections?.(); gw.server.close(() => r()); }));
    stack.gatewayUrl = `http://127.0.0.1:${gw.port}`;
    stack.gatewayPort = gw.port;
    stack.startedInMs = Date.now() - t0;
    stack.startApi = (o) => startApi({ caPath: provider.caPath, supabaseUrl: stack.gatewayUrl, anonKey: stack.anonKey, serviceKey: stack.serviceKey, ...o });
    return stack;
  } catch (e) {
    await stack.stop();
    throw e;
  }
}

// ---------------------------------------------------------------- API helper
const ENC_KEY_DEFAULT = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const PASS_THROUGH = ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'TEMP', 'TMP', 'USERPROFILE', 'HOME', 'COMSPEC', 'windir'];

/**
 * Spawns `node dist/main.js` in apps/api (must be built first: `pnpm.cmd --filter @saas/api build`).
 * Only a whitelist of host env vars is inherited so no remote credentials can leak in.
 * @param {{port:number, env?:object, caPath?:string, supabaseUrl?:string, anonKey?:string, serviceKey?:string, healthPath?:string, timeoutMs?:number}} o
 */
async function startApi(o) {
  const cwd = path.join(REPO, 'apps', 'api');
  const entry = path.join(cwd, 'dist', 'main.js');
  if (!fs.existsSync(entry)) throw new Error('apps/api/dist/main.js missing: build first (pnpm.cmd --filter @saas/api build)');
  const env = {};
  for (const k of PASS_THROUGH) if (process.env[k] !== undefined) env[k] = process.env[k];
  Object.assign(env, {
    NODE_ENV: 'test',
    PORT: String(o.port),
    SUPABASE_URL: o.supabaseUrl,
    SUPABASE_SECRET_KEY: o.serviceKey,
    SUPABASE_PUBLISHABLE_KEY: o.anonKey,
    INTEGRATIONS_ENCRYPTION_KEY: ENC_KEY_DEFAULT,
    ...(o.caPath ? { NODE_EXTRA_CA_CERTS: o.caPath } : {}),
    ...(o.env || {}),
  });
  const child = spawn(process.execPath, [entry], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  let exited = null;
  child.on('exit', (code) => { exited = code; });
  const url = `http://127.0.0.1:${o.port}`;
  const stop = async () => {
    if (exited !== null) return;
    if (process.platform === 'win32') { try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } }
    else child.kill('SIGKILL');
    for (let i = 0; i < 20 && exited === null; i++) await sleep(100);
  };
  process.once('exit', () => { if (exited === null) { try { child.kill(); } catch { /* */ } } });
  const deadline = Date.now() + (o.timeoutMs || 60000);
  const healthUrl = url + (o.healthPath || '/api/health/live');
  while (Date.now() < deadline) {
    if (exited !== null) throw new Error(`API exited with code ${exited}:\n${out.slice(-2000)}`);
    try {
      const status = await new Promise((resolve, reject) => { const r = http.get(healthUrl, { timeout: 2000 }, (res) => { res.resume(); resolve(res.statusCode); }); r.on('error', reject); r.on('timeout', () => r.destroy(new Error('t'))); });
      if (status === 200) return { url, stop, logs: () => out };
    } catch { /* not yet */ }
    await sleep(500);
  }
  await stop();
  throw new Error('API not healthy:\n' + out.slice(-2000));
}

module.exports = { startStack, startApi, IMAGES, signJwt };
