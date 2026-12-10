import test from "node:test";
import assert from "node:assert/strict";
import {
  buildDeliveryAreaPayload,
  closeRing,
  computeGeoBounds,
  hasRingSelfIntersection,
  projectToSvg,
  unprojectFromSvg,
} from "./delivery-areas-logic.ts";

test("SVG projection round-trips coordinates accurately", () => {
  const bounds = computeGeoBounds([
    { kind: "radius", center: { longitude: -46.6333, latitude: -23.5505 }, radiusMeters: 2000 },
  ]);
  const vp = { bounds, width: 320, height: 240, zoom: 1.5, panX: 12, panY: -8 };
  const svg = projectToSvg(-46.6333, -23.5505, vp);
  const geo = unprojectFromSvg(svg.x, svg.y, vp);
  assert.ok(Math.abs(geo.longitude - -46.6333) < 0.0001);
  assert.ok(Math.abs(geo.latitude - -23.5505) < 0.0001);
});

test("closeRing closes open polygons and detects self-intersection", () => {
  const closed = closeRing([
    [-46.64, -23.55],
    [-46.62, -23.55],
    [-46.62, -23.56],
  ]);
  assert.equal(closed.length, 4);
  assert.deepEqual(closed[0], closed[3]);
  assert.equal(hasRingSelfIntersection(closed), false);

  // Bowtie self-intersecting polygon
  const bowtie = closeRing([
    [0, 0],
    [1, 1],
    [1, 0],
    [0, 1],
  ]);
  assert.equal(hasRingSelfIntersection(bowtie), true);
});

test("buildDeliveryAreaPayload enforces exclusion confirmation and zero fee", () => {
  const unconfirmed = buildDeliveryAreaPayload({
    name: "Área de risco",
    description: "",
    effect: "exclude",
    kind: "radius",
    center: { longitude: -46.63, latitude: -23.55 },
    radiusMeters: 800,
    minDistanceMeters: 0,
    maxDistanceMeters: 1000,
    vertices: [],
    feeCents: 500,
    priority: 10,
    active: true,
    exclusionConfirmed: false,
  });
  assert.equal(unconfirmed.ok, false);

  const confirmed = buildDeliveryAreaPayload({
    name: "Área de risco",
    description: "Bloqueio temporário",
    effect: "exclude",
    kind: "radius",
    center: { longitude: -46.63, latitude: -23.55 },
    radiusMeters: 800,
    minDistanceMeters: 0,
    maxDistanceMeters: 1000,
    vertices: [],
    feeCents: 500,
    priority: 10,
    active: true,
    exclusionConfirmed: true,
  });
  assert.equal(confirmed.ok, true);
  if (confirmed.ok) {
    assert.equal(confirmed.payload.feeCents, 0);
    assert.equal(confirmed.payload.exclusionConfirmed, true);
  }
});
