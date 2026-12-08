import assert from "node:assert/strict";
import { test } from "node:test";
import { revokePreviousSession } from "./logout.ts";

const configuration = {
  supabaseUrl: "https://auth.example.test",
  publicKey: "public-test-key",
  online: true,
};
test("online logout revokes only the captured session with an explicit local scope", async () => {
  const sessions = new Set(["previous", "another-device", "new-login"]);
  const request: typeof fetch = async (url, init) => {
    const endpoint = new URL(String(url));
    assert.equal(
      endpoint.href,
      "https://auth.example.test/auth/v1/logout?scope=local",
    );
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("apikey"), "public-test-key");
    assert.equal(init?.method, "POST");
    assert.equal(init?.credentials, "omit");
    assert.equal(init?.redirect, "error");
    assert.equal(headers.get("authorization"), "Bearer previous");
    sessions.delete(headers.get("authorization")!.slice(7));
    return new Response(null, { status: 204 });
  };
  assert.equal(
    await revokePreviousSession("previous", { ...configuration, request }),
    "revoked",
  );
  assert.deepEqual([...sessions], ["another-device", "new-login"]);
});
test("late revocation holds the old credential only and never reads or changes the new session", async () => {
  let current = "previous",
    release!: () => void,
    received = "";
  const request: typeof fetch = async (_url, init) => {
    received = new Headers(init?.headers).get("authorization")!;
    await new Promise<void>((r) => (release = r));
    return new Response(null, { status: 204 });
  };
  const old = revokePreviousSession(current, { ...configuration, request });
  current = "";
  current = "new-login";
  release();
  assert.equal(await old, "revoked");
  assert.equal(received, "Bearer previous");
  assert.equal(current, "new-login");
});
test("offline logout or absent credential does not attempt the network", async () => {
  const request: typeof fetch = async () => {
    throw Error("must not call");
  };
  assert.equal(
    await revokePreviousSession("previous", {
      ...configuration,
      online: false,
      request,
    }),
    "offline",
  );
  assert.equal(
    await revokePreviousSession(undefined, { ...configuration, request }),
    "absent",
  );
});
test("failed revocation is not reported as success, never redirects or retries credentials", async () => {
  let calls = 0;
  const request: typeof fetch = async () => {
    calls++;
    return new Response(null, { status: 401 });
  };
  assert.equal(
    await revokePreviousSession("previous", { ...configuration, request }),
    "pending",
  );
  assert.equal(calls, 1);
  assert.equal(
    await revokePreviousSession("previous", {
      ...configuration,
      supabaseUrl: "http://unsafe.test",
      request,
    }),
    "pending",
  );
  assert.equal(calls, 1);
  assert.equal(
    await revokePreviousSession("previous", {
      ...configuration,
      request: async () => {
        throw Error("offline");
      },
    }),
    "pending",
  );
});
test("a stalled remote logout is bounded by timeout and releases its request", async () => {
  let aborted = false;
  const request: typeof fetch = async (_url, init) =>
    new Promise((_resolve, reject) => {
      init!.signal!.addEventListener(
        "abort",
        () => {
          aborted = true;
          reject(new DOMException("Timeout", "AbortError"));
        },
        { once: true },
      );
    });
  assert.equal(
    await revokePreviousSession("previous", {
      ...configuration,
      request,
      timeoutMs: 10,
    }),
    "pending",
  );
  assert.equal(aborted, true);
});
