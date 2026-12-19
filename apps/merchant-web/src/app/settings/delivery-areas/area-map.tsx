'use client';

import * as React from 'react';
import * as maplibregl from 'maplibre-gl';
import { TerraDraw, TerraDrawPolygonMode, TerraDrawSelectMode } from 'terra-draw';
import { TerraDrawMapLibreGLAdapter } from 'terra-draw-maplibre-gl-adapter';
import { Check, Crosshair, Hand, MapPin, Pencil, Sliders, Store, X } from 'lucide-react';
import { Button } from '@saas/ui';
import {
  deliveryAreaGeometrySchema,
  type DeliveryAreaShape,
  type DeliveryAreaInput,
  type DeliveryAreaResponse,
} from '@saas/contracts';
import 'maplibre-gl/dist/maplibre-gl.css';

export type MapInteractionGoal = 'navigate' | 'pick-center' | 'pick-test';

type Props = {
  geometry: DeliveryAreaShape | null;
  areas: DeliveryAreaInput[];
  saved: DeliveryAreaResponse[];
  selectedId?: string;
  previewEffect: 'allow' | 'exclude';
  previewActive: boolean;
  picking?: boolean;
  interactionGoal?: MapInteractionGoal;
  onInteractionGoalChange?: (goal: MapInteractionGoal) => void;
  point: [number, number] | null;
  storeCenter?: [number, number] | null;
  storeName?: string | null;
  storeAddressLabel?: string | null;
  canPickCenter?: boolean;
  onPolygon: (geometry: unknown) => void;
  onPoint: (longitude: number, latitude: number) => void;
  onRestoreShape?: (shape: DeliveryAreaShape | null) => void;
  onSelectSavedArea?: (item: DeliveryAreaResponse) => void;
  onMapUnavailable?: (reason: string) => void;
};

const DEFAULT_FALLBACK_CENTER: [number, number] = [-46.6333, -23.5505];
const DEFAULT_FALLBACK_ZOOM = 11;
const STORE_CENTER_ZOOM = 14;

// No third-party tiles are loaded by this fallback. This keeps the editor
// usable without disclosing coordinates to an unapproved provider.
const SAFE_DRAWING_STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: {},
  layers: [
    {
      id: 'safe-drawing-background',
      type: 'background',
      paint: { 'background-color': '#eef2f6' },
    },
  ],
};

type MapStyleResolution = {
  style: maplibregl.StyleSpecification;
  usingCustomStyle: boolean;
  warning?: string;
};

export function detectWebGLSupport(): { supported: boolean; reason?: string } {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return { supported: false, reason: 'Ambiente sem suporte a renderização gráfica.' };
  }
  try {
    const canvas = document.createElement('canvas');
    const gl =
      canvas.getContext('webgl2', { failIfMajorPerformanceCaveat: false }) ||
      canvas.getContext('webgl', { failIfMajorPerformanceCaveat: false }) ||
      canvas.getContext('experimental-webgl', { failIfMajorPerformanceCaveat: false });
    if (!gl) {
      return {
        supported: false,
        reason: 'Seu navegador não disponibilizou o mapa interativo. Use as opções manuais abaixo para configurar a área.',
      };
    }
    return { supported: true };
  } catch (err) {
    const detail = err instanceof Error && err.message ? ` (${err.message})` : '';
    return {
      supported: false,
      reason: `Não foi possível iniciar o mapa interativo${detail}. Use as opções manuais abaixo.`,
    };
  }
}

export function resolveMapStyle(): { styleUrl: string | null; providerApproved: boolean } {
  const configuredStyle = process.env.NEXT_PUBLIC_DELIVERY_MAP_STYLE_URL?.trim();
  const providerApproved = process.env.NEXT_PUBLIC_DELIVERY_MAP_PROVIDER_APPROVED === 'true';
  return {
    styleUrl: providerApproved && configuredStyle?.startsWith('https://') ? configuredStyle : null,
    providerApproved,
  };
}

export function isMapLibreStyle(value: unknown): value is maplibregl.StyleSpecification {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as { version?: unknown; sources?: unknown; layers?: unknown };
  return (
    candidate.version === 8 &&
    !!candidate.sources &&
    typeof candidate.sources === 'object' &&
    !Array.isArray(candidate.sources) &&
    Array.isArray(candidate.layers)
  );
}

export async function loadMapStyle(fetchStyle: typeof fetch = fetch): Promise<MapStyleResolution> {
  const { styleUrl, providerApproved } = resolveMapStyle();
  if (!styleUrl) {
    return {
      style: SAFE_DRAWING_STYLE,
      usingCustomStyle: false,
      warning: providerApproved
        ? 'O endereço do mapa configurado precisa usar HTTPS. Editor visual básico ativado.'
        : 'Mapa-base externo desativado neste ambiente. Você ainda pode desenhar e configurar suas áreas normalmente.',
    };
  }

  try {
    const response = await fetchStyle(styleUrl, {
      method: 'GET',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const candidate: unknown = await response.json();
    if (!isMapLibreStyle(candidate)) {
      throw new Error('Formato de mapa incompatível');
    }
    return { style: candidate, usingCustomStyle: true };
  } catch (cause) {
    const detail = cause instanceof Error && cause.message ? ` (${cause.message})` : '';
    return {
      style: SAFE_DRAWING_STYLE,
      usingCustomStyle: false,
      warning: `O mapa-base está temporariamente indisponível${detail}. Você pode continuar pelas opções manuais.`,
    };
  }
}

export function classifyMapError(event: unknown): string {
  const evt = (event ?? {}) as {
    sourceId?: string;
    error?: { status?: number; message?: string };
  };
  const status = evt.error?.status;
  const message = evt.error?.message?.trim() || '';
  const lower = message.toLowerCase();

  if (lower.includes('content security policy') || lower.includes('csp') || lower.includes('securityerror')) {
    return 'Não foi possível carregar o mapa por restrição de segurança do navegador. Use as opções manuais abaixo.';
  }
  if (status === 401 || status === 403) {
    return `O serviço de mapas recusou a solicitação (HTTP ${status}). Você pode continuar pelas opções manuais abaixo.`;
  }
  if (lower.includes('missing required property') && lower.includes('layers')) {
    return 'O estilo do mapa configurado é inválido. Continue pelas opções manuais abaixo.';
  }
  if (evt.sourceId === 'osm-basemap' || lower.includes('tile')) {
    return 'Não foi possível carregar o fundo do mapa no momento. O desenho e os campos manuais continuam funcionando.';
  }
  if (lower.includes('webgl')) {
    return 'Erro gráfico ao exibir o mapa neste dispositivo. Use as opções manuais abaixo.';
  }
  return `Mapa parcialmente indisponível${message ? `: ${message}` : ''}. Você pode continuar normalmente.`;
}

// Approximation for display only. The resolver will use PostGIS geography.
function circle(center: { longitude: number; latitude: number }, meters: number) {
  const lat = (center.latitude * Math.PI) / 180;
  const lon = (center.longitude * Math.PI) / 180;
  const angle = meters / 6371008.8;
  return Array.from({ length: 65 }, (_, i) => {
    const bearing = ((i % 64) * 2 * Math.PI) / 64;
    const phi = Math.asin(
      Math.sin(lat) * Math.cos(angle) + Math.cos(lat) * Math.sin(angle) * Math.cos(bearing),
    );
    const lambda =
      lon +
      Math.atan2(
        Math.sin(bearing) * Math.sin(angle) * Math.cos(lat),
        Math.cos(angle) - Math.sin(lat) * Math.sin(phi),
      );
    return [(lambda * 180) / Math.PI, (phi * 180) / Math.PI];
  });
}

function toGeometry(shape: DeliveryAreaShape | null): GeoJSON.Geometry | null {
  if (shape && 'geometry' in shape && deliveryAreaGeometrySchema.safeParse(shape.geometry).success) {
    return shape.geometry;
  }
  if (shape?.kind === 'radius') {
    return { type: 'Polygon', coordinates: [circle(shape.center, shape.radiusMeters)] };
  }
  if (shape?.kind === 'distance_band') {
    return {
      type: 'Polygon',
      coordinates: [
        circle(shape.center, shape.maxDistanceMeters),
        ...(shape.minDistanceMeters ? [circle(shape.center, shape.minDistanceMeters).reverse()] : []),
      ],
    };
  }
  return null;
}

function normalizeClosedRing(rawRing: unknown): [number, number][] {
  if (!Array.isArray(rawRing)) return [];
  const points: [number, number][] = [];
  for (const pt of rawRing) {
    if (!Array.isArray(pt) || pt.length < 2) continue;
    const lng = Number(pt[0]);
    const lat = Number(pt[1]);
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
    const prev = points[points.length - 1];
    if (prev && Math.abs(prev[0] - lng) < 1e-9 && Math.abs(prev[1] - lat) < 1e-9) continue;
    points.push([lng, lat]);
  }
  if (points.length >= 2) {
    const first = points[0]!;
    const last = points[points.length - 1]!;
    if (Math.abs(first[0] - last[0]) < 1e-9 && Math.abs(first[1] - last[1]) < 1e-9) {
      points.pop();
    }
  }
  return points;
}

function extendBoundsWithCoordinates(bounds: maplibregl.LngLatBounds, value: unknown): void {
  if (!Array.isArray(value)) return;
  if (typeof value[0] === 'number' && typeof value[1] === 'number') {
    bounds.extend([value[0], value[1]]);
  } else {
    value.forEach((child) => extendBoundsWithCoordinates(bounds, child));
  }
}

function createStorePinElement(storeName: string): HTMLDivElement {
  const wrapper = document.createElement('div');
  wrapper.setAttribute('data-testid', 'store-map-pin');
  wrapper.setAttribute('aria-label', `Sua loja: ${storeName}`);
  wrapper.style.display = 'flex';
  wrapper.style.flexDirection = 'column';
  wrapper.style.alignItems = 'center';
  wrapper.style.cursor = 'pointer';
  wrapper.style.zIndex = '5';

  const badge = document.createElement('div');
  badge.style.display = 'flex';
  badge.style.alignItems = 'center';
  badge.style.justifyContent = 'center';
  badge.style.width = '34px';
  badge.style.height = '34px';
  badge.style.borderRadius = '9999px';
  badge.style.background = '#ea580c';
  badge.style.color = '#ffffff';
  badge.style.border = '2.5px solid #ffffff';
  badge.style.boxShadow = '0 4px 12px rgba(15, 23, 42, 0.35)';
  badge.innerHTML =
    '<svg xmlns="http://www.w3.org/2000/svg" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m2 7 4.41-4.41A2 2 0 0 1 7.83 2h8.34a2 2 0 0 1 1.42.59L22 7"/><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><path d="M15 22v-4a2 2 0 0 0-2-2h-2a2 2 0 0 0-2 2v4"/><path d="M2 7h20"/><path d="M22 7v3a2 2 0 0 1-2 2a2.7 2.7 0 0 1-1.59-.63.7.7 0 0 0-.82 0A2.7 2.7 0 0 1 16 12a2.7 2.7 0 0 1-1.59-.63.7.7 0 0 0-.82 0A2.7 2.7 0 0 1 12 12a2.7 2.7 0 0 1-1.59-.63.7.7 0 0 0-.82 0A2.7 2.7 0 0 1 8 12a2.7 2.7 0 0 1-1.59-.63.7.7 0 0 0-.82 0A2.7 2.7 0 0 1 4 12a2 2 0 0 1-2-2V7"/></svg>';

  const label = document.createElement('span');
  label.textContent = 'Sua loja';
  label.style.marginTop = '3px';
  label.style.padding = '1px 7px';
  label.style.borderRadius = '9999px';
  label.style.background = 'rgba(15, 23, 42, 0.88)';
  label.style.color = '#ffffff';
  label.style.fontSize = '11px';
  label.style.fontWeight = '600';
  label.style.lineHeight = '16px';
  label.style.whiteSpace = 'nowrap';
  label.style.boxShadow = '0 2px 6px rgba(15, 23, 42, 0.25)';

  wrapper.appendChild(badge);
  wrapper.appendChild(label);
  return wrapper;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export default function AreaMap({
  geometry,
  areas,
  saved,
  selectedId,
  previewEffect,
  previewActive,
  picking = false,
  interactionGoal,
  onInteractionGoalChange,
  point,
  storeCenter,
  storeName,
  storeAddressLabel,
  canPickCenter = false,
  onPolygon,
  onPoint,
  onRestoreShape,
  onSelectSavedArea,
  onMapUnavailable,
}: Props) {
  const container = React.useRef<HTMLDivElement>(null);
  const mapRef = React.useRef<maplibregl.Map | null>(null);
  const drawRef = React.useRef<TerraDraw | null>(null);
  const storeMarkerRef = React.useRef<maplibregl.Marker | null>(null);
  const storePopupRef = React.useRef<maplibregl.Popup | null>(null);

  const hasInitialStoreFixRef = React.useRef(false);
  const prevSelectedIdRef = React.useRef<string | undefined>(undefined);
  const suppressNextFinishRef = React.useRef(false);

  const effectiveGoal: MapInteractionGoal = picking ? 'pick-test' : interactionGoal ?? 'navigate';

  const savedRef = React.useRef(saved);
  savedRef.current = saved;
  const effectiveGoalRef = React.useRef<MapInteractionGoal>(effectiveGoal);
  effectiveGoalRef.current = effectiveGoal;
  const callbacks = React.useRef({
    onPolygon,
    onPoint,
    onRestoreShape,
    onInteractionGoalChange,
    onSelectSavedArea,
    onMapUnavailable,
  });
  callbacks.current = {
    onPolygon,
    onPoint,
    onRestoreShape,
    onInteractionGoalChange,
    onSelectSavedArea,
    onMapUnavailable,
  };

  const [ready, setReady] = React.useState(false);
  const [error, setError] = React.useState('');
  const [drawHint, setDrawHint] = React.useState('');
  const [mode, setMode] = React.useState<'static' | 'polygon' | 'select'>('static');
  const [drawPointsCount, setDrawPointsCount] = React.useState(0);
  const geometrySnapshotRef = React.useRef<DeliveryAreaShape | null>(null);

  React.useEffect(() => {
    if (!container.current) return;
    const webgl = detectWebGLSupport();
    if (!webgl.supported) {
      const msg = webgl.reason || 'Mapa indisponível neste navegador.';
      setError(msg);
      callbacks.current.onMapUnavailable?.(msg);
      return;
    }

    let map: maplibregl.Map | undefined;
    let draw: TerraDraw | undefined;
    let disposed = false;

    const initialize = async () => {
      try {
        const resolvedStyle = await loadMapStyle();
        if (disposed || !container.current) return;
        if (resolvedStyle.warning) {
          setError(resolvedStyle.warning);
          if (!resolvedStyle.usingCustomStyle) {
            callbacks.current.onMapUnavailable?.(resolvedStyle.warning);
          }
        }
        const initialCenter = storeCenter ?? DEFAULT_FALLBACK_CENTER;
        const initialZoom = storeCenter ? STORE_CENTER_ZOOM : DEFAULT_FALLBACK_ZOOM;

        map = new maplibregl.Map({
          container: container.current,
          center: initialCenter,
          zoom: initialZoom,
          style: resolvedStyle.style,
        });
        mapRef.current = map;
        map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');

        map.on('error', (event) => {
          const msg = classifyMapError(event);
          setError(msg);
          callbacks.current.onMapUnavailable?.(msg);
        });

        map.on('mousemove', (event) => {
          if (!map) return;
          const drawMode = drawRef.current?.getMode() ?? 'static';
          if (drawMode !== 'static' || effectiveGoalRef.current !== 'navigate') {
            map.getCanvas().style.cursor = 'crosshair';
            return;
          }
          const hits = map.getLayer('preview-fill')
            ? map.queryRenderedFeatures(event.point, { layers: ['preview-fill'] })
            : [];
          const hasSavedHit = hits.some((f) => typeof f.properties?.savedId === 'string');
          map.getCanvas().style.cursor = hasSavedHit ? 'pointer' : 'grab';
        });

        map.on('click', (event) => {
          if (!map) return;
          const drawMode = drawRef.current?.getMode() ?? 'static';
          if (drawMode !== 'static') return;

          if (effectiveGoalRef.current !== 'navigate') {
            callbacks.current.onPoint(event.lngLat.lng, event.lngLat.lat);
            return;
          }

          if (callbacks.current.onSelectSavedArea && map.getLayer('preview-fill')) {
            const hits = map.queryRenderedFeatures(event.point, { layers: ['preview-fill'] });
            const hitId = hits.find((f) => typeof f.properties?.savedId === 'string')?.properties?.savedId;
            if (typeof hitId === 'string') {
              const target = savedRef.current.find((item) => item.id === hitId);
              if (target) callbacks.current.onSelectSavedArea(target);
            }
          }
        });

        map.on('load', () => {
          if (!map || disposed) return;
          draw = new TerraDraw({
            adapter: new TerraDrawMapLibreGLAdapter({ map }),
            modes: [
              new TerraDrawPolygonMode(),
              new TerraDrawSelectMode({
                flags: {
                  polygon: {
                    feature: {
                      draggable: true,
                      coordinates: { draggable: true, deletable: true, midpoints: true },
                    },
                  },
                },
              }),
            ],
          });
          draw.start();
          draw.setMode('static');
          drawRef.current = draw;

          draw.on('finish', (id) => {
            if (suppressNextFinishRef.current) {
              suppressNextFinishRef.current = false;
              return;
            }
            const activeMode = draw?.getMode();
            const feature = draw?.getSnapshot().find((item) => item.id === id);
            if (feature && feature.geometry.type === 'Polygon') {
              callbacks.current.onPolygon(feature.geometry);
            }
            if (activeMode === 'polygon') {
              // Limpa o desenho temporário do TerraDraw assim que o polígono fecha
              // para evitar camada dupla com o polígono salvo/preview do MapLibre.
              queueMicrotask(() => {
                if (disposed || !drawRef.current) return;
                drawRef.current.clear();
                drawRef.current.setMode('static');
                setMode('static');
                setDrawPointsCount(0);
                setDrawHint('');
              });
            }
          });

          draw.on('change', () => {
            const activeMode = draw?.getMode();
            const feature = draw?.getSnapshot().find((item) => item.geometry.type === 'Polygon');
            if (feature && feature.geometry.type === 'Polygon') {
              const ring = normalizeClosedRing(feature.geometry.coordinates[0]);
              setDrawPointsCount(ring.length);
              if (activeMode === 'select') {
                callbacks.current.onPolygon(feature.geometry);
              }
            } else {
              setDrawPointsCount(0);
            }
          });

          map.addSource('preview', {
            type: 'geojson',
            data: { type: 'FeatureCollection', features: [] },
          });
          map.addLayer({
            id: 'preview-fill',
            type: 'fill',
            source: 'preview',
            filter: ['!=', ['geometry-type'], 'Point'],
            paint: {
              'fill-color': [
                'case',
                ['==', ['get', 'effect'], 'exclude'],
                '#dc2626',
                ['==', ['get', 'selected'], true],
                '#2563eb',
                ['==', ['get', 'draft'], true],
                '#d97706',
                '#16a34a',
              ],
              'fill-opacity': [
                'case',
                ['==', ['get', 'dimmed'], true],
                0.06,
                ['==', ['get', 'active'], false],
                0.06,
                ['==', ['get', 'selected'], true],
                0.22,
                0.14,
              ],
            },
          });
          map.addLayer({
            id: 'preview-line',
            type: 'line',
            source: 'preview',
            filter: ['!=', ['geometry-type'], 'Point'],
            paint: {
              'line-color': [
                'case',
                ['==', ['get', 'effect'], 'exclude'],
                '#dc2626',
                ['==', ['get', 'selected'], true],
                '#1d4ed8',
                ['==', ['get', 'draft'], true],
                '#d97706',
                '#15803d',
              ],
              'line-opacity': [
                'case',
                ['==', ['get', 'dimmed'], true],
                0.35,
                ['==', ['get', 'active'], false],
                0.45,
                1,
              ],
              'line-width': ['case', ['==', ['get', 'selected'], true], 3.5, 2],
            },
          });
          map.addLayer({
            id: 'test-point',
            type: 'circle',
            source: 'preview',
            filter: ['==', ['geometry-type'], 'Point'],
            paint: {
              'circle-radius': 8,
              'circle-color': '#9333ea',
              'circle-stroke-width': 2.5,
              'circle-stroke-color': '#ffffff',
            },
          });
          setReady(true);
        });
      } catch (err) {
        const detail = err instanceof Error && err.message ? `: ${err.message}` : '';
        const msg = `Não foi possível inicializar o mapa${detail}. Use as opções manuais abaixo.`;
        setError(msg);
        callbacks.current.onMapUnavailable?.(msg);
      }
    };

    void initialize();

    return () => {
      disposed = true;
      storeMarkerRef.current?.remove();
      storeMarkerRef.current = null;
      storePopupRef.current?.remove();
      storePopupRef.current = null;
      draw?.stop();
      map?.remove();
      mapRef.current = null;
      drawRef.current = null;
      hasInitialStoreFixRef.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Quando o modo de escolha de ponto é ativado, garante saída do modo de desenho livre
  React.useEffect(() => {
    if (!ready) return;
    if (effectiveGoal !== 'navigate' && mode !== 'static') {
      drawRef.current?.clear();
      drawRef.current?.setMode('static');
      setMode('static');
      setDrawPointsCount(0);
    }
  }, [effectiveGoal, ready, mode]);

  // Pino permanente da loja no mapa
  React.useEffect(() => {
    if (!ready || !mapRef.current) return;
    storeMarkerRef.current?.remove();
    storeMarkerRef.current = null;
    storePopupRef.current?.remove();
    storePopupRef.current = null;

    if (!storeCenter) return;

    const el = createStorePinElement(storeName || 'Sua loja');
    if (mode !== 'static') {
      el.style.pointerEvents = 'none';
    }

    const popupHtml = [
      `<div style="font-size:12px;line-height:1.4;max-width:220px;color:#0f172a;">`,
      `<strong style="display:block;font-weight:700;">${escapeHtml(storeName || 'Sua loja')}</strong>`,
      storeAddressLabel
        ? `<span style="color:#475569;">${escapeHtml(storeAddressLabel)}</span>`
        : `<span style="color:#475569;">Localização de referência da unidade</span>`,
      `</div>`,
    ].join('');

    const popup = new maplibregl.Popup({ offset: 22, closeButton: false }).setHTML(popupHtml);
    const marker = new maplibregl.Marker({ element: el, anchor: 'bottom' })
      .setLngLat(storeCenter)
      .setPopup(popup)
      .addTo(mapRef.current);

    storePopupRef.current = popup;
    storeMarkerRef.current = marker;
  }, [ready, storeCenter, storeName, storeAddressLabel, mode]);

  // Fixação automática inicial da câmera na loja (ou loja + áreas salvas)
  React.useEffect(() => {
    if (!ready || !mapRef.current || !storeCenter || hasInitialStoreFixRef.current) return;
    hasInitialStoreFixRef.current = true;

    if (mode !== 'static') return;

    const bounds = new maplibregl.LngLatBounds();
    bounds.extend(storeCenter);
    for (const item of saved) {
      const g = toGeometry(item.area.shape);
      if (g && 'coordinates' in g) extendBoundsWithCoordinates(bounds, g.coordinates);
    }

    if (saved.length === 0) {
      mapRef.current.flyTo({ center: storeCenter, zoom: STORE_CENTER_ZOOM, duration: 350 });
    } else if (!bounds.isEmpty()) {
      mapRef.current.fitBounds(bounds, { padding: 56, maxZoom: 15, duration: 350 });
    }
  }, [ready, storeCenter, saved, mode]);

  // Atualiza fontes visuais no MapLibre isolando camada durante desenho/edição (zero sobreposição)
  React.useEffect(() => {
    if (!ready || !mapRef.current) return;
    const isDrawingOrEditing = mode !== 'static';
    const geo = isDrawingOrEditing ? null : toGeometry(geometry);

    const features: GeoJSON.Feature[] = saved.flatMap((item) => {
      if (isDrawingOrEditing && item.id === selectedId) return [];
      const g = toGeometry(item.area.shape);
      return g
        ? [
            {
              type: 'Feature' as const,
              properties: {
                savedId: item.id,
                effect: item.area.effect,
                active: item.area.active,
                selected: !isDrawingOrEditing && item.id === selectedId,
                dimmed: isDrawingOrEditing,
              },
              geometry: g,
            },
          ]
        : [];
    });

    features.push(
      ...areas.flatMap((area) => {
        const g = toGeometry(area.shape);
        return g
          ? [
              {
                type: 'Feature' as const,
                properties: {
                  effect: area.effect,
                  active: area.active,
                  draft: true,
                  selected: false,
                  dimmed: isDrawingOrEditing,
                },
                geometry: g,
              },
            ]
          : [];
      }),
    );

    if (geo) {
      features.push({
        type: 'Feature',
        properties: {
          selected: true,
          effect: previewEffect,
          active: previewActive,
          draft: !selectedId,
          dimmed: false,
        },
        geometry: geo,
      });
    }

    if (point) {
      features.push({
        type: 'Feature',
        properties: { role: 'test-point' },
        geometry: { type: 'Point', coordinates: point },
      });
    }

    (mapRef.current.getSource('preview') as maplibregl.GeoJSONSource)?.setData({
      type: 'FeatureCollection',
      features,
    });
  }, [geometry, areas, saved, selectedId, previewEffect, previewActive, point, ready, mode]);

  // Enquadra suavemente apenas ao trocar explicitamente de área selecionada na lista
  React.useEffect(() => {
    if (!ready || !mapRef.current || mode !== 'static') return;
    if (prevSelectedIdRef.current === selectedId) return;
    prevSelectedIdRef.current = selectedId;
    if (!selectedId) return;

    const geo = toGeometry(geometry);
    if (!geo || !('coordinates' in geo)) return;
    const bounds = new maplibregl.LngLatBounds();
    if (storeCenter) bounds.extend(storeCenter);
    extendBoundsWithCoordinates(bounds, geo.coordinates);
    if (!bounds.isEmpty()) {
      mapRef.current.fitBounds(bounds, { padding: 56, maxZoom: 15, duration: 350 });
    }
  }, [selectedId, ready, mode, geometry, storeCenter]);

  function startNavigationMode() {
    drawRef.current?.clear();
    drawRef.current?.setMode('static');
    setMode('static');
    setDrawPointsCount(0);
    setDrawHint('');
    callbacks.current.onInteractionGoalChange?.('navigate');
  }

  function startPolygonDrawing() {
    if (!drawRef.current) return;
    callbacks.current.onInteractionGoalChange?.('navigate');
    geometrySnapshotRef.current = geometry ? structuredClone(geometry) : null;
    drawRef.current.clear();
    drawRef.current.setMode('polygon');
    setMode('polygon');
    setDrawPointsCount(0);
    setDrawHint('');
  }

  function startVertexEditing() {
    if (geometry?.kind !== 'polygon' || !drawRef.current) return;
    callbacks.current.onInteractionGoalChange?.('navigate');
    if (mode === 'static') {
      geometrySnapshotRef.current = structuredClone(geometry);
    }
    drawRef.current.clear();
    drawRef.current.addFeatures([
      {
        type: 'Feature',
        id: 'selected-area',
        properties: { mode: 'polygon' },
        geometry: geometry.geometry,
      },
    ]);
    drawRef.current.setMode('select');
    setMode('select');
    setDrawPointsCount(normalizeClosedRing(geometry.geometry.coordinates[0]).length);
    setDrawHint('');
    drawRef.current.selectFeature('selected-area');
  }

  function finishDrawingOrEditing() {
    const draw = drawRef.current;
    if (!draw) {
      startNavigationMode();
      return;
    }

    const feature = draw.getSnapshot().find((item) => item.geometry.type === 'Polygon');
    if (mode === 'select') {
      if (feature && feature.geometry.type === 'Polygon') {
        callbacks.current.onPolygon(feature.geometry);
      }
      draw.clear();
      draw.setMode('static');
      setMode('static');
      setDrawPointsCount(0);
      setDrawHint('');
      return;
    }

    // Modo desenho livre ('polygon'): fecha o anel automaticamente se houver >= 3 pontos distintos
    if (feature && feature.geometry.type === 'Polygon') {
      const points = normalizeClosedRing(feature.geometry.coordinates[0]);
      if (points.length === 0) {
        draw.clear();
        draw.setMode('static');
        setMode('static');
        setDrawPointsCount(0);
        setDrawHint('');
        return;
      }
      if (points.length < 3) {
        setDrawHint('Marque pelo menos 3 pontos no mapa para formar uma região (ou cancele o desenho).');
        return;
      }
      const closedRing = [...points, points[0]!];
      const candidate = { type: 'Polygon' as const, coordinates: [closedRing] };
      if (!deliveryAreaGeometrySchema.safeParse(candidate).success) {
        setDrawHint('Os limites do desenho não formam uma região válida. Tente reorganizar os pontos ou cancelar.');
        return;
      }
      suppressNextFinishRef.current = true;
      callbacks.current.onPolygon(candidate);
      draw.clear();
      draw.setMode('static');
      setMode('static');
      setDrawPointsCount(0);
      setDrawHint('');
      return;
    }

    draw.clear();
    draw.setMode('static');
    setMode('static');
    setDrawPointsCount(0);
    setDrawHint('');
  }

  function cancelDrawingOrEditing() {
    const snapshot = geometrySnapshotRef.current;
    drawRef.current?.clear();
    drawRef.current?.setMode('static');
    setMode('static');
    setDrawPointsCount(0);
    setDrawHint('');
    if (callbacks.current.onRestoreShape) {
      callbacks.current.onRestoreShape(snapshot);
    } else if (snapshot && snapshot.kind === 'polygon') {
      callbacks.current.onPolygon(snapshot.geometry);
    }
  }

  function centerOnStore() {
    if (!mapRef.current || !storeCenter) return;
    mapRef.current.flyTo({ center: storeCenter, zoom: STORE_CENTER_ZOOM, duration: 400 });
  }

  const helperInstruction = (() => {
    if (mode === 'polygon') {
      return drawPointsCount > 0
        ? `${drawPointsCount} ${drawPointsCount === 1 ? 'ponto marcado' : 'pontos marcados'} — clique no primeiro ponto para fechar ou em Concluir desenho.`
        : 'Clique no mapa para marcar os cantos da sua área de entrega.';
    }
    if (mode === 'select') {
      return 'Arraste os pontos brancos para ajustar os limites da região e clique em Concluir edição.';
    }
    if (effectiveGoal === 'pick-test') {
      return 'Clique no mapa para testar se aquele endereço recebe entrega e qual a taxa.';
    }
    if (effectiveGoal === 'pick-center') {
      return 'Clique no mapa onde deseja posicionar o centro desta região.';
    }
    return 'Arraste para explorar o mapa ou clique em uma região cadastrada para editá-la.';
  })();

  return (
    <div className="space-y-3">
      {/* Barra de ferramentas clara e sem sobreposição com os controles do mapa */}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant={mode === 'static' && effectiveGoal === 'navigate' ? 'primary' : 'outline'}
          size="sm"
          className="min-h-10 gap-1.5"
          disabled={!ready}
          onClick={startNavigationMode}
        >
          <Hand className="h-4 w-4" aria-hidden="true" />
          Navegar pelo mapa
        </Button>

        <Button
          type="button"
          variant={mode === 'polygon' ? 'primary' : 'outline'}
          size="sm"
          className="min-h-10 gap-1.5"
          disabled={!ready}
          onClick={startPolygonDrawing}
        >
          <Pencil className="h-4 w-4" aria-hidden="true" />
          Desenhar área
        </Button>

        {geometry?.kind === 'polygon' && mode === 'static' && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-h-10 gap-1.5"
            disabled={!ready}
            onClick={startVertexEditing}
          >
            <Sliders className="h-4 w-4" aria-hidden="true" />
            Ajustar bordas
          </Button>
        )}

        {canPickCenter && mode === 'static' && (
          <Button
            type="button"
            variant={effectiveGoal === 'pick-center' ? 'primary' : 'outline'}
            size="sm"
            className="min-h-10 gap-1.5"
            disabled={!ready}
            onClick={() =>
              callbacks.current.onInteractionGoalChange?.(
                effectiveGoal === 'pick-center' ? 'navigate' : 'pick-center',
              )
            }
          >
            <MapPin className="h-4 w-4" aria-hidden="true" />
            {effectiveGoal === 'pick-center' ? 'Cancelar marcação' : 'Marcar centro no mapa'}
          </Button>
        )}

        {mode !== 'static' && (
          <>
            <Button
              type="button"
              variant="primary"
              size="sm"
              className="min-h-10 gap-1.5"
              disabled={!ready}
              onClick={finishDrawingOrEditing}
            >
              <Check className="h-4 w-4" aria-hidden="true" />
              {mode === 'select' ? 'Concluir edição' : 'Concluir desenho'}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="min-h-10 gap-1.5"
              disabled={!ready}
              onClick={cancelDrawingOrEditing}
            >
              <X className="h-4 w-4" aria-hidden="true" />
              {mode === 'select' ? 'Descartar ajustes' : 'Cancelar desenho'}
            </Button>
          </>
        )}

        {storeCenter && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="ml-auto min-h-10 gap-1.5"
            disabled={!ready}
            onClick={centerOnStore}
          >
            <Crosshair className="h-4 w-4 text-orange-600 dark:text-orange-400" aria-hidden="true" />
            Centralizar na loja
          </Button>
        )}
      </div>

      {/* Orientação contextual dinâmica */}
      <div
        className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm ${
          mode !== 'static' || effectiveGoal !== 'navigate'
            ? 'border-primary/40 bg-primary/5 text-foreground'
            : 'border-border bg-muted/40 text-muted-foreground'
        }`}
      >
        <span>{helperInstruction}</span>
        {storeCenter && storeAddressLabel && (
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
            <Store className="h-3.5 w-3.5 text-orange-600 dark:text-orange-400" aria-hidden="true" />
            {storeAddressLabel}
          </span>
        )}
      </div>

      {drawHint && (
        <p role="alert" className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-800 dark:text-amber-300">
          {drawHint}
        </p>
      )}

      {/* Área do mapa responsiva (wrapper externo evita que React sobrescreva a classe maplibregl-map do container) */}
      <div
        data-draw-mode={mode}
        data-interaction-goal={effectiveGoal}
        className={`relative h-[340px] w-full min-w-0 overflow-hidden rounded-xl border border-border bg-muted sm:h-[440px] lg:h-[500px] ${
          mode !== 'static' || effectiveGoal !== 'navigate' ? 'touch-none' : ''
        }`}
      >
        <div
          ref={container}
          className="h-full w-full"
          aria-label="Editor geográfico de áreas de entrega"
        />
      </div>

      {error && (
        <p role="status" className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-800 dark:text-amber-300">
          {error}
        </p>
      )}

      {/* Legenda visual escaneável */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-orange-600 ring-2 ring-white dark:ring-slate-900" aria-hidden="true" />
          Sua loja
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-emerald-600" aria-hidden="true" />
          Área de entrega
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-red-600" aria-hidden="true" />
          Região bloqueada
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-blue-600" aria-hidden="true" />
          Em edição
        </span>
        {point && (
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-purple-600" aria-hidden="true" />
            Ponto simulado
          </span>
        )}
      </div>
    </div>
  );
}
