// Mirrors existing create_public_order rules: legacy zones stay authoritative in SHADOW
// when present; the geographic foundation supports quote-only SHADOW with no legacy zones.
export type DeliveryCheckoutMode = 'zone' | 'geographic' | 'unavailable';
export function resolveDeliveryCheckoutMode(mode: unknown, activeZoneCount: number): DeliveryCheckoutMode {
  if (mode === 'LEGACY' || mode == null) return activeZoneCount > 0 ? 'zone' : 'unavailable';
  if (mode === 'SHADOW') return activeZoneCount > 0 ? 'zone' : 'geographic';
  if (mode === 'GEOGRAPHIC') return 'geographic';
  return 'unavailable';
}
