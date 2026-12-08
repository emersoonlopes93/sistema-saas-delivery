import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ContextEpoch,
  SingleFlight,
  retryDelay,
  isInvalidSessionError,
  requestSignal,
  randomId,
  SerialQueue,
  RecoveryLinks,
  sessionIdentity,
} from "./runtime.ts";
test("refresh keeps session identity but a new login of the same user rotates it", () => {
  const session = (id: string, extra = 0) => ({
    user: { id: "user" },
    access_token: `a.${btoa(JSON.stringify({ session_id: id, exp: extra }))}.b`,
  });
  assert.equal(
    sessionIdentity(session("one")),
    sessionIdentity(session("one", 999)),
  );
  assert.notEqual(
    sessionIdentity(session("one")),
    sessionIdentity(session("two")),
  );
  assert.equal(sessionIdentity(null), "");
});
test("context changes abort outstanding reads and reject late responses, including A -> B -> A", () => {
  const e = new ContextEpoch();
  const a = e.generation;
  const signal = e.signal;
  e.rotate();
  e.rotate();
  assert.ok(signal.aborted);
  assert.throws(() => e.assert(a), { name: "AbortError" });
  assert.doesNotThrow(() => e.assert(e.generation));
});
test("foreground network failure must not invalidate an otherwise valid session", () => {
  for (const error of [
    null,
    {},
    { status: 0 },
    { status: 500 },
    { status: 503 },
  ])
    assert.equal(isInvalidSessionError(error), false);
  for (const status of [400, 401, 403])
    assert.equal(isInvalidSessionError({ status }), true);
});
test("refresh is single flight and failed refresh may be retried", async () => {
  const f = new SingleFlight<string>();
  let calls = 0;
  let release!: (s: string) => void;
  const one = f.run(() => {
    calls++;
    return new Promise((r) => {
      release = r;
    });
  });
  const two = f.run(async () => {
    calls++;
    return "wrong";
  });
  assert.equal(one, two);
  release("token-in-memory");
  assert.equal(await two, "token-in-memory");
  assert.equal(calls, 1);
  await assert.rejects(
    f.run(async () => {
      throw Error("expired");
    }),
  );
  assert.equal(await f.run(async () => "new-session"), "new-session");
});
test("polling backs off without unbounded intervals", () => {
  assert.equal(retryDelay(0), 1000);
  assert.equal(retryDelay(3), 8000);
  assert.equal(retryDelay(50), 30000);
});

test("API 26 compatibility: abort composition and UUID need no modern static APIs", async () => {
  const originalAny = AbortSignal.any,
    originalTimeout = AbortSignal.timeout;
  Object.assign(AbortSignal, { any: undefined, timeout: undefined });
  try {
    const parent = new AbortController();
    const combined = requestSignal([parent.signal], 1000);
    parent.abort();
    assert.ok(combined.signal.aborted);
    combined.dispose();
    const expired = requestSignal([], 5);
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(expired.signal.aborted);
    expired.dispose();
    assert.match(
      randomId(),
      /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/,
    );
  } finally {
    Object.assign(AbortSignal, { any: originalAny, timeout: originalTimeout });
  }
});
test("auth queue keeps old refresh/logout cleanup ahead of a new login, including failed cleanup", async () => {
  const q = new SerialQueue(),
    events: string[] = [];
  let release!: () => void;
  const refresh = q.run(async () => {
    await new Promise<void>((r) => (release = r));
    events.push("old refresh");
  });
  const logout = q.run(async () => {
    events.push("erase old credentials");
    throw Error("vault unavailable");
  });
  const login = q.run(async () => {
    events.push("new login");
  });
  await Promise.resolve();
  assert.deepEqual(events, []);
  release();
  await refresh;
  await assert.rejects(logout);
  await login;
  assert.deepEqual(events, [
    "old refresh",
    "erase old credentials",
    "new login",
  ]);
  const epoch = new ContextEpoch();
  const captured = epoch.generation;
  let staleRan=false;
  const stale = q.run(async () => {
    epoch.assert(captured);
    staleRan=true;
  });
  epoch.rotate();
  await assert.rejects(stale, { name: "AbortError" });
  assert.equal(
    staleRan,
    false,
    "queued old consent must not run after session change",
  );
});
test("cold launch and appUrlOpen consume the same PKCE code once, reject untrusted callbacks", async () => {
  const links = new RecoveryLinks();
  let calls = 0;
  let release!: () => void;
  const exchange = async (code: string) => {
    assert.equal(code, "opaque");
    calls++;
    await new Promise<void>((r) => (release = r));
  };
  const url = "https://pedehub.vercel.app/mobile/auth/callback?code=opaque";
  const cold = links.consume(url, exchange);
  await links.consume(url, exchange);
  release();
  await cold;
  for (const invalid of [
    "https://evil.test/mobile/auth/callback?code=opaque",
    "https://pedehub.vercel.app/other?code=next",
    url + "#access_token=bad",
    "bad url",
  ])
    await links.consume(invalid, exchange);
  assert.equal(calls, 1);
});
