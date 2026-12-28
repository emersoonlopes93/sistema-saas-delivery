'use strict';
// MVP-16D smoke: proves the disposable phone-auth stack against the REAL GoTrue v2.189.0.
// Usage: node scripts/mvp16d-phone-stack-smoke.cjs
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { startStack } = require('./lib/mvp16d-phone-stack.cjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const keys = (o) => (o && typeof o === 'object' ? Object.keys(o).sort() : typeof o);

function startHookStub() {
  const state = { mode: 'ok', hits: [] };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      state.hits.push({ method: req.method, url: req.url, headers: { ...req.headers }, raw });
      const j = (s, b) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)); };
      switch (state.mode) {
        case 'ok': return j(200, {});
        case 'err400': return j(400, { error: { http_code: 400, message: 'hook says no (test)' } });
        case 'err500': return j(500, { error: { http_code: 500, message: 'hook exploded (test)' } });
        case 'plain503': res.writeHead(503, { 'content-type': 'text/plain' }); return res.end('unavailable');
        case 'hang': return; // never answers
        default: return j(200, {});
      }
    });
  });
  return new Promise((resolve) => server.listen(0, '0.0.0.0', () => resolve({
    state, port: server.address().port,
    close: () => { server.closeAllConnections?.(); return new Promise((r) => server.close(r)); },
  })));
}

async function call(stack, method, p, body, token) {
  const t0 = Date.now();
  const res = await fetch(stack.gatewayUrl + p, {
    method,
    headers: { apikey: stack.anonKey, authorization: `Bearer ${token || stack.anonKey}`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, text, ms: Date.now() - t0 };
}

function verifySignature(secret, hit) {
  const id = hit.headers['webhook-id'], ts = hit.headers['webhook-timestamp'], sigHeader = hit.headers['webhook-signature'];
  assert.ok(id && ts && sigHeader, 'standard webhooks headers present');
  const key = Buffer.from(secret.replace(/^v1,whsec_/, ''), 'base64');
  const expected = crypto.createHmac('sha256', key).update(`${id}.${ts}.${hit.raw.toString('utf8')}`).digest('base64');
  const candidates = sigHeader.split(' ').map((s) => s.split(',')); // ["v1", sig]
  const valid = candidates.some(([ver, sig]) => ver === 'v1' && sig === expected);
  return { valid, headerFormat: sigHeader.replace(/,.*/, ',<base64 hmac>'), keyLen: key.length, timestampSkewSec: Math.abs(Math.floor(Date.now() / 1000) - Number(ts)) };
}

const decodeJwt = (t) => JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString());

async function main() {
  const t0 = Date.now();
  const report = { checks: {} };
  const hook = await startHookStub();
  let stack;
  try {
    stack = await startStack({ apiPort: hook.port });
    report.stack = { migrationsApplied: stack.migrationsApplied, startedInMs: stack.startedInMs, images: stack.images };
    assert.ok(stack.migrationsApplied >= 97, 'migrations applied');
    assert.equal(stack.query("SELECT to_regclass('public.tenants') IS NOT NULL"), 't');
    // GoTrue version
    const hv = await fetch(`http://127.0.0.1:${stack.gotruePort}/health`).then((r) => r.json());
    report.gotrueHealth = hv;
    assert.equal(hv.version, 'v2.189.0');
    // PostgREST through gateway
    const rest = await call(stack, 'GET', '/rest/v1/', null);
    assert.equal(rest.status, 200);
    report.checks.a_migrations = { ok: true, count: stack.migrationsApplied };

    // ---- (b) login OTP hook
    const phone = '+5513999990000';
    const lastHit = () => hook.state.hits[hook.state.hits.length - 1];
    hook.state.hits.length = 0;
    const r1 = await call(stack, 'POST', '/auth/v1/otp', { phone, create_user: true });
    assert.equal(r1.status, 200, 'otp 200: ' + r1.text);
    assert.equal(hook.state.hits.length, 1);
    const h1 = lastHit();
    const payload1 = JSON.parse(h1.raw.toString('utf8'));
    const sig1 = verifySignature(stack.hookSecret, h1);
    assert.ok(sig1.valid, 'signature verifies');
    assert.match(payload1.sms.otp, /^\d{6}$/);
    report.checks.b_login_hook = {
      clientResponse: { status: r1.status, body: r1.json },
      path: h1.url, method: h1.method,
      headers: Object.fromEntries(Object.entries(h1.headers).filter(([k]) => ['content-type', 'webhook-id', 'webhook-timestamp', 'webhook-signature', 'user-agent'].includes(k)).map(([k, v]) => [k, k === 'webhook-signature' ? v.replace(/,.*/, ',<redacted>') : v])),
      signature: sig1,
      payloadTopKeys: keys(payload1), userKeys: keys(payload1.user), sms: payload1.sms,
      userPhone: payload1.user.phone, userPhoneConfirmedAt: payload1.user.phone_confirmed_at ?? null,
    };

    // ---- (d) verify sms
    const v1 = await call(stack, 'POST', '/auth/v1/verify', { type: 'sms', phone, token: payload1.sms.otp });
    assert.equal(v1.status, 200, 'verify sms: ' + v1.text);
    assert.ok(v1.json.access_token && v1.json.refresh_token);
    assert.equal(v1.json.user.phone, phone.replace('+', ''));
    assert.ok(v1.json.user.phone_confirmed_at);
    const claims = decodeJwt(v1.json.access_token);
    report.checks.d_login_verify = {
      status: v1.status, responseKeys: keys(v1.json), userKeys: keys(v1.json.user),
      user: { phone: v1.json.user.phone, phone_confirmed_at: !!v1.json.user.phone_confirmed_at, role: v1.json.user.role, email: v1.json.user.email, app_metadata: v1.json.user.app_metadata, user_metadata: v1.json.user.user_metadata, is_anonymous: v1.json.user.is_anonymous },
      jwtClaims: { keys: keys(claims), session_id: !!claims.session_id, amr: claims.amr, role: claims.role, aud: claims.aud, phone: claims.phone, sub: !!claims.sub },
    };
    assert.ok(claims.session_id);
    // wrong / reused OTP
    const reuse = await call(stack, 'POST', '/auth/v1/verify', { type: 'sms', phone, token: payload1.sms.otp });
    report.checks.d_login_verify.otpReuse = { status: reuse.status, body: reuse.json };
    assert.ok(reuse.status >= 400);
    // existing user, second login => hook again, user.phone present
    await sleep(1200);
    hook.state.hits.length = 0;
    const r1b = await call(stack, 'POST', '/auth/v1/otp', { phone, create_user: true });
    assert.equal(r1b.status, 200);
    const payload1b = JSON.parse(lastHit().raw.toString('utf8'));
    report.checks.b_login_hook.existingUserSecondLoginUserKeys = keys(payload1b.user);
    report.checks.b_login_hook.existingUserPhoneConfirmedAtSet = !!payload1b.user.phone_confirmed_at;
    // create_user:false for unknown phone
    await sleep(1200);
    hook.state.hits.length = 0;
    const r1c = await call(stack, 'POST', '/auth/v1/otp', { phone: '+5513999998888', create_user: false });
    report.checks.b_login_hook.createUserFalseUnknownPhone = { status: r1c.status, body: r1c.json, hookCalled: hook.state.hits.length > 0 };

    // ---- (c) phone_change
    const email = `pc-${crypto.randomBytes(4).toString('hex')}@example.test`;
    const su = await call(stack, 'POST', '/auth/v1/signup', { email, password: 'Sup3r-secret-pass!' });
    assert.equal(su.status, 200, 'signup: ' + su.text);
    assert.ok(su.json.access_token, 'autoconfirm session');
    const newPhone = '+5513988887777';
    hook.state.hits.length = 0;
    const put = await call(stack, 'PUT', '/auth/v1/user', { phone: newPhone }, su.json.access_token);
    assert.equal(put.status, 200, 'put user: ' + put.text);
    assert.equal(hook.state.hits.length, 1);
    const h2 = lastHit();
    const payload2 = JSON.parse(h2.raw.toString('utf8'));
    assert.ok(verifySignature(stack.hookSecret, h2).valid);
    const newDigits = newPhone.replace('+', '');
    const carriers = ['phone', 'phone_change', 'new_phone'].filter((k) => payload2.user[k] !== undefined && payload2.user[k] !== '').map((k) => `${k}=${payload2.user[k]}`);
    report.checks.c_phone_change = {
      putStatus: put.status, putUserKeys: keys(put.json), putUserPhone: put.json.phone, putUserNewPhone: put.json.new_phone,
      payloadTopKeys: keys(payload2), userKeys: keys(payload2.user), sms: payload2.sms,
      fieldsCarryingNumber: carriers, expectedNew: newDigits,
      userPhone: payload2.user.phone, userPhoneChange: payload2.user.phone_change,
    };
    const v2 = await call(stack, 'POST', '/auth/v1/verify', { type: 'phone_change', phone: newPhone, token: payload2.sms.otp }, su.json.access_token);
    assert.equal(v2.status, 200, 'verify phone_change: ' + v2.text);
    const v2claims = v2.json.access_token ? decodeJwt(v2.json.access_token) : null;
    report.checks.c_phone_change.verify = {
      status: v2.status, responseKeys: keys(v2.json), returnsSession: !!v2.json.access_token,
      // /verify POST with a user token returns the user object (no session) when no new session was issued
      userPhone: (v2.json.user || v2.json).phone, phoneConfirmedAt: !!(v2.json.user || v2.json).phone_confirmed_at,
      newClaims: v2claims && { session_id: !!v2claims.session_id, amr: v2claims.amr },
    };
    const phoneRow = stack.query(`SELECT phone || '|' || coalesce(phone_change,'') FROM auth.users WHERE email='${email}'`);
    report.checks.c_phone_change.dbAfterVerify = phoneRow;
    assert.equal(phoneRow, newDigits + '|');

    // ---- (e) hook failure behaviours
    const fail = {};
    for (const [mode, label] of [['err400', 'hook_400_json'], ['err500', 'hook_500_json'], ['plain503', 'hook_503_text']]) {
      await sleep(1200);
      hook.state.mode = mode;
      hook.state.hits.length = 0;
      const p = '+55139' + String(90000000 + Math.floor(Math.random() * 9999999));
      const r = await call(stack, 'POST', '/auth/v1/otp', { phone: p, create_user: true });
      fail[label] = { status: r.status, body: r.json ?? r.text, ms: r.ms, hookCalls: hook.state.hits.length };
    }
    // phone_change with failing hook
    hook.state.mode = 'err400';
    const su2 = await call(stack, 'POST', '/auth/v1/signup', { email: `pc2-${crypto.randomBytes(4).toString('hex')}@example.test`, password: 'Sup3r-secret-pass!' });
    const putFail = await call(stack, 'PUT', '/auth/v1/user', { phone: '+5513977776666' }, su2.json.access_token);
    fail.phone_change_hook_400 = { status: putFail.status, body: putFail.json ?? putFail.text };
    // timeout
    hook.state.mode = 'hang';
    hook.state.hits.length = 0;
    const tr = await call(stack, 'POST', '/auth/v1/otp', { phone: '+5513966665555', create_user: true });
    fail.hook_timeout = { status: tr.status, body: tr.json ?? tr.text, ms: tr.ms, hookCalls: hook.state.hits.length };
    hook.state.mode = 'ok';
    // recovery: after failures, a fresh OTP works for the same phone
    await sleep(1200);
    const rec = await call(stack, 'POST', '/auth/v1/otp', { phone: '+5513966665555', create_user: true });
    fail.recoveryAfterHookRecovered = { status: rec.status };
    // does a failed send leave a (unconfirmed) user behind?
    fail.userLeftBehindAfter400 = stack.query("SELECT count(*) FROM auth.users WHERE phone IS NOT NULL AND phone_confirmed_at IS NULL");
    // hook success with 200 {} (already seen in (b))
    fail.hook_200_empty = { status: r1.status, body: r1.json };
    report.checks.e_hook_failures = fail;
    assert.ok(fail.hook_400_json.status >= 400 && fail.hook_500_json.status >= 400);

    // provider smoke (independent of GoTrue)
    stack.provider.reset();
    const prov = await fetch(stack.provider.url + 'instance/status', { headers: { apikey: 'k' } }).catch((e) => ({ err: String(e.cause?.code || e) }));
    report.checks.provider_tls = { rejectedWithoutCA: !!prov.err };
    report.checks.provider_note = 'Provider needs NODE_EXTRA_CA_CERTS=' + path.basename(stack.caPath) + ' (verified separately below)';
    const { execFile } = require('node:child_process');
    const probe = `fetch(process.argv[1]+'instance/status',{headers:{apikey:'k'}}).then(r=>r.json()).then(j=>{console.log(JSON.stringify(j));return fetch(process.argv[1]+'send/text',{method:'POST',headers:{apikey:'k','content-type':'application/json'},body:JSON.stringify({number:'5513999990000',text:'x',formatJid:true})})}).then(r=>r.json()).then(j=>console.log(JSON.stringify(j)))`;
    const stdout = await new Promise((resolve, reject) => {
      execFile(process.execPath, ['-e', probe, stack.provider.url], { env: { ...process.env, NODE_EXTRA_CA_CERTS: stack.caPath }, encoding: 'utf8' }, (err, out) => (err ? reject(err) : resolve(out)));
    });
    const o = stdout.trim().split('\n');
    assert.equal(JSON.parse(o[0]).data.Connected, true);
    assert.match(JSON.parse(o[1]).data.Info.ID, /^MSG/);
    assert.equal(stack.provider.calls.length, 2);
    report.checks.provider_tls.okWithCA = true;
    stack.provider.setMode('disconnected');
    stack.provider.reset();

    report.ok = true;
  } catch (e) {
    report.ok = false;
    report.error = String(e.stack || e).slice(0, 3000);
    process.exitCode = 1;
  } finally {
    if (stack) await stack.stop();
    await hook.close();
    report.totalMs = Date.now() - t0;
    const dir = path.join(__dirname, '.tmp');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'mvp16d-phone-stack-smoke-report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
  }
}
main();
