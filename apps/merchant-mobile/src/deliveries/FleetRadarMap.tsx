import { useEffect, useMemo, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { Crosshair, MapPin, Navigation } from "lucide-react";
import {
  DRIVER_PRESENCE_LABELS,
  type DeliveryOrderItem,
  type FleetDriverItem,
  type FleetRunItem,
} from "@saas/contracts";

export function resolveMerchantMapStyle(): {
  styleUrl: string | null;
  providerApproved: boolean;
} {
  const env = ((import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {});
  const approved = env.VITE_DELIVERY_MAP_PROVIDER_APPROVED === "true";
  const styleUrl = env.VITE_DELIVERY_MAP_STYLE_URL?.trim() || "";
  return {
    providerApproved: approved,
    styleUrl: approved && styleUrl.startsWith("https://") ? styleUrl : null,
  };
}

function hasWebGL(): boolean {
  if (typeof document === "undefined") return false;
  try {
    const c = document.createElement("canvas");
    return Boolean(c.getContext("webgl2") || c.getContext("webgl"));
  } catch {
    return false;
  }
}

function extractAddressLatLng(
  address: Record<string, unknown> | null | undefined,
): { lat: number; lng: number } | null {
  if (!address || typeof address !== "object") return null;
  const lat = Number(address.latitude ?? address.lat);
  const lng = Number(address.longitude ?? address.lng);
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    lat < -90 ||
    lat > 90 ||
    lng < -180 ||
    lng > 180
  ) {
    return null;
  }
  return { lat, lng };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export type RadarFilter = "all" | "en_route" | "available";

export function FleetRadarMap({
  drivers,
  runs,
  ordersById,
  storeCoords,
}: {
  drivers: FleetDriverItem[];
  runs: FleetRunItem[];
  ordersById: Map<string, DeliveryOrderItem>;
  storeCoords?: { lat: number; lng: number; name?: string } | null;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markersRef = useRef<maplibregl.Marker[]>([]);
  const hasFittedRef = useRef(false);
  const [mapReady, setMapReady] = useState(false);
  const [mapError, setMapError] = useState<string | null>(null);
  const [filter, setFilter] = useState<RadarFilter>("all");

  const trackedDrivers = useMemo(() => {
    const withLoc = drivers.filter((d) => d.location !== null);
    if (filter === "en_route") {
      return withLoc.filter((d) => d.inRouteRuns > 0 || d.location?.trackingMode === "en_route");
    }
    if (filter === "available") {
      return withLoc.filter((d) => d.inRouteRuns === 0 && d.location?.trackingMode !== "en_route");
    }
    return withLoc;
  }, [drivers, filter]);

  const stopPoints = useMemo(() => {
    if (filter === "available") return [];
    const pts: Array<{
      orderId: string;
      orderNumber: number;
      stopSequence: number;
      isCurrentStop: boolean;
      driverName: string;
      lat: number;
      lng: number;
    }> = [];
    const driverNames = new Map(drivers.map((d) => [d.userId, d.fullName]));
    for (const run of runs) {
      const order = ordersById.get(run.orderId);
      const coords = extractAddressLatLng(order?.deliveryAddress ?? null);
      if (!coords) continue;
      pts.push({
        orderId: run.orderId,
        orderNumber: run.orderNumber,
        stopSequence: run.stopSequence,
        isCurrentStop: run.isCurrentStop,
        driverName: driverNames.get(run.driverId) || "Entregador",
        lat: coords.lat,
        lng: coords.lng,
      });
    }
    return pts;
  }, [runs, ordersById, drivers, filter]);

  const fitAll = () => {
    const map = mapRef.current;
    if (!map) return;
    const bounds = new maplibregl.LngLatBounds();
    let count = 0;
    if (storeCoords) {
      bounds.extend([storeCoords.lng, storeCoords.lat]);
      count++;
    }
    for (const d of trackedDrivers) {
      if (!d.location) continue;
      bounds.extend([d.location.longitude, d.location.latitude]);
      count++;
    }
    for (const s of stopPoints) {
      bounds.extend([s.lng, s.lat]);
      count++;
    }
    if (count > 0) {
      map.fitBounds(bounds, { padding: 48, maxZoom: 15, duration: 500 });
    }
  };

  useEffect(() => {
    const cfg = resolveMerchantMapStyle();
    if (!cfg.providerApproved || !cfg.styleUrl) {
      setMapError("Mapa interativo aguardando provedor aprovado no ambiente.");
      return;
    }
    if (!hasWebGL()) {
      setMapError("WebGL indisponível neste dispositivo; exibindo lista de posições em tempo real.");
      return;
    }
    if (!containerRef.current) return;

    let cancelled = false;
    let map: maplibregl.Map | undefined;
    try {
      map = new maplibregl.Map({
        container: containerRef.current,
        style: cfg.styleUrl,
        center: storeCoords ? [storeCoords.lng, storeCoords.lat] : [-46.6333, -23.5505],
        zoom: 13,
        attributionControl: false,
      });
      map.on("load", () => {
        if (cancelled) return;
        setMapReady(true);
        setMapError(null);
      });
      map.on("error", () => {
        if (!cancelled) setMapError("Estilo de mapa indisponível no momento.");
      });
      mapRef.current = map;
    } catch {
      setMapError("Não foi possível inicializar o mapa do radar.");
    }

    return () => {
      cancelled = true;
      for (const m of markersRef.current) m.remove();
      markersRef.current = [];
      map?.remove();
      mapRef.current = null;
      hasFittedRef.current = false;
      setMapReady(false);
    };
  }, [storeCoords?.lat, storeCoords?.lng]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    for (const m of markersRef.current) m.remove();
    markersRef.current = [];

    const bounds = new maplibregl.LngLatBounds();
    let count = 0;

    if (storeCoords) {
      const el = document.createElement("div");
      el.style.cssText =
        "background:#111827;color:#fff;padding:4px 8px;border-radius:999px;font-size:11px;font-weight:700;border:2px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,.3);";
      el.textContent = "Loja";
      const marker = new maplibregl.Marker({ element: el })
        .setLngLat([storeCoords.lng, storeCoords.lat])
        .setPopup(
          new maplibregl.Popup({ offset: 14 }).setHTML(
            `<strong>${escapeHtml(storeCoords.name || "Loja")}</strong>`,
          ),
        )
        .addTo(map);
      markersRef.current.push(marker);
      bounds.extend([storeCoords.lng, storeCoords.lat]);
      count++;
    }

    for (const d of trackedDrivers) {
      const loc = d.location;
      if (!loc) continue;
      const isEnRoute = d.inRouteRuns > 0 || loc.trackingMode === "en_route";
      const bg = loc.stale ? "#d97706" : isEnRoute ? "#059669" : "#0284c7";
      const firstName = d.fullName.split(" ")[0] || "Entregador";
      const el = document.createElement("div");
      el.style.cssText = `background:${bg};color:#fff;padding:5px 10px;border-radius:999px;font-size:11px;font-weight:700;border:2px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,.35);white-space:nowrap;`;
      el.textContent = firstName;

      const modeLabel = isEnRoute ? "Em entrega" : "Disponível / Retornando";
      const captured = new Date(loc.capturedAt).toLocaleTimeString("pt-BR", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });
      const popupHtml = `
        <div style="font-size:12px;line-height:1.4">
          <strong>${escapeHtml(d.fullName)}</strong><br/>
          <span>${escapeHtml(DRIVER_PRESENCE_LABELS[d.presence] ?? d.presence)} · ${modeLabel}</span><br/>
          <span>Corridas ativas: ${d.activeRuns}</span><br/>
          <span>GPS: ${captured} (±${Math.round(loc.accuracyM)}m)</span>
          ${loc.stale ? '<br/><span style="color:#b45309;font-weight:600">Sinal atrasado</span>' : ""}
        </div>
      `;
      const marker = new maplibregl.Marker({ element: el })
        .setLngLat([loc.longitude, loc.latitude])
        .setPopup(new maplibregl.Popup({ offset: 16 }).setHTML(popupHtml))
        .addTo(map);
      markersRef.current.push(marker);
      bounds.extend([loc.longitude, loc.latitude]);
      count++;
    }

    for (const s of stopPoints) {
      const el = document.createElement("div");
      const bg = s.isCurrentStop ? "#2563eb" : "#52525b";
      el.style.cssText = `background:${bg};color:#fff;padding:3px 7px;border-radius:8px;font-size:11px;font-weight:700;border:2px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,.3);`;
      el.textContent = `#${s.orderNumber}`;
      const popupHtml = `
        <div style="font-size:12px;line-height:1.4">
          <strong>Pedido #${s.orderNumber}</strong><br/>
          <span>Parada ${s.stopSequence}${s.isCurrentStop ? " (atual)" : ""}</span><br/>
          <span>Entregador: ${escapeHtml(s.driverName)}</span>
        </div>
      `;
      const marker = new maplibregl.Marker({ element: el })
        .setLngLat([s.lng, s.lat])
        .setPopup(new maplibregl.Popup({ offset: 14 }).setHTML(popupHtml))
        .addTo(map);
      markersRef.current.push(marker);
      bounds.extend([s.lng, s.lat]);
      count++;
    }

    if (count > 0 && !hasFittedRef.current) {
      hasFittedRef.current = true;
      map.fitBounds(bounds, { padding: 48, maxZoom: 15, duration: 400 });
    }
  }, [mapReady, trackedDrivers, stopPoints, storeCoords]);

  return (
    <section className="panel" style={{ padding: 12 }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          marginBottom: 10,
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {(
            [
              ["all", "Todos"],
              ["en_route", "Em rota"],
              ["available", "Disponíveis"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setFilter(id)}
              style={{
                padding: "6px 10px",
                borderRadius: 999,
                fontSize: 12,
                fontWeight: 600,
                border: "1px solid var(--border, #e5e7eb)",
                background: filter === id ? "var(--accent, #ea580c)" : "transparent",
                color: filter === id ? "#fff" : "inherit",
              }}
            >
              {label}
            </button>
          ))}
        </div>
        {mapReady && (
          <button
            type="button"
            onClick={fitAll}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              padding: "6px 10px",
              borderRadius: 999,
              fontSize: 12,
              fontWeight: 600,
            }}
          >
            <Crosshair size={14} />
            Centralizar
          </button>
        )}
      </div>

      {mapError ? (
        <div
          style={{
            borderRadius: 12,
            border: "1px dashed var(--border, #d1d5db)",
            padding: 14,
            fontSize: 13,
          }}
        >
          <p style={{ margin: 0, fontWeight: 600 }}>
            <MapPin size={15} style={{ verticalAlign: "text-bottom", marginRight: 4 }} />
            {mapError}
          </p>
          {trackedDrivers.length > 0 && (
            <div style={{ marginTop: 10, display: "grid", gap: 6 }}>
              {trackedDrivers.map((d) => (
                <div
                  key={d.userId}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    fontSize: 12,
                    padding: "6px 8px",
                    borderRadius: 8,
                    background: "rgba(128,128,128,0.08)",
                  }}
                >
                  <span>
                    <Navigation size={12} style={{ marginRight: 4 }} />
                    <strong>{d.fullName}</strong> ({d.inRouteRuns > 0 ? "Em rota" : "Disponível"})
                  </span>
                  <span>
                    {d.location
                      ? `${d.location.latitude.toFixed(4)}, ${d.location.longitude.toFixed(4)}`
                      : "Sem GPS"}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div
          ref={containerRef}
          style={{
            width: "100%",
            height: 320,
            borderRadius: 12,
            overflow: "hidden",
            border: "1px solid var(--border, #e5e7eb)",
          }}
        />
      )}

      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 10,
          marginTop: 10,
          fontSize: 11,
          opacity: 0.85,
        }}
      >
        <span>● Verde: em entrega</span>
        <span>● Azul claro: disponível / retornando</span>
        <span>● Âmbar: sinal atrasado</span>
        <span>■ Azul: parada atual</span>
      </div>
    </section>
  );
}
