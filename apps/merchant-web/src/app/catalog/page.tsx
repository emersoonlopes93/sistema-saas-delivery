'use client';

import * as React from 'react';
import Link from 'next/link';
import { Button, Card, CardContent, CardHeader, CardTitle, Input, Label, ModalForm } from '@saas/ui';
import { ThemeToggle } from '@/components/theme-provider';
import { apiClient } from '@/lib/api-client';
import { slugify } from '@saas/utils';
import { CatalogManagement } from './management';
import { RemoteSelector } from './remote-selector';

type Category = { id: string; name: string; slug: string; active: boolean; position: number; description: string | null };
type Product = { id: string; name: string; category_id: string; category_name: string; min_price_cents: number | null; max_price_cents: number | null; available_in_store: boolean; status: 'draft' | 'active' | 'inactive' | 'archived'; position: number; description: string | null };
type Group = { id: string; name: string; description: string | null; min_quantity: number; max_quantity: number; free_quantity: number; max_per_option: number; active: boolean; position: number };
type List<T> = { items: T[]; total: number };
type Variant = { id: string; name: string; availability: { available: boolean; price_override_cents: number | null } | null };
type FormKind = 'category' | 'product' | 'variant' | 'group' | 'option' | 'association' | 'availability' | 'image';
const selectClass = 'w-full rounded-md border border-input bg-background px-3 py-2 text-foreground';
const formatPrice = (cents: number) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(cents / 100);

function ProductImage({ id }: { id: string }) {
  const [url, setUrl] = React.useState('');
  React.useEffect(() => { let current = true; apiClient<{ url: string | null }>(`/catalog/products/${id}/image`).then(result => { if (current) setUrl(result.url ?? ''); }).catch(() => { if (current) setUrl(''); }); return () => { current = false; }; }, [id]);
  return url ? <img src={url} alt="Imagem do produto" className="h-12 w-12 rounded-md object-cover" /> : <span aria-label="Sem imagem" className="h-12 w-12 rounded-md bg-muted" />;
}

export default function CatalogPage() {
  const [stores, setStores] = React.useState<{ id: string; name: string }[]>([]);
  const [storeId, setStoreId] = React.useState('');
  const [categoryResults, setCategoryResults] = React.useState<Category[]>([]);
  const [categoryTotal, setCategoryTotal] = React.useState(0);
  const [categorySearch, setCategorySearch] = React.useState('');
  const [categoryActive, setCategoryActive] = React.useState('');
  const [categoryOffset, setCategoryOffset] = React.useState(0);
  const [products, setProducts] = React.useState<Product[]>([]);
  const [groups, setGroups] = React.useState<Group[]>([]);
  const [groupOffset, setGroupOffset] = React.useState(0);
  const [groupTotal, setGroupTotal] = React.useState(0);
  const [kind, setKind] = React.useState<FormKind | null>(null);
  const [editId, setEditId] = React.useState<string | null>(null);
  const [name, setName] = React.useState('');
  const [categoryId, setCategoryId] = React.useState('');
  const [productId, setProductId] = React.useState('');
  const [groupId, setGroupId] = React.useState('');
  const [variantId, setVariantId] = React.useState('');
  const [variants, setVariants] = React.useState<Variant[]>([]);
  const [variantOffset, setVariantOffset] = React.useState(0);
  const [variantTotal, setVariantTotal] = React.useState(0);
  const [available, setAvailable] = React.useState(true);
  const [file, setFile] = React.useState<File | null>(null);
  const [preview, setPreview] = React.useState('');
  const [currentImage, setCurrentImage] = React.useState('');
  const [imageRevision, setImageRevision] = React.useState(0);
  const [price, setPrice] = React.useState('');
  const [min, setMin] = React.useState('0');
  const [max, setMax] = React.useState('1');
  const [free, setFree] = React.useState('0');
  const [perOption, setPerOption] = React.useState('1');
  const [status, setStatus] = React.useState<Product['status']>('draft');
  const [active, setActive] = React.useState(true);
  const [description, setDescription] = React.useState('');
  const [position, setPosition] = React.useState(0);
  const [loading, setLoading] = React.useState(true);
  const [catalogEnabled, setCatalogEnabled] = React.useState<boolean | null>(null);
  const [saving, setSaving] = React.useState(false);
  const savingRef = React.useRef(false);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const [search, setSearch] = React.useState('');
  const [filterStatus, setFilterStatus] = React.useState('');
  const [filterCategory, setFilterCategory] = React.useState('');
  const [filterAvailability, setFilterAvailability] = React.useState('');
  const [offset, setOffset] = React.useState(0);
  const [productTotal, setProductTotal] = React.useState(0);
  const [dataRevision, setDataRevision] = React.useState(0);
  const requestId = React.useRef(0);

  const load = React.useCallback(async () => {
    const current = ++requestId.current; setError('');
    try {
      const [categoryPage, p, g] = await Promise.all([
        apiClient<List<Category>>(`/catalog/categories?${new URLSearchParams({ limit: '20', offset: String(categoryOffset), ...(categorySearch ? { search: categorySearch } : {}), ...(categoryActive ? { active: categoryActive } : {}) })}`),
        apiClient<List<Product>>(`/catalog/products?${new URLSearchParams({ limit: '20', offset: String(offset), ...(search ? { search } : {}), ...(filterStatus ? { status: filterStatus } : {}), ...(filterCategory ? { categoryId: filterCategory } : {}), ...(filterAvailability ? { availability: filterAvailability } : {}) })}`),
        apiClient<List<Group>>(`/catalog/modifier-groups?limit=20&offset=${groupOffset}`),
      ]);
      if (current === requestId.current) { setCategoryResults(categoryPage.items); setCategoryTotal(categoryPage.total); setProducts(p.items); setProductTotal(p.total); setGroups(g.items); setGroupTotal(g.total); setDataRevision(value => value + 1); }
    } catch (err) { if (current === requestId.current) setError(err instanceof Error ? err.message : 'Falha ao carregar catálogo'); }
    finally { if (current === requestId.current) setLoading(false); }
  }, [search, filterStatus, filterCategory, filterAvailability, offset, categorySearch, categoryActive, categoryOffset, groupOffset, storeId]);
  React.useEffect(() => {
    setStoreId(localStorage.getItem('saas_store_id') ?? '');
    apiClient<{ id: string; name: string }[]>('/stores').then(setStores).catch(err => setError(err instanceof Error ? err.message : 'Falha ao consultar lojas'));
  }, []);
  React.useEffect(() => {
    let current = true;
    apiClient<{ activeModules: string[] }>('/entitlements').then(result => { if (current) { const enabled = result.activeModules.includes('catalog'); setCatalogEnabled(enabled); if (!enabled) setLoading(false); } }).catch(err => { if (current) { setCatalogEnabled(false); setError(err instanceof Error ? err.message : 'Falha ao consultar módulos'); setLoading(false); } });
    return () => { current = false; };
  }, []);
  React.useEffect(() => { if (catalogEnabled && storeId) void load(); }, [catalogEnabled, load, storeId]);
  React.useEffect(() => {
    if (kind !== 'availability' || !productId) { setVariants([]); return; }
    let current = true;
    apiClient<List<Variant>>(`/catalog/products/${productId}/variants?limit=20&offset=${variantOffset}`).then(result => { if (current) { setVariants(result.items); setVariantTotal(result.total); } }).catch(err => { if (current) setError(err instanceof Error ? err.message : 'Falha ao carregar variações'); });
    return () => { current = false; };
  }, [kind, productId, variantOffset]);
  React.useEffect(() => {
    if (!file) { setPreview(''); return; }
    const url = URL.createObjectURL(file); setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  React.useEffect(() => {
    setCurrentImage('');
    if (kind !== 'image' || !productId) return;
    let current = true;
    apiClient<{ url: string | null }>(`/catalog/products/${productId}/image`).then(result => { if (current) setCurrentImage(result.url ?? ''); }).catch(err => { if (current) setError(err instanceof Error ? err.message : 'Falha ao carregar imagem'); });
    return () => { current = false; };
  }, [kind, productId]);
  async function removeImage() {
    if (!productId || saving || !window.confirm('Remover a imagem deste produto?')) return;
    setSaving(true); setError('');
    try {
      const result = await apiClient<{ cleanupPending: boolean }>(`/catalog/products/${productId}/image`, { method: 'DELETE' });
      setCurrentImage(''); setFile(null); setImageRevision(value => value + 1); setNotice(result.cleanupPending ? 'Imagem removida; limpeza do arquivo pendente.' : 'Imagem removida.'); setKind(null);
    } catch (err) { setError(err instanceof Error ? err.message : 'Falha ao remover imagem'); }
    finally { setSaving(false); }
  }

  function open(type: FormKind, existing?: Category | Product) {
    setKind(type); setEditId(existing?.id ?? null); setName(existing?.name ?? '');
    setDescription(existing?.description ?? ''); setPosition(existing?.position ?? 0);
    setCategoryId(existing && 'category_id' in existing ? existing.category_id : '');
    setStatus(existing && 'status' in existing ? existing.status : 'draft');
    setActive(existing && 'active' in existing ? existing.active : true);
    setProductId(''); setGroupId(''); setPrice(''); setMin('0'); setMax('1'); setFree('0'); setPerOption('1'); setError(''); setNotice('');
    setVariantId(''); setVariantOffset(0); setAvailable(true); setFile(null);
  }
  function close() {
    if (savingRef.current || saving) return;
    if ((name || productId || groupId || file) && !window.confirm('Descartar as alterações não salvas?')) return;
    setKind(null); setError('');
  }
  async function save(event: React.FormEvent) {
    event.preventDefault(); if (savingRef.current || !kind) return;
    savingRef.current = true;
    setSaving(true); setError('');
    try {
      const cents = () => {
        if (!/^\d+(?:[.,]\d{1,2})?$/.test(price)) throw new Error('Informe um preço válido com até duas casas decimais.');
        const [whole, decimal = ''] = price.replace(',', '.').split('.');
        const value = Number(whole) * 100 + Number(decimal.padEnd(2, '0'));
        if (!Number.isSafeInteger(value) || value > 100_000_000) throw new Error('Preço fora do limite permitido.');
        return value;
      };
      let endpoint = ''; let payload: Record<string, unknown> = {}; let method = 'POST';
      if (kind === 'category') { endpoint = editId ? `/catalog/categories/${editId}` : '/catalog/categories'; payload = { name: name.trim(), slug: slugify(name), description: description || null, position, active }; }
      if (kind === 'product') { endpoint = editId ? `/catalog/products/${editId}` : '/catalog/products'; payload = { name: name.trim(), category_id: categoryId, description: description || null, status, position }; }
      if (kind === 'variant') { endpoint = `/catalog/products/${productId}/variants`; payload = { name: name.trim(), price_cents: cents(), active: true, position: 0 }; }
      if (kind === 'group') { endpoint = '/catalog/modifier-groups'; payload = { name: name.trim(), min_quantity: Number(min), max_quantity: Number(max), free_quantity: Number(free), max_per_option: Number(perOption), active: true, position: 0 }; }
      if (kind === 'option') { endpoint = `/catalog/modifier-groups/${groupId}/options`; payload = { name: name.trim(), price_cents: cents(), active: true, position: 0 }; }
      if (kind === 'association') { endpoint = `/catalog/products/${productId}/modifier-groups/${groupId}`; }
      if (kind === 'availability') { endpoint = `/catalog/products/${productId}/variants/${variantId}/availability`; method = 'PUT'; payload = { available, price_override_cents: price ? cents() : null }; }
      if (kind === 'image') {
        if (!file) throw new Error('Escolha uma imagem.');
        const body = new FormData(); body.append('image', file);
        const result = await apiClient<{ cleanupPending: boolean }>(`/catalog/products/${productId}/image`, { method: 'POST', body });
        setKind(null); setImageRevision(value => value + 1); setNotice(result.cleanupPending ? 'Imagem salva; a limpeza da imagem anterior está pendente.' : 'Imagem salva.'); await load(); return;
      }
      if (editId) method = 'PUT';
      await apiClient(endpoint, { method, body: JSON.stringify(payload) });
      setKind(null); setNotice('Alteração salva.'); await load();
    } catch (err) { setError(err instanceof Error ? err.message : 'Falha ao salvar'); }
    finally { savingRef.current = false; setSaving(false); }
  }
  const titles: Record<FormKind, string> = { category: 'Categoria', product: 'Produto', variant: 'Variação', group: 'Grupo de complementos', option: 'Complemento', association: 'Associar grupo ao produto', availability: 'Disponibilidade na loja', image: 'Imagem do produto' };
  return <div className="min-h-screen bg-background text-foreground">
    <header className="border-b border-border"><div className="mx-auto max-w-6xl p-4 flex items-center justify-between gap-4"><Link href="/dashboard" className="text-primary hover:underline">Voltar ao painel</Link><ThemeToggle /></div></header>
    <main className="mx-auto max-w-6xl p-4 sm:p-8 space-y-6">
      <div><h1 className="text-2xl font-bold">Catálogo</h1><p className="text-muted-foreground">Gerencie categorias, produtos e complementos da empresa.</p></div>
      <div><Label htmlFor="catalog-store">Loja ativa</Label><select id="catalog-store" className={selectClass} value={storeId} onChange={e => { localStorage.setItem('saas_store_id', e.target.value); setStoreId(e.target.value); }}><option value="" disabled>Selecione uma loja</option>{stores.map(store => <option value={store.id} key={store.id}>{store.name}</option>)}</select></div>
      {catalogEnabled && <div><Label htmlFor="filter-availability">Filtrar produtos pela disponibilidade na loja</Label><select id="filter-availability" className={selectClass} value={filterAvailability} onChange={e => { setOffset(0); setFilterAvailability(e.target.value); }}><option value="">Todos</option><option value="available">Com variação disponível</option><option value="unavailable">Sem variação disponível</option></select></div>}
      {error && !kind && <p role="alert" className="text-destructive">{error}</p>}{notice && <p role="status">{notice}</p>}{loading && <p>Carregando catálogo...</p>}
      {catalogEnabled === false && <p role="status">O módulo de catálogo não está disponível para esta empresa.</p>}
      {!loading && catalogEnabled && <div className="grid gap-6 lg:grid-cols-2">
        <Card><CardHeader><CardTitle>Categorias</CardTitle></CardHeader><CardContent className="space-y-3"><Button onClick={() => open('category')}>Adicionar categoria</Button><Label htmlFor="category-search">Buscar categoria</Label><Input id="category-search" value={categorySearch} onChange={e => { setCategoryOffset(0); setCategorySearch(e.target.value); }} /><Label htmlFor="category-active">Situação da categoria</Label><select id="category-active" className={selectClass} value={categoryActive} onChange={e => { setCategoryOffset(0); setCategoryActive(e.target.value); }}><option value="">Todas</option><option value="true">Ativas</option><option value="false">Inativas</option></select>{categoryResults.length === 0 && <p className="text-muted-foreground">Nenhuma categoria encontrada.</p>}{categoryResults.map(c => <div key={c.id} className="flex items-center justify-between gap-3 border-b border-border py-2"><span>{c.name} · {c.active ? 'Ativa' : 'Inativa'} · ordem {c.position}</span><Button variant="outline" size="sm" onClick={() => open('category', c)}>Editar</Button></div>)}<div className="flex items-center gap-2"><Button variant="outline" disabled={categoryOffset === 0} onClick={() => setCategoryOffset(Math.max(0, categoryOffset - 20))}>Anterior</Button><span>{categoryTotal ? categoryOffset + 1 : 0}–{Math.min(categoryOffset + 20, categoryTotal)} de {categoryTotal}</span><Button variant="outline" disabled={categoryOffset + 20 >= categoryTotal} onClick={() => setCategoryOffset(categoryOffset + 20)}>Próxima</Button></div></CardContent></Card>
        <Card><CardHeader><CardTitle>Produtos</CardTitle></CardHeader><CardContent className="space-y-3"><div className="flex flex-wrap gap-2"><Button onClick={() => open('product')}>Adicionar produto</Button><Button variant="outline" onClick={() => open('variant')}>Adicionar variação</Button><Button variant="outline" onClick={() => open('availability')}>Disponibilidade</Button><Button variant="outline" onClick={() => open('image')}>Imagem</Button></div><Label htmlFor="search">Buscar produto</Label><Input id="search" value={search} onChange={e => { setOffset(0); setSearch(e.target.value); }} /><Label htmlFor="filter-status">Situação</Label><select id="filter-status" className={selectClass} value={filterStatus} onChange={e => { setOffset(0); setFilterStatus(e.target.value); }}><option value="">Todas</option><option value="draft">Rascunho</option><option value="active">Ativo</option><option value="inactive">Inativo</option><option value="archived">Arquivado</option></select><RemoteSelector id="filter-category" label="Categoria do filtro" endpoint="categories" value={filterCategory} onChange={id => { setOffset(0); setFilterCategory(id); }} revision={dataRevision} />{products.length === 0 && <p className="text-muted-foreground">Nenhum produto encontrado.</p>}{products.map(p => <div key={p.id} className="flex items-center justify-between gap-3 border-b border-border py-2"><ProductImage key={imageRevision} id={p.id} /><div className="flex-1"><span>{p.name} · {p.status}</span><p className="text-sm text-muted-foreground">{p.category_name} · {p.min_price_cents === null ? 'Sem preço' : p.max_price_cents !== null && p.max_price_cents !== p.min_price_cents ? `${formatPrice(p.min_price_cents)}–${formatPrice(p.max_price_cents)}` : formatPrice(p.min_price_cents)} · {p.available_in_store ? 'Disponível nesta loja' : 'Indisponível nesta loja'}</p></div><Button variant="outline" size="sm" onClick={() => open('product', p)}>Editar</Button></div>)}<div className="flex items-center gap-2"><Button variant="outline" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 20))}>Anterior</Button><span>{productTotal ? offset + 1 : 0}–{Math.min(offset + 20, productTotal)} de {productTotal}</span><Button variant="outline" disabled={offset + 20 >= productTotal} onClick={() => setOffset(offset + 20)}>Próxima</Button></div></CardContent></Card>
        <Card className="lg:col-span-2"><CardHeader><CardTitle>Complementos</CardTitle></CardHeader><CardContent className="space-y-3"><div className="flex flex-wrap gap-2"><Button onClick={() => open('group')}>Adicionar grupo</Button><Button variant="outline" onClick={() => open('option')}>Adicionar complemento</Button><Button variant="outline" onClick={() => open('association')}>Associar grupo</Button></div>{groups.length === 0 && <p className="text-muted-foreground">Nenhum grupo cadastrado.</p>}{groups.map(g => <p key={g.id} className="border-b border-border py-2">{g.name}: escolha de {g.min_quantity} até {g.max_quantity}; {g.free_quantity} unidade(s) grátis.</p>)}<div className="flex items-center gap-2"><Button variant="outline" disabled={groupOffset === 0} onClick={() => setGroupOffset(Math.max(0, groupOffset - 20))}>Grupos anteriores</Button><span>{groupTotal ? groupOffset + 1 : 0}–{Math.min(groupOffset + 20, groupTotal)} de {groupTotal}</span><Button variant="outline" disabled={groupOffset + 20 >= groupTotal} onClick={() => setGroupOffset(groupOffset + 20)}>Próximos grupos</Button></div></CardContent></Card>
      </div>}
      {!loading && catalogEnabled && <CatalogManagement key={storeId} onChanged={load} revision={dataRevision} />}
    </main>
    <ModalForm open={kind !== null} onOpenChange={openState => { if (!openState) close(); }} title={kind ? `${editId ? 'Editar' : 'Adicionar'} ${titles[kind]}` : ''} isLoading={saving} onSubmit={save}>
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {kind !== 'association' && kind !== 'availability' && kind !== 'image' && <div><Label htmlFor="catalog-name" required>Nome</Label><Input id="catalog-name" value={name} onChange={e => setName(e.target.value)} required minLength={2} maxLength={120} /></div>}
      {(kind === 'category' || kind === 'product') && <div><Label htmlFor="catalog-description">Descrição</Label><Input id="catalog-description" value={description} onChange={e => setDescription(e.target.value)} /></div>}
      {(kind === 'category' || kind === 'product') && <div><Label htmlFor="catalog-position">Ordem</Label><Input id="catalog-position" type="number" min="0" max="1000000" value={position} onChange={e => setPosition(Number(e.target.value))} /></div>}
      {kind === 'category' && <label className="flex gap-2"><input type="checkbox" checked={active} onChange={e => setActive(e.target.checked)} /> Categoria ativa</label>}
      {kind === 'product' && <><RemoteSelector id="category" label="Categoria" endpoint="categories" value={categoryId} onChange={setCategoryId} required /><Label htmlFor="status">Situação</Label><select id="status" className={selectClass} value={status} onChange={e => setStatus(e.target.value as Product['status'])}><option value="draft">Rascunho</option><option value="active">Ativo</option><option value="inactive">Inativo</option><option value="archived">Arquivado</option></select></>}
      {(kind === 'variant' || kind === 'association' || kind === 'availability' || kind === 'image') && <RemoteSelector id="product" label="Produto" endpoint="products" value={productId} onChange={id => { setProductId(id); setVariantId(''); setVariantOffset(0); }} required />}
      {kind === 'availability' && <><Label htmlFor="variant">Variação</Label><select id="variant" className={selectClass} value={variantId} onChange={e => { const selected = variants.find(v => v.id === e.target.value); setVariantId(e.target.value); setAvailable(selected?.availability?.available ?? true); const override = selected?.availability?.price_override_cents; setPrice(override == null ? '' : (override / 100).toFixed(2).replace('.', ',')); }} required><option value="">Selecione</option>{variants.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}</select><label className="flex gap-2"><input type="checkbox" checked={available} onChange={e => setAvailable(e.target.checked)} /> Disponível nesta loja</label><Label htmlFor="override">Preço específico em reais (opcional)</Label><Input id="override" inputMode="decimal" value={price} onChange={e => setPrice(e.target.value)} placeholder="Usar preço da variação" /></>}
      {kind === 'image' && <>{currentImage && <><p>Imagem atual</p><img src={currentImage} alt="Imagem atual do produto" className="max-h-48 rounded-md object-contain" /><Button type="button" variant="outline" onClick={removeImage} disabled={saving}>Remover imagem</Button></>}<Label htmlFor="image">Imagem PNG, JPEG ou WebP (até 5 MB)</Label><Input id="image" type="file" accept="image/png,image/jpeg,image/webp" onChange={e => setFile(e.target.files?.[0] ?? null)} required />{preview && <img src={preview} alt="Prévia da imagem selecionada" className="max-h-48 rounded-md object-contain" />}</>}
      {kind === 'availability' && productId && <div className="flex gap-2 items-center"><Button type="button" variant="outline" size="sm" disabled={variantOffset === 0} onClick={() => { setVariantId(''); setVariantOffset(Math.max(0, variantOffset - 20)); }}>Variações anteriores</Button><span>{variantTotal ? variantOffset + 1 : 0}–{Math.min(variantOffset + 20, variantTotal)} de {variantTotal}</span><Button type="button" variant="outline" size="sm" disabled={variantOffset + 20 >= variantTotal} onClick={() => { setVariantId(''); setVariantOffset(variantOffset + 20); }}>Próximas variações</Button></div>}
      {(kind === 'option' || kind === 'association') && <RemoteSelector id="group" label="Grupo" endpoint="modifier-groups" value={groupId} onChange={setGroupId} required />}
      {(kind === 'variant' || kind === 'option') && <div><Label htmlFor="price" required>Preço em reais</Label><Input id="price" inputMode="decimal" value={price} onChange={e => setPrice(e.target.value)} placeholder="0,00" required /></div>}
      {kind === 'group' && <div className="grid grid-cols-2 gap-3">{[['Mínimo', min, setMin], ['Máximo', max, setMax], ['Unidades grátis', free, setFree], ['Máximo por opção', perOption, setPerOption]].map(([label, value, setter]) => <div key={label as string}><Label htmlFor={`group-${label}`}>{label as string}</Label><Input id={`group-${label}`} type="number" min="0" max="100" value={value as string} onChange={e => (setter as (value: string) => void)(e.target.value)} required /></div>)}</div>}
    </ModalForm>
  </div>;
}
