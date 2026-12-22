import test from "node:test";
import assert from "node:assert/strict";
import {
  buildOrderProgressSteps,
  buildPaymentBreakdownBars,
  computeSalesChartModel,
  formatDashboardTodayLabel,
  getInitials,
  getOrderChannelMeta,
} from "./redesign-helpers.ts";

test("getOrderChannelMeta resolves all supported order channels cleanly", () => {
  assert.deepEqual(getOrderChannelMeta("storefront"), {
    key: "storefront",
    label: "Cardápio digital",
    tone: "store",
  });
  assert.deepEqual(getOrderChannelMeta("storefront", "ifood"), {
    key: "ifood",
    label: "iFood",
    tone: "ifood",
  });
  assert.deepEqual(getOrderChannelMeta("99food"), {
    key: "99food",
    label: "99Food",
    tone: "99food",
  });
  assert.deepEqual(getOrderChannelMeta("nine9food"), {
    key: "99food",
    label: "99Food",
    tone: "99food",
  });
  assert.deepEqual(getOrderChannelMeta("whatsapp"), {
    key: "whatsapp",
    label: "WhatsApp",
    tone: "whatsapp",
  });
  assert.deepEqual(getOrderChannelMeta("pos"), {
    key: "pos",
    label: "PDV",
    tone: "pos",
  });
  assert.deepEqual(getOrderChannelMeta("manual"), {
    key: "manual",
    label: "Manual",
    tone: "neutral",
  });
});

test("buildOrderProgressSteps reflects real fulfillment flow for delivery and pickup", () => {
  const deliveryPreparing = buildOrderProgressSteps("preparing", "delivery");
  assert.deepEqual(
    deliveryPreparing.map((s) => [s.key, s.state]),
    [
      ["accepted", "done"],
      ["preparing", "current"],
      ["ready", "upcoming"],
      ["dispatched", "upcoming"],
    ],
  );

  const pickupReady = buildOrderProgressSteps("ready", "pickup");
  assert.deepEqual(
    pickupReady.map((s) => [s.key, s.state]),
    [
      ["accepted", "done"],
      ["preparing", "done"],
      ["ready", "current"],
      ["delivered", "upcoming"],
    ],
  );

  const delivered = buildOrderProgressSteps("delivered", "delivery");
  assert.ok(delivered.every((s) => s.state === "done"));

  const pending = buildOrderProgressSteps("pending", "delivery");
  assert.ok(pending.every((s) => s.state === "upcoming"));

  const canceled = buildOrderProgressSteps("canceled", "pickup");
  assert.ok(canceled.every((s) => s.state === "canceled"));
});

test("formatDashboardTodayLabel formats date in Portuguese", () => {
  const label = formatDashboardTodayLabel(new Date("2026-12-21T15:00:00Z"));
  assert.match(label, /^Hoje, 21 de dezembro$/);
});

test("computeSalesChartModel scales bars strictly from real dailySeries", () => {
  const model = computeSalesChartModel([
    {
      date: "2026-01-20",
      label: "20/01",
      ordersCount: 5,
      eligibleOrdersCount: 5,
      eligibleTotalCents: 16840,
      canceledOrdersCount: 0,
    },
    {
      date: "2026-01-21",
      label: "21/01",
      ordersCount: 7,
      eligibleOrdersCount: 7,
      eligibleTotalCents: 22050,
      canceledOrdersCount: 0,
    },
    {
      date: "2026-01-22",
      label: "22/01",
      ordersCount: 0,
      eligibleOrdersCount: 0,
      eligibleTotalCents: 0,
      canceledOrdersCount: 0,
    },
  ]);

  assert.equal(model.hasData, true);
  assert.ok(model.maxCents >= 22050);
  assert.equal(model.ticks.length, 3);
  assert.equal(model.bars[0]?.dayShort, "Ter");
  assert.equal(model.bars[0]?.dateShort, "20/01");
  assert.equal(model.bars[1]?.totalCents, 22050);
  assert.equal(model.bars[2]?.heightPct, 0);

  const emptyModel = computeSalesChartModel([]);
  assert.equal(emptyModel.hasData, false);
  assert.equal(emptyModel.bars.length, 0);
});

test("buildPaymentBreakdownBars uses only confirmed direct paid amounts", () => {
  const bars = buildPaymentBreakdownBars({
    pixPaidCents: 74290,
    cardPaidCents: 39000,
    cashPaidCents: 11600,
  });
  assert.deepEqual(
    bars.map((b) => b.label),
    ["Pix", "Cartão", "Dinheiro"],
  );
  assert.ok(bars[0]!.widthPct > bars[1]!.widthPct);
  assert.ok(bars[1]!.widthPct > bars[2]!.widthPct);
  assert.equal(
    bars[0]!.amountCents + bars[1]!.amountCents + bars[2]!.amountCents,
    124890,
  );

  const zeroBars = buildPaymentBreakdownBars({
    pixPaidCents: 0,
    cardPaidCents: 0,
    cashPaidCents: 0,
  });
  assert.ok(zeroBars.every((b) => b.widthPct === 0));
});

test("getInitials handles single, multi-word and empty names", () => {
  assert.equal(getInitials("Rafael Lima"), "RL");
  assert.equal(getInitials("João"), "JO");
  assert.equal(getInitials("   "), "?");
});
