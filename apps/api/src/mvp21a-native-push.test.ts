import assert from "node:assert/strict";
import { test } from "node:test";
import { registerNativeDeviceSchema } from "@saas/contracts";
import {
  encryptNativeToken,
  decryptNativeToken,
} from "./modules/notifications/native-push.crypto.js";
import { NativePushService } from "./modules/notifications/native-push.service.js";
import {
  NativeDeviceIdentityGuard,
  NativePushRevocationController,
} from "./modules/notifications/native-push.controller.js";
import { EntitlementsService } from "./core/guards/entitlements.service.js";
import { AuthGuard } from "./core/guards/auth.guard.js";
import { PlatformAuthGuard } from './core/guards/platform-auth.guard.js';

test('web live sessions and legacy clients remain valid; mobile requires a session and rejects platform identity',async()=> {
  let platform=false;
  const db:any={rpc:async(name:string,args:any)=>({data:name==='is_operational_user_eligible'||Boolean(args.p_auth_session_id)}),from:()=>({select:()=>({eq:()=>({eq:()=>({maybeSingle:async()=>({data:platform?{id:'platform'}:null})})})})})};
  const guard=new AuthGuard({validateUserToken:async()=>({id:'user'}),getAdminClient:()=>db} as any);
  const payload=Buffer.from(JSON.stringify({session_id:'11111111-1111-4111-8111-111111111111'})).toString('base64url');
  const run=(jwt:string,mobile=false)=>guard.canActivate({switchToHttp:()=>({getRequest:()=>({headers:{authorization:`Bearer a.${jwt}.b`,...(mobile?{'x-pedehub-client':'merchant-mobile'}:{})}})})} as any);
  assert.equal(await run(payload),true);assert.equal(await run(Buffer.from('{}').toString('base64url')),true);
  await assert.rejects(run(Buffer.from('{}').toString('base64url'),true),/revogada/);
  platform=true;await assert.rejects(run(payload,true),/Identidade/);
});
test('Platform Admin retains its independent authenticated control-plane guard',async()=> {
  const row={id:'platform',user_id:'user',status:'active',role:'platform_owner',email:'synthetic@test.local',full_name:'Synthetic',mfa_enforced:false};
  const guard=new PlatformAuthGuard({validateUserToken:async()=>({id:'user'}),getAdminClient:()=>({from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:row})})})})}),getClientForUser:()=>({})} as any);
  const req:any={headers:{authorization:'Bearer synthetic'}};
  assert.equal(await guard.canActivate({switchToHttp:()=>({getRequest:()=>req})} as any),true);
  assert.equal(req.platformUser.role,'platform_owner');
});
test('capability revocation validates strict input and returns only a boolean, without an auth token',async()=> {
  let rpcArgs:any;
  const service=new NativePushService({getAdminClient:()=>({rpc:async(name:string,args:any)=>{assert.equal(name,'revoke_native_push_capability');rpcArgs=args;return {data:true};}})} as any);
  const body={installationId:'11111111-1111-4111-8111-111111111111',installationSecret:'a'.repeat(64),expectedGeneration:2};
  assert.deepEqual(await service.revokeCapability(body),{revoked:true});
  assert.equal(Object.keys(rpcArgs).length,3);assert.notEqual(rpcArgs.p_secret_hash,body.installationSecret);
  await assert.rejects(service.revokeCapability({...body,expectedGeneration:undefined}));
  await assert.rejects(service.revokeCapability({...body,userId:'spoof'}));
});

test("native token AES GCM is randomized, context authenticated, tamper evident and fail closed", () => {
  const previous = process.env.NATIVE_PUSH_ENCRYPTION_KEY;
  process.env.NATIVE_PUSH_ENCRYPTION_KEY = "a".repeat(64);
  try {
    const a = encryptNativeToken("secret-fcm-token", "installation-one"),
      b = encryptNativeToken("secret-fcm-token", "installation-one");
    assert.notEqual(a, b);
    assert.ok(!a.includes("secret-fcm-token"));
    assert.equal(decryptNativeToken(a, "installation-one"), "secret-fcm-token");
    assert.throws(() => decryptNativeToken(a, "installation-two"));
    assert.throws(() => decryptNativeToken(a.slice(0, -5), "installation-one"));
    delete process.env.NATIVE_PUSH_ENCRYPTION_KEY;
    assert.throws(() => encryptNativeToken("token", "installation"));
  } finally {
    if (previous === undefined) delete process.env.NATIVE_PUSH_ENCRYPTION_KEY;
    else process.env.NATIVE_PUSH_ENCRYPTION_KEY = previous;
  }
});
test("native registration rejects supplied session, absent consent and plaintext payload extensions", () => {
  const body = {
    installationId: "11111111-1111-4111-8111-111111111111",
    installationSecret: "a".repeat(64),
    expectedGeneration: 0,
    token: "fcm-test-token-1234567890",
    consent: true,
    sound: false,
    vibration: true,
    categories: ["order.created"],
  };
  assert.ok(registerNativeDeviceSchema.safeParse(body).success);
  assert.ok(
    !registerNativeDeviceSchema.safeParse({ ...body, sessionId: "spoof" })
      .success,
  );
  assert.ok(
    !registerNativeDeviceSchema.safeParse({ ...body, consent: false }).success,
  );
  assert.ok(
    !registerNativeDeviceSchema.safeParse({ ...body, customerName: "PII" })
      .success,
  );
});
test("native flags independently fail closed without touching database or web push", async () => {
  const old = [
    process.env.NATIVE_PUSH_ENABLED,
    process.env.NATIVE_PUSH_WORKER_ENABLED,
  ];
  let calls = 0;
  const service = new NativePushService({
    getAdminClient() {
      calls++;
      throw Error("disabled");
    },
  } as any);
  try {
    for (const [enabled, worker] of [
      ["false", "true"],
      ["true", "false"],
      ["false", "false"],
    ]) {
      process.env.NATIVE_PUSH_ENABLED = enabled;
      process.env.NATIVE_PUSH_WORKER_ENABLED = worker;
      await service.processPendingBatch();
    }
    assert.equal(calls, 0);
  } finally {
    for (const [i, k] of [
      "NATIVE_PUSH_ENABLED",
      "NATIVE_PUSH_WORKER_ENABLED",
    ].entries()) {
      if (old[i] === undefined) delete process.env[k];
      else process.env[k] = old[i];
    }
  }
});
test("own-device revocation validates identity even without operational membership", async () => {
  let actor = "";
  const ctrl = new NativePushRevocationController({
    revoke: async (u: string) => {
      actor = u;
      return { revoked: true };
    },
  } as any);
  const guard = new NativeDeviceIdentityGuard({
    validateUserToken: async (token: string) =>
      token === "valid" ? { id: "owner" } : null,
  } as any);
  const invalid = { headers: { authorization: "Bearer invalid" } };
  await assert.rejects(
    guard.canActivate({
      switchToHttp: () => ({ getRequest: () => invalid }),
    } as any),
  );
  const valid = { headers: { authorization: "Bearer valid" } };
  await guard.canActivate({
    switchToHttp: () => ({ getRequest: () => valid }),
  } as any);
  assert.deepEqual(await ctrl.revoke(valid, {}), { revoked: true });
  assert.equal(actor, "owner");
});

test("removing the mobile header cannot bypass revocation of a validated session-bearing JWT", async () => {
  const payload = Buffer.from(
    JSON.stringify({ session_id: "11111111-1111-4111-8111-111111111111" }),
  ).toString("base64url");
  const db = {
    rpc: async (name: string) => ({
      data: name === "is_operational_user_eligible",
    }),
  };
  const guard = new AuthGuard({
    validateUserToken: async () => ({ id: "user" }),
    getAdminClient: () => db,
  } as any);
  for (const headers of [
    { authorization: `Bearer header.${payload}.signature` },
    {
      authorization: `Bearer header.${payload}.signature`,
      "x-pedehub-client": "merchant-mobile",
    },
  ]) {
    const request = { headers };
    await assert.rejects(
      guard.canActivate({
        switchToHttp: () => ({ getRequest: () => request }),
      } as any),
      /revogada/,
    );
  }
});

test("native worker simulated provider: PII-free payload, final revocation gate, retry and invalid-token fencing", async () => {
  const previous = {
    key: process.env.NATIVE_PUSH_ENCRYPTION_KEY,
    enabled: process.env.NATIVE_PUSH_ENABLED,
    worker: process.env.NATIVE_PUSH_WORKER_ENABLED,
  };
  const original = EntitlementsService.prototype.checkTenantModules;
  process.env.NATIVE_PUSH_ENCRYPTION_KEY = "a".repeat(64);
  process.env.NATIVE_PUSH_ENABLED = "true";
  process.env.NATIVE_PUSH_WORKER_ENABLED = "true";
  let expectedPaymentCondition = "unknown",
    entitled = true,
    ready = true,
    result = "sent",
    sent = 0;
  const finishes: any[] = [];
  EntitlementsService.prototype.checkTenantModules = async () =>
    entitled
      ? { ok: true, activeModules: new Set(), subscriptionId: null }
      : { ok: false, reason: "missing_module", message: "disabled" };
  const d = {
    id: "device",
    installation_id: "installation",
    active: true,
    generation: 7,
    user_id: "user",
    auth_session_id: "session",
    tenant_id: "tenant",
    store_id: "store",
    categories: ["order.created"],
    sound: true,
    vibration: true,
    token_ciphertext: encryptNativeToken("private-fcm-token", "installation"),
  };
  const n = {
    id: "opaque-event",
    tenant_id: "tenant",
    store_id: "store",
    event_type: "order.created",
    metadata_sanitized: {},
    customer_name: "PRIVATE CUSTOMER",
    title: "PII title never transported",
  };
  const db = {
    from(table: string) {
      const value =
        table === "native_push_devices"
          ? d
          : table === "operational_notifications"
            ? n
            : table === "tenant_memberships"
              ? { roles: { code: "owner" } }
              : { preferences: { soundEnabled: true } };
      const chain: any = {
        select: () => chain,
        eq: () => chain,
        single: async () => ({ data: value }),
        maybeSingle: async () => ({ data: value }),
      };
      return chain;
    },
    async rpc(name: string, args: any) {
      if (name === "native_push_ready") return { data: ready };
      if (name === "finish_native_push_delivery") {
        finishes.push(args);
        return { data: true };
      }
      throw Error("Unexpected RPC");
    },
  };
  const service = new NativePushService({ getAdminClient: () => db } as any);
  service.transport.prepare = async () => "oauth-token-in-memory";
  service.transport.send = async (token, payload, bearer) => {
    sent++;
    assert.equal(token, "private-fcm-token");
    assert.equal(bearer, "oauth-token-in-memory");
    assert.deepEqual(Object.keys(payload).sort(), [
      "alertMode",
      "channel",
      "eventId",
      "eventType",
      "generation",
      "installationId",
      "origin",
      "paymentCondition",
      "sound",
      "vibrate",
      "voice",
      "voiceVolume",
    ]);
    assert.equal(payload.paymentCondition, expectedPaymentCondition);
    assert.ok(!JSON.stringify(payload).includes("PRIVATE"));
    return result as any;
  };
  const q = {
    id: "delivery",
    device_id: "device",
    notification_id: "opaque-event",
    generation: 7,
    lease_token: "lease",
  };
  try {
    await (service as any).deliver(q);
    assert.equal(sent, 1);
    assert.equal(finishes.at(-1).p_status, "sent");
    // Verify authoritative online_paid propagates exact value into FCM payload
    (n as any).metadata_sanitized = { paymentCondition: "online_paid" };
    expectedPaymentCondition = "online_paid";
    await (service as any).deliver(q);
    assert.equal(sent, 2);
    (n as any).metadata_sanitized = null;
    expectedPaymentCondition = "unknown";
    sent = 1;
    ready = false;
    await (service as any).deliver(q);
    assert.equal(sent, 1);
    assert.equal(finishes.at(-1).p_status, "skipped");
    ready = true;
    entitled = false;
    await (service as any).deliver(q);
    assert.equal(sent, 1);
    assert.equal(finishes.at(-1).p_code, "entitlements");
    entitled = true;
    result = "retry";
    await (service as any).deliver(q);
    assert.equal(finishes.at(-1).p_status, "pending");
    result = "invalid";
    await (service as any).deliver(q);
    assert.equal(finishes.at(-1).p_invalid, true);
    assert.equal(finishes.at(-1).p_lease, "lease");
    d.generation = 8;
    await (service as any).deliver(q);
    assert.equal(finishes.at(-1).p_code, "context_changed");
    d.generation = 7;
    service.transport.send = async () => {
      throw Error("connection lost");
    };
    await (service as any).deliver(q);
    assert.equal(finishes.at(-1).p_status, "pending");
  } finally {
    EntitlementsService.prototype.checkTenantModules = original;
    for (const [k, v] of Object.entries({
      NATIVE_PUSH_ENCRYPTION_KEY: previous.key,
      NATIVE_PUSH_ENABLED: previous.enabled,
      NATIVE_PUSH_WORKER_ENABLED: previous.worker,
    })) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
