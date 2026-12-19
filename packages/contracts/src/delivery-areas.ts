import { z } from 'zod';

export const DELIVERY_GEOMETRY_LIMITS = { vertices: 500, rings: 20, polygons: 10, radiusMeters: 100_000 } as const;
export const deliveryPointSchema = z.object({
  longitude: z.number().finite().min(-180).max(180),
  latitude: z.number().finite().min(-90).max(90),
}).strict();
const position = z.tuple([z.number().finite().min(-180).max(180), z.number().finite().min(-90).max(90)]);
const ring = z.array(position).min(4).max(DELIVERY_GEOMETRY_LIMITS.vertices).superRefine((points, ctx) => {
  const first = points[0], last = points.at(-1);
  if (!first || !last) return;
  if (first[0] !== last[0] || first[1] !== last[1])
    ctx.addIssue({ code: 'custom', message: 'Feche o contorno repetindo o primeiro ponto no final.' });
  if (new Set(points.slice(0, -1).map(p => p.join(','))).size < 3)
    ctx.addIssue({ code: 'custom', message: 'Informe pelo menos três vértices distintos.' });
});
const polygon = z.array(ring).min(1).max(DELIVERY_GEOMETRY_LIMITS.rings);
const polygonGeometry = z.object({ type: z.literal('Polygon'), coordinates: polygon }).strict();
const multiGeometry = z.object({ type: z.literal('MultiPolygon'), coordinates: z.array(polygon).min(1).max(DELIVERY_GEOMETRY_LIMITS.polygons) }).strict();
/** Structural validation only. PostGIS is the authority for topology and geodesic area. */
export const deliveryAreaGeometrySchema = z.discriminatedUnion('type', [polygonGeometry, multiGeometry]).superRefine((geometry, ctx) => {
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  if (polygons.reduce((total,rings)=>total+rings.length,0) > DELIVERY_GEOMETRY_LIMITS.rings) {
    ctx.addIssue({ code: 'custom', message: 'A área excede 20 anéis no total.' });
    return;
  }
  if (polygons.flat().reduce((sum, points) => sum + points.length, 0) > DELIVERY_GEOMETRY_LIMITS.vertices) {
    ctx.addIssue({ code: 'custom', message: 'A área excede 500 vértices.' });
    return;
  }
  // Reject obvious planar crossings early; holes and full spherical topology remain a PostGIS gate.
  for (const rings of polygons) for (const points of rings) {
    const cross = (a: [number,number], b: [number,number], c: [number,number]) => (b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
    for (let i=0;i<points.length-1;i++) for (let j=i+2;j<points.length-1;j++) {
      if (i===0 && j===points.length-2) continue;
      if (cross(points[i]!,points[i+1]!,points[j]!)*cross(points[i]!,points[i+1]!,points[j+1]!) < 0 &&
          cross(points[j]!,points[j+1]!,points[i]!)*cross(points[j]!,points[j+1]!,points[i+1]!) < 0) {
        ctx.addIssue({ code: 'custom', message: 'Os limites se cruzam. Ajuste os vértices.' }); return;
      }
    }
  }
});
export const deliveryAreaShapeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('polygon'), geometry: polygonGeometry }).strict(),
  z.object({ kind: z.literal('multipolygon'), geometry: multiGeometry }).strict(),
  z.object({ kind: z.literal('radius'), center: deliveryPointSchema, radiusMeters: z.number().int().positive().max(100_000) }).strict(),
  z.object({ kind: z.literal('distance_band'), center: deliveryPointSchema, minDistanceMeters: z.number().int().min(0).max(100_000), maxDistanceMeters: z.number().int().positive().max(100_000) }).strict(),
]).superRefine((shape, ctx) => {
  if ('geometry' in shape) {
    const result = deliveryAreaGeometrySchema.safeParse(shape.geometry);
    if (!result.success) for (const issue of result.error.issues) ctx.addIssue({ ...issue, path: ['geometry', ...issue.path] });
  }
  if (shape.kind === 'distance_band' && shape.minDistanceMeters >= shape.maxDistanceMeters)
    ctx.addIssue({ code: 'custom', path: ['maxDistanceMeters'], message: 'O limite máximo deve superar o mínimo.' });
});
const deliveryAreaFieldsSchema = z.object({
  name: z.string().trim().min(2).max(100),
  description: z.string().trim().max(500).nullable().optional(),
  effect: z.enum(['allow', 'exclude']),
  shape: deliveryAreaShapeSchema,
  feeCents: z.number().int().min(0).max(100_000_000),
  priority: z.number().int().min(-10_000).max(10_000),
  active: z.boolean(),
}).strict();
export const createDeliveryAreaInputSchema = deliveryAreaFieldsSchema.extend({ exclusionConfirmed: z.boolean().optional() }).strict().superRefine((area, ctx) => {
  if (area.effect === 'exclude' && area.feeCents !== 0) ctx.addIssue({ code: 'custom', path: ['feeCents'], message: 'Uma exclusão não cobra taxa.' });
  if (area.effect === 'exclude' && area.active && area.exclusionConfirmed !== true)
    ctx.addIssue({ code: 'custom', path: ['exclusionConfirmed'], message: 'Confirme o bloqueio desta região.' });
});
// Replacement of the aggregate is intentional: shape changes cannot retain incompatible fields.
export const updateDeliveryAreaInputSchema = z.object({ expectedVersion: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), area: createDeliveryAreaInputSchema }).strict();
export const deliveryAreaResponseSchema = z.object({ id: z.string().uuid(), tenantId: z.string().uuid(), storeId: z.string().uuid(), version: z.number().int().positive(), createdAt: z.string().datetime({ offset: true }), updatedAt: z.string().datetime({ offset: true }), area: deliveryAreaFieldsSchema }).strict();
export const testDeliveryPointInputSchema = deliveryPointSchema;
export const deliveryCoverageDecisionSchema = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('allowed'), covered: z.literal(true), areaId: z.string().uuid(), areaName: z.string(), ruleKind: z.enum(['polygon','multipolygon','radius','distance_band']), ruleVersion: z.number().int().positive(), feeCents: z.number().int().min(0), priority: z.number().int() }).strict(),
  z.object({ decision: z.literal('excluded'), covered: z.literal(false), exclusionId: z.string().uuid(), ruleVersion: z.number().int().positive() }).strict(),
  z.object({ decision: z.enum(['outside','invalid_point','unavailable','disabled']), covered: z.literal(false) }).strict(),
]);
export const deliveryCoveragePreviewSchema = z.object({
  coverage: deliveryCoverageDecisionSchema,
  distanceFromAreaCenterMeters: z.number().int().nonnegative().nullable(),
}).strict();
export type DeliveryCoveragePreview = z.infer<typeof deliveryCoveragePreviewSchema>;
export const deliveryModeSchema = z.enum(['LEGACY', 'SHADOW']);
export type DeliveryAreaInput = z.infer<typeof createDeliveryAreaInputSchema>;
export type DeliveryAreaShape = z.infer<typeof deliveryAreaShapeSchema>;
export type DeliveryAreaResponse = z.infer<typeof deliveryAreaResponseSchema>;

// Confirmation is local to an operator/session; it is never portable in an imported file.
const importedDeliveryAreaSchema = deliveryAreaFieldsSchema.extend({ exclusionConfirmed: z.boolean().optional() }).strict()
  .refine(area => area.effect !== 'exclude' || area.feeCents === 0, { message: 'Uma exclusão não cobra taxa.' })
  .transform(area => area.effect === 'exclude' ? { ...area, active: false, exclusionConfirmed: false } : area);
export const deliveryAreaDraftBundleSchema = z.object({
  format: z.literal('03c4-local-drafts-v1'),
  drafts: z.array(importedDeliveryAreaSchema).max(50),
}).strict();

// Administrative guidance only: the server's spatial evaluator remains authoritative.
export type DeliveryCheckoutSetup = {
  mode: 'LEGACY' | 'SHADOW';
  hasActiveLegacyZones: boolean;
  hasActiveDeliveryAreas: boolean;
  method: 'neighborhood' | 'distance_map' | null;
  deliveryEnabled: boolean;
};
export function distanceBandWarnings(areas: readonly { active: boolean; effect: 'allow' | 'exclude'; shape: DeliveryAreaShape }[]) {
  const groups = new Map<string, Array<{ min: number; max: number }>>();
  for (const area of areas) {
    if (!area.active || area.effect !== 'allow' || area.shape.kind !== 'distance_band') continue;
    const { center, minDistanceMeters: min, maxDistanceMeters: max } = area.shape;
    const key = JSON.stringify([center.longitude, center.latitude]);
    const group = groups.get(key) ?? [];
    group.push({ min, max });
    groups.set(key, group);
  }
  const warnings: Array<{ kind: 'gap' | 'overlap'; from: number; to: number }> = [];
  for (const group of groups.values()) {
    group.sort((a,b) => a.min-b.min || a.max-b.max);
    let end = 0;
    for (const band of group) {
      if (band.min > end) warnings.push({kind:'gap',from:end,to:band.min});
      else if (band.min < end) warnings.push({kind:'overlap',from:band.min,to:Math.min(band.max,end)});
      end = Math.max(end, band.max);
    }
  }
  return warnings;
}
