import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAvailabilityPayload,
  buildCategoryPayload,
  buildConversionRulePayload,
  buildCreateProductPayload,
  buildLabelPayload,
  buildModifierGroupPayload,
  buildModifierOptionPayload,
  buildSalesModePayload,
  buildShowcasePayload,
  buildStorefrontMenuUrl,
  buildUnifiedCatalogPath,
  buildUpdateProductPayload,
  buildVariantPayload,
  defaultUnifiedFilters,
  formatCatalogPriceRange,
  resolveCatalogItemRoute,
  sharedGroupWarning,
  slugifyCategoryName,
  sortUnifiedItems,
} from "./logic.ts";
import type { UnifiedCatalogItem } from "@saas/contracts";

function makeItem(overrides: Partial<UnifiedCatalogItem> = {}): UnifiedCatalogItem {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    product_kind: "simple",
    name: "X-Burger",
    draft_name: null,
    description: null,
    category_id: "00000000-0000-4000-8000-000000000010",
    category_name: "Lanches",
    category_active: true,
    category_position: 1,
    category_default_kind: "simple",
    position: 1,
    sales_mode: "single",
    image_url: null,
    commercial_status: "active",
    raw_status: "active",
    available_in_store: true,
    sellable_now: true,
    unavailable_reason: null,
    min_price_cents: 2500,
    max_price_cents: 2500,
    price_from: false,
    savings_cents: 0,
    variants_count: 1,
    modifier_groups_count: 0,
    sizes_count: 0,
    flavors_count: 0,
    active_flavors_count: 0,
    revision: 1,
    published_version: 1,
    has_unpublished_changes: false,
    pricing_policy: null,
    store_revision: 1,
    combo_base_price_cents: null,
    combo_store_override_cents: null,
    combo_groups_count: 0,
    combo_summary: null,
    ...overrides,
  };
}

test("buildUnifiedCatalogPath omits default all kind and encodes filters", () => {
  const f = defaultUnifiedFilters();
  assert.equal(buildUnifiedCatalogPath(f), "/catalog/unified?limit=25&offset=0");
  const filtered = {
    ...f,
    search: "Pizza Calabresa",
    categoryId: "cat-1",
    productKind: "pizza" as const,
    status: "paused" as const,
    availability: "unavailable" as const,
    offset: 25,
  };
  const path = buildUnifiedCatalogPath(filtered);
  assert.match(path, /search=Pizza\+Calabresa/);
  assert.match(path, /categoryId=cat-1/);
  assert.match(path, /productKind=pizza/);
  assert.match(path, /status=paused/);
  assert.match(path, /availability=unavailable/);
  assert.match(path, /offset=25/);
});

test("sortUnifiedItems orders by position, name, and price", () => {
  const a = makeItem({ id: "1", name: "Bolo", min_price_cents: 1500, category_position: 2, position: 1 });
  const b = makeItem({ id: "2", name: "Açúcar", min_price_cents: 3000, category_position: 1, position: 2 });
  const c = makeItem({ id: "3", name: "Coca", min_price_cents: null, category_position: 1, position: 1 });
  assert.deepEqual(sortUnifiedItems([a, b, c], "position").map((i) => i.id), ["3", "2", "1"]);
  assert.deepEqual(sortUnifiedItems([a, b, c], "name_asc").map((i) => i.id), ["2", "1", "3"]);
  assert.deepEqual(sortUnifiedItems([a, b, c], "price_asc").map((i) => i.id), ["1", "2", "3"]);
  assert.deepEqual(sortUnifiedItems([a, b, c], "price_desc").map((i) => i.id), ["2", "1", "3"]);
});

test("formatCatalogPriceRange handles single, range, from, and missing prices", () => {
  const fmt = (c: number) => `R$ ${(c / 100).toFixed(2)}`;
  assert.equal(formatCatalogPriceRange({ min_price_cents: null, max_price_cents: null, price_from: false }, fmt), "Sem preço");
  assert.equal(formatCatalogPriceRange({ min_price_cents: 1200, max_price_cents: 1200, price_from: false }, fmt), "R$ 12.00");
  assert.equal(formatCatalogPriceRange({ min_price_cents: 1200, max_price_cents: 2400, price_from: false }, fmt), "R$ 12.00 – R$ 24.00");
  assert.equal(formatCatalogPriceRange({ min_price_cents: 1200, max_price_cents: 1200, price_from: true }, fmt), "A partir de R$ 12.00");
});

test("slugifyCategoryName and buildCategoryPayload validate and normalize", () => {
  assert.equal(slugifyCategoryName("Pizzas Especiais & Doces!"), "pizzas-especiais-doces");
  assert.equal(slugifyCategoryName("   "), "categoria");
  const bad = buildCategoryPayload({
    name: "A",
    slug: "",
    description: "",
    position: 0,
    active: true,
    default_product_kind: "simple",
  });
  assert.equal(bad.ok, false);
  const ok = buildCategoryPayload({
    name: "Bebidas Geladas",
    slug: "",
    description: "  Sucos e refrigerantes  ",
    position: 3,
    active: true,
    default_product_kind: "simple",
  });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.data.slug, "bebidas-geladas");
    assert.equal(ok.data.description, "Sucos e refrigerantes");
  }
});

test("product and sales-mode payloads enforce draft on create and cents on single mode", () => {
  const created = buildCreateProductPayload({
    name: "Suco Natural",
    category_id: "cat-1",
    description: "",
    internal_code: "SC-01",
    status: "active",
    position: 2,
  });
  assert.equal(created.ok, true);
  if (created.ok) assert.equal(created.data.status, "draft");

  const updated = buildUpdateProductPayload({
    name: "Suco Natural",
    category_id: "cat-1",
    description: "",
    internal_code: "",
    status: "inactive",
    position: 2,
    expectedUpdatedAt: "2026-01-01T00:00:00Z",
  });
  assert.equal(updated.ok, true);
  if (updated.ok) assert.equal(updated.data.status, "inactive");

  const badMode = buildSalesModePayload({
    mode: "single",
    priceCents: null,
    expectedUpdatedAt: "2026-01-01T00:00:00Z",
  });
  assert.equal(badMode.ok, false);

  const okMode = buildSalesModePayload({
    mode: "single",
    priceCents: 1890,
    expectedUpdatedAt: "2026-01-01T00:00:00Z",
  });
  assert.equal(okMode.ok, true);
  if (okMode.ok) assert.equal(okMode.data.priceCents, 1890);
});

test("variant and availability payloads validate integer cents", () => {
  const v = buildVariantPayload(
    { name: "Grande 500ml", sku: "G500", price_cents: 1590, active: true, position: 1 },
    true,
  );
  assert.equal(v.ok, true);
  const badAvail = buildAvailabilityPayload(true, -5);
  assert.equal(badAvail.ok, false);
  const okAvail = buildAvailabilityPayload(false, 1400);
  assert.equal(okAvail.ok, true);
  if (okAvail.ok) {
    assert.equal(okAvail.data.available, false);
    assert.equal(okAvail.data.price_override_cents, 1400);
  }
});

test("modifier group/option payloads and sharedGroupWarning", () => {
  const badGroup = buildModifierGroupPayload({
    name: "Adicionais",
    description: "",
    min_quantity: 3,
    max_quantity: 2,
    free_quantity: 0,
    max_per_option: 1,
    position: 0,
    active: true,
  });
  assert.equal(badGroup.ok, false);

  const okOption = buildModifierOptionPayload({
    name: "Bacon",
    description: "",
    price_cents: 450,
    max_quantity: 2,
    position: 1,
    active: true,
  });
  assert.equal(okOption.ok, true);

  assert.equal(
    sharedGroupWarning({ is_shared: false, linked_products_count: 1, linked_product_names: ["X-Burger"] }),
    null,
  );
  const warn = sharedGroupWarning({
    is_shared: true,
    linked_products_count: 4,
    linked_product_names: ["X-Burger", "X-Salada", "X-Bacon", "X-Tudo"],
  });
  assert.ok(warn && warn.includes("4 produto(s)") && warn.includes("e mais 1"));
});

test("label, showcase, conversion rule, and storefront URL helpers", () => {
  assert.equal(buildLabelPayload({ name: "", tone: "neutral", active: true }).ok, false);
  assert.equal(buildLabelPayload({ name: "Mais pedido", tone: "highlight", active: true }).ok, true);

  const badShowcase = buildShowcasePayload({
    name: "Destaques",
    kind: "manual",
    maxItems: 1,
    sortMode: "manual",
    periodDays: 30,
    minEvidence: 5,
    labelId: null,
    position: 0,
    productIds: ["p1", "p2"],
  });
  assert.equal(badShowcase.ok, false);

  const badRule = buildConversionRulePayload(
    {
      name: "Cross-sell inválido",
      description: "",
      kind: "cross_sell",
      placement: "cart",
      priority: 10,
      triggerProductId: "p1",
      triggerCategoryId: null,
      triggerMinCartCents: null,
      triggerMaxCartCents: null,
      targetProductId: "p2",
      actionMode: "replace",
      preserveModifiers: true,
      headline: "",
    },
    false,
  );
  assert.equal(badRule.ok, false);

  assert.equal(
    buildStorefrontMenuUrl("/pizzaria-central/", "https://menu.pedehub.com.br/"),
    "https://menu.pedehub.com.br/pizzaria-central",
  );
});

test("resolveCatalogItemRoute opens simple, combo and pizza items directly", () => {
  assert.equal(
    resolveCatalogItemRoute({ id: "prod-1", product_kind: "simple" }),
    "/catalog/products/prod-1",
  );
  assert.equal(
    resolveCatalogItemRoute({ id: "combo-1", product_kind: "combo" }),
    "/catalog/combos/combo-1",
  );
  assert.equal(
    resolveCatalogItemRoute({ id: "pizza-1", product_kind: "pizza" }),
    "/catalog/pizzas/pizza-1",
  );
});
