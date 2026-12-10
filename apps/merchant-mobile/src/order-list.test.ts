import test from "node:test";
import assert from "node:assert/strict";
import { collectActiveOrders } from "./order-list.ts";

const make = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: `o${i}`, operational_status: "pending" }));

test("regression: active orders beyond the first 30 are still collected", async () => {
  const all = make(250);
  const requested: number[] = [];
  const res = await collectActiveOrders(async (offset, limit) => {
    requested.push(offset);
    return { items: all.slice(offset, offset + limit), total: all.length };
  });
  assert.equal(res.items.length, 250);
  assert.equal(res.truncated, false);
  assert.deepEqual(requested, [0, 100, 200]);
});

test("is bounded and reports truncation", async () => {
  const all = make(900);
  const res = await collectActiveOrders(async (o, l) => ({ items: all.slice(o, o + l), total: all.length }));
  assert.equal(res.items.length, 500);
  assert.equal(res.truncated, true);
});

test("de-duplicates items shifted by newly arrived orders", async () => {
  const pages = [
    { items: make(100), total: 150 },
    { items: [...make(100).slice(95), ...Array.from({ length: 50 }, (_, i) => ({ id: `n${i}`, operational_status: "pending" }))], total: 150 },
  ];
  let i = 0;
  const res = await collectActiveOrders(async () => pages[i++]!);
  assert.equal(new Set(res.items.map((o) => o.id)).size, res.items.length);
  assert.equal(res.items.length, 150);
});
