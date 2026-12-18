'use client';

import * as React from 'react';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { AlertTriangle, MapPin } from 'lucide-react';
import { DRIVER_PRESENCE_LABELS, type DeliveryOrderItem, type FleetDriverItem, type FleetRunItem } from '@saas/contracts';
import { loadMapStyle, resolveMapStyle } from '../settings/delivery-areas/area-map';

function checkWebGLSupport(): { supported: boolean; reason?: string } {
  if (typeof document === 'undefined') return { supported: false, reason: 'Ambiente sem navegador.' };
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return { supported: false, reason: 'WebGL indisponível neste navegador.' };
    return { supported: true };
  } catch {
    return { supported: false, reason: 'Falha ao verificar suporte WebGL.' };
  }
}

function extractCoords(address: Record<string, unknown> | null): [number, number] | null {
  if (!address) return null;
  const lat = Number(address.latitude);
  const lng = Number(address.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return [lng, lat];
}

export function FleetMap({
  drivers,
  runs,
  ordersById,
}: {
  drivers: FleetDriverItem[];
  runs: FleetRunItem[];
  ordersById: Map<string, DeliveryOrderItem>;
}) {
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const mapRef = React.useRef<maplibregl.Map | null>(null);
  const markersRef = React.useRef<maplibregl.Marker[]>([]);
  const [fallbackReason, setFallbackReason] = React.useState<string | null>(null);
  const [mapReady, setMapReady] = React.useState(false);

  const driverPoints = React.useMemo(
    () =>
      drivers
        .filter((d) => d.location !== null)
        .map((d) => ({
          driver: d,
          coords: [d.location!.longitude, d.location!.latitude] as [number, number],
        })),
    [drivers],
  );

  const stopPoints = React.useMemo(
    () =>
      runs
        .map((r) => {
          const order = ordersById.get(r.orderId);
          const coords = order ? extractCoords(order.deliveryAddress) : null;
          return coords ? { run: r, order: order!, coords } : null;
        })
        .filter((x): x is { run: FleetRunItem; order: DeliveryOrderItem; coords: [number, number] } => x !== null),
    [runs, ordersById],
  );

  React.useEffect(() => {
    const webgl = checkWebGLSupport();
    if (!webgl.supported) {
      setFallbackReason(webgl.reason || 'WebGL indisponível neste dispositivo. Use a lista operacional.');
      return;
    }

    let cancelled = false;
    let map: maplibregl.Map | undefined;

    void loadMapStyle().then((styleRes) => {
      if (cancelled || !containerRef.current) return;
      if (!resolveMapStyle().providerApproved || !styleRes.usingCustomStyle) {
        setFallbackReason('Provedor de mapas não aprovado no ambiente; operando no modo lista.');
        return;
      }
      try {
        map = new maplibregl.Map({
          container: containerRef.current,
          style: styleRes.style,
          center: [-46.6333, -23.5505],
          zoom: 12,
        });
        map.addControl(new maplibregl.NavigationControl(), 'top-right');
        map.on('load', () => {
          if (!cancelled) setMapReady(true);
        });
        map.on('error', () => {
          if (!cancelled) {
            setFallbackReason('Falha ao carregar o mapa operacional. A lista continua funcionando.');
          }
        });
        mapRef.current = map;
      } catch {
        setFallbackReason('Não foi possível inicializar o mapa. A lista continua funcionando.');
      }
    });

    return () => {
      cancelled = true;
      for (const m of markersRef.current) m.remove();
      markersRef.current = [];
      map?.remove();
      mapRef.current = null;
      setMapReady(false);
    };
  }, []);

  React.useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    for (const m of markersRef.current) m.remove();
    markersRef.current = [];

    const bounds = new maplibregl.LngLatBounds();
    let hasBounds = false;

    for (const { driver, coords } of driverPoints) {
      const el = document.createElement('div');
      el.className = 'rounded-full border-2 border-white px-2 py-0.5 text-[11px] font-bold text-white shadow';
      el.style.backgroundColor = driver.location!.stale ? '#d97706' : '#059669';
      el.textContent = driver.fullName.split(' ')[0] || 'Entregador';
      const captured = new Date(driver.location!.capturedAt).toLocaleTimeString('pt-BR', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
      const marker = new maplibregl.Marker({ element: el })
        .setLngLat(coords)
        .setPopup(
          new maplibregl.Popup({ offset: 14 }).setText(
            `${driver.fullName} · ${DRIVER_PRESENCE_LABELS[driver.presence]} · ${captured} (±${Math.round(driver.location!.accuracyM)}m)${driver.location!.stale ? ' · Sinal expirando' : ''}`,
          ),
        )
        .addTo(map);
      markersRef.current.push(marker);
      bounds.extend(coords);
      hasBounds = true;
    }

    for (const { run, order, coords } of stopPoints) {
      const el = document.createElement('div');
      el.className = 'rounded-full border border-white px-1.5 py-0.5 text-[11px] font-semibold text-white shadow';
      el.style.backgroundColor = run.isCurrentStop ? '#2563eb' : '#52525b';
      el.textContent = `#${order.orderNumber}`;
      const marker = new maplibregl.Marker({ element: el })
        .setLngLat(coords)
        .setPopup(
          new maplibregl.Popup({ offset: 14 }).setText(
            `Pedido #${order.orderNumber} (Parada ${run.stopSequence})${run.isCurrentStop ? ' · Destino atual' : ''}`,
          ),
        )
        .addTo(map);
      markersRef.current.push(marker);
      bounds.extend(coords);
      hasBounds = true;
    }

    if (hasBounds) {
      map.fitBounds(bounds, { padding: 48, maxZoom: 15, duration: 300 });
    }
  }, [mapReady, driverPoints, stopPoints]);

  if (fallbackReason) {
    return (
      <div
        data-testid="fleet-map-fallback"
        className="flex items-start gap-2 rounded-lg border border-border bg-muted/40 p-4 text-sm text-muted-foreground"
      >
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
        <div>
          <p className="font-medium text-foreground">Mapa indisponível no momento</p>
          <p>{fallbackReason}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-2" data-testid="fleet-map-container">
      <div className="relative h-72 w-full overflow-hidden rounded-lg border border-border">
        <div ref={containerRef} className="h-full w-full" />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1">
          <MapPin className="h-3.5 w-3.5" />
          {driverPoints.length} entregador(es) com GPS ativo · {stopPoints.length} parada(s) com coordenadas
        </span>
        <span>ETA indisponível (roteamento viário não contratado)</span>
      </div>
    </div>
  );
}
