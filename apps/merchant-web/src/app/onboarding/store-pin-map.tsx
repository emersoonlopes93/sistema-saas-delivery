'use client';

import * as React from 'react';
import * as maplibregl from 'maplibre-gl';
import { MapPin, RefreshCw } from 'lucide-react';
import { Button } from '@saas/ui';
import { detectWebGLSupport, loadMapStyle } from '@/app/settings/delivery-areas/area-map';
import 'maplibre-gl/dist/maplibre-gl.css';

export type StoreCoordinates = { latitude: number; longitude: number };

type Props = {
  coordinates: StoreCoordinates | null;
  onChange: (next: StoreCoordinates) => void;
  onRecenter?: () => void;
  recentering?: boolean;
};

const DEFAULT_CENTER: [number, number] = [-46.6333, -23.5505];

export function StorePinMap({ coordinates, onChange, onRecenter, recentering }: Props) {
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const mapRef = React.useRef<maplibregl.Map | null>(null);
  const markerRef = React.useRef<maplibregl.Marker | null>(null);
  const onChangeRef = React.useRef(onChange);
  onChangeRef.current = onChange;

  const [unavailableReason, setUnavailableReason] = React.useState<string | null>(null);
  const [styleWarning, setStyleWarning] = React.useState<string | null>(null);

  React.useEffect(() => {
    const gl = detectWebGLSupport();
    if (!gl.supported) {
      setUnavailableReason(gl.reason || 'Mapa interativo indisponível neste navegador.');
      return;
    }
    const container = containerRef.current;
    if (!container) return;

    let cancelled = false;
    let map: maplibregl.Map | null = null;

    void loadMapStyle().then((resolved) => {
      if (cancelled || !containerRef.current) return;
      if (resolved.warning) setStyleWarning(resolved.warning);

      const initialCenter: [number, number] = coordinates
        ? [coordinates.longitude, coordinates.latitude]
        : DEFAULT_CENTER;

      map = new maplibregl.Map({
        container: containerRef.current,
        style: resolved.style,
        center: initialCenter,
        zoom: coordinates ? 16 : 11,
        attributionControl: false,
      });
      map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
      mapRef.current = map;

      const placeOrMoveMarker = (lng: number, lat: number, emit: boolean) => {
        if (!map) return;
        if (!markerRef.current) {
          const marker = new maplibregl.Marker({ draggable: true, color: '#e11d48' })
            .setLngLat([lng, lat])
            .addTo(map);
          marker.on('dragend', () => {
            const pos = marker.getLngLat();
            onChangeRef.current({ latitude: Number(pos.lat.toFixed(6)), longitude: Number(pos.lng.toFixed(6)) });
          });
          markerRef.current = marker;
        } else {
          markerRef.current.setLngLat([lng, lat]);
        }
        if (emit) {
          onChangeRef.current({ latitude: Number(lat.toFixed(6)), longitude: Number(lng.toFixed(6)) });
        }
      };

      if (coordinates) {
        placeOrMoveMarker(coordinates.longitude, coordinates.latitude, false);
      }

      map.on('click', (ev) => {
        placeOrMoveMarker(ev.lngLat.lng, ev.lngLat.lat, true);
      });
    });

    return () => {
      cancelled = true;
      markerRef.current?.remove();
      markerRef.current = null;
      map?.remove();
      mapRef.current = null;
    };
  }, []);

  React.useEffect(() => {
    const map = mapRef.current;
    if (!map || !coordinates) return;
    const lngLat: [number, number] = [coordinates.longitude, coordinates.latitude];
    if (!markerRef.current) {
      const marker = new maplibregl.Marker({ draggable: true, color: '#e11d48' })
        .setLngLat(lngLat)
        .addTo(map);
      marker.on('dragend', () => {
        const pos = marker.getLngLat();
        onChangeRef.current({ latitude: Number(pos.lat.toFixed(6)), longitude: Number(pos.lng.toFixed(6)) });
      });
      markerRef.current = marker;
    } else {
      markerRef.current.setLngLat(lngLat);
    }
    map.easeTo({ center: lngLat, zoom: Math.max(map.getZoom(), 16), duration: 400 });
  }, [coordinates?.latitude, coordinates?.longitude]);

  return (
    <div className="space-y-2 rounded-xl border border-border bg-muted/20 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
          <MapPin className="h-4 w-4 text-primary" />
          <span>Localização exata da loja no mapa</span>
        </div>
        {onRecenter && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={onRecenter}
            disabled={recentering}
            className="gap-1.5"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${recentering ? 'animate-spin' : ''}`} />
            {recentering ? 'Localizando…' : 'Centralizar no endereço'}
          </Button>
        )}
      </div>

      <p className="text-xs text-muted-foreground">
        Arraste o pino ou clique no mapa caso o endereço dê divergência (ex.: casa de fundo ou esquina). Essa posição será usada nas entregas por distância.
      </p>

      {unavailableReason ? (
        <p role="status" className="rounded-lg border border-border bg-card p-3 text-xs text-muted-foreground">
          {unavailableReason}
        </p>
      ) : (
        <>
          <div
            ref={containerRef}
            data-testid="onboarding-store-map"
            className="h-56 w-full overflow-hidden rounded-lg border border-border bg-muted"
            aria-label="Mapa interativo para posicionar o pino da loja"
          />
          {styleWarning && <p className="text-xs text-muted-foreground">{styleWarning}</p>}
          <p className="text-xs text-muted-foreground">
            {coordinates
              ? `Pino confirmado (${coordinates.latitude.toFixed(5)}, ${coordinates.longitude.toFixed(5)}).`
              : 'Pesquise o endereço, informe o CEP ou clique no mapa para marcar a entrada da loja.'}
          </p>
        </>
      )}
    </div>
  );
}
