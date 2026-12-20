"use client";
import { useEffect, useRef, useState } from "react";
import type { Map as MapLibreMap, Marker as MapLibreMarker } from "maplibre-gl";
import 'maplibre-gl/dist/maplibre-gl.css';

export type Point = { longitude: number; latitude: number };
const style = process.env.NEXT_PUBLIC_DELIVERY_MAP_PROVIDER_APPROVED === "true" &&
  process.env.NEXT_PUBLIC_DELIVERY_MAP_STYLE_URL?.startsWith("https://")
  ? process.env.NEXT_PUBLIC_DELIVERY_MAP_STYLE_URL : undefined;

export function DeliveryLocationPicker({ anchor, busy, onConfirm }: { anchor?: Point; busy: boolean; onConfirm: (point:Point)=>void }) {
  const [point,setPoint] = useState<Point|null>(null);
  const [center,setCenter] = useState<Point|undefined>(anchor);
  const [error,setError] = useState("");
  const [locating,setLocating] = useState(false);
  const [ready,setReady] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap|null>(null);
  const markerRef = useRef<MapLibreMarker|null>(null);
  const mounted = useRef(true);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false}},[]);
  useEffect(()=>{
    if(!style || !center || !container.current)return;
    let active=true; let loaded=false; let map:MapLibreMap|undefined;
    setReady(false);
    void import("maplibre-gl").then(lib=>{
      if(!active||!container.current)return;
      map=new lib.Map({container:container.current,style,center:[center.longitude,center.latitude],zoom:16,maxZoom:19,attributionControl:{compact:true}});
      mapRef.current=map;
      map.addControl(new lib.NavigationControl({showCompass:false}),"top-right");
      map.on("load",()=>{if(active){loaded=true;setReady(true)}});
      map.on("error",()=>{if(active){loaded=false;setReady(false);setError("O mapa não carregou corretamente. Se estiver no endereço da entrega, use sua localização atual.");}});
      map.on("click",e=>{if(active&&loaded)setPoint({longitude:e.lngLat.lng,latitude:e.lngLat.lat})});
      markerRef.current=new lib.Marker({color:"#bf492f"});
    }).catch(()=>{if(active)setError("Mapa indisponível. Use sua localização atual se estiver no endereço da entrega.")});
    return()=>{active=false;map?.remove();mapRef.current=null;markerRef.current=null};
  },[center]);
  useEffect(()=>{
    if(point && mapRef.current && markerRef.current && ready)markerRef.current.setLngLat([point.longitude,point.latitude]).addTo(mapRef.current);
  },[point,ready]);
  function locate(){
    setError("");
    if(!navigator.geolocation){setError("Seu dispositivo não disponibiliza localização.");return;}
    setLocating(true);
    navigator.geolocation.getCurrentPosition(p=>{
      if(!mounted.current)return;
      setLocating(false);
      if(!Number.isFinite(p.coords.accuracy)||p.coords.accuracy>100){setError("Sua localização está imprecisa. Ative o GPS ou escolha o ponto no mapa.");return;}
      const next={longitude:p.coords.longitude,latitude:p.coords.latitude};
      setPoint(next);setCenter(next);
    },()=>{if(mounted.current){setLocating(false);setError("Não foi possível obter a localização. Confira a permissão ou escolha o ponto no mapa.");}},{enableHighAccuracy:true,timeout:12000,maximumAge:0});
  }
  return <section className="quote-box delivery-location-picker" aria-label="Confirmar localização da entrega">
    <strong>Confirme o local da entrega</strong>
    <p className="hint">Os dados do endereço serão preservados. Selecione o imóvel no mapa ou use o GPS somente se estiver no endereço da entrega.</p>
    {style && center && <div style={{position:"relative"}}>
      <div ref={container} style={{width:"100%",height:240,borderRadius:12,overflow:"hidden"}} aria-label="Mapa de entrega" />
      {ready && <span aria-hidden="true" style={{position:"absolute",left:"50%",top:"50%",transform:"translate(-50%,-50%)",pointerEvents:"none",padding:2,fontSize:24,lineHeight:1,color:"#202020",textShadow:"0 0 3px white"}}>+</span>}
    </div>}
    {style && center && ready && <button type="button" className="secondary full" onClick={()=>{const c=mapRef.current?.getCenter();if(c)setPoint({longitude:c.lng,latitude:c.lat})}}>Selecionar centro do mapa</button>}
    {(!style || !center) && <p className="hint">Mapa indisponível neste momento. Você pode usar o GPS no endereço da entrega.</p>}
    <button type="button" className="secondary full" disabled={locating||busy} onClick={locate}>{locating?"Localizando…":"Usar minha localização atual"}</button>
    {point && <p role="status" className="hint">Ponto selecionado. Confira se corresponde ao endereço informado.</p>}
    {error && <p role="status" className="field-error">{error}</p>}
    <button type="button" className="secondary full" disabled={!point||busy||locating} onClick={()=>point&&onConfirm(point)}>{busy?"Validando localização…":"Confirmar localização e calcular frete"}</button>
  </section>;
}
