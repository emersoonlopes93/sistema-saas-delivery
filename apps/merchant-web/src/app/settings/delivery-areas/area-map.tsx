'use client';

import * as React from 'react';
import * as maplibregl from 'maplibre-gl';
import { TerraDraw, TerraDrawPolygonMode, TerraDrawSelectMode } from 'terra-draw';
import { TerraDrawMapLibreGLAdapter } from 'terra-draw-maplibre-gl-adapter';
import { Button } from '@saas/ui';
import { deliveryAreaGeometrySchema, type DeliveryAreaShape, type DeliveryAreaInput, type DeliveryAreaResponse } from '@saas/contracts';
import 'maplibre-gl/dist/maplibre-gl.css';

type Props = { geometry: DeliveryAreaShape | null; areas: DeliveryAreaInput[]; saved: DeliveryAreaResponse[]; selectedId?:string; previewEffect:'allow'|'exclude'; previewActive:boolean; picking:boolean; point:[number,number]|null; onPolygon: (geometry: unknown) => void; onPoint: (longitude: number, latitude: number) => void };

// Approximation for display only. The resolver will use PostGIS geography.
function circle(center: { longitude: number; latitude: number }, meters: number) {
  const lat = center.latitude * Math.PI / 180, lon = center.longitude * Math.PI / 180, angle = meters / 6371008.8;
  return Array.from({ length: 65 }, (_, i) => {
    const bearing = (i % 64) * 2 * Math.PI / 64;
    const phi = Math.asin(Math.sin(lat)*Math.cos(angle)+Math.cos(lat)*Math.sin(angle)*Math.cos(bearing));
    const lambda = lon + Math.atan2(Math.sin(bearing)*Math.sin(angle)*Math.cos(lat),Math.cos(angle)-Math.sin(lat)*Math.sin(phi));
    return [lambda*180/Math.PI,phi*180/Math.PI];
  });
}

export default function AreaMap({ geometry, areas, saved, selectedId, previewEffect, previewActive, picking, point, onPolygon, onPoint }: Props) {
  const container = React.useRef<HTMLDivElement>(null);
  const mapRef = React.useRef<maplibregl.Map | null>(null);
  const drawRef = React.useRef<TerraDraw | null>(null);
  const callbacks = React.useRef({ onPolygon, onPoint });
  callbacks.current = { onPolygon, onPoint };
  const [ready, setReady] = React.useState(false), [error, setError] = React.useState('');
  const [mode, setMode] = React.useState('static');
  React.useEffect(() => {
    if (!container.current) return;
    let map: maplibregl.Map | undefined;
    let draw: TerraDraw | undefined;
    try {
      const configuredStyle = process.env.NEXT_PUBLIC_DELIVERY_MAP_STYLE_URL;
      const providerApproved = process.env.NEXT_PUBLIC_DELIVERY_MAP_PROVIDER_APPROVED === 'true';
      // Operators must approve the provider and its public browser key before configuring.
      const style = providerApproved && configuredStyle?.startsWith('https://') ? configuredStyle : { version: 8 as const, sources: {}, layers: [] };
      map = new maplibregl.Map({ container: container.current, center: [0,0], zoom: 1, style });
      mapRef.current = map;
      map.addControl(new maplibregl.NavigationControl(), 'top-right');
      map.on('error', () => setError('O mapa está indisponível. Continue pelo formulário de coordenadas.'));
      map.on('click', event => { if (drawRef.current?.getMode() === 'static') callbacks.current.onPoint(event.lngLat.lng, event.lngLat.lat); });
      map.on('load', () => {
        if (!map) return;
        draw = new TerraDraw({ adapter: new TerraDrawMapLibreGLAdapter({ map }), modes: [
          new TerraDrawPolygonMode(),
          new TerraDrawSelectMode({ flags: { polygon: { feature: { draggable: true, coordinates: { draggable: true, deletable: true, midpoints: true } } } } }),
        ] });
        draw.start(); draw.setMode('static'); drawRef.current = draw;
        draw.on('finish', id => { const feature = draw?.getSnapshot().find(item => item.id === id); if (feature) callbacks.current.onPolygon(feature.geometry); });
        draw.on('change', () => { const feature = draw?.getSnapshot().find(item => item.geometry.type === 'Polygon'); if (feature && draw?.getMode() === 'select') callbacks.current.onPolygon(feature.geometry); });
        map.addSource('preview', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
        map.addLayer({ id: 'preview-fill', type: 'fill', source: 'preview', paint: { 'fill-color': ['case',['==',['get','effect'],'exclude'],'#cc4040',['==',['get','draft'],true],'#ad7d00','#2671b9'], 'fill-opacity': ['case',['==',['get','active'],false],0.04,0.18] } });
        map.addLayer({ id: 'preview-line', type: 'line', source: 'preview', paint: { 'line-color': ['case',['==',['get','effect'],'exclude'],'#cc4040',['==',['get','draft'],true],'#ad7d00','#2671b9'], 'line-opacity':['case',['==',['get','active'],false],0.45,1], 'line-width': ['case',['==',['get','selected'],true],5,2] } });
        map.addLayer({id:'test-point',type:'circle',source:'preview',filter:['==',['geometry-type'],'Point'],paint:{'circle-radius':7,'circle-color':'#b42685','circle-stroke-width':2,'circle-stroke-color':'#ffffff'}});
        setReady(true);
      });
    } catch { setError('Seu navegador não disponibilizou WebGL. Use o formulário de coordenadas.'); }
    return () => { draw?.stop(); map?.remove(); mapRef.current=null; drawRef.current=null; };
  }, []);
  React.useEffect(()=>{if(picking&&ready){drawRef.current?.setMode('static');setMode('static');}},[picking,ready]);
  React.useEffect(() => {
    if (!ready || !mapRef.current) return;
    function toGeometry(shape: DeliveryAreaShape|null): GeoJSON.Geometry|null {
      if (shape && 'geometry' in shape && deliveryAreaGeometrySchema.safeParse(shape.geometry).success) return shape.geometry;
      if (shape?.kind==='radius') return {type:'Polygon',coordinates:[circle(shape.center,shape.radiusMeters)]};
      if (shape?.kind==='distance_band') return {type:'Polygon',coordinates:[circle(shape.center,shape.maxDistanceMeters),...(shape.minDistanceMeters?[circle(shape.center,shape.minDistanceMeters).reverse()]:[])]};
      return null;
    }
    const geo = toGeometry(geometry);
    const features: GeoJSON.Feature[] = saved.flatMap(item=>{const g=toGeometry(item.area.shape);return g?[{type:'Feature' as const,properties:{effect:item.area.effect,active:item.area.active,selected:item.id===selectedId},geometry:g}]:[];});
    features.push(...areas.flatMap(area => { const g=toGeometry(area.shape);return g?[{type:'Feature' as const,properties:{effect:area.effect,active:area.active,draft:true,selected:false},geometry:g}]:[]; }));
    if (geo) features.push({type:'Feature',properties:{selected:true,effect:previewEffect,active:previewActive,draft:!selectedId},geometry:geo});
    if(point)features.push({type:'Feature',properties:{},geometry:{type:'Point',coordinates:point}});
    (mapRef.current.getSource('preview') as maplibregl.GeoJSONSource)?.setData({ type: 'FeatureCollection', features });
    if (geo) {
      const bounds = new maplibregl.LngLatBounds();
      const visit = (value: unknown): void => { if (Array.isArray(value)) { if (typeof value[0] === 'number' && typeof value[1] === 'number') bounds.extend([value[0],value[1]]); else value.forEach(visit); } };
      if ('coordinates' in geo) visit(geo.coordinates);
      if (!bounds.isEmpty() && mode === 'static') mapRef.current.fitBounds(bounds,{ padding: 45, maxZoom: 15, duration: 0 });
    }
  }, [geometry,areas,saved,selectedId,previewEffect,previewActive,point,ready,mode]);
  function setDrawMode(next: string) { drawRef.current?.setMode(next); setMode(next); }
  return <div className="space-y-3">
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="outline" disabled={!ready} onClick={() => setDrawMode('static')}>Navegar pelo mapa</Button>
      <Button type="button" variant="outline" disabled={!ready} onClick={() => { drawRef.current?.clear(); setDrawMode('polygon'); }}>Desenhar área</Button>
      <Button type="button" variant="outline" disabled={!ready || geometry?.kind!=='polygon'} onClick={() => {
        if (geometry?.kind!=='polygon' || !drawRef.current) return;
        drawRef.current.clear();
        drawRef.current.addFeatures([{ type:'Feature',id:'selected-area',properties:{mode:'polygon'},geometry:geometry.geometry }]);
        setDrawMode('select');drawRef.current.selectFeature('selected-area');
      }}>Editar vértices desenhados</Button>
    </div>
    <p className="text-sm text-muted-foreground">{mode === 'polygon' ? 'Toque para adicionar vértices; finalize no primeiro ponto. Escape cancela.' : mode === 'select' ? 'Selecione a área desenhada para arrastar ou remover vértices e inserir pontos intermediários.' : 'Arraste para navegar. Clique para informar o centro de um raio.'}</p>
    <div ref={container} className="h-[380px] min-w-0 rounded-xl border border-border bg-muted" aria-label="Editor de mapa sem mapa base" />
    {error && <p role="status">{error}</p>}
    <p className="text-xs text-muted-foreground">Mapa: somente a página carregada de áreas salvas. Azul: entrega; vermelho: exclusão; amarelo: rascunho; traço espesso: seleção; mais claro: inativa; ponto rosa: teste. Raios são ilustrativos; a cobertura é calculada pelo servidor.</p>
  </div>;
}
