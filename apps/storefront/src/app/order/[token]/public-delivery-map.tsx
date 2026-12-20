'use client';
import {useEffect,useRef,useState} from 'react';
import type {Map as MapLibreMap, Marker} from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import {isPublicLocationFresh} from './tracking-model';

type Point={latitude:number;longitude:number};
const approved=process.env.NEXT_PUBLIC_DELIVERY_MAP_PROVIDER_APPROVED==='true';
const style=process.env.NEXT_PUBLIC_DELIVERY_MAP_STYLE_URL;
function valid(p:Point|null|undefined):p is Point {
  return Boolean(p&&Number.isFinite(p.latitude)&&Number.isFinite(p.longitude)&&Math.abs(p.latitude)<=90&&Math.abs(p.longitude)<=180);
}
export function PublicDeliveryMap({location,store,destination}: {location:Point&{capturedAt:string;ageSeconds:number};store?:Point|null;destination?:Point|null}) {
  const container=useRef<HTMLDivElement>(null);
  const mapRef=useRef<MapLibreMap|null>(null);
  const markerRefs=useRef<Marker[]>([]);
  const [ready,setReady]=useState(false);
  const [error,setError]=useState(false);
  const [now,setNow]=useState(Date.now());
  const active=valid(location)&&isPublicLocationFresh(location.capturedAt,now);
  useEffect(()=>{const t=setInterval(()=>setNow(Date.now()),5000);return()=>clearInterval(t)},[]);
  useEffect(()=>{
    if(!active||!approved||!style?.startsWith('https://')||!container.current)return;
    let cancelled=false; let map:MapLibreMap|undefined;
    setReady(false);setError(false);
    void import('maplibre-gl').then(lib=>{
      if(cancelled||!container.current)return;
      map=new lib.Map({container:container.current,style,center:[location.longitude,location.latitude],zoom:15,attributionControl:{compact:true}});
      mapRef.current=map;
      map.addControl(new lib.NavigationControl({showCompass:false}),'top-right');
      map.on('load',()=>{
        if(cancelled||!map)return;
        const bounds=new lib.LngLatBounds();
        const points=[{point:location,label:'🏍 Entregador',color:'#15803d'},{point:store,label:'🏪 Loja',color:'#475569'},{point:destination,label:'⌂ Seu endereço',color:'#2563eb'}];
        for(const {point,label,color} of points){
          if(!valid(point))continue;
          const el=document.createElement('div');el.textContent=label;el.style.cssText='padding:5px 8px;border:2px solid white;border-radius:12px;color:white;font-weight:700;font-size:11px;white-space:nowrap;background:'+color;
          markerRefs.current.push(new lib.Marker({element:el}).setLngLat([point.longitude,point.latitude]).addTo(map));
          bounds.extend([point.longitude,point.latitude]);
        }
        map.fitBounds(bounds,{padding:42,maxZoom:15,duration:0});setReady(true);
      });
      map.on('error',()=>{if(!cancelled&&!map?.loaded()&&!map?.isStyleLoaded())setError(true)});
    }).catch(()=>{if(!cancelled)setError(true)});
    return()=>{cancelled=true;for(const m of markerRefs.current)m.remove();markerRefs.current=[];map?.remove();mapRef.current=null;setReady(false)};
  // Do not rebuild map on GPS polling; only when the approved map or active position availability changes.
  },[active,store?.latitude,store?.longitude,destination?.latitude,destination?.longitude]);
  useEffect(()=>{if(ready&&active)markerRefs.current[0]?.setLngLat([location.longitude,location.latitude])},[ready,active,location.latitude,location.longitude]);
  if(!active)return <p>Localização desatualizada. Aguardando um novo sinal do entregador.</p>;
  if(!approved||!style?.startsWith('https://'))return <p>Mapa indisponível. Continue acompanhando o status do pedido.</p>;
  return <div>{error&&<p role="status">Não foi possível carregar o mapa. O status do pedido continua disponível.</p>}<div ref={container} aria-label="Mapa aproximado do seu pedido" style={{height:260,borderRadius:12,overflow:'hidden',display:error?'none':'block'}}/>{ready&&!error&&<p style={{fontSize:12}}>Posição aproximada · somente o trecho do seu pedido.</p>}</div>;
}
