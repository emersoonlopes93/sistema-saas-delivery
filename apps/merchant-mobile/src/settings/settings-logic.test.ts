import test from "node:test";
import assert from "node:assert/strict";
import {
  buildMenuUrl,
  buildStorePatch,
  buildTenantPatch,
  mergeServerDraft,
  sanitizeOperatingStatusInput,
  validateDeliveryZoneInput,
  validateOperatingShift,
  validateOrderSettings,
} from "./settings-logic.ts";

test("mergeServerDraft preserves dirty local edits during background revalidation", () => {
  const clean = mergeServerDraft(
    { draft: { name: "" }, dirty: false, loadedVersion: null, staleInBackground: false },
    { name: "Loja A" },
    "v1",
  );
  assert.equal(clean.draft.name, "Loja A");
  assert.equal(clean.staleInBackground, false);

  const edited = { ...clean, draft: { name: "Loja Editada" }, dirty: true };
  const afterSilentRefetch = mergeServerDraft(edited, { name: "Loja B" }, "v2");
  assert.equal(afterSilentRefetch.draft.name, "Loja Editada");
  assert.equal(afterSilentRefetch.staleInBackground, true);
  assert.equal(afterSilentRefetch.loadedVersion, "v1");
});

test("buildTenantPatch validates CNPJ and omits unchanged fields", () => {
  const unchanged = buildTenantPatch(
    { name: "Pizzaria Sol", document: "" },
    { name: "Pizzaria Sol", document: "" },
    "2026-12-10T00:00:00.000Z",
  );
  assert.equal(unchanged.ok, false);

  const badDoc = buildTenantPatch(
    { name: "Pizzaria Sol", document: "11111111111" },
    { name: "Pizzaria Sol", document: "" },
    "2026-12-10T00:00:00.000Z",
  );
  assert.equal(badDoc.ok, false);

  const valid = buildTenantPatch(
    { name: "Pizzaria Lua", document: "11.222.333/0001-81" },
    { name: "Pizzaria Sol", document: "" },
    "2026-12-10T00:00:00.000Z",
  );
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.payload.name, "Pizzaria Lua");
    assert.equal(valid.payload.document, "11222333000181");
  }
});

test("buildStorePatch builds minimal address merge patch and validates phone/CEP/UF", () => {
  const initial = {
    name: "Matriz",
    phone: "11999998888",
    document: "",
    address: {
      street: "Rua A",
      number: "10",
      complement: "",
      neighborhood: "Centro",
      city: "São Paulo",
      state: "SP",
      zipCode: "01001000",
    },
  };
  const updated = {
    ...initial,
    address: { ...initial.address, number: "25", complement: "Sala 2" },
  };
  const res = buildStorePatch(updated, initial, "2026-12-10T00:00:00.000Z");
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.deepEqual(res.payload.address, { number: "25", complement: "Sala 2" });
    assert.equal(res.payload.name, undefined);
  }
});

test("validateOperatingShift supports overnight shifts and rejects out-of-bounds breaks", () => {
  assert.equal(
    validateOperatingShift({
      openTime: "18:00",
      closeTime: "02:00",
      spansNextDay: true,
      breaks: [{ startTime: "23:00", endTime: "00:30", spansNextDay: true }],
    }),
    null,
  );
  assert.ok(
    validateOperatingShift({
      openTime: "18:00",
      closeTime: "02:00",
      spansNextDay: false,
      breaks: [],
    }),
  );
});

test("sanitizeOperatingStatusInput strips reasons when override/pause inactive", () => {
  const out = sanitizeOperatingStatusInput({
    expectedVersion: 3,
    manualOverride: "none",
    manualOverrideReason: "Teste",
    isPaused: false,
    pauseReason: "Cozinha cheia",
  });
  assert.equal(out.manualOverrideReason, null);
  assert.equal(out.pauseReason, null);
});

test("order settings and delivery zones validation", () => {
  assert.ok(
    validateOrderSettings({
      deliveryEnabled: false,
      pickupEnabled: false,
      cashEnabled: true,
      cardEnabled: false,
      pixEnabled: false,
    }),
  );
  assert.ok(
    validateOrderSettings({
      deliveryEnabled: true,
      pickupEnabled: false,
      cashEnabled: false,
      cardEnabled: false,
      pixEnabled: false,
    }),
  );
  assert.equal(
    validateOrderSettings({
      deliveryEnabled: true,
      pickupEnabled: true,
      cashEnabled: false,
      cardEnabled: false,
      pixEnabled: true,
    }),
    null,
  );
  assert.equal(validateDeliveryZoneInput("Centro", 500), null);
  assert.ok(validateDeliveryZoneInput("A", 500));
});

test("buildMenuUrl encodes slugs cleanly and prefers short publicSlug", () => {
  assert.equal(
    buildMenuUrl("https://pedehub.vercel.app/", "minha-loja", "unidade 1"),
    "https://pedehub.vercel.app/menu/minha-loja/unidade%201",
  );
  assert.equal(
    buildMenuUrl("https://cardapio.pedehub.com/", "pizzaria-xeque-mate", "centro", "xequemate-centro"),
    "https://cardapio.pedehub.com/xequemate-centro",
  );
});
