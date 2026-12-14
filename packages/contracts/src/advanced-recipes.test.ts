import { test } from "node:test";
import { strict as assert } from "node:assert";
import {
  SavePreparationSchema,
  SaveAdvancedSheetSchema,
} from "./advanced-recipes.js";
const id = "10000000-0000-4000-8000-000000000001";
const component = { ingredientId: id, quantity: 600, unit: "g" };
test("advanced recipes require one component reference, positive yield and explicit revision for editing", () => {
  const recipe = {
    name: "Creme de Ninho",
    yieldQuantity: 1000,
    yieldUnit: "g",
    components: [component],
  };
  assert.equal(SavePreparationSchema.safeParse(recipe).success, true);
  for (const changed of [
    { yieldQuantity: 0 },
    { id },
    { tenantId: id },
    { components: [{ ...component, preparationId: id }] },
    { components: [{ ...component, quantity: Infinity }] },
    { components: [component, component] },
  ])
    assert.equal(
      SavePreparationSchema.safeParse({ ...recipe, ...changed }).success,
      false,
    );
  assert.equal(
    SavePreparationSchema.safeParse({ ...recipe, id, expectedVersion: 1 })
      .success,
    true,
  );
});
test("advanced sheets retain variant/modifier contracts and reject ambiguous destinations", () => {
  assert.equal(
    SaveAdvancedSheetSchema.safeParse({
      targetType: "variant",
      variantId: id,
      items: [component],
    }).success,
    true,
  );
  assert.equal(
    SaveAdvancedSheetSchema.safeParse({
      targetType: "modifier_option",
      modifierOptionId: id,
      items: [{ preparationId: id, quantity: 90, unit: "g" }],
    }).success,
    true,
  );
  assert.equal(
    SaveAdvancedSheetSchema.safeParse({
      targetType: "variant",
      variantId: id,
      modifierOptionId: id,
      items: [component],
    }).success,
    false,
  );
});
