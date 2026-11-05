'use client';

import * as React from 'react';
import Link from 'next/link';
import { Button, Card, CardContent, CardHeader, CardTitle, Input, Label, ModalForm } from '@saas/ui';
import { ThemeToggle } from '@/components/theme-provider';
import { apiClient } from '@/lib/api-client';
import { slugify } from '@saas/utils';

type Category = { id: string; name: string; slug: string; active: boolean; position: number; description: string | null };
type Product = { id: string; name: string; category_id: string; status: 'draft' | 'active' | 'inactive' | 'archived'; position: number; description: string | null };
type Group = { id: string; name: string; min_quantity: number; max_quantity: number; free_quantity: number; max_per_option: number; active: boolean; position: number };
type List<T> = { items: T[]; total: number };
type Variant = { id: string; name: string };
type FormKind = 'category' | 'product' | 'variant' | 'group' | 'option' | 'association' | 'availability' | 'image';
const selectClass = 'w-full rounded-md border border-input bg-background px-3 py-2 text-foreground';

export default function CatalogPage() {
  const [categories, setCategories] = React.useState<Category[]>([]);
  const [products, setProducts] = React.useState<Product[]>([]);
  const [groups, setGroups] = React.useState<Group[]>([]);
  const [kind, setKind] = React.useState<FormKind | null>(null);
  const [editId, setEditId] = React.useState<string | null>(null);
  const [name, setName] = React.useState('');
  const [categoryId, setCategoryId] = React.useState('');
  const [productId, setProductId] = React.useState('');
  const [groupId, setGroupId] = React.useState('');
  const [variantId, setVariantId] = React.useState('');
  const [variants, setVariants] = React.useState<Variant[]>([]);
  const [available, setAvailable] = React.useState(true);
  const [file, setFile] = React.useState<File | null>(null);
  const [preview, setPreview] = React.useState('');
  const [currentImage, setCurrentImage] = React.useState('');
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
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const [search, setSearch] = React.useState('');

  const load = React.useCallback(async () => {
    setLoading(true); setError('');
    try {
      const [c, p, g] = await Promise.all([
        apiClient<List<Category>>('/catalog/categories'),
        apiClient<List<Product>>('/catalog/products?limit=100'),
        apiClient<List<Group>>('/catalog/modifier-groups'),
      ]);
      setCategories(c.items); setProducts(p.items); setGroups(g.items);
    } catch (err) { setError(err instanceof Error ? err.message : 'Falha ao carregar catálogo'); }
    finally { setLoading(false); }
  }, []);
  React.useEffect(() => { void load(); }, [load]);
  React.useEffect(() => {
    if (kind !== 'availability' || !productId) { setVariants([]); return; }
    let current = true;
    apiClient<List<Variant>>(`/catalog/products/${productId}/variants`).then(result => { if (current) setVariants(result.items); }).catch(err => { if (current) setError(err instanceof Error ? err.message : 'Falha ao carregar variações'); });
    return () => { current = false; };
  }, [kind, productId]);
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
      setCurrentImage(''); setFile(null); setNotice(result.cleanupPending ? 'Imagem removida; limpeza do arquivo pendente.' : 'Imagem removida.'); setKind(null);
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
    setVariantId(''); setAvailable(true); setFile(null);
  }
  function close() {
    if (saving) return;
    if ((name || productId || groupId || file) && !window.confirm('Descartar as alterações não salvas?')) return;
    setKind(null); setError('');
  }
  async function save(event: React.FormEvent) {
    event.preventDefault(); if (saving || !kind) return;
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
        setKind(null); setNotice(result.cleanupPending ? 'Imagem salva; a limpeza da imagem anterior está pendente.' : 'Imagem salva.'); await load(); return;
      }
      if (editId) method = 'PUT';
      await apiClient(endpoint, { method, body: JSON.stringify(payload) });
      setKind(null); setNotice('Alteração salva.'); await load();
    } catch (err) { setError(err instanceof Error ? err.message : 'Falha ao salvar'); }
    finally { setSaving(false); }
  }
  const titles: Record<FormKind, string> = { category: 'Categoria', product: 'Produto', variant: 'Variação', group: 'Grupo de complementos', option: 'Complemento', association: 'Associar grupo ao produto', availability: 'Disponibilidade na loja', image: 'Imagem do produto' };
  const filtered = products.filter(p => p.name.toLocaleLowerCase('pt-BR').includes(search.toLocaleLowerCase('pt-BR')));
  return <div className="min-h-screen bg-background text-foreground">
    <header className="border-b border-border"><div className="mx-auto max-w-6xl p-4 flex items-center justify-between gap-4"><Link href="/dashboard" className="text-primary hover:underline">Voltar ao painel</Link><ThemeToggle /></div></header>
    <main className="mx-auto max-w-6xl p-4 sm:p-8 space-y-6">
      <div><h1 className="text-2xl font-bold">Catálogo</h1><p className="text-muted-foreground">Gerencie categorias, produtos e complementos da empresa.</p></div>
      {error && !kind && <p role="alert" className="text-destructive">{error}</p>}{notice && <p role="status">{notice}</p>}{loading && <p>Carregando catálogo...</p>}
      {!loading && <div className="grid gap-6 lg:grid-cols-2">
        <Card><CardHeader><CardTitle>Categorias</CardTitle></CardHeader><CardContent className="space-y-3"><Button onClick={() => open('category')}>Adicionar categoria</Button>{categories.length === 0 && <p className="text-muted-foreground">Nenhuma categoria cadastrada.</p>}{categories.map(c => <div key={c.id} className="flex items-center justify-between gap-3 border-b border-border py-2"><span>{c.name} · {c.active ? 'Ativa' : 'Inativa'}</span><Button variant="outline" size="sm" onClick={() => open('category', c)}>Editar</Button></div>)}</CardContent></Card>
        <Card><CardHeader><CardTitle>Produtos</CardTitle></CardHeader><CardContent className="space-y-3"><div className="flex flex-wrap gap-2"><Button onClick={() => open('product')}>Adicionar produto</Button><Button variant="outline" onClick={() => open('variant')}>Adicionar variação</Button><Button variant="outline" onClick={() => open('availability')}>Disponibilidade</Button><Button variant="outline" onClick={() => open('image')}>Imagem</Button></div><Label htmlFor="search">Buscar produto</Label><Input id="search" value={search} onChange={e => setSearch(e.target.value)} />{filtered.length === 0 && <p className="text-muted-foreground">Nenhum produto encontrado.</p>}{filtered.map(p => <div key={p.id} className="flex items-center justify-between gap-3 border-b border-border py-2"><span>{p.name} · {p.status}</span><Button variant="outline" size="sm" onClick={() => open('product', p)}>Editar</Button></div>)}</CardContent></Card>
        <Card className="lg:col-span-2"><CardHeader><CardTitle>Complementos</CardTitle></CardHeader><CardContent className="space-y-3"><div className="flex flex-wrap gap-2"><Button onClick={() => open('group')}>Adicionar grupo</Button><Button variant="outline" onClick={() => open('option')}>Adicionar complemento</Button><Button variant="outline" onClick={() => open('association')}>Associar grupo</Button></div>{groups.length === 0 && <p className="text-muted-foreground">Nenhum grupo cadastrado.</p>}{groups.map(g => <p key={g.id} className="border-b border-border py-2">{g.name}: escolha de {g.min_quantity} até {g.max_quantity}; {g.free_quantity} unidade(s) grátis.</p>)}</CardContent></Card>
      </div>}
    </main>
    <ModalForm open={kind !== null} onOpenChange={openState => { if (!openState) close(); }} title={kind ? `${editId ? 'Editar' : 'Adicionar'} ${titles[kind]}` : ''} isLoading={saving} onSubmit={save}>
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {kind !== 'association' && kind !== 'availability' && kind !== 'image' && <div><Label htmlFor="catalog-name" required>Nome</Label><Input id="catalog-name" value={name} onChange={e => setName(e.target.value)} required minLength={2} maxLength={120} /></div>}
      {(kind === 'category' || kind === 'product') && <div><Label htmlFor="catalog-description">Descrição</Label><Input id="catalog-description" value={description} onChange={e => setDescription(e.target.value)} /></div>}
      {kind === 'category' && <label className="flex gap-2"><input type="checkbox" checked={active} onChange={e => setActive(e.target.checked)} /> Categoria ativa</label>}
      {kind === 'product' && <><Label htmlFor="category">Categoria</Label><select id="category" className={selectClass} value={categoryId} onChange={e => setCategoryId(e.target.value)} required><option value="">Selecione</option>{categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select><Label htmlFor="status">Situação</Label><select id="status" className={selectClass} value={status} onChange={e => setStatus(e.target.value as Product['status'])}><option value="draft">Rascunho</option><option value="active">Ativo</option><option value="inactive">Inativo</option><option value="archived">Arquivado</option></select></>}
      {(kind === 'variant' || kind === 'association' || kind === 'availability' || kind === 'image') && <><Label htmlFor="product">Produto</Label><select id="product" className={selectClass} value={productId} onChange={e => { setProductId(e.target.value); setVariantId(''); }} required><option value="">Selecione</option>{products.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></>}
      {kind === 'availability' && <><Label htmlFor="variant">Variação</Label><select id="variant" className={selectClass} value={variantId} onChange={e => setVariantId(e.target.value)} required><option value="">Selecione</option>{variants.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}</select><label className="flex gap-2"><input type="checkbox" checked={available} onChange={e => setAvailable(e.target.checked)} /> Disponível nesta loja</label><Label htmlFor="override">Preço específico em reais (opcional)</Label><Input id="override" inputMode="decimal" value={price} onChange={e => setPrice(e.target.value)} placeholder="Usar preço da variação" /></>}
      {kind === 'image' && <>{currentImage && <><p>Imagem atual</p><img src={currentImage} alt="Imagem atual do produto" className="max-h-48 rounded-md object-contain" /><Button type="button" variant="outline" onClick={removeImage} disabled={saving}>Remover imagem</Button></>}<Label htmlFor="image">Imagem PNG, JPEG ou WebP (até 5 MB)</Label><Input id="image" type="file" accept="image/png,image/jpeg,image/webp" onChange={e => setFile(e.target.files?.[0] ?? null)} required />{preview && <img src={preview} alt="Prévia da imagem selecionada" className="max-h-48 rounded-md object-contain" />}</>}
      {(kind === 'option' || kind === 'association') && <><Label htmlFor="group">Grupo</Label><select id="group" className={selectClass} value={groupId} onChange={e => setGroupId(e.target.value)} required><option value="">Selecione</option>{groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}</select></>}
      {(kind === 'variant' || kind === 'option') && <div><Label htmlFor="price" required>Preço em reais</Label><Input id="price" inputMode="decimal" value={price} onChange={e => setPrice(e.target.value)} placeholder="0,00" required /></div>}
      {kind === 'group' && <div className="grid grid-cols-2 gap-3">{[['Mínimo', min, setMin], ['Máximo', max, setMax], ['Unidades grátis', free, setFree], ['Máximo por opção', perOption, setPerOption]].map(([label, value, setter]) => <div key={label as string}><Label htmlFor={`group-${label}`}>{label as string}</Label><Input id={`group-${label}`} type="number" min="0" max="100" value={value as string} onChange={e => (setter as (value: string) => void)(e.target.value)} required /></div>)}</div>}
    </ModalForm>
  </div>;
}
