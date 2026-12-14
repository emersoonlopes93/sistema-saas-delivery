import test from "node:test";
import assert from "node:assert/strict";
import {
  buildComboDefinitionPayload,
  filterCombos,
  fromApiSchedule,
  toApiSchedule,
  validateComboDraft,
  type ComboListItem,
} from "./combo-logic.ts";

test("toApiSchedule validates paired times, distinct times, and validFrom < validUntil", () => {
  assert.equal(
    toApiSchedule({
      validFrom: "",
      validUntil: "",
      daysOfWeek: [],
      timeStart: "18:00",
      timeEnd: "",
    }).ok,
    false,
  );
  assert.equal(
    toApiSchedule({
      validFrom: "",
      validUntil: "",
      daysOfWeek: [],
      timeStart: "18:00",
      timeEnd: "18:00",
    }).ok,
    false,
  );
  assert.equal(
    toApiSchedule({
      validFrom: "2026-12-10T20:00",
      validUntil: "2026-12-10T18:00",
      daysOfWeek: [],
      timeStart: "",
      timeEnd: "",
    }).ok,
    false,
  );
  const valid = toApiSchedule({
    validFrom: "2026-12-10T10:00",
    validUntil: "2026-12-11T10:00",
    daysOfWeek: [5, 1, 5, 3],
    timeStart: "18:00",
    timeEnd: "23:00",
  });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.deepEqual(valid.value.daysOfWeek, [1, 3, 5]);
    assert.equal(valid.value.timeStart, "18:00");
    assert.equal(valid.value.timeEnd, "23:00");
  }
});

test("fromApiSchedule normalizes HH:MM:SS to HH:MM", () => {
  const draft = fromApiSchedule({
    validFrom: null,
    validUntil: null,
    daysOfWeek: [2, 4],
    timeStart: "11:30:00",
    timeEnd: "14:00:00",
  });
  assert.deepEqual(draft.daysOfWeek, [2, 4]);
  assert.equal(draft.timeStart, "11:30");
  assert.equal(draft.timeEnd, "14:00");
});

test("validateComboDraft rejects duplicate variants and percent > 100", () => {
  const pctErr = validateComboDraft({
    name: "Combo Família",
    categoryId: "cat-1",
    pricingMode: "sum_discount_percent",
    basePriceCents: 5000,
    discountValue: 120,
    groups: [
      {
        key: "g1",
        name: "Prato",
        kind: "fixed",
        minQuantity: 0,
        maxQuantity: 1,
        items: [
          {
            key: "i1",
            componentProductId: "p1",
            componentVariantId: "v1",
            quantity: 1,
            surchargeCents: 0,
            maxPicks: null,
            isDefault: false,
            modifiersIncluded: false,
          },
        ],
      },
    ],
  });
  assert.equal(pctErr.ok, false);

  const dupErr = validateComboDraft({
    name: "Combo Família",
    categoryId: "cat-1",
    pricingMode: "fixed_plus_surcharges",
    basePriceCents: 5000,
    discountValue: 0,
    groups: [
      {
        key: "g1",
        name: "Bebida",
        kind: "choice",
        minQuantity: 1,
        maxQuantity: 1,
        items: [
          {
            key: "i1",
            componentProductId: "p1",
            componentVariantId: "v1",
            quantity: 1,
            surchargeCents: 0,
            maxPicks: null,
            isDefault: true,
            modifiersIncluded: false,
          },
          {
            key: "i2",
            componentProductId: "p1",
            componentVariantId: "v1",
            quantity: 1,
            surchargeCents: 200,
            maxPicks: null,
            isDefault: false,
            modifiersIncluded: false,
          },
        ],
      },
    ],
  });
  assert.equal(dupErr.ok, false);
});

test("buildComboDefinitionPayload zeroes surcharges in fixed mode and locks choice quantity to 1", () => {
  const payload = buildComboDefinitionPayload({
    expectedRevision: 3,
    pricingMode: "fixed",
    discountValue: 0,
    groups: [
      {
        key: "g1",
        name: "Lanche",
        kind: "choice",
        minQuantity: 1,
        maxQuantity: 2,
        items: [
          {
            key: "i1",
            componentProductId: "p1",
            componentVariantId: "v1",
            quantity: 4,
            surchargeCents: 500,
            maxPicks: 2,
            isDefault: true,
            modifiersIncluded: true,
          },
        ],
      },
    ],
  });
  assert.equal(payload.expectedRevision, 3);
  assert.equal(payload.groups[0]?.items[0]?.quantity, 1);
  assert.equal(payload.groups[0]?.items[0]?.surchargeCents, 0);
  assert.equal(payload.groups[0]?.items[0]?.modifiersIncluded, true);
});

test("filterCombos filters by status and case-insensitive search", () => {
  const sample = [
    { productId: "1", name: "Combo Casal", status: "published" },
    { productId: "2", name: "Combo Kids", status: "paused" },
  ] as ComboListItem[];
  assert.equal(filterCombos(sample, "all", "kids").length, 1);
  assert.equal(filterCombos(sample, "published", "").length, 1);
  assert.equal(filterCombos(sample, "paused", "casal").length, 0);
});
