import { Injectable, Logger } from '@nestjs/common';
import type { DeliveryRouteSnapshot } from '@saas/contracts';
import { createHash } from 'node:crypto';

export interface GeoPoint {
  latitude: number;
  longitude: number;
}

export function extractLatLngFromObject(obj: unknown): GeoPoint | null {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const r = obj as Record<string, unknown>;
  const latRaw = r.latitude ?? r.lat;
  const lngRaw = r.longitude ?? r.lng ?? r.lon;
  if (latRaw == null || lngRaw == null || latRaw === '' || lngRaw === '') return null;
  const lat = typeof latRaw === 'number' ? latRaw : Number(latRaw);
  const lng = typeof lngRaw === 'number' ? lngRaw : Number(lngRaw);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  if (lat === 0 && lng === 0) return null;
  return { latitude: lat, longitude: lng };
}

export function parseEwktPoint(ewkt: string | null | undefined): GeoPoint | null {
  if (!ewkt || typeof ewkt !== 'string') return null;
  const m = ewkt.match(/POINT\s*\(\s*([-0-9.]+)\s+([-0-9.]+)\s*\)/i);
  if (!m) return null;
  const lng = Number(m[1]);
  const lat = Number(m[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { latitude: lat, longitude: lng };
}

interface CachedRoute {
  expiresAt: number;
  snapshot: DeliveryRouteSnapshot;
}

/**
 * Adaptador de roteirização viária para entregas.
 * Separa visualização (MapLibre), geocodificação e cálculo viário.
 * Não usa instâncias públicas demonstrativas nem envia PII (apenas coordenadas).
 */
@Injectable()
export class DeliveryRoutingProvider {
  private readonly logger = new Logger(DeliveryRoutingProvider.name);
  private readonly cache = new Map<string, CachedRoute>();
  private readonly storeHits = new Map<string, { windowStart: number; count: number }>();

  isConfigured(): boolean {
    const enabled = (process.env.GEOAPIFY_ROUTING_ENABLED ?? '').trim().toLowerCase() === 'true';
    const key = (process.env.GEOAPIFY_API_KEY ?? '').trim();
    return enabled && key.length > 0;
  }

  private cacheKey(origin: GeoPoint, dest: GeoPoint): string {
    const raw = `${origin.latitude.toFixed(4)},${origin.longitude.toFixed(4)}->${dest.latitude.toFixed(4)},${dest.longitude.toFixed(4)}`;
    return createHash('sha256').update(raw).digest('hex');
  }

  private allowStoreRequest(storeId: string): boolean {
    const limit = Math.max(5, Math.min(120, Number(process.env.GEOAPIFY_STORE_RATE_LIMIT_PER_MINUTE ?? 30) || 30));
    const now = Date.now();
    const cur = this.storeHits.get(storeId);
    if (!cur || now - cur.windowStart > 60_000) {
      this.storeHits.set(storeId, { windowStart: now, count: 1 });
      return true;
    }
    if (cur.count >= limit) return false;
    cur.count += 1;
    return true;
  }

  async getRoadRoute(
    storeId: string,
    origin: GeoPoint | null,
    destination: GeoPoint | null,
  ): Promise<DeliveryRouteSnapshot> {
    if (!origin || !destination) {
      return {
        available: false,
        provider: null,
        quality: 'unavailable',
        distanceMeters: null,
        durationSeconds: null,
        geometry: [],
        reason: 'coordinates_missing',
      };
    }

    if (!this.isConfigured()) {
      return {
        available: false,
        provider: null,
        quality: 'unavailable',
        distanceMeters: null,
        durationSeconds: null,
        geometry: [],
        reason: 'provider_unconfigured',
      };
    }

    const key = this.cacheKey(origin, destination);
    const now = Date.now();
    const cached = this.cache.get(key);
    if (cached && cached.expiresAt > now) {
      return cached.snapshot;
    }

    if (!this.allowStoreRequest(storeId)) {
      return {
        available: false,
        provider: 'geoapify',
        quality: 'unavailable',
        distanceMeters: null,
        durationSeconds: null,
        geometry: [],
        reason: 'rate_limited',
      };
    }

    const baseUrl = (process.env.GEOAPIFY_BASE_URL ?? 'https://api.geoapify.com').trim().replace(/\/+$/, '');
    const apiKey = (process.env.GEOAPIFY_API_KEY ?? '').trim();
    const timeoutMs = Math.max(1000, Math.min(8000, Number(process.env.GEOAPIFY_TIMEOUT_MS ?? 3500) || 3500));
    const cacheTtlMs = Math.max(30_000, Math.min(900_000, Number(process.env.GEOAPIFY_CACHE_TTL_MS ?? 300_000) || 300_000));

    let url: URL;
    try {
      url = new URL(`${baseUrl}/v1/routing`);
      if (url.protocol !== 'https:') {
        throw new Error('Geoapify base URL must be HTTPS');
      }
      url.searchParams.set('waypoints', `${origin.latitude},${origin.longitude}|${destination.latitude},${destination.longitude}`);
      url.searchParams.set('mode', 'motorcycle');
      url.searchParams.set('apiKey', apiKey);
    } catch {
      return {
        available: false,
        provider: null,
        quality: 'unavailable',
        distanceMeters: null,
        durationSeconds: null,
        geometry: [],
        reason: 'invalid_provider_url',
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url.toString(), { signal: controller.signal });
      if (!res.ok) {
        this.logger.warn(`Geoapify routing HTTP ${res.status} (store ${storeId})`);
        return {
          available: false,
          provider: 'geoapify',
          quality: 'unavailable',
          distanceMeters: null,
          durationSeconds: null,
          geometry: [],
          reason: res.status === 429 || res.status === 402 ? 'quota_exceeded' : 'upstream_error',
        };
      }
      const json: any = await res.json();
      const feat = json?.features?.[0];
      const props = feat?.properties;
      const distanceMeters = typeof props?.distance === 'number' && Number.isFinite(props.distance)
        ? Math.max(0, Math.round(props.distance))
        : null;
      const durationSeconds = typeof props?.time === 'number' && Number.isFinite(props.time)
        ? Math.max(0, Math.round(props.time))
        : null;

      const coordsRaw: unknown[] =
        feat?.geometry?.type === 'MultiLineString'
          ? (feat.geometry.coordinates ?? []).flat()
          : feat?.geometry?.type === 'LineString'
            ? (feat.geometry.coordinates ?? [])
            : [];

      const geometry: GeoPoint[] = [];
      for (const pt of coordsRaw) {
        if (!Array.isArray(pt) || pt.length < 2) continue;
        const lng = Number(pt[0]);
        const lat = Number(pt[1]);
        if (Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
          geometry.push({ latitude: lat, longitude: lng });
        }
      }

      if (distanceMeters === null || durationSeconds === null) {
        return {
          available: false,
          provider: 'geoapify',
          quality: 'unavailable',
          distanceMeters: null,
          durationSeconds: null,
          geometry: [],
          reason: 'route_not_found',
        };
      }

      const snapshot: DeliveryRouteSnapshot = {
        available: true,
        provider: 'geoapify',
        quality: 'road',
        distanceMeters,
        durationSeconds,
        geometry,
      };
      this.cache.set(key, { expiresAt: now + cacheTtlMs, snapshot });
      return snapshot;
    } catch {
      return {
        available: false,
        provider: 'geoapify',
        quality: 'unavailable',
        distanceMeters: null,
        durationSeconds: null,
        geometry: [],
        reason: 'timeout_or_network',
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
