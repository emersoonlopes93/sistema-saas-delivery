/**
 * Pure geometry, SVG projection, and validation helpers for touch-first delivery areas.
 * No external map library or token required.
 */

export type LonLat = { longitude: number; latitude: number };
export type Position = [number, number];
export interface CreateAreaIntent { fingerprint: string; key: string }

/** The same aggregate after an ambiguous response must reuse its request key. */
export function areaCreateIntent(previous: CreateAreaIntent | null, payload: unknown, newKey: () => string): CreateAreaIntent {
  const fingerprint = JSON.stringify(payload);
  return previous?.fingerprint === fingerprint ? previous : { fingerprint, key: newKey() };
}

export type AreaShape =
  | { kind: "polygon"; geometry: { type: "Polygon"; coordinates: Position[][] } }
  | { kind: "multipolygon"; geometry: { type: "MultiPolygon"; coordinates: Position[][][] } }
  | { kind: "radius"; center: LonLat; radiusMeters: number }
  | { kind: "distance_band"; center: LonLat; minDistanceMeters: number; maxDistanceMeters: number };

export interface AreaDraft {
  name: string;
  description: string;
  effect: "allow" | "exclude";
  kind: "radius" | "distance_band" | "polygon";
  center: LonLat;
  radiusMeters: number;
  minDistanceMeters: number;
  maxDistanceMeters: number;
  /** Open list of vertices [lon, lat] (closed automatically on payload build). */
  vertices: Position[];
  feeCents: number;
  priority: number;
  active: boolean;
  exclusionConfirmed: boolean;
  /** Complex existing geometry is preserved verbatim and cannot be edited here. */
  preservedShape?: AreaShape;
}

// No store coordinates are available in the current API. Never assume a city.
export const DEFAULT_CENTER: LonLat = { longitude: 0, latitude: 0 };

export interface GeoBounds {
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
}

function expandForCircle(bounds: GeoBounds, center: LonLat, meters: number) {
  const dLat = meters / 111_320;
  const cosLat = Math.max(0.2, Math.cos((center.latitude * Math.PI) / 180));
  const dLon = meters / (111_320 * cosLat);
  bounds.minLon = Math.min(bounds.minLon, center.longitude - dLon);
  bounds.maxLon = Math.max(bounds.maxLon, center.longitude + dLon);
  bounds.minLat = Math.min(bounds.minLat, center.latitude - dLat);
  bounds.maxLat = Math.max(bounds.maxLat, center.latitude + dLat);
}

export function computeGeoBounds(
  shapes: AreaShape[],
  extraPoints: LonLat[] = [],
  fallbackCenter: LonLat = DEFAULT_CENTER,
): GeoBounds {
  const b: GeoBounds = {
    minLon: Infinity,
    maxLon: -Infinity,
    minLat: Infinity,
    maxLat: -Infinity,
  };
  for (const s of shapes) {
    if (s.kind === "radius") {
      expandForCircle(b, s.center, s.radiusMeters);
    } else if (s.kind === "distance_band") {
      expandForCircle(b, s.center, s.maxDistanceMeters);
    } else if (s.kind === "polygon") {
      for (const ring of s.geometry.coordinates) {
        for (const [lon, lat] of ring) {
          b.minLon = Math.min(b.minLon, lon);
          b.maxLon = Math.max(b.maxLon, lon);
          b.minLat = Math.min(b.minLat, lat);
          b.maxLat = Math.max(b.maxLat, lat);
        }
      }
    } else if (s.kind === "multipolygon") {
      for (const poly of s.geometry.coordinates) {
        for (const ring of poly) {
          for (const [lon, lat] of ring) {
            b.minLon = Math.min(b.minLon, lon);
            b.maxLon = Math.max(b.maxLon, lon);
            b.minLat = Math.min(b.minLat, lat);
            b.maxLat = Math.max(b.maxLat, lat);
          }
        }
      }
    }
  }
  for (const p of extraPoints) {
    b.minLon = Math.min(b.minLon, p.longitude);
    b.maxLon = Math.max(b.maxLon, p.longitude);
    b.minLat = Math.min(b.minLat, p.latitude);
    b.maxLat = Math.max(b.maxLat, p.latitude);
  }
  if (!Number.isFinite(b.minLon)) {
    expandForCircle(b, fallbackCenter, 3000);
  }
  // Ensure minimum span (~0.01 deg) and 15% padding
  const spanLon = Math.max(0.012, b.maxLon - b.minLon);
  const spanLat = Math.max(0.012, b.maxLat - b.minLat);
  const midLon = (b.minLon + b.maxLon) / 2;
  const midLat = (b.minLat + b.maxLat) / 2;
  const pad = 0.6; // 1.2x total width
  return {
    minLon: midLon - spanLon * pad,
    maxLon: midLon + spanLon * pad,
    minLat: midLat - spanLat * pad,
    maxLat: midLat + spanLat * pad,
  };
}

export interface SvgViewport {
  bounds: GeoBounds;
  width: number;
  height: number;
  zoom: number;
  panX: number;
  panY: number;
}

export function projectToSvg(lon: number, lat: number, vp: SvgViewport): { x: number; y: number } {
  const spanLon = vp.bounds.maxLon - vp.bounds.minLon || 0.01;
  const spanLat = vp.bounds.maxLat - vp.bounds.minLat || 0.01;
  const nx = (lon - vp.bounds.minLon) / spanLon - 0.5;
  const ny = 0.5 - (lat - vp.bounds.minLat) / spanLat;
  const scale = Math.min(vp.width, vp.height) * vp.zoom;
  return {
    x: vp.width / 2 + nx * scale + vp.panX,
    y: vp.height / 2 + ny * scale + vp.panY,
  };
}

export function unprojectFromSvg(x: number, y: number, vp: SvgViewport): LonLat {
  const spanLon = vp.bounds.maxLon - vp.bounds.minLon || 0.01;
  const spanLat = vp.bounds.maxLat - vp.bounds.minLat || 0.01;
  const scale = Math.min(vp.width, vp.height) * vp.zoom;
  const nx = (x - vp.width / 2 - vp.panX) / scale;
  const ny = (y - vp.height / 2 - vp.panY) / scale;
  const lon = vp.bounds.minLon + (nx + 0.5) * spanLon;
  const lat = vp.bounds.minLat + (0.5 - ny) * spanLat;
  return {
    longitude: Number(Math.max(-180, Math.min(180, lon)).toFixed(6)),
    latitude: Number(Math.max(-90, Math.min(90, lat)).toFixed(6)),
  };
}

export function metersToSvgPixels(meters: number, vp: SvgViewport): number {
  const midLat = (vp.bounds.minLat + vp.bounds.maxLat) / 2;
  const cosLat = Math.max(0.2, Math.cos((midLat * Math.PI) / 180));
  const degLon = meters / (111_320 * cosLat);
  const spanLon = vp.bounds.maxLon - vp.bounds.minLon || 0.01;
  const scale = Math.min(vp.width, vp.height) * vp.zoom;
  return (degLon / spanLon) * scale;
}

export function closeRing(vertices: Position[]): Position[] {
  if (vertices.length === 0) return [];
  const first = vertices[0]!;
  const last = vertices[vertices.length - 1]!;
  if (first[0] === last[0] && first[1] === last[1]) return vertices.slice();
  return [...vertices, [first[0], first[1]]];
}

export function hasRingSelfIntersection(closedRing: Position[]): boolean {
  const cross = (a: Position, b: Position, c: Position) =>
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  for (let i = 0; i < closedRing.length - 1; i++) {
    for (let j = i + 2; j < closedRing.length - 1; j++) {
      if (i === 0 && j === closedRing.length - 2) continue;
      if (
        cross(closedRing[i]!, closedRing[i + 1]!, closedRing[j]!) *
          cross(closedRing[i]!, closedRing[i + 1]!, closedRing[j + 1]!) <
          0 &&
        cross(closedRing[j]!, closedRing[j + 1]!, closedRing[i]!) *
          cross(closedRing[j]!, closedRing[j + 1]!, closedRing[i + 1]!) <
          0
      ) {
        return true;
      }
    }
  }
  return false;
}

export function buildDeliveryAreaPayload(draft: AreaDraft):
  | {
      ok: true;
      payload: {
        name: string;
        description: string | null;
        effect: "allow" | "exclude";
        shape: AreaShape;
        feeCents: number;
        priority: number;
        active: boolean;
        exclusionConfirmed?: boolean;
      };
    }
  | { ok: false; error: string } {
  const name = draft.name.trim();
  if (name.length < 2 || name.length > 100) {
    return { ok: false, error: "O nome da área deve ter entre 2 e 100 caracteres." };
  }
  const feeCents = draft.effect === "exclude" ? 0 : draft.feeCents;
  if (!Number.isInteger(feeCents) || feeCents < 0 || feeCents > 100_000_000) {
    return { ok: false, error: "Taxa de entrega inválida." };
  }
  if (!Number.isInteger(draft.priority) || draft.priority < -10_000 || draft.priority > 10_000) {
    return { ok: false, error: "Prioridade deve estar entre -10000 e 10000." };
  }
  if (draft.effect === "exclude" && draft.active && !draft.exclusionConfirmed) {
    return { ok: false, error: "Confirme o bloqueio desta região antes de ativar a exclusão." };
  }

  let shape: AreaShape;
  if (draft.preservedShape) {
    shape = draft.preservedShape;
  } else if (draft.kind === "radius") {
    if (!Number.isInteger(draft.radiusMeters) || draft.radiusMeters <= 0 || draft.radiusMeters > 100_000) {
      return { ok: false, error: "O raio deve estar entre 1 e 100.000 metros." };
    }
    shape = { kind: "radius", center: draft.center, radiusMeters: draft.radiusMeters };
  } else if (draft.kind === "distance_band") {
    if (
      !Number.isInteger(draft.minDistanceMeters) ||
      draft.minDistanceMeters < 0 ||
      !Number.isInteger(draft.maxDistanceMeters) ||
      draft.maxDistanceMeters > 100_000 ||
      draft.minDistanceMeters >= draft.maxDistanceMeters
    ) {
      return { ok: false, error: "A faixa de distância deve ter máximo maior que o mínimo (até 100.000 m)." };
    }
    shape = {
      kind: "distance_band",
      center: draft.center,
      minDistanceMeters: draft.minDistanceMeters,
      maxDistanceMeters: draft.maxDistanceMeters,
    };
  } else {
    const distinct = new Set(draft.vertices.map((v) => `${v[0]},${v[1]}`));
    if (distinct.size < 3) {
      return { ok: false, error: "Informe pelo menos 3 vértices distintos para o polígono." };
    }
    const closed = closeRing(draft.vertices);
    if (hasRingSelfIntersection(closed)) {
      return { ok: false, error: "Os lados do polígono se cruzam. Ajuste os vértices." };
    }
    shape = {
      kind: "polygon",
      geometry: { type: "Polygon", coordinates: [closed] },
    };
  }

  return {
    ok: true,
    payload: {
      name,
      description: draft.description.trim() || null,
      effect: draft.effect,
      shape,
      feeCents,
      priority: draft.priority,
      active: draft.active,
      ...(draft.effect === "exclude" ? { exclusionConfirmed: draft.exclusionConfirmed } : {}),
    },
  };
}
