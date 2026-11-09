'use client';

import * as React from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { Badge, Button, Card, CardContent, Input, Label, LoadingState } from '@saas/ui';
import { Permissions } from '@saas/permissions';
import { createDeliveryAreaInputSchema, deliveryAreaShapeSchema, type DeliveryAreaInput, type DeliveryAreaShape } from '@saas/contracts';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';

const AreaMap = dynamic(() => import('./area-map'), { ssr: false, loading: () => <p>Preparando editor de mapa…</p> });
const selectClass = 'min-h-11 w-full rounded-md border border-input bg-background px-3 py-2';

export default function DeliveryAreasPage() {
  const { userId,tenantId,storeId,stores,loading,can,catalogEnabled } = useMerchantAdmin();
  if (loading) return <LoadingState message="Carregando unidade…" />;
  if (!catalogEnabled || !can(Permissions.STORE_SETTINGS_MANAGE) || !storeId) return <p role="alert">Selecione uma unidade autorizada para gerenciar entregas.</p>;
  return <Editor key={`${userId}:${tenantId}:${storeId}`} storeName={stores.find(s => s.id===storeId)?.name || 'Unidade ativa'} />;
}

function Editor({ storeName }: { storeName: string }) {
  const [kind,setKind] = React.useState<DeliveryAreaShape['kind']>('radius');
  const [name,setName] = React.useState(''), [effect,setEffect] = React.useState<'allow'|'exclude'>('allow');
  const [longitude,setLongitude] = React.useState(''), [latitude,setLatitude] = React.useState('');
  const [radius,setRadius] = React.useState('1000'), [min,setMin] = React.useState('0'), [max,setMax] = React.useState('3000');
  const [coordinates,setCoordinates] = React.useState(''), [fee,setFee] = React.useState('0,00'), [priority,setPriority] = React.useState('0');
  const [active,setActive] = React.useState(false), [confirmed,setConfirmed] = React.useState(false);
  const [drafts,setDrafts] = React.useState<DeliveryAreaInput[]>([]), [editing,setEditing] = React.useState<number|null>(null);
  const [error,setError] = React.useState(''), [notice,setNotice] = React.useState(''), [dirty,setDirty] = React.useState(false);
  React.useEffect(() => { const warn = (e: BeforeUnloadEvent) => { if (dirty || drafts.length) e.preventDefault(); }; window.addEventListener('beforeunload',warn); return () => window.removeEventListener('beforeunload',warn); }, [dirty,drafts.length]);
  React.useEffect(() => {
    const leave = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if ((dirty || drafts.length) && link && !window.confirm('Os rascunhos desta sessão serão descartados. Exporte antes de sair. Deseja continuar?')) {
        event.preventDefault();event.stopImmediatePropagation();
      }
    };
    document.addEventListener('click',leave,true);
    return () => document.removeEventListener('click',leave,true);
  }, [dirty,drafts.length]);
  function shape(): DeliveryAreaShape {
    if (kind==='polygon' || kind==='multipolygon') return deliveryAreaShapeSchema.parse({ kind, geometry: JSON.parse(coordinates) });
    return deliveryAreaShapeSchema.parse({ kind, center: { longitude: longitude.trim() ? Number(longitude) : NaN, latitude: latitude.trim() ? Number(latitude) : NaN }, ...(kind==='radius' ? { radiusMeters: Number(radius) } : { minDistanceMeters: Number(min), maxDistanceMeters: Number(max) }) });
  }
  const preview = React.useMemo(() => { try { return shape(); } catch { return null; } }, [kind,longitude,latitude,radius,min,max,coordinates]);
  function validate() {
    try {
      if (!/^\d+(?:[,.]\d{1,2})?$/.test(fee)) throw new Error('Informe a taxa em reais com até duas casas decimais.');
      const [whole,decimal=''] = fee.replace(',','.').split('.');
      const area = createDeliveryAreaInputSchema.parse({ name,effect,shape:shape(),feeCents: effect==='exclude' ? 0 : Number(whole)*100+Number(decimal.padEnd(2,'0')),priority:Number(priority),active,exclusionConfirmed:confirmed });
      setDrafts(items => editing===null ? [...items,area] : items.map((item,index) => index===editing ? area : item));
      if (editing===null) setEditing(drafts.length);
      setDirty(false); setError(''); setNotice('Rascunho validado estruturalmente nesta sessão. Validação espacial e salvamento na unidade aguardam liberação.');
    } catch (e) { setNotice(''); setError(e instanceof Error && 'issues' in e ? (e as {issues:{message:string}[]}).issues.map(i=>i.message).join(' ') : e instanceof Error ? e.message : 'Revise os dados.'); }
  }
  function loadDraft(area: DeliveryAreaInput,index: number) {
    if (dirty && !window.confirm('Descartar as alterações do formulário?')) return;
    setEditing(index); setName(area.name);setEffect(area.effect);setKind(area.shape.kind);setFee((area.feeCents/100).toFixed(2));setPriority(String(area.priority));setActive(area.active);setConfirmed(false);
    if ('geometry' in area.shape) setCoordinates(JSON.stringify(area.shape.geometry,null,2));
    else { setLongitude(String(area.shape.center.longitude));setLatitude(String(area.shape.center.latitude));if(area.shape.kind==='radius')setRadius(String(area.shape.radiusMeters));else{setMin(String(area.shape.minDistanceMeters));setMax(String(area.shape.maxDistanceMeters));} }
    setError('');setDirty(false);
  }
  function exportDrafts() {
    const url = URL.createObjectURL(new Blob([JSON.stringify({ format:'03c4-local-drafts-v1',drafts },null,2)],{type:'application/json'}));
    const link=document.createElement('a');link.href=url;link.download='areas-rascunhos.json';link.click();URL.revokeObjectURL(url);
  }
  function newDraft() {
    if (dirty && !window.confirm('Descartar as alterações do formulário?')) return;
    setEditing(null);setName('');setCoordinates('');setLongitude('');setLatitude('');setActive(false);setConfirmed(false);setError('');setNotice('');setDirty(false);
  }
  async function importDrafts(file: File | undefined) {
    if (!file) return;
    try {
      if (file.size>512000) throw new Error('O arquivo excede 500 KB.');
      const parsed: unknown = JSON.parse(await file.text());
      if (!parsed || typeof parsed!=='object' || !('format' in parsed) || parsed.format!=='03c4-local-drafts-v1' || !('drafts' in parsed) || !Array.isArray(parsed.drafts) || parsed.drafts.length>50) throw new Error('Arquivo de rascunhos inválido.');
      // Imported exclusions always require fresh confirmation before activation.
      const imported=parsed.drafts.map(value=>createDeliveryAreaInputSchema.parse(value));
      if ((dirty || drafts.length) && !window.confirm('Substituir os rascunhos desta sessão pelo arquivo?')) return;
      setDrafts(imported);setEditing(null);setDirty(false);setError('');setNotice('Rascunhos importados somente nesta sessão. Revise a unidade e as geometrias.');
    } catch { setError('Não foi possível importar. Verifique o formato e os limites das áreas.'); }
  }
  return <div className="space-y-6">
    <PageHeader eyebrow={`Configurações · ${storeName}`} title="Áreas de entrega" description="Prepare limites, taxas e regiões bloqueadas da unidade ativa." />
    <div className="flex flex-wrap gap-3"><Link className="text-primary underline" href="/settings/orders">Atendimento e zonas atuais</Link><Badge variant="outline">Modo comercial: LEGACY</Badge></div>
    <p role="status" className="rounded-xl border border-border bg-muted p-4 text-sm">As zonas atuais continuam determinando o frete. O editor mantém apenas rascunhos nesta sessão. Salvamento e teste de cobertura aguardam liberação do banco geográfico.</p>
    <div className="grid min-w-0 gap-5 xl:grid-cols-[240px_minmax(0,1fr)]">
      <Card><CardContent className="space-y-3 p-4"><h2 className="font-semibold">Rascunhos desta sessão</h2><Button variant="outline" onClick={newDraft}>Nova área</Button>{!drafts.length && <p className="text-sm text-muted-foreground">Nenhum rascunho validado. Comece pelas propriedades da área.</p>}{drafts.map((area,i)=><Button key={i} variant="outline" className="h-auto w-full justify-start whitespace-normal text-left" onClick={()=>loadDraft(area,i)}>{area.effect==='exclude'?'Bloqueio':'Entrega'} · {area.name} · {area.active?'Ativa proposta':'Inativa'} · prioridade {area.priority}</Button>)}<Button variant="outline" disabled={!drafts.length} onClick={exportDrafts}>Exportar rascunhos</Button><Label htmlFor="draft-import">Recuperar arquivo de rascunhos</Label><Input id="draft-import" type="file" accept="application/json" onChange={e=>void importDrafts(e.target.files?.[0])} /><p className="text-xs text-muted-foreground">Trocar de unidade descarta rascunhos em memória. Exporte antes de trocar.</p></CardContent></Card>
      <div className="min-w-0 space-y-5">
        <AreaMap geometry={preview} areas={drafts} onPoint={(lng,lat)=>{setLongitude(String(lng));setLatitude(String(lat));setDirty(true);}} onPolygon={geometry=>{setKind('polygon');setCoordinates(JSON.stringify(geometry,null,2));setDirty(true);}} />
        <Card><CardContent className="p-4 sm:p-6"><form className="space-y-4" onChange={()=>setDirty(true)} onSubmit={e=>{e.preventDefault();validate();}}>
          <h2 className="font-semibold">Propriedades e alternativa sem mapa</h2>
          {error && <p role="alert" className="text-destructive">{error}</p>}{notice && <p role="status">{notice}</p>}
          <div className="grid gap-4 sm:grid-cols-2">
            <div><Label htmlFor="area-name">Nome da área</Label><Input id="area-name" value={name} onChange={e=>setName(e.target.value)} required maxLength={100} /></div>
            <div><Label htmlFor="area-effect">Finalidade</Label><select id="area-effect" className={selectClass} value={effect} onChange={e=>{setEffect(e.target.value as 'allow'|'exclude');setConfirmed(false);}}><option value="allow">Área de entrega</option><option value="exclude">Região bloqueada da unidade</option></select></div>
            <div><Label htmlFor="area-kind">Formato</Label><select id="area-kind" className={selectClass} value={kind} onChange={e=>setKind(e.target.value as DeliveryAreaShape['kind'])}><option value="radius">Centro e raio</option><option value="polygon">Polígono</option><option value="multipolygon">Múltiplos polígonos</option><option value="distance_band">Faixa de distância em linha reta</option></select></div>
            <div><Label htmlFor="area-fee">Taxa de entrega (R$)</Label><Input id="area-fee" inputMode="decimal" value={effect==='exclude'?'0,00':fee} disabled={effect==='exclude'} onChange={e=>setFee(e.target.value)} /></div>
          </div>
          {kind==='polygon'||kind==='multipolygon' ? <div><Label htmlFor="area-coordinates">Vértices GeoJSON [longitude, latitude]</Label><textarea id="area-coordinates" className={`${selectClass} min-h-40 font-mono text-sm`} value={coordinates} onChange={e=>setCoordinates(e.target.value)} placeholder='{"type":"Polygon","coordinates":[[[longitude,latitude], ...]]}' /><p className="text-xs text-muted-foreground">Anéis fechados; máximo 500 vértices. Edite, insira ou remova os pontos ordenados aqui.</p></div> : <div className="grid gap-4 sm:grid-cols-2">
            <div><Label htmlFor="area-lng">Longitude do centro</Label><Input id="area-lng" value={longitude} inputMode="decimal" onChange={e=>setLongitude(e.target.value)} required /></div>
            <div><Label htmlFor="area-lat">Latitude do centro</Label><Input id="area-lat" value={latitude} inputMode="decimal" onChange={e=>setLatitude(e.target.value)} required /></div>
            {kind==='radius'?<div><Label htmlFor="area-radius">Raio em metros</Label><Input id="area-radius" value={radius} type="number" min={1} max={100000} onChange={e=>setRadius(e.target.value)} /></div>:<><div><Label htmlFor="area-min">Distância mínima (m)</Label><Input id="area-min" value={min} type="number" min={0} onChange={e=>setMin(e.target.value)} /></div><div><Label htmlFor="area-max">Distância máxima (m)</Label><Input id="area-max" value={max} type="number" max={100000} onChange={e=>setMax(e.target.value)} /></div></>}
          </div>}
          <div><Label htmlFor="area-priority">Prioridade (maior valor vence)</Label><Input id="area-priority" type="number" min={-10000} max={10000} value={priority} onChange={e=>setPriority(e.target.value)} /></div>
          <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={active} onChange={e=>{setActive(e.target.checked);setConfirmed(false);}} />Propor área ativa</label>
          {effect==='exclude' && active && <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)} />Confirmo que esta região deve bloquear qualquer entrega da unidade.</label>}
          <div className="flex flex-wrap gap-3"><Button type="submit">Validar rascunho local</Button><Button type="button" variant="outline" disabled title="Aguardando liberação do banco geográfico">Salvar na unidade</Button><Button type="button" variant="outline" disabled title="Aguardando resolvedor PostGIS">Testar cobertura</Button></div>
        </form></CardContent></Card>
      </div>
    </div>
  </div>;
}
