import test from "node:test";
import assert from "node:assert/strict";
import {
  buildPizzaDefinitionPayload,
  filterFlavors,
  setSizeFlavorPrice,
  setStoreOverridePrice,
  toggleListId,
  toggleSizeFlavor,
  validatePizzaDefinition,
  type PizzaFlavorItem,
  type PizzaSizeDraft,
  type PizzaStoreConfigDraft,
} from "./pizza-logic.ts";

const makeSize = (overrides: Partial<PizzaSizeDraft> = {}): PizzaSizeDraft => ({
  id: "11111111-1111-4111-8111-111111111111",
  variantId: "22222222-2222-4222-8222-222222222222",
  name: "Grande",
  description: null,
  diameterCm: 35,
  slices: 8,
  divisions: [1, 2],
  flavors: [
    {
      flavorId: "33333333-3333-4333-8333-333333333333",
      priceCents: 5500,
      recipeVariantId: null,
    },
  ],
  modifierProductId: null,
  modifierGroupIds: [],
  ...overrides,
});

test("validatePizzaDefinition enforces name, category, divisions, flavors, and modifier mutual exclusion", () => {
  assert.equal(
    validatePizzaDefinition({
      name: "P",
      categoryId: "c1",
      sizes: [makeSize()],
    }).ok,
    false,
  );
  assert.equal(
    validatePizzaDefinition({
      name: "Pizza Tradicional",
      categoryId: "c1",
      sizes: [makeSize({ flavors: [] })],
    }).ok,
    false,
  );
  const modConflict = validatePizzaDefinition({
    name: "Pizza Tradicional",
    categoryId: "c1",
    sizes: [
      makeSize({
        modifierProductId: "p-ref",
        modifierGroupIds: ["g-1"],
      }),
    ],
  });
  assert.equal(modConflict.ok, false);
  if (!modConflict.ok) assert.equal(modConflict.jumpTab, "complements");

  assert.equal(
    validatePizzaDefinition({
      name: "Pizza Tradicional",
      categoryId: "c1",
      sizes: [makeSize()],
    }).ok,
    true,
  );
});

test("toggleSizeFlavor and setSizeFlavorPrice keep integer cents", () => {
  const s1 = toggleSizeFlavor(makeSize(), "f-new", 4990);
  assert.equal(s1.flavors.length, 2);
  assert.equal(s1.flavors[1]?.priceCents, 4990);

  const s2 = setSizeFlavorPrice(s1, "f-new", 5250.4);
  assert.equal(s2.flavors[1]?.priceCents, 5250);

  const s3 = toggleSizeFlavor(s2, "f-new");
  assert.equal(s3.flavors.length, 1);
});

test("setStoreOverridePrice updates or removes store price override cleanly", () => {
  const base: PizzaStoreConfigDraft = {
    expectedRevision: 2,
    available: true,
    pricingPolicy: "highest",
    unavailableSizeIds: [],
    unavailableFlavorIds: [],
    prices: [],
  };
  const added = setStoreOverridePrice(base, "s1", "f1", 6000);
  assert.equal(added.prices.length, 1);
  assert.equal(added.prices[0]?.priceCents, 6000);

  const updated = setStoreOverridePrice(added, "s1", "f1", 6200);
  assert.equal(updated.prices.length, 1);
  assert.equal(updated.prices[0]?.priceCents, 6200);

  const cleared = setStoreOverridePrice(updated, "s1", "f1", null);
  assert.equal(cleared.prices.length, 0);
});

test("toggleListId and filterFlavors work deterministically", () => {
  assert.deepEqual(toggleListId(["a", "b"], "b"), ["a"]);
  assert.deepEqual(toggleListId(["a"], "b"), ["a", "b"]);

  const flavors: PizzaFlavorItem[] = [
    { id: "1", name: "Calabresa", description: "Cebola e azeitona", active: true },
    { id: "2", name: "Marguerita", description: "Manjericão", active: false, linked_pizza_names: ["Pizza Clássica"] },
  ];
  assert.equal(filterFlavors(flavors, "active", "").length, 1);
  assert.equal(filterFlavors(flavors, "paused", "clássica").length, 1);
});

test("buildPizzaDefinitionPayload clears modifierGroupIds when modifierProductId is set", () => {
  const payload = buildPizzaDefinitionPayload({
    expectedRevision: 4,
    name: "  Pizza Especial  ",
    description: "  ",
    categoryId: "c1",
    sizes: [
      makeSize({
        divisions: [4, 1, 2, 2],
        modifierProductId: "prod-x",
        modifierGroupIds: ["g1"],
      }),
    ],
  });
  assert.equal(payload.name, "Pizza Especial");
  assert.equal(payload.description, null);
  assert.deepEqual(payload.sizes[0]?.divisions, [1, 2, 4]);
  assert.deepEqual(payload.sizes[0]?.modifierGroupIds, []);
});
