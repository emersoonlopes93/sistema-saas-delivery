import test from "node:test";
import assert from "node:assert/strict";
import {
  collectActiveOrders,
  countActiveOrdersByTab,
  filterOrdersForTab,
  resolveOrderManagerTab,
  type OrderCursor,
} from "./order-list.ts";

const make = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `o${String(i).padStart(5, "0")}`, created_at: `2026-12-10T12:00:00.${String(n - i).padStart(6, "0")}Z` }));
function page(rows: ReturnType<typeof make>, cursor: OrderCursor | undefined, limit: number) {
  return { items: rows.filter(x => !cursor || x.created_at < cursor.createdAt || (x.created_at === cursor.createdAt && x.id < cursor.id)).slice(0, limit), total: rows.length };
}
test("collects more than 500 active orders using cursors", async () => {
  const all = make(750);
  const result = await collectActiveOrders(async (cursor, limit) => page(all, cursor, limit));
  assert.equal(result.items.length, 750);
  assert.equal(result.truncated, false);
});
test("removals before the cursor do not skip remaining orders", async () => {
  const all = make(200); let calls = 0;
  const result = await collectActiveOrders(async (cursor, limit) => {
    calls++;
    const current = calls === 1 ? all : all.filter((_, i) => i >= 100);
    return page(current, cursor, limit);
  });
  assert.equal(all.slice(100).filter(x => !result.items.some(o => o.id === x.id)).length, 0);
  assert.equal(result.truncated, false);
});
test("uses ID as tie breaker for identical timestamps", async () => {
  const all = make(125).map((item, i) => ({ ...item, id: `o${String(125 - i).padStart(5, "0")}`, created_at: "2026-12-10T12:00:00.123456Z" }));
  const result = await collectActiveOrders(async (cursor, limit) => page(all, cursor, limit));
  assert.equal(result.items.length, 125);
  assert.equal(new Set(result.items.map(x => x.id)).size, 125);
});
test("reports a safety cap and rejects a repeating cursor", async () => {
  const all = make(250);
  const limited = await collectActiveOrders(async (cursor, limit) => page(all, cursor, limit), { maxPages: 2 });
  assert.equal(limited.items.length, 200);
  assert.equal(limited.truncated, true);
  await assert.rejects(() => collectActiveOrders(async () => ({ items: all.slice(0, 100), total: 250 })));
});

test("maps operational statuses to four tabs without misclassifying ready pickup orders", () => {
  assert.equal(resolveOrderManagerTab("pending"), "new");
  assert.equal(resolveOrderManagerTab("accepted"), "in_progress");
  assert.equal(resolveOrderManagerTab("preparing"), "in_progress");
  assert.equal(resolveOrderManagerTab("ready"), "in_progress");
  assert.equal(resolveOrderManagerTab("dispatched"), "dispatched");
  assert.equal(resolveOrderManagerTab("delivered"), "history");
  assert.equal(resolveOrderManagerTab("canceled"), "history");

  const sample = [
    { id: "1", operational_status: "pending" as const, fulfillment_type: "delivery" },
    { id: "2", operational_status: "accepted" as const, fulfillment_type: "pickup" },
    { id: "3", operational_status: "ready" as const, fulfillment_type: "pickup" },
    { id: "4", operational_status: "ready" as const, fulfillment_type: "delivery" },
    { id: "5", operational_status: "dispatched" as const, fulfillment_type: "delivery" },
  ];
  assert.deepEqual(countActiveOrdersByTab(sample), { new: 1, in_progress: 3, dispatched: 1 });
  assert.deepEqual(filterOrdersForTab(sample, "in_progress").map((o) => o.id), ["2", "3", "4"]);
  assert.deepEqual(filterOrdersForTab(sample, "dispatched").map((o) => o.id), ["5"]);
});
