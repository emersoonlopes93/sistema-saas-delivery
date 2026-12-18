/**
 * Constrói URLs seguras de navegação externa (Google Maps / Waze) apenas quando há destino válido,
 * sem tokens nem dados sensíveis, e com fallback textual quando não há coordenadas/endereço.
 */
export function formatDeliveryAddressText(address: Record<string, unknown> | null): string {
  if (!address) return '';
  const parts = [
    address.street,
    address.number,
    address.complement,
    address.neighborhood,
    address.city,
    address.state,
  ]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .map((v) => v.trim());
  return parts.join(', ');
}

export function buildExternalNavigationUrls(address: Record<string, unknown> | null): {
  googleMapsUrl: string | null;
  wazeUrl: string | null;
  fallbackText: string;
} {
  const fallbackText = formatDeliveryAddressText(address);
  if (!address) {
    return { googleMapsUrl: null, wazeUrl: null, fallbackText: '' };
  }
  const lat = Number(address.latitude);
  const lng = Number(address.longitude);
  if (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  ) {
    const coords = `${lat.toFixed(6)},${lng.toFixed(6)}`;
    return {
      googleMapsUrl: `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(coords)}&travelmode=driving`,
      wazeUrl: `https://waze.com/ul?ll=${encodeURIComponent(coords)}&navigate=yes`,
      fallbackText,
    };
  }
  if (fallbackText.length >= 4) {
    const q = encodeURIComponent(fallbackText);
    return {
      googleMapsUrl: `https://www.google.com/maps/search/?api=1&query=${q}`,
      wazeUrl: `https://waze.com/ul?q=${q}&navigate=yes`,
      fallbackText,
    };
  }
  return { googleMapsUrl: null, wazeUrl: null, fallbackText };
}
