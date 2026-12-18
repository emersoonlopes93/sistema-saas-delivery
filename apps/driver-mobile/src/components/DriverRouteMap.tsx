import React, { useEffect, useMemo, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { ExternalLink, MapPin, Navigation, RotateCcw } from 'lucide-react';
import type { DeliveryRouteSnapshot, DriverAppRun } from '@saas/contracts';
import { buildExternalNavigationUrls } from '../lib/navigation';

export function resolveDriverMapStyle(): { styleUrl: string | null; providerApproved: boolean } {
  const env = ((import.meta as any).env ?? {}) as Record<string, string | undefined>;
  const approved = env.VITE_DELIVERY_MAP_PROVIDER_APPROVED === 'true';
  const styleUrl = env.VITE_DELIVERY_MAP_STYLE_URL?.trim() || '';
  return {
    providerApproved: approved,
    styleUrl: approved && styleUrl.startsWith('https://') ? styleUrl : null,
  };
}

function hasWebGL(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const c = document.createElement('canvas');
    return Boolean(c.getContext('webgl2') || c.getContext('webgl'));
  } catch {
    return false;
  }
}

export function DriverRouteMap({
  runs,
  currentRun,
  storeOrigin,
  route,
  returnRoute,
}: {
  runs: DriverAppRun[];
  currentRun: DriverAppRun | null;
  storeOrigin: { storeName: string; latitude: number; longitude: number } | null;
  route: DeliveryRouteSnapshot | null;
  returnRoute: DeliveryRouteSnapshot | null;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markersRef = useRef<maplibregl.Marker[]>([]);
  const [mapReady, setMapReady] = useState(false);
  const [mapError, setMapError] = useState<string | null>(null);

  const acceptedStops = useMemo(
    () =>
      runs.filter((r) => r.runState !== 'offered' && r.destinationCoordinates),
    [runs],
  );
  const returningMode = runs.length === 0 && Boolean(storeOrigin);
  const activeRoute = returningMode ? returnRoute : route;

  const navUrls = useMemo(() => {
    if (returningMode && storeOrigin) {
      return buildExternalNavigationUrls({
        latitude: storeOrigin.latitude,
        longitude: storeOrigin.longitude,
        street: storeOrigin.storeName,
      });
    }
    if (currentRun && currentRun.runState !== 'offered') {
      const addr: Record<string, unknown> = { ...(currentRun.deliveryAddress ?? {}) };
      if (currentRun.destinationCoordinates) {
        addr.latitude = currentRun.destinationCoordinates.latitude;
        addr.longitude = currentRun.destinationCoordinates.longitude;
      }
      return buildExternalNavigationUrls(addr);
    }
    return { googleMapsUrl: null, wazeUrl: null, fallbackText: '' };
  }, [returningMode, storeOrigin, currentRun]);

  useEffect(() => {
    const cfg = resolveDriverMapStyle();
    if (!cfg.providerApproved || !cfg.styleUrl) {
      setMapError('Mapa interativo aguardando provedor aprovado no ambiente.');
      return;
    }
    if (!hasWebGL()) {
      setMapError('Mapa visual indisponível neste dispositivo; use a lista e os botões de navegação.');
      return;
    }
    if (!containerRef.current) return;

    let cancelled = false;
    let map: maplibregl.Map | undefined;
    try {
      map = new maplibregl.Map({
        container: containerRef.current,
        style: cfg.styleUrl,
        center: storeOrigin ? [storeOrigin.longitude, storeOrigin.latitude] : [-46.6333, -23.5505],
        zoom: 13,
        attributionControl: false,
      });
      map.on('load', () => {
        if (cancelled) return;
        setMapReady(true);
        setMapError(null);
      });
      map.on('error', () => {
        if (!cancelled) setMapError('Estilo de mapa indisponível no momento.');
      });
      mapRef.current = map;
    } catch {
      setMapError('Não foi possível iniciar o mapa.');
    }

    return () => {
      cancelled = true;
      for (const m of markersRef.current) m.remove();
      markersRef.current = [];
      map?.remove();
      mapRef.current = null;
      setMapReady(false);
    };
  }, [storeOrigin?.latitude, storeOrigin?.longitude]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    for (const m of markersRef.current) m.remove();
    markersRef.current = [];

    const bounds = new maplibregl.LngLatBounds();
    let points = 0;

    if (storeOrigin) {
      const el = document.createElement('div');
      el.className = 'flex h-7 w-7 items-center justify-center rounded-full border-2 border-white bg-slate-900 text-xs font-bold text-white shadow';
      el.textContent = 'L';
      markersRef.current.push(
        new maplibregl.Marker({ element: el })
          .setLngLat([storeOrigin.longitude, storeOrigin.latitude])
          .addTo(map),
      );
      bounds.extend([storeOrigin.longitude, storeOrigin.latitude]);
      points += 1;
    }

    for (const s of acceptedStops) {
      if (!s.destinationCoordinates) continue;
      const el = document.createElement('div');
      el.className = `flex h-7 w-7 items-center justify-center rounded-full border-2 border-white text-xs font-bold text-white shadow ${
        s.isCurrentStop ? 'bg-orange-600' : 'bg-zinc-600'
      }`;
      el.textContent = String(s.stopSequence);
      markersRef.current.push(
        new maplibregl.Marker({ element: el })
          .setLngLat([s.destinationCoordinates.longitude, s.destinationCoordinates.latitude])
          .addTo(map),
      );
      bounds.extend([s.destinationCoordinates.longitude, s.destinationCoordinates.latitude]);
      points += 1;
    }

    const srcId = 'driver-road-route';
    const layerId = 'driver-road-route-layer';
    if (map.getLayer(layerId)) map.removeLayer(layerId);
    if (map.getSource(srcId)) map.removeSource(srcId);

    if (activeRoute?.available && activeRoute.quality === 'road' && activeRoute.geometry.length >= 2) {
      map.addSource(srcId, {
        type: 'geojson',
        data: {
          type: 'Feature',
          properties: {},
          geometry: {
            type: 'LineString',
            coordinates: activeRoute.geometry.map((pt) => [pt.longitude, pt.latitude]),
          },
        },
      });
      map.addLayer({
        id: layerId,
        type: 'line',
        source: srcId,
        paint: {
          'line-color': returningMode ? '#d97706' : '#ea580c',
          'line-width': 4,
          'line-opacity': 0.85,
        },
      });
      for (const pt of activeRoute.geometry) {
        bounds.extend([pt.longitude, pt.latitude]);
        points += 1;
      }
    }

    if (points > 1) {
      map.fitBounds(bounds, { padding: 36, maxZoom: 15 });
    } else if (points === 1) {
      map.setCenter(bounds.getCenter());
      map.setZoom(14);
    }
  }, [mapReady, storeOrigin, acceptedStops, activeRoute, returningMode]);

  const routeLabel =
    activeRoute?.available && activeRoute.distanceMeters !== null
      ? `Trajeto viário · ${(activeRoute.distanceMeters / 1000).toFixed(1)} km${
          activeRoute.durationSeconds !== null ? ` · ~${Math.max(1, Math.ceil(activeRoute.durationSeconds / 60))} min` : ''
        }`
      : 'Rota viária e tempo estimado indisponíveis neste ambiente.';

  return (
    <section className="overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--card)]">
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-3">
        <div className="flex items-center gap-2">
          {returningMode ? (
            <RotateCcw className="h-4 w-4 text-amber-500" />
          ) : (
            <MapPin className="h-4 w-4 text-orange-500" />
          )}
          <span className="text-sm font-bold">
            {returningMode ? 'Retorno à loja' : 'Mapa da entrega'}
          </span>
        </div>
        <span className="text-[11px] font-medium text-[var(--muted)]">
          {acceptedStops.length > 0 ? `${acceptedStops.length} parada(s) com pin` : storeOrigin ? 'Loja no mapa' : 'Sem coordenadas'}
        </span>
      </div>

      {!mapError ? (
        <div ref={containerRef} className="h-48 w-full bg-slate-900/10" />
      ) : (
        <div className="flex flex-col items-center justify-center gap-1 bg-slate-500/5 px-4 py-5 text-center">
          <MapPin className="h-5 w-5 text-[var(--muted)]" />
          <p className="text-xs font-medium">{mapError}</p>
          {storeOrigin && (
            <p className="text-[11px] text-[var(--muted)]">Origem: {storeOrigin.storeName}</p>
          )}
        </div>
      )}

      <div className="space-y-2 p-3">
        <p className="text-xs text-[var(--muted)]">{routeLabel}</p>
        {(navUrls.googleMapsUrl || navUrls.wazeUrl) && (
          <div className="grid grid-cols-2 gap-2">
            {navUrls.googleMapsUrl && (
              <a
                href={navUrls.googleMapsUrl}
                target="_blank"
                rel="noreferrer"
                className="flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] px-3 py-2 text-xs font-semibold"
              >
                <Navigation className="h-3.5 w-3.5 text-orange-500" />
                Google Maps
                <ExternalLink className="h-3 w-3 opacity-60" />
              </a>
            )}
            {navUrls.wazeUrl && (
              <a
                href={navUrls.wazeUrl}
                target="_blank"
                rel="noreferrer"
                className="flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] px-3 py-2 text-xs font-semibold"
              >
                <Navigation className="h-3.5 w-3.5 text-sky-500" />
                Waze
                <ExternalLink className="h-3 w-3 opacity-60" />
              </a>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
