// Legacy zones retain authority in SHADOW when present. Geographic checkout
// is available only when enabled and a scoped, active allow area exists.
export type DeliveryCheckoutMode = 'zone' | 'geographic' | 'unavailable';
export type DeliveryUnavailableReason = 'geographic_not_enabled' | 'no_delivery_regions' | 'invalid_mode';
export function resolveDeliveryCheckoutMode(mode: unknown, activeZoneCount: number, hasActiveArea: boolean): DeliveryCheckoutMode {
  if (mode === 'LEGACY' || mode == null) return activeZoneCount > 0 ? 'zone' : 'unavailable';
  if (mode === 'SHADOW') return activeZoneCount > 0 ? 'zone' : hasActiveArea ? 'geographic' : 'unavailable';
  if (mode === 'GEOGRAPHIC') return hasActiveArea ? 'geographic' : 'unavailable';
  return 'unavailable';
}

export function deliveryUnavailableReason(mode: unknown, hasActiveArea: boolean): DeliveryUnavailableReason {
  if (mode != null && !['LEGACY', 'SHADOW', 'GEOGRAPHIC'].includes(String(mode))) return 'invalid_mode';
  return hasActiveArea && (mode == null || mode === 'LEGACY') ? 'geographic_not_enabled' : 'no_delivery_regions';
}
