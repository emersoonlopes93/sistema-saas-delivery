import assert from "node:assert/strict";
import { test } from "node:test";
import { ContextEpoch, SingleFlight, retryDelay, isInvalidSessionError } from "./runtime.ts";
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
test('foreground network failure must not invalidate an otherwise valid session', () => {
  for (const error of [null, {}, {status:0}, {status:500}, {status:503}]) assert.equal(isInvalidSessionError(error), false);
  for (const status of [400,401,403]) assert.equal(isInvalidSessionError({status}),true);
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
