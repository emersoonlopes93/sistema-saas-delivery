"use client";

import * as React from "react";
import { Bell, CheckCircle2, MessageCircle, ShieldCheck } from "lucide-react";
import { Button, Card, CardContent, ModalForm } from "@saas/ui";
import { Permissions } from "@saas/permissions";
import { defaultWhatsappPreferences, whatsappEvents, whatsappEventLabels, type WhatsappEvent, type WhatsappSettingsView, type WhatsappConnectionView, type WhatsappConnectionState } from "@saas/contracts";
import { useMerchantAdmin } from "@/components/merchant-admin-shell";
import { PageHeader } from "@/components/page-header";
import { apiClient } from "@/lib/api-client";

const descriptions: Record<WhatsappEvent, string> = {
  received: "Assim que o cliente finaliza o pedido.",
  accepted: "Quando a loja confirma que vai preparar o pedido.",
  preparing: "Quando o pedido entra em preparo.",
  ready_for_pickup: "Quando o pedido está pronto para ser retirado.",
  dispatched: "Quando o pedido sai com o entregador.",
  delivered: "Quando o atendimento é concluído.",
  canceled: "Se o pedido for cancelado.",
  payment_confirmed: "Quando o pagamento é confirmado.",
};
const historyLabels = { pending: "Aguardando", sending: "Enviando", accepted: "Enviado ao WhatsApp", failed: "Não enviado", uncertain: "A confirmar", suppressed: "Não necessário" };

const connectionLabels: Record<WhatsappConnectionState,string> = {
  unavailable: "Indisponível no momento", disconnected: "Não conectado",
  connecting: "Aguardando conexão", connected: "Conectado",
  needs_attention: "Conexão a verificar", passkey_required: "Confirmação adicional necessária",
};

function WhatsappConnectionCard({storeId,storeName,initial,onRefresh}:{storeId:string;storeName?:string;initial:WhatsappConnectionState;onRefresh:()=>void}) {
  const [connection,setConnection]=React.useState<WhatsappConnectionState>(initial);
  const [modal,setModal]=React.useState(false);
  const [method,setMethod]=React.useState<"qr"|"pair">("qr");
  const [phone,setPhone]=React.useState("");
  const [pairingCode,setPairingCode]=React.useState("");
  const [qr,setQr]=React.useState<string|null>(null);
  const [busy,setBusy]=React.useState(false);
  const [error,setError]=React.useState("");
  const [confirmLogout,setConfirmLogout]=React.useState(false);
  const operation=React.useRef(false);
  const pollVersion=React.useRef(0);
  const active=React.useRef(true);
  React.useEffect(()=>{active.current=true;return()=>{active.current=false;pollVersion.current++;};},[]);
  React.useEffect(()=>{ if (!operation.current&&initial==="connected"){setConnection("connected");setQr(null);setPairingCode("");setModal(false);} },[initial]);
  React.useEffect(()=>{
    if(!modal||connection!=="connecting"||busy) return;
    // Poll status only; never automatically request a new QR or start an instance.
    let cancelled=false, timer:ReturnType<typeof setTimeout>, count=0;
    const version=pollVersion.current;
    async function check(){
      try {
        const result=await apiClient<WhatsappConnectionView>("/whatsapp/connection",{storeId});
        if(cancelled||version!==pollVersion.current||operation.current) return;
        if(result.connection==="connected"){setConnection("connected");setQr(null);setPairingCode("");setModal(false);onRefresh();return;}
        if(result.connection==="unavailable"||result.connection==="needs_attention"){
          setConnection(result.connection);setQr(null);setPairingCode("");return;
        }
      } catch { if(!cancelled&&version===pollVersion.current){setQr(null);setPairingCode("");setConnection("needs_attention");} return; }
      count++;
      if(count<15&&!cancelled) timer=setTimeout(check,4000);
      else if(!cancelled) {setQr(null);setPairingCode("");setConnection("disconnected");}
    }
    timer=setTimeout(check,4000);
    return()=>{cancelled=true;clearTimeout(timer);};
  },[connection,busy,storeId,modal]);
  async function act(action:"start"|"qr"|"pair"|"logout"|"status"){
    if(operation.current)return;
    operation.current=true;pollVersion.current++;
    setBusy(true);setError("");setQr(null);setPairingCode("");setConfirmLogout(false);
    try{
      const result=await apiClient<WhatsappConnectionView>(action==="status"?"/whatsapp/connection":"/whatsapp/connection/"+action,{storeId,method:action==="status"?"GET":"POST",...(action==="pair"?{body:JSON.stringify({phone})}:{})});
      if(!active.current)return;
      setConnection(result.connection);
      if(result.connection==="connected")setModal(false);
      if(result.connection==="connecting"&&result.pairingCode)setPairingCode(result.pairingCode);
      if(action==="logout"||result.connection==="connected"||action==="status")onRefresh();
      if(result.connection==="connecting"&&result.qrDataUrl?.startsWith("data:image/png;base64,"))setQr(result.qrDataUrl);
    }catch{if(active.current){setConnection("needs_attention");setError("Não conseguimos confirmar a conexão. Confira o estado antes de tentar novamente.");}}
    finally{operation.current=false;if(active.current)setBusy(false);}
  }
  return <Card><CardContent className="space-y-4 p-5 sm:p-6">
    <div className="flex items-start gap-4">
      <div className="grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-emerald-500/10 text-emerald-600"><MessageCircle aria-hidden className="h-6 w-6" /></div>
      <div className="min-w-0 flex-1">
        <h2 className="text-lg font-semibold">WhatsApp da loja</h2>
        <p className="mt-1 text-sm text-muted-foreground">{storeName||"Unidade selecionada"}</p>
        <p role="status" className="mt-3 inline-flex items-center gap-2 rounded-full bg-muted px-3 py-1 text-xs font-medium"><span className={`h-2 w-2 rounded-full ${connection==="connected"?"bg-emerald-500":"bg-amber-500"}`}/>{connectionLabels[connection]}</p>
      </div>
    </div>
    {connection==="unavailable"?<p className="rounded-xl border bg-muted/30 p-4 text-sm text-muted-foreground">A conexão do WhatsApp ainda não está disponível para esta loja. Você já pode escolher os avisos para quando o serviço for liberado.</p>:
    connection==="connected"?<p className="text-sm text-muted-foreground">Seu WhatsApp está conectado. Escolha os avisos automáticos abaixo e ative quando estiver pronto.</p>:
    connection==="passkey_required"?<p className="rounded-xl border p-4 text-sm">O WhatsApp solicitou uma confirmação adicional de segurança. Entre em contato com o suporte para concluir a conexão com segurança.</p>:
    <p className="text-sm text-muted-foreground">Conecte o WhatsApp comercial da sua loja para preparar os avisos dos pedidos.</p>}
    {error&&!modal&&<p role="alert" className="text-sm text-destructive">{error}</p>}
    <div className="flex flex-wrap gap-2">
      {["disconnected","needs_attention","connecting"].includes(connection)&&<Button disabled={busy} onClick={()=>{setError("");setMethod("qr");setModal(true);}}>Conectar WhatsApp</Button>}
      {connection==="connected"&&!confirmLogout&&<Button variant="outline" disabled={busy} onClick={()=>setConfirmLogout(true)}>Desconectar</Button>}
      <Button variant="outline" disabled={busy} onClick={()=>void act("status")}>Verificar conexão</Button>
    </div>
    <ModalForm open={modal} onOpenChange={open=>{setModal(open);if(!open){setQr(null);setPairingCode("");setPhone("");setError("");}}} title="Conectar WhatsApp" description="Escolha a forma mais fácil de conectar o número comercial desta loja." hideFooter disableDirtyGuard isLoading={busy}>
      <div className="grid grid-cols-2 gap-2">
        <Button type="button" variant={method==="qr"?"primary":"outline"} disabled={busy} onClick={()=>{setMethod("qr");setPairingCode("");setQr(null);}}>QR Code</Button>
        <Button type="button" variant={method==="pair"?"primary":"outline"} disabled={busy} onClick={()=>{setMethod("pair");setQr(null);setPairingCode("");}}>Código pelo celular</Button>
      </div>
      {method==="qr"?<div className="space-y-3">
        <Button type="button" className="w-full" disabled={busy} onClick={()=>void act(connection==="connecting"?"qr":"start")}>{qr?"Gerar novo QR Code":"Gerar QR Code"}</Button>
    {qr&&<div className="mx-auto max-w-sm space-y-3 rounded-xl border bg-background p-4 text-center">
      <h3 className="font-semibold">Escaneie com seu celular</h3>
      <ol className="list-decimal space-y-1 pl-5 text-left text-sm text-muted-foreground"><li>Abra o WhatsApp no celular.</li><li>Vá em Aparelhos conectados.</li><li>Toque em Conectar um aparelho.</li></ol>
      {/* QR is a transient, authenticated server response, never saved in browser storage. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={qr} alt="QR Code para conectar o WhatsApp desta unidade" className="mx-auto aspect-square w-full max-w-[224px] rounded bg-white p-2" />
      <p className="text-xs text-muted-foreground">Se o código expirar, solicite outro. A conexão será verificada automaticamente.</p>
    </div>}
      </div>:<div className="space-y-3">
        <label className="block text-sm font-medium">Número do WhatsApp com DDD<input type="tel" autoComplete="tel" className="mt-2 w-full rounded-md border bg-background p-3" placeholder="(11) 99999-9999" value={phone} disabled={busy} onChange={e=>setPhone(e.target.value)} /></label>
        <Button type="button" className="w-full" disabled={busy||phone.replace(/\D/g,"").length<10} onClick={()=>void act("pair")}>{pairingCode?"Gerar novo código":"Gerar código"}</Button>
        {pairingCode&&<div className="rounded-xl border p-4 text-center"><p className="text-sm">Código de conexão</p><p className="my-3 text-2xl font-bold tracking-widest">{pairingCode}</p><p className="text-sm text-muted-foreground">No WhatsApp, abra Aparelhos conectados, toque em Conectar um aparelho e escolha conectar com número de telefone. Digite este código. Não compartilhe com ninguém.</p></div>}
      </div>}
      {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
      {connection==="needs_attention"&&<p role="status" className="text-sm">Não foi possível gerar a conexão. Confira o número ou tente novamente.</p>}
      {busy&&<p role="status" className="text-sm">Preparando conexão…</p>}
    </ModalForm>
    {confirmLogout&&<div className="space-y-3 rounded-xl border border-destructive/40 p-4">
      <p className="text-sm font-medium">Desconectar o WhatsApp desta unidade?</p><p className="text-xs text-muted-foreground">Os avisos automáticos serão desativados. Você precisará gerar um novo código para conectar novamente.</p>
      <div className="flex flex-wrap gap-2"><Button variant="destructive" disabled={busy} onClick={()=>void act("logout")}>Confirmar desconexão</Button><Button variant="outline" onClick={()=>setConfirmLogout(false)}>Manter conectado</Button></div>
    </div>}
  </CardContent></Card>;
}

export default function WhatsappSettings(){
  const {storeId,can,assisted,assistedEdit}=useMerchantAdmin();
  const allowed=can(Permissions.STORE_SETTINGS_MANAGE)&&!assisted&&!assistedEdit;
  return <WhatsappSettingsContent key={`${storeId}:${allowed}`}/>;
}

function WhatsappSettingsContent() {
  const { storeId, stores, can, assisted, assistedEdit } = useMerchantAdmin();
  const allowed = can(Permissions.STORE_SETTINGS_MANAGE) && !assisted && !assistedEdit;
  const [view, setView] = React.useState<WhatsappSettingsView | null>(null);
  const [enabled, setEnabled] = React.useState(false);
  const [events, setEvents] = React.useState<WhatsappEvent[]>(defaultWhatsappPreferences.events);
  const [error, setError] = React.useState("");
  const [saved, setSaved] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [attempt, setAttempt] = React.useState(0);
  const storeName = stores.find(s => s.id === storeId)?.name;
  React.useEffect(() => {
    let active = true;
    setView(null); setError(""); setSaved(false);
    if (!storeId || !allowed) return;
    void apiClient<WhatsappSettingsView>("/whatsapp", { storeId }).then(data => {
      if (active) { setView(data); setEnabled(data.enabled); setEvents(data.events); }
    }).catch(() => { if (active) setError("Não conseguimos carregar as configurações. Tente novamente."); });
    return () => { active = false; };
  }, [storeId, allowed, attempt]);
  async function save() {
    if (!view || saving || !allowed) return;
    setSaving(true); setSaved(false); setError("");
    try {
      const data = await apiClient<WhatsappSettingsView>("/whatsapp", { method: "PUT", storeId, body: JSON.stringify({ enabled, events }) });
      setView(data); setEnabled(data.enabled); setEvents(data.events); setSaved(true);
    } catch { setError("Não conseguimos salvar suas preferências. Tente novamente."); }
    finally { setSaving(false); }
  }
  const refreshConnection = React.useCallback(() => {
    if(!storeId||!allowed)return;
    void apiClient<WhatsappSettingsView>("/whatsapp",{storeId}).then(data=>{
      setView(data);setEnabled(data.enabled);
    }).catch(()=>setError("Não conseguimos atualizar o estado dos avisos."));
  },[storeId,allowed]);
  const dirty = view && (enabled!==view.enabled || events.length !== view.events.length || events.some(e => !view.events.includes(e)));
  return <div className="mx-auto max-w-5xl space-y-6">
    <PageHeader eyebrow="Configurações" title="WhatsApp" description="Avise seus clientes sobre cada etapa do pedido, automaticamente." />
    {!allowed ? <Card><CardContent className="p-6">Você não tem acesso a estas configurações.</CardContent></Card> : <>
      {view && storeId && <WhatsappConnectionCard key={storeId} storeId={storeId} storeName={storeName} initial={view.connection} onRefresh={refreshConnection}/>}
      {error && <div role="alert" className="rounded-xl border border-destructive/40 p-4 text-sm text-destructive">{error} {!view && <Button variant="outline" onClick={() => setAttempt(a => a + 1)}>Tentar novamente</Button>}</div>}
      {!view && !error && <p role="status" className="text-sm text-muted-foreground">Carregando preferências...</p>}
      {view && <div className="grid gap-5 lg:grid-cols-[1.25fr_1fr]">
        <Card><CardContent className="p-5 sm:p-6">
          <div className="mb-3 flex items-center gap-2"><Bell className="h-5 w-5 text-primary" aria-hidden /><h2 className="text-lg font-semibold">Mensagens automáticas</h2></div>
          <label className="mb-4 flex items-center justify-between gap-4 rounded-xl border p-4">
            <span><span className="block text-sm font-semibold">Enviar avisos automaticamente</span><span className="mt-1 block text-xs text-muted-foreground">{view.activationAvailable ? "Clientes que autorizarem receberão os avisos selecionados." : "Conecte o WhatsApp e aguarde a liberação dos avisos."}</span></span>
            <input type="checkbox" role="switch" checked={enabled} disabled={saving||(!view.activationAvailable&&!enabled)} onChange={e=>{setEnabled(e.target.checked);setSaved(false);}} className="h-5 w-5 shrink-0 accent-primary"/>
          </label>
          <p className="mb-4 text-sm text-muted-foreground">Escolha em quais momentos o cliente receberá um aviso.</p>
          <div className="divide-y">
            {whatsappEvents.map(event => <label key={event} className="flex cursor-pointer items-center justify-between gap-4 py-3.5">
              <span><span className="block text-sm font-medium">{whatsappEventLabels[event]}</span><span className="mt-0.5 block text-xs text-muted-foreground">{descriptions[event]}</span></span>
              <input type="checkbox" checked={events.includes(event)} onChange={e => { setSaved(false); setEvents(prev => e.target.checked ? [...prev, event] : prev.filter(x => x !== event)); }} disabled={saving} className="h-5 w-5 shrink-0 accent-primary" />
            </label>)}
          </div>
          <Button className="mt-4 w-full sm:w-auto" disabled={!dirty || saving || (enabled && (!events.length || !view.activationAvailable))} onClick={save}>{saving ? "Salvando..." : "Salvar preferências"}</Button>
          {saved && <p role="status" className="mt-3 flex items-center gap-2 text-sm text-emerald-600"><CheckCircle2 className="h-4 w-4" aria-hidden />Preferências salvas.</p>}
        </CardContent></Card>
        <div className="space-y-5">
          <Card><CardContent className="p-5 sm:p-6">
            <h2 className="text-lg font-semibold">Prévia da mensagem</h2>
            <div className="mt-4 rounded-xl bg-emerald-500/10 p-4 text-sm">
              <p className="font-semibold">{storeName || "Sua loja"} · Pedido #123</p>
              <p className="mt-2">Seu pedido foi confirmado!</p>
              <p className="mt-3 text-xs text-muted-foreground">O cliente recebe um link seguro para acompanhar o pedido.</p>
            </div>
            <p className="mt-3 text-xs text-muted-foreground">Exemplo ilustrativo. Nenhuma mensagem é enviada nesta prévia.</p>
          </CardContent></Card>
          <Card><CardContent className="p-5 sm:p-6">
            <div className="flex items-center gap-2"><ShieldCheck aria-hidden className="h-5 w-5 text-primary" /><h2 className="text-lg font-semibold">Privacidade dos clientes</h2></div>
            <p className="mt-2 text-sm text-muted-foreground">Somente clientes que autorizarem os avisos no checkout poderão recebê-los. Eles poderão interromper as mensagens no acompanhamento do pedido.</p>
          </CardContent></Card>
        </div>
        </div>}
      {view && <Card><CardContent className="space-y-3 p-5 sm:p-6">
        <h2 className="text-lg font-semibold">Histórico de mensagens</h2>
        {view.history.length === 0 ? <p className="rounded-xl border border-dashed p-5 text-center text-sm text-muted-foreground">Nenhuma mensagem por enquanto. O histórico aparecerá aqui após a conexão e os primeiros envios.</p> : <ul className="divide-y">{view.history.map(item => <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm"><div><p className="font-medium">Pedido #{item.orderNumber} · {whatsappEventLabels[item.event]}</p><p className="text-xs text-muted-foreground">{new Date(item.createdAt).toLocaleString("pt-BR")}</p></div><span>{historyLabels[item.state]}</span></li>)}</ul>}
      </CardContent></Card>}
    </>}
  </div>;
}
