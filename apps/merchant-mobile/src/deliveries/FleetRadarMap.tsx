import { useEffect, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import {
  DRIVER_PRESENCE_LABELS,
  type DeliveryOrderItem,
  type FleetDriverItem,
  type FleetRunItem,
  type FleetStoreOrigin,
  type DeliveryRouteSnapshot,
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

type Point = [number, number];
function coords(value: Record<string, unknown> | null | undefined): Point | null {
  if (!value) return null;
  const lat = value.latitude ?? value.lat;
  const lng = value.longitude ?? value.lng ?? value.lon;
  if (lat == null || lng == null || lat === '' || lng === '') return null;
  const a = Number(lat), b = Number(lng);
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a)<=90 && Math.abs(b)<=180 && (a!==0 || b!==0) ? [b,a] : null;
}
type MarkerPoint = { id:string; point:Point; text:string; title:string; color:string; driverId?:string };
export function FleetRadarMap({ drivers, runs, ordersById, storeOrigin, loadRoute }: {
  drivers: FleetDriverItem[];
  runs: FleetRunItem[];
  ordersById: Map<string, DeliveryOrderItem>;
  storeOrigin?: FleetStoreOrigin | null;
  loadRoute?: (id:string, signal:AbortSignal)=>Promise<DeliveryRouteSnapshot>;
}) {
  const element = useRef<HTMLDivElement>(null);
  const map = useRef<maplibregl.Map|null>(null);
  const markers = useRef(new Map<string,{marker:maplibregl.Marker; el:HTMLButtonElement; popup:maplibregl.Popup}>());
  const [ready,setReady] = useState(false);
  const [error,setError] = useState('');
  const [filter,setFilter] = useState('all');
  const [selected,setSelected] = useState<string|null>(null);
  const [route,setRoute] = useState<DeliveryRouteSnapshot|null>(null);
  const [routeLoading,setRouteLoading] = useState(false);
  const [now,setNow] = useState(Date.now());
  useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),5000);return()=>clearInterval(timer)},[]);
  const origin = storeOrigin ? coords(storeOrigin as unknown as Record<string,unknown>) : null;
  const validDrivers=drivers.filter(d=>d.location && Date.parse(d.location.expiresAt)>now && coords(d.location as unknown as Record<string,unknown>));
  const visibleDrivers=validDrivers.filter(d=>filter==='all'||(filter==='en_route'?d.inRouteRuns>0:d.presence==='available'));
  const driver=validDrivers.find(d=>d.userId===selected);
  const current=runs.find(r=>r.driverId===selected&&r.isCurrentStop);
  const points:MarkerPoint[]=[];
  if(origin && storeOrigin) points.push({id:'store',point:origin,text:'🏪 '+storeOrigin.storeName,title:storeOrigin.source==='delivery_area'?'Referência aproximada da área de entrega':storeOrigin.storeName,color:'#334155'});
  for(const d of visibleDrivers) {
    const loc=d.location!;
    const point=coords(loc as unknown as Record<string,unknown>);
    if(point) points.push({id:'driver:'+d.userId,point,text:'🏍 '+d.fullName.split(' ')[0],title:d.fullName+' · '+DRIVER_PRESENCE_LABELS[d.presence]+(loc.stale?' · Sinal atrasado':''),color:loc.stale?'#b45309':d.inRouteRuns?'#2563eb':'#15803d',driverId:d.userId});
  }
  const activeRuns=new Map(runs.map(r=>[r.orderId,r]));
  if(filter!=='available') for(const order of ordersById.values()) {
    const run=activeRuns.get(order.id);
    if(!run && (order.operationalStatus!=='ready' || order.assignedDriverId || order.deliveryOwnership!=='merchant')) continue;
    if(filter==='en_route'&&!run) continue;
    const point=coords(order.deliveryAddress);
    if(point) points.push({id:'order:'+order.id,point,text:'⌂ '+(run?run.stopSequence+' · ':'')+'#'+order.orderNumber,title:run?'Pedido #'+order.orderNumber+' · Parada '+run.stopSequence:'Pedido #'+order.orderNumber+' · Aguardando atribuição',color:run?.isCurrentStop?'#2563eb':'#475569'});
  }
  const initial=origin??points[0]?.point;
  const initialRef=useRef<Point|null>(null);
  const havePoint=Boolean(initial);
  const style=resolveMerchantMapStyle().styleUrl;
  useEffect(()=>{
    if(!style||!havePoint||!element.current)return;
    let active=true;
    let instance:maplibregl.Map|undefined;
    setError('');setReady(false);
    try {
      instance=new maplibregl.Map({container:element.current,style,center:initial!,zoom:14,attributionControl:{compact:true}});
      map.current=instance;
      initialRef.current=initial!;
      instance.addControl(new maplibregl.NavigationControl({showCompass:false}),'top-right');
      instance.on('load',()=>{if(active)setReady(true)});
      instance.on('error',()=>{if(active&&!instance?.loaded()&&!map.current?.isStyleLoaded())setError('Não foi possível carregar o mapa. A lista continua disponível.')});
    }catch{setError('Mapa indisponível neste dispositivo.')}
    return()=>{active=false;for(const m of markers.current.values())m.marker.remove();markers.current.clear();instance?.remove();map.current=null;setReady(false);initialRef.current=null};
  // The initial point is intentionally not a dependency: GPS polling must not change the viewport.
  },[style,havePoint]);
  useEffect(()=>{
    if(!ready||!origin||!map.current)return;
    if(initialRef.current?.[0]!==origin[0]||initialRef.current?.[1]!==origin[1]){
      map.current.jumpTo({center:origin,zoom:14});initialRef.current=origin;
    }
  },[ready,origin?.[0],origin?.[1]]);
  useEffect(()=>{
    const instance=map.current;
    if(!instance||!ready)return;
    const keys=new Set(points.map(p=>p.id));
    for(const [id,m] of markers.current)if(!keys.has(id)){m.marker.remove();markers.current.delete(id)}
    for(const p of points) {
      let m=markers.current.get(p.id);
      if(!m){
        const el=document.createElement('button');el.type='button';
        el.style.cssText='border:2px solid white;color:white;border-radius:12px;padding:6px 9px;font-weight:700;font-size:12px;box-shadow:0 2px 6px #0005;white-space:nowrap;cursor:pointer;min-height:30px';
        const popup=new maplibregl.Popup({offset:18});
        const marker=new maplibregl.Marker({element:el}).setLngLat(p.point).setPopup(popup).addTo(instance);
        if(p.driverId){const id=p.driverId;el.addEventListener('mouseenter',()=>setSelected(id));el.addEventListener('focus',()=>setSelected(id));el.addEventListener('click',()=>setSelected(id))}
        m={el,popup,marker};markers.current.set(p.id,m);
      }
      m.el.textContent=p.text;m.el.setAttribute('aria-label',p.title);m.el.style.background=p.color;
      m.el.style.opacity=selected&&p.driverId&&p.driverId!==selected?'0.65':'1';
      m.popup.setText(p.title);m.marker.setLngLat(p.point);
    }
  },[ready,points,selected]);
  const routeKey=driver && !driver.location?.stale && current && driver.location?.orderId===current.orderId ? current.orderId+':'+current.assignmentVersion : null;
  useEffect(()=>{
    setRoute(null);
    if(!selected||!routeKey||!loadRoute){setRouteLoading(false);return}
    const controller=new AbortController();
    let pending=false;
    const refresh=()=>{if(pending)return;pending=true;setRouteLoading(true);void loadRoute(selected,controller.signal).then(r=>{if(!controller.signal.aborted)setRoute(r)}).catch(()=>{if(!controller.signal.aborted)setRoute(null)}).finally(()=>{pending=false;if(!controller.signal.aborted)setRouteLoading(false)})};
    const delay=setTimeout(refresh,300);const timer=setInterval(refresh,60000);
    return()=>{controller.abort();clearTimeout(delay);clearInterval(timer)};
  },[selected,routeKey,loadRoute]);
  const destination=current?coords(ordersById.get(current.orderId)?.deliveryAddress):null;
  const driverPoint=driver?.location?coords(driver.location as unknown as Record<string,unknown>):null;
  const roadAvailable=Boolean(routeKey&&route?.available&&route.quality==='road'&&route.geometry.length>1);
  const straightAvailable=Boolean(routeKey&&!roadAvailable&&driverPoint&&destination);
  useEffect(()=>{
    const instance=map.current;
    if(!ready||!instance)return;
    const geometry=roadAvailable?route!.geometry.map(p=>[p.longitude,p.latitude]):straightAvailable?[driverPoint!,destination!]:[];
    const data:Parameters<maplibregl.GeoJSONSource['setData']>[0]={type:'FeatureCollection',features:geometry.length>1?[{type:'Feature',properties:{},geometry:{type:'LineString',coordinates:geometry}}]:[]};
    const source=instance.getSource('pedehub-selected-route') as maplibregl.GeoJSONSource|undefined;
    if(source)source.setData(data);
    else {instance.addSource('pedehub-selected-route',{type:'geojson',data});instance.addLayer({id:'pedehub-selected-route',type:'line',source:'pedehub-selected-route',paint:{'line-color':'#2563eb','line-width':5,'line-opacity':0.85}})}
    instance.setPaintProperty('pedehub-selected-route','line-dasharray',roadAvailable?[1,0]:[2,2]);
  },[ready,route,routeKey,roadAvailable,straightAvailable,driverPoint?.[0],driverPoint?.[1],destination?.[0],destination?.[1]]);
  const fitAll=()=>{if(!map.current||!points.length)return;const bounds=new maplibregl.LngLatBounds();for(const p of points)bounds.extend(p.point);map.current.fitBounds(bounds,{padding:48,maxZoom:15,duration:400})};
  return <section data-testid="fleet-map-container" style={{display:'grid',gap:12}}>
    <div style={{display:'flex',flexWrap:'wrap',gap:8,alignItems:'center'}}>
      {([['all','Todos'],['en_route','Em entrega'],['available','Disponíveis']] as const).map(([id,label])=><button key={id} type="button" aria-pressed={filter===id} onClick={()=>setFilter(id)} style={{padding:'8px 12px',borderRadius:10,border:'1px solid #94a3b8',background:filter===id?'#1d4ed8':'transparent',color:filter===id?'white':'inherit'}}>{label}</button>)}
      {ready&&origin&&<button type="button" onClick={()=>map.current?.flyTo({center:origin,zoom:14})}>Centralizar na loja</button>}
      {ready&&<button type="button" onClick={fitAll}>Ver toda a frota</button>}
    </div>
    {!style||!havePoint||error?<div role="status" data-testid="fleet-map-fallback">{error||(!style?'Mapa aguardando provedor aprovado.':'Nenhuma localização disponível. Configure o endereço da loja.')}</div>:null}
    {style&&havePoint&&<div ref={element} aria-label="Mapa operacional da frota" style={{height:400,borderRadius:12,overflow:'hidden',display:error?'none':'block'}}/>}
    {storeOrigin?.source==='delivery_area'&&<p style={{fontSize:12}}>Marcador da loja aproximado: referência da área de entrega.</p>}
    <div style={{display:'flex',flexWrap:'wrap',gap:10,fontSize:12}}>🏪 Loja · 🏍 Entregador · ⌂ Cliente · Laranja: sinal atrasado</div>
    <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>{drivers.map(d=><button key={d.userId} type="button" aria-pressed={selected===d.userId} style={{padding:8,borderRadius:8,border:'1px solid #94a3b8'}} onClick={()=>setSelected(d.userId)}>{d.fullName} · {DRIVER_PRESENCE_LABELS[d.presence]}{!validDrivers.some(v=>v.userId===d.userId)?' · Sem posição recente':''}</button>)}</div>
    {selected&&<div role="status" style={{border:'1px solid #94a3b8',padding:12,borderRadius:12,display:'grid',gap:6}}><strong>{drivers.find(d=>d.userId===selected)?.fullName??'Entregador'}</strong>
      {runs.filter(r=>r.driverId===selected).sort((a,b)=>a.stopSequence-b.stopSequence).map(r=><p key={r.orderId}>Parada {r.stopSequence} · Pedido #{r.orderNumber}{r.isCurrentStop?' · destino atual':''}</p>)}
      <p>{routeLoading?'Calculando trajeto…':routeKey&&route?.available&&route.quality==='road'?'Rota viária · '+(route.distanceMeters!=null?(route.distanceMeters/1000).toFixed(1)+' km':'')+(route.durationSeconds!=null?' · '+Math.ceil(route.durationSeconds/60)+' min':''):straightAvailable?'Linha reta de referência · não representa rota viária.':'Trajeto viário indisponível.'}</p>
      <button type="button" onClick={()=>setSelected(null)}>Limpar seleção</button>
    </div>}
  </section>;
}
