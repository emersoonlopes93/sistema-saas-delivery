import { useEffect, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { MapPinOff, Navigation } from "lucide-react";
import {
  DRIVER_PRESENCE_LABELS,
  type DeliveryOrderItem,
  type DeliveryRouteSnapshot,
  type FleetDriverItem,
  type FleetRunItem,
  type FleetStoreOrigin,
} from "@saas/contracts";
import { FilterChip } from "../ui/kit";
import { resolveApprovedMapStyle } from "./map-config";

export function resolveMerchantMapStyle(): {
  styleUrl: string | null;
  providerApproved: boolean;
} {
  const env =
    (import.meta as unknown as { env?: Record<string, string | undefined> })
      .env ?? {};
  return resolveApprovedMapStyle(env);
}

type Point = [number, number];
function coords(value: Record<string, unknown> | null | undefined): Point | null {
  if (!value) return null;
  const lat = value.latitude ?? value.lat;
  const lng = value.longitude ?? value.lng ?? value.lon;
  if (lat == null || lng == null || lat === "" || lng === "") return null;
  const a = Number(lat);
  const b = Number(lng);
  return Number.isFinite(a) &&
    Number.isFinite(b) &&
    Math.abs(a) <= 90 &&
    Math.abs(b) <= 180 &&
    (a !== 0 || b !== 0)
    ? [b, a]
    : null;
}

type MarkerPoint = {
  id: string;
  point: Point;
  kind: "store" | "driver" | "order";
  text: string;
  title: string;
  color: string;
  driverId?: string;
};

const STORE_SVG = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>`;
const BIKE_SVG = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="5.5" cy="17.5" r="3.5"/><circle cx="18.5" cy="17.5" r="3.5"/><path d="M15 6a1 1 0 1 0 0-2 1 1 0 0 0 0 2zm-3 11.5V14l-3-3 4-3 2 3h2"/></svg>`;

export function FleetRadarMap({
  drivers,
  runs,
  ordersById,
  storeOrigin,
  loadRoute,
}: {
  drivers: FleetDriverItem[];
  runs: FleetRunItem[];
  ordersById: Map<string, DeliveryOrderItem>;
  storeOrigin?: FleetStoreOrigin | null;
  loadRoute?: (id: string, signal: AbortSignal) => Promise<DeliveryRouteSnapshot>;
}) {
  const element = useRef<HTMLDivElement>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const markers = useRef(
    new Map<
      string,
      { marker: maplibregl.Marker; el: HTMLButtonElement; popup: maplibregl.Popup }
    >(),
  );
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<"all" | "en_route" | "available">("all");
  const [selected, setSelected] = useState<string | null>(null);
  const [route, setRoute] = useState<DeliveryRouteSnapshot | null>(null);
  const [routeLoading, setRouteLoading] = useState(false);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, []);

  const origin = storeOrigin
    ? coords(storeOrigin as unknown as Record<string, unknown>)
    : null;
  const validDrivers = drivers.filter(
    (d) =>
      d.location &&
      Date.parse(d.location.expiresAt) > now &&
      coords(d.location as unknown as Record<string, unknown>),
  );
  const visibleDrivers = validDrivers.filter(
    (d) =>
      filter === "all" ||
      (filter === "en_route" ? d.inRouteRuns > 0 : d.presence === "available"),
  );
  const driver = validDrivers.find((d) => d.userId === selected);
  const current = runs.find((r) => r.driverId === selected && r.isCurrentStop);

  const points: MarkerPoint[] = [];
  if (origin && storeOrigin) {
    points.push({
      id: "store",
      point: origin,
      kind: "store",
      text: storeOrigin.storeName,
      title:
        storeOrigin.source === "delivery_area"
          ? "Referência aproximada da área de entrega"
          : storeOrigin.source === "geocoding"
            ? "Localização estimada pelo endereço da loja"
            : storeOrigin.storeName,
      color: "#16815E",
    });
  }
  for (const d of visibleDrivers) {
    const loc = d.location!;
    const point = coords(loc as unknown as Record<string, unknown>);
    if (point) {
      points.push({
        id: "driver:" + d.userId,
        point,
        kind: "driver",
        text: d.fullName.split(" ")[0] || d.fullName,
        title:
          d.fullName +
          " · " +
          DRIVER_PRESENCE_LABELS[d.presence] +
          (loc.stale ? " · Sinal atrasado" : ""),
        color: loc.stale ? "#B45309" : d.inRouteRuns ? "#1D4ED8" : "#16815E",
        driverId: d.userId,
      });
    }
  }
  const activeRuns = new Map(runs.map((r) => [r.orderId, r]));
  if (filter !== "available") {
    for (const order of ordersById.values()) {
      const run = activeRuns.get(order.id);
      if (
        !run &&
        (order.operationalStatus !== "ready" ||
          order.assignedDriverId ||
          order.deliveryOwnership !== "merchant")
      ) {
        continue;
      }
      if (filter === "en_route" && !run) continue;
      const point = coords(order.deliveryAddress);
      if (point) {
        points.push({
          id: "order:" + order.id,
          point,
          kind: "order",
          text: (run ? run.stopSequence + " · " : "") + "#" + order.orderNumber,
          title: run
            ? "Pedido #" + order.orderNumber + " · Parada " + run.stopSequence
            : "Pedido #" + order.orderNumber + " · Aguardando atribuição",
          color: run?.isCurrentStop ? "#0F5D44" : "#334155",
        });
      }
    }
  }

  const initial = origin ?? points[0]?.point;
  const initialRef = useRef<Point | null>(null);
  const havePoint = Boolean(initial);
  const style = resolveMerchantMapStyle().styleUrl;

  useEffect(() => {
    if (!style || !havePoint || !element.current) return;
    let active = true;
    let instance: maplibregl.Map | undefined;
    setError("");
    setReady(false);
    try {
      instance = new maplibregl.Map({
        container: element.current,
        style,
        center: initial!,
        zoom: 14,
        attributionControl: { compact: true },
      });
      map.current = instance;
      initialRef.current = initial!;
      instance.addControl(
        new maplibregl.NavigationControl({ showCompass: false }),
        "top-right",
      );
      instance.on("load", () => {
        if (active) setReady(true);
      });
      instance.on("error", () => {
        if (active && !instance?.loaded() && !map.current?.isStyleLoaded()) {
          setError(
            "Não foi possível carregar o mapa. A lista abaixo continua disponível.",
          );
        }
      });
    } catch {
      setError("Mapa indisponível neste dispositivo.");
    }
    return () => {
      active = false;
      for (const m of markers.current.values()) m.marker.remove();
      markers.current.clear();
      instance?.remove();
      map.current = null;
      setReady(false);
      initialRef.current = null;
    };
  }, [style, havePoint]);

  useEffect(() => {
    if (!ready || !origin || !map.current) return;
    if (
      initialRef.current?.[0] !== origin[0] ||
      initialRef.current?.[1] !== origin[1]
    ) {
      map.current.jumpTo({ center: origin, zoom: 14 });
      initialRef.current = origin;
    }
  }, [ready, origin?.[0], origin?.[1]]);

  useEffect(() => {
    const instance = map.current;
    if (!instance || !ready) return;
    const keys = new Set(points.map((p) => p.id));
    for (const [id, m] of markers.current) {
      if (!keys.has(id)) {
        m.marker.remove();
        markers.current.delete(id);
      }
    }
    for (const p of points) {
      let m = markers.current.get(p.id);
      if (!m) {
        const el = document.createElement("button");
        el.type = "button";
        el.style.cssText =
          "display:inline-flex;align-items:center;gap:4px;border:2px solid #fff;color:#fff;border-radius:999px;padding:4px 9px;font-weight:700;font-size:11.5px;box-shadow:0 3px 10px rgba(15,23,42,.28);white-space:nowrap;cursor:pointer;min-height:28px";
        const popup = new maplibregl.Popup({ offset: 18 });
        const marker = new maplibregl.Marker({ element: el })
          .setLngLat(p.point)
          .setPopup(popup)
          .addTo(instance);
        if (p.driverId) {
          const id = p.driverId;
          el.addEventListener("mouseenter", () => setSelected(id));
          el.addEventListener("focus", () => setSelected(id));
          el.addEventListener("click", () => setSelected(id));
        }
        m = { el, popup, marker };
        markers.current.set(p.id, m);
      }
      const prefix =
        p.kind === "store" ? STORE_SVG : p.kind === "driver" ? BIKE_SVG : "";
      m.el.innerHTML = `${prefix}<span>${p.text.replace(/[&<>]/g, "")}</span>`;
      m.el.setAttribute("aria-label", p.title);
      m.el.style.background = p.color;
      m.el.style.opacity =
        selected && p.driverId && p.driverId !== selected ? "0.62" : "1";
      m.popup.setText(p.title);
      m.marker.setLngLat(p.point);
    }
  }, [ready, points, selected]);

  const routeKey =
    driver &&
    !driver.location?.stale &&
    current &&
    driver.location?.orderId === current.orderId
      ? current.orderId + ":" + current.assignmentVersion
      : null;

  useEffect(() => {
    setRoute(null);
    if (!selected || !routeKey || !loadRoute) {
      setRouteLoading(false);
      return;
    }
    const controller = new AbortController();
    let pending = false;
    const refresh = () => {
      if (pending) return;
      pending = true;
      setRouteLoading(true);
      void loadRoute(selected, controller.signal)
        .then((r) => {
          if (!controller.signal.aborted) setRoute(r);
        })
        .catch(() => {
          if (!controller.signal.aborted) setRoute(null);
        })
        .finally(() => {
          pending = false;
          if (!controller.signal.aborted) setRouteLoading(false);
        });
    };
    const delay = setTimeout(refresh, 300);
    const timer = setInterval(refresh, 60000);
    return () => {
      controller.abort();
      clearTimeout(delay);
      clearInterval(timer);
    };
  }, [selected, routeKey, loadRoute]);

  const destination = current
    ? coords(ordersById.get(current.orderId)?.deliveryAddress)
    : null;
  const driverPoint = driver?.location
    ? coords(driver.location as unknown as Record<string, unknown>)
    : null;
  const roadAvailable = Boolean(
    routeKey && route?.available && route.quality === "road" && route.geometry.length > 1,
  );
  const straightAvailable = Boolean(
    routeKey && !roadAvailable && driverPoint && destination,
  );

  useEffect(() => {
    const instance = map.current;
    if (!ready || !instance) return;
    const geometry = roadAvailable
      ? route!.geometry.map((p) => [p.longitude, p.latitude])
      : straightAvailable
        ? [driverPoint!, destination!]
        : [];
    const data: Parameters<maplibregl.GeoJSONSource["setData"]>[0] = {
      type: "FeatureCollection",
      features:
        geometry.length > 1
          ? [{ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: geometry } }]
          : [],
    };
    const source = instance.getSource("pedehub-selected-route") as
      | maplibregl.GeoJSONSource
      | undefined;
    if (source) source.setData(data);
    else {
      instance.addSource("pedehub-selected-route", { type: "geojson", data });
      instance.addLayer({
        id: "pedehub-selected-route",
        type: "line",
        source: "pedehub-selected-route",
        paint: {
          "line-color": "#16815E",
          "line-width": 4.5,
          "line-opacity": 0.9,
        },
      });
    }
    instance.setPaintProperty(
      "pedehub-selected-route",
      "line-dasharray",
      roadAvailable ? [1, 0] : [2, 2],
    );
  }, [
    ready,
    route,
    routeKey,
    roadAvailable,
    straightAvailable,
    driverPoint?.[0],
    driverPoint?.[1],
    destination?.[0],
    destination?.[1],
  ]);

  const fitAll = () => {
    if (!map.current || !points.length) return;
    const bounds = new maplibregl.LngLatBounds();
    for (const p of points) bounds.extend(p.point);
    map.current.fitBounds(bounds, { padding: 48, maxZoom: 15, duration: 400 });
  };

  return (
    <section className="fleet-map-wrap" data-testid="fleet-map-container">
      <div className="fleet-map-controls">
        {(
          [
            ["all", "Todos"],
            ["en_route", "Em entrega"],
            ["available", "Disponíveis"],
          ] as const
        ).map(([id, label]) => (
          <FilterChip
            key={id}
            active={filter === id}
            onClick={() => setFilter(id)}
          >
            {label}
          </FilterChip>
        ))}
        {ready && origin && (
          <button
            type="button"
            className="compact-btn"
            onClick={() => map.current?.flyTo({ center: origin, zoom: 14 })}
          >
            Loja
          </button>
        )}
        {ready && (
          <button type="button" className="compact-btn" onClick={fitAll}>
            Toda a frota
          </button>
        )}
      </div>

      {!style || !havePoint || error ? (
        <div
          role="status"
          className="fleet-map-fallback"
          data-testid="fleet-map-fallback"
        >
          <MapPinOff size={24} aria-hidden="true" />
          <strong>
            {error
              ? "Mapa temporariamente indisponível"
              : !style
                ? "Mapa aguardando provedor aprovado"
                : "Localização indisponível"}
          </strong>
          <span>
            {error ||
              (!style
                ? "A lista operacional de entregas e entregadores permanece disponível abaixo."
                : "Não foi possível localizar o endereço da loja no mapa. Verifique o endereço em configurações ou tente novamente mais tarde.")}
          </span>
        </div>
      ) : null}

      {style && havePoint && (
        <div
          ref={element}
          aria-label="Mapa operacional da frota"
          className="fleet-map-canvas"
          style={{ display: error ? "none" : "block" }}
        />
      )}

      {storeOrigin?.source === "delivery_area" && (
        <small className="muted">
          Marcador da loja aproximado: referência da área de entrega configurada.
        </small>
      )}

      {storeOrigin?.source === "geocoding" && (
        <small className="muted">
          Marcador da loja estimado a partir do endereço cadastrado.
        </small>
      )}

      <div className="fleet-map-legend" aria-label="Legenda do mapa">
        <span className="fleet-legend-item">
          <span className="fleet-legend-dot" style={{ background: "#16815E" }} />
          Loja / Disponível
        </span>
        <span className="fleet-legend-item">
          <span className="fleet-legend-dot" style={{ background: "#1D4ED8" }} />
          Em rota
        </span>
        <span className="fleet-legend-item">
          <span className="fleet-legend-dot" style={{ background: "#B45309" }} />
          Sinal atrasado
        </span>
        <span className="fleet-legend-item">
          <span className="fleet-legend-dot" style={{ background: "#334155" }} />
          Destino
        </span>
      </div>

      {selected && (
        <div role="status" className="section-card">
          <div className="order-card-top">
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <Navigation size={16} color="var(--accent)" />
              <strong>
                {drivers.find((d) => d.userId === selected)?.fullName ??
                  "Entregador"}
              </strong>
            </div>
            <button
              type="button"
              className="compact-btn ghost"
              onClick={() => setSelected(null)}
            >
              Fechar
            </button>
          </div>
          {runs
            .filter((r) => r.driverId === selected)
            .sort((a, b) => a.stopSequence - b.stopSequence)
            .map((r) => (
              <p key={r.orderId} style={{ fontSize: 13 }}>
                Parada {r.stopSequence} · Pedido #{r.orderNumber}
                {r.isCurrentStop ? " · destino atual" : ""}
              </p>
            ))}
          <p className="muted" style={{ fontSize: 12.5 }}>
            {routeLoading
              ? "Calculando trajeto…"
              : routeKey && route?.available && route.quality === "road"
                ? "Rota viária · " +
                  (route.distanceMeters != null
                    ? (route.distanceMeters / 1000).toFixed(1) + " km"
                    : "") +
                  (route.durationSeconds != null
                    ? " · " + Math.ceil(route.durationSeconds / 60) + " min"
                    : "")
                : straightAvailable
                  ? "Linha reta aproximada — não representa rota viária nem ETA."
                  : "Trajeto viário indisponível no momento."}
          </p>
        </div>
      )}
    </section>
  );
}
