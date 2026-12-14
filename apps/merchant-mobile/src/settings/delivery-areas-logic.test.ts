import test from "node:test";
import assert from "node:assert/strict";
import {
  buildDeliveryAreaPayload,
  areaCreateIntent,
  closeRing,
  computeGeoBounds,
  hasRingSelfIntersection,
  projectToSvg,
  unprojectFromSvg,
  type AreaShape,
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

test("ambiguous create retries reuse the idempotency key until the intent changes", () => {
  let generated = 0;
  const key = () => `key-${++generated}`;
  const first = areaCreateIntent(null, { name: "Centro", fee: 100 }, key);
  const retry = areaCreateIntent(first, { name: "Centro", fee: 100 }, key);
  assert.equal(retry.key, first.key);
  assert.equal(generated, 1);
  assert.notEqual(areaCreateIntent(retry, { name: "Centro", fee: 200 }, key).key, first.key);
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

test("administrative edits preserve multipolygons and interior rings", () => {
  const outer: [number, number][] = [[0, 0], [4, 0], [4, 4], [0, 0]];
  const hole: [number, number][] = [[1, 1], [2, 1], [2, 2], [1, 1]];
  const shapes: AreaShape[] = [
    { kind: "polygon", geometry: { type: "Polygon", coordinates: [outer, hole] } },
    { kind: "multipolygon", geometry: { type: "MultiPolygon", coordinates: [[outer, hole], [outer]] } },
  ];
  for (const shape of shapes) {
    for (const change of [{ name: "Novo nome", feeCents: 100 }, { name: "Área", feeCents: 200 }]) {
      const result = buildDeliveryAreaPayload({
        ...change, description: "", effect: "allow", kind: "polygon",
        center: { longitude: 0, latitude: 0 }, radiusMeters: 100,
        minDistanceMeters: 0, maxDistanceMeters: 1000, vertices: [],
        priority: 1, active: true, exclusionConfirmed: false, preservedShape: shape,
      });
      assert.ok(result.ok);
      assert.deepEqual(result.payload.shape, shape);
      assert.deepEqual(JSON.parse(JSON.stringify(result.payload.shape)), shape);
    }
  }
});
