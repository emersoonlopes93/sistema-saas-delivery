'use client';

import * as React from 'react';
import Link from 'next/link';
import { ArrowRight, Building2, Package, Plus, Store } from 'lucide-react';
import { Button, Card, CardContent, Input, Label, ModalForm } from '@saas/ui';
import { Permissions } from '@saas/permissions';
import { slugify } from '@saas/utils';
import { apiClient } from '@/lib/api-client';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';

export default function DashboardPage() {
  const { tenantName, tenantSlug, tenantId, stores, storeId, loading, error, catalogEnabled, can, changeStore, reload } = useMerchantAdmin();
  const [open, setOpen] = React.useState(false); const [name, setName] = React.useState(''); const [phone, setPhone] = React.useState('');
  const [saving, setSaving] = React.useState(false); const [formError, setFormError] = React.useState(''); const busy = React.useRef(false);
  const selected = stores.find(store => store.id === storeId);
  const storefrontOrigin = process.env.NEXT_PUBLIC_STOREFRONT_URL || (process.env.NODE_ENV === 'development' ? 'http://localhost:3002' : '');
  const storefrontUrl = storefrontOrigin && tenantSlug && selected?.slug ? `${storefrontOrigin.replace(/\/$/, '')}/menu/${encodeURIComponent(tenantSlug)}/${encodeURIComponent(selected.slug)}` : '';
  function close() { if (busy.current) return; if ((name || phone) && !window.confirm('Descartar as alterações não salvas?')) return; setOpen(false); setFormError(''); }
  async function createStore(event: React.FormEvent) {
    event.preventDefault(); if (busy.current) return; busy.current = true; setSaving(true); setFormError('');
    try {
      const store = await apiClient<{ id: string; name: string }>('/stores', { method: 'POST', tenantId, body: JSON.stringify({ name: name.trim(), slug: slugify(name), phone: phone.trim() }) });
      localStorage.setItem('saas_store_id', store.id); localStorage.setItem('saas_store_name', store.name);
      setOpen(false); setName(''); setPhone(''); await reload();
    } catch (err) { setFormError(err instanceof Error ? err.message : 'Não foi possível cadastrar a loja.'); }
    finally { busy.current = false; setSaving(false); }
  }
  return <div className="space-y-8">
    <div className="flex flex-wrap items-end justify-between gap-4"><div><p className="mb-2 text-xs font-semibold uppercase tracking-[0.18em] text-primary">Visão geral</p><h1 className="text-3xl font-semibold tracking-tight">Olá, {tenantName || 'bem-vindo'}</h1><p className="mt-2 text-sm text-muted-foreground">Tudo que você precisa para organizar seu estabelecimento em um só lugar.</p></div>{can(Permissions.STORE_CREATE) && <Button variant="outline" onClick={() => setOpen(true)} className="gap-2"><Plus className="h-4 w-4" />Nova Loja</Button>}</div>
    {loading && <p className="text-sm text-muted-foreground">Carregando seu painel...</p>}
    {error && <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">{error} <button className="underline" onClick={() => void reload()}>Tentar novamente</button></div>}
    {!loading && !error && <>
      <section className="grid gap-5 lg:grid-cols-[1.6fr_1fr]">
        <Card className="overflow-hidden"><CardContent className="p-6 sm:p-8"><div className="flex items-start gap-4"><span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-primary/10 text-primary"><Store className="h-6 w-6" /></span><div className="min-w-0"><p className="text-sm text-muted-foreground">Você está trabalhando em</p><h2 className="mt-1 text-2xl font-semibold tracking-tight">{selected?.name || 'Selecione uma loja'}</h2><p className="mt-2 text-sm text-muted-foreground">Os preços e a disponibilidade do cardápio são exibidos para esta unidade.</p></div></div>{catalogEnabled && can(Permissions.CATALOG_VIEW) && <Link href="/catalog/products" className="mt-7 inline-flex items-center gap-2 text-sm font-semibold text-primary hover:underline">Acessar produtos <ArrowRight className="h-4 w-4" /></Link>}{catalogEnabled && storefrontUrl && <a href={storefrontUrl} target="_blank" rel="noreferrer" className="ml-5 inline-flex text-sm font-semibold text-primary hover:underline">Visualizar cardápio ↗</a>}</CardContent></Card>
        <Card><CardContent className="p-6 sm:p-8"><div className="flex items-center justify-between"><span className="grid h-11 w-11 place-items-center rounded-xl bg-muted text-foreground"><Building2 className="h-5 w-5" /></span><span className="rounded-full bg-primary/10 px-3 py-1 text-xs font-semibold text-primary">{stores.length} {stores.length === 1 ? 'unidade' : 'unidades'}</span></div><h2 className="mt-5 text-lg font-semibold">Suas lojas</h2><p className="mt-2 text-sm leading-6 text-muted-foreground">Alterne entre unidades pelo seletor no topo ou escolha uma loja abaixo.</p></CardContent></Card>
      </section>
      <section><div className="mb-4 flex flex-wrap items-end justify-between gap-3"><div><h2 className="text-lg font-semibold">Unidades</h2><p className="mt-1 text-sm text-muted-foreground">Selecione a loja que deseja gerenciar.</p></div></div><div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{stores.map(store => <button type="button" key={store.id} onClick={() => changeStore(store.id)} className={`flex min-h-20 items-center gap-4 rounded-xl border bg-card p-4 text-left transition-colors hover:border-primary/50 ${store.id === storeId ? 'border-primary/60 ring-1 ring-primary/20' : 'border-border'}`}><span className="grid h-10 w-10 place-items-center rounded-lg bg-muted"><Store className="h-5 w-5 text-muted-foreground" /></span><span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{store.name}</span><span className="mt-1 block text-xs text-muted-foreground">{store.id === storeId ? 'Loja selecionada' : 'Clique para selecionar'}</span></span>{store.id === storeId && <span className="h-2 w-2 rounded-full bg-primary" />}</button>)}</div></section>
      {catalogEnabled && can(Permissions.CATALOG_VIEW) && <section><h2 className="mb-4 text-lg font-semibold">Acesso rápido</h2><Link href="/catalog/products" className="group flex items-center gap-4 rounded-xl border border-border bg-card p-5 transition-colors hover:border-primary/50"><span className="grid h-11 w-11 place-items-center rounded-xl bg-primary/10 text-primary"><Package className="h-5 w-5" /></span><span className="flex-1"><span className="block text-sm font-semibold">Organizar o cardápio</span><span className="mt-1 block text-sm text-muted-foreground">Produtos, categorias e complementos.</span></span><ArrowRight className="h-4 w-4 text-muted-foreground group-hover:text-primary" /></Link></section>}
    </>}
    <ModalForm open={open} onOpenChange={value => { if (!value) close(); }} title="Nova loja" description="Adicione uma unidade à sua empresa." submitLabel="Criar Loja" isLoading={saving} onSubmit={createStore}>
      {formError && <p role="alert" className="text-sm text-destructive">{formError}</p>}
      <div><Label htmlFor="modalStoreName" required>Nome da loja</Label><Input id="modalStoreName" required minLength={2} value={name} onChange={event => setName(event.target.value)} placeholder="Ex.: Unidade Centro" /></div>
      <div><Label htmlFor="modalStorePhone" required>Telefone ou WhatsApp</Label><Input id="modalStorePhone" required minLength={8} value={phone} onChange={event => setPhone(event.target.value)} placeholder="(11) 99999-9999" /></div>
    </ModalForm>
  </div>;
}
