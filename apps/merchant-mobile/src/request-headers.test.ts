import test from "node:test";
import assert from "node:assert/strict";
import { buildRequestHeaders, encodeBody, sanitizeExtraHeaders } from "./request-headers.ts";

const context = { tenantId: "t1", storeId: "s1" };

test("JSON bodies keep Content-Type and context headers", () => {
  const h = buildRequestHeaders({ token: "tok", body: { a: 1 }, context });
  assert.equal(h["Content-Type"], "application/json");
  assert.equal(h.Authorization, "Bearer tok");
  assert.equal(h["x-tenant-id"], "t1");
  assert.equal(h["x-store-id"], "s1");
  assert.equal(h["x-pedehub-client"], "merchant-mobile");
});

test("multipart bodies never get a fixed Content-Type", () => {
  const form = new FormData();
  form.append("image", new Blob(["x"], { type: "image/png" }), "a.png");
  const h = buildRequestHeaders({ token: "tok", body: form, context });
  assert.equal("Content-Type" in h, false);
  assert.equal(encodeBody(form), form);
});

test("GET without body has no Content-Type", () => {
  assert.equal("Content-Type" in buildRequestHeaders({ token: "t", body: undefined, context }), false);
});

test("protected headers cannot be overridden", () => {
  for (const name of ["Authorization", "x-tenant-id", "x-store-id", "x-pedehub-client", "Content-Type", "X-Tenant-Id"])
    assert.throws(() => sanitizeExtraHeaders({ [name]: "evil" }), /não permitido/);
});

test("idempotency and concurrency headers are accepted and validated", () => {
  const key = "2f6a6a38-4a4f-4f55-9a73-7d4b0f1c2a11";
  const h = buildRequestHeaders({ token: "t", body: {}, context, extra: { "Idempotency-Key": key, "If-Match": "3" } });
  assert.equal(h["Idempotency-Key"], key);
  assert.equal(h["If-Match"], "3");
  assert.throws(() => sanitizeExtraHeaders({ "Idempotency-Key": "short" }), /inválida/);
  assert.throws(() => sanitizeExtraHeaders({ "If-Match": "1\r\nX: y" }), /inválido/);
});

test("unscoped requests omit tenant/store", () => {
  const h = buildRequestHeaders({ token: "t", body: undefined, context, unscoped: true });
  assert.equal("x-tenant-id" in h, false);
});

test("JSON body is stringified", () => {
  assert.equal(encodeBody({ a: 1 }), '{"a":1}');
  assert.equal(encodeBody(undefined), undefined);
});
