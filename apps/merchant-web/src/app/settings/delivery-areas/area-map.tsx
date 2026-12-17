'use client';

import * as React from 'react';
import * as maplibregl from 'maplibre-gl';
import { TerraDraw, TerraDrawPolygonMode, TerraDrawSelectMode } from 'terra-draw';
import { TerraDrawMapLibreGLAdapter } from 'terra-draw-maplibre-gl-adapter';
import { Button } from '@saas/ui';
import { deliveryAreaGeometrySchema, type DeliveryAreaShape, type DeliveryAreaInput, type DeliveryAreaResponse } from '@saas/contracts';
import 'maplibre-gl/dist/maplibre-gl.css';

type Props = {
  geometry: DeliveryAreaShape | null;
  areas: DeliveryAreaInput[];
  saved: DeliveryAreaResponse[];
  selectedId?: string;
  previewEffect: 'allow' | 'exclude';
  previewActive: boolean;
  picking: boolean;
  point: [number, number] | null;
  storeCenter?: [number, number] | null;
  onPolygon: (geometry: unknown) => void;
  onPoint: (longitude: number, latitude: number) => void;
  onRestoreShape?: (shape: DeliveryAreaShape | null) => void;
};

const DEFAULT_FALLBACK_CENTER: [number, number] = [-46.6333, -23.5505];
const DEFAULT_FALLBACK_ZOOM = 11;
const STORE_CENTER_ZOOM = 13;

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
        reason: 'Seu navegador ou dispositivo não disponibilizou WebGL. Continue pelo formulário de coordenadas.',
      };
    }
    return { supported: true };
  } catch (err) {
    const detail = err instanceof Error && err.message ? ` (${err.message})` : '';
    return {
      supported: false,
      reason: `Falha ao verificar suporte WebGL${detail}. Continue pelo formulário de coordenadas.`,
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
  return candidate.version === 8
    && !!candidate.sources
    && typeof candidate.sources === 'object'
    && !Array.isArray(candidate.sources)
    && Array.isArray(candidate.layers);
}

export async function loadMapStyle(fetchStyle: typeof fetch = fetch): Promise<MapStyleResolution> {
  const { styleUrl, providerApproved } = resolveMapStyle();
  if (!styleUrl) {
    return {
      style: SAFE_DRAWING_STYLE,
      usingCustomStyle: false,
      warning: providerApproved
        ? 'O estilo comercial configurado não usa HTTPS. O editor seguro sem mapa-base foi ativado.'
        : 'Nenhum provedor comercial de mapa foi aprovado. O editor seguro sem mapa-base foi ativado.',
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
      throw new Error('JSON não é um Style Specification v8 (sources/layers ausentes)');
    }
    return { style: candidate, usingCustomStyle: true };
  } catch (cause) {
    const detail = cause instanceof Error && cause.message ? ` (${cause.message})` : '';
    return {
      style: SAFE_DRAWING_STYLE,
      usingCustomStyle: false,
      warning: `O estilo comercial configurado é inválido ou indisponível${detail}. O editor seguro sem mapa-base continua disponível.`,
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
    return 'Bloqueio de segurança (CSP) ao carregar recursos do mapa. O formulário de coordenadas continua disponível.';
  }
  if (status === 401 || status === 403) {
    return `O provedor do mapa recusou a requisição (HTTP ${status}). Verifique a configuração pública do estilo ou continue pelas coordenadas.`;
  }
  if (lower.includes('missing required property') && lower.includes('layers')) {
    return 'O endereço configurado não retornou um estilo MapLibre válido (layers ausente). O editor seguro continua disponível.';
  }
  if (evt.sourceId === 'osm-basemap' || lower.includes('tile')) {
    return 'Não foi possível carregar os tiles do mapa-base (rede indisponível ou bloqueada). O desenho e o formulário de coordenadas continuam funcionando.';
  }
  if (lower.includes('style')) {
    return `Não foi possível carregar o estilo do mapa${message ? `: ${message}` : ''}. Continue pelo formulário de coordenadas.`;
  }
  if (lower.includes('webgl')) {
    return `Erro de renderização WebGL${message ? `: ${message}` : ''}. Continue pelo formulário de coordenadas.`;
  }
  return `Falha ao carregar recurso do mapa${message ? `: ${message}` : ''}. Continue pelo formulário de coordenadas.`;
}

// Approximation for display only. The resolver will use PostGIS geography.
function circle(center: { longitude: number; latitude: number }, meters: number) {
  const lat = center.latitude * Math.PI / 180, lon = center.longitude * Math.PI / 180, angle = meters / 6371008.8;
  return Array.from({ length: 65 }, (_, i) => {
    const bearing = (i % 64) * 2 * Math.PI / 64;
    const phi = Math.asin(Math.sin(lat) * Math.cos(angle) + Math.cos(lat) * Math.sin(angle) * Math.cos(bearing));
    const lambda = lon + Math.atan2(Math.sin(bearing) * Math.sin(angle) * Math.cos(lat), Math.cos(angle) - Math.sin(lat) * Math.sin(phi));
    return [lambda * 180 / Math.PI, phi * 180 / Math.PI];
  });
}

function toGeometry(shape: DeliveryAreaShape | null): GeoJSON.Geometry | null {
  if (shape && 'geometry' in shape && deliveryAreaGeometrySchema.safeParse(shape.geometry).success) return shape.geometry;
  if (shape?.kind === 'radius') return { type: 'Polygon', coordinates: [circle(shape.center, shape.radiusMeters)] };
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

export default function AreaMap({
  geometry,
  areas,
  saved,
  selectedId,
  previewEffect,
  previewActive,
  picking,
  point,
  storeCenter,
  onPolygon,
  onPoint,
  onRestoreShape,
}: Props) {
  const container = React.useRef<HTMLDivElement>(null);
  const mapRef = React.useRef<maplibregl.Map | null>(null);
  const drawRef = React.useRef<TerraDraw | null>(null);
  const hasCenteredRef = React.useRef(false);
  const callbacks = React.useRef({ onPolygon, onPoint, onRestoreShape });
  callbacks.current = { onPolygon, onPoint, onRestoreShape };
  const [ready, setReady] = React.useState(false);
  const [error, setError] = React.useState('');
  const [mode, setMode] = React.useState('static');
  const geometrySnapshotRef = React.useRef<DeliveryAreaShape | null>(null);

  React.useEffect(() => {
    if (!container.current) return;
    const webgl = detectWebGLSupport();
    if (!webgl.supported) {
      setError(webgl.reason || 'WebGL indisponível. Continue pelo formulário de coordenadas.');
      return;
    }

    let map: maplibregl.Map | undefined;
    let draw: TerraDraw | undefined;
    let disposed = false;
    const initialize = async () => {
    try {
      const resolvedStyle = await loadMapStyle();
      if (disposed || !container.current) return;
      if (resolvedStyle.warning) setError(resolvedStyle.warning);
      const initialCenter = storeCenter ?? DEFAULT_FALLBACK_CENTER;
      const initialZoom = storeCenter ? STORE_CENTER_ZOOM : DEFAULT_FALLBACK_ZOOM;
      if (storeCenter) hasCenteredRef.current = true;

      map = new maplibregl.Map({
        container: container.current,
        center: initialCenter,
        zoom: initialZoom,
        style: resolvedStyle.style,
      });
      mapRef.current = map;
      map.addControl(new maplibregl.NavigationControl(), 'top-right');
      map.on('error', (event) => {
        setError(classifyMapError(event));
      });
      map.on('click', (event) => {
        if (drawRef.current?.getMode() === 'static') {
          callbacks.current.onPoint(event.lngLat.lng, event.lngLat.lat);
        }
      });
      map.on('load', () => {
        if (!map) return;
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
          const feature = draw?.getSnapshot().find((item) => item.id === id);
          if (feature) callbacks.current.onPolygon(feature.geometry);
        });
        draw.on('change', () => {
          const feature = draw?.getSnapshot().find((item) => item.geometry.type === 'Polygon');
          if (feature && draw?.getMode() === 'select') callbacks.current.onPolygon(feature.geometry);
        });
        map.addSource('preview', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
        map.addLayer({
          id: 'preview-fill',
          type: 'fill',
          source: 'preview',
          paint: {
            'fill-color': ['case', ['==', ['get', 'effect'], 'exclude'], '#cc4040', ['==', ['get', 'draft'], true], '#ad7d00', '#2671b9'],
            'fill-opacity': ['case', ['==', ['get', 'active'], false], 0.04, 0.18],
          },
        });
        map.addLayer({
          id: 'preview-line',
          type: 'line',
          source: 'preview',
          paint: {
            'line-color': ['case', ['==', ['get', 'effect'], 'exclude'], '#cc4040', ['==', ['get', 'draft'], true], '#ad7d00', '#2671b9'],
            'line-opacity': ['case', ['==', ['get', 'active'], false], 0.45, 1],
            'line-width': ['case', ['==', ['get', 'selected'], true], 5, 2],
          },
        });
        map.addLayer({
          id: 'test-point',
          type: 'circle',
          source: 'preview',
          filter: ['==', ['geometry-type'], 'Point'],
          paint: { 'circle-radius': 7, 'circle-color': '#b42685', 'circle-stroke-width': 2, 'circle-stroke-color': '#ffffff' },
        });
        setReady(true);
      });
    } catch (err) {
      const detail = err instanceof Error && err.message ? `: ${err.message}` : '';
      setError(`Não foi possível inicializar o mapa${detail}. Use o formulário de coordenadas.`);
    }
    };
    void initialize();
    return () => {
      disposed = true;
      draw?.stop();
      map?.remove();
      mapRef.current = null;
      drawRef.current = null;
      hasCenteredRef.current = false;
    };
  }, []);

  React.useEffect(() => {
    if (picking && ready) {
      drawRef.current?.setMode('static');
      setMode('static');
    }
  }, [picking, ready]);

  React.useEffect(() => {
    if (!ready || !mapRef.current) return;
    if (storeCenter && !hasCenteredRef.current && !geometry && saved.length === 0 && areas.length === 0) {
      mapRef.current.jumpTo({ center: storeCenter, zoom: STORE_CENTER_ZOOM });
      hasCenteredRef.current = true;
    }
  }, [ready, storeCenter, geometry, saved.length, areas.length]);

  React.useEffect(() => {
    if (!ready || !mapRef.current) return;
    const geo = toGeometry(geometry);
    const features: GeoJSON.Feature[] = saved.flatMap((item) => {
      const g = toGeometry(item.area.shape);
      return g ? [{ type: 'Feature' as const, properties: { effect: item.area.effect, active: item.area.active, selected: item.id === selectedId }, geometry: g }] : [];
    });
    features.push(
      ...areas.flatMap((area) => {
        const g = toGeometry(area.shape);
        return g ? [{ type: 'Feature' as const, properties: { effect: area.effect, active: area.active, draft: true, selected: false }, geometry: g }] : [];
      })
    );
    if (geo) features.push({ type: 'Feature', properties: { selected: true, effect: previewEffect, active: previewActive, draft: !selectedId }, geometry: geo });
    if (point) features.push({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: point } });
    (mapRef.current.getSource('preview') as maplibregl.GeoJSONSource)?.setData({ type: 'FeatureCollection', features });

    const fitSource = geo ? [geo] : !hasCenteredRef.current ? features.map((f) => f.geometry) : [];
    if (fitSource.length > 0 && mode === 'static') {
      const bounds = new maplibregl.LngLatBounds();
      const visit = (value: unknown): void => {
        if (Array.isArray(value)) {
          if (typeof value[0] === 'number' && typeof value[1] === 'number') bounds.extend([value[0], value[1]]);
          else value.forEach(visit);
        }
      };
      for (const item of fitSource) {
        if ('coordinates' in item) visit(item.coordinates);
      }
      if (!bounds.isEmpty()) {
        mapRef.current.fitBounds(bounds, { padding: 45, maxZoom: 15, duration: 0 });
        hasCenteredRef.current = true;
      }
    }
  }, [geometry, areas, saved, selectedId, previewEffect, previewActive, point, ready, mode]);

  function setDrawMode(next: string) {
    drawRef.current?.setMode(next);
    setMode(next);
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant={mode === 'static' ? 'primary' : 'outline'}
          size="sm"
          className="min-h-10"
          disabled={!ready}
          onClick={() => setDrawMode('static')}
        >
          Navegar pelo mapa
        </Button>
        <Button
          type="button"
          variant={mode === 'polygon' ? 'primary' : 'outline'}
          size="sm"
          className="min-h-10"
          disabled={!ready}
          onClick={() => {
            if (mode === 'static') {
              geometrySnapshotRef.current = geometry ? structuredClone(geometry) : null;
            }
            drawRef.current?.clear();
            setDrawMode('polygon');
          }}
        >
          Desenhar área
        </Button>
        {mode !== 'static' && (
          <Button
            type="button"
            variant="primary"
            size="sm"
            className="min-h-10"
            disabled={!ready}
            onClick={() => {
              drawRef.current?.clear();
              setDrawMode('static');
            }}
          >
            {mode === 'select' ? 'Concluir edição' : 'Concluir desenho'}
          </Button>
        )}
        {mode !== 'static' && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-h-10"
            disabled={!ready}
            onClick={() => {
              const snapshot = geometrySnapshotRef.current;
              drawRef.current?.clear();
              setDrawMode('static');
              if (callbacks.current.onRestoreShape) {
                callbacks.current.onRestoreShape(snapshot);
              } else if (snapshot && snapshot.kind === 'polygon') {
                callbacks.current.onPolygon(snapshot.geometry);
              }
            }}
          >
            {mode === 'select' ? 'Descartar alterações' : 'Cancelar desenho'}
          </Button>
        )}
        <Button
          type="button"
          variant={mode === 'select' ? 'primary' : 'outline'}
          size="sm"
          className="min-h-10"
          disabled={!ready || geometry?.kind !== 'polygon'}
          onClick={() => {
            if (geometry?.kind !== 'polygon' || !drawRef.current) return;
            if (mode === 'static') {
              geometrySnapshotRef.current = structuredClone(geometry);
            }
            drawRef.current.clear();
            drawRef.current.addFeatures([{ type: 'Feature', id: 'selected-area', properties: { mode: 'polygon' }, geometry: geometry.geometry }]);
            setDrawMode('select');
            drawRef.current.selectFeature('selected-area');
          }}
        >
          Editar vértices desenhados
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">
        {mode === 'polygon'
          ? 'Toque para adicionar vértices; toque no primeiro ponto para finalizar ou use Cancelar desenho.'
          : mode === 'select'
            ? 'Toque na área desenhada para arrastar ou remover vértices e inserir pontos intermediários.'
            : 'Arraste para navegar. Toque para informar o centro de um raio.'}
      </p>
      <div
        ref={container}
        data-draw-mode={mode}
        className={`h-[300px] min-w-0 rounded-xl border border-border bg-muted sm:h-[380px] ${mode !== 'static' ? 'touch-none' : ''}`}
        aria-label="Editor geográfico de áreas de entrega"
      />
      {error && (
        <p role="status" className="text-sm text-amber-700 dark:text-amber-400">
          {error}
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        Mapa: somente a página carregada de áreas salvas. Azul: entrega; vermelho: exclusão; amarelo: rascunho; traço espesso: seleção; mais claro: inativa; ponto rosa: teste. Raios são ilustrativos; a cobertura é calculada pelo servidor.
      </p>
    </div>
  );
}
