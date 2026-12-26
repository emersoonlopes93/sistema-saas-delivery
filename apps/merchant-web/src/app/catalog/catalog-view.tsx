'use client';

import * as React from 'react';
import Link from 'next/link';
import { Button, Card, CardContent, Input, Label, ModalForm } from '@saas/ui';
import { Permissions } from '@saas/permissions';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import dynamic from 'next/dynamic';
import { apiClient } from '@/lib/api-client';
import { useMerchantQuery } from '@/components/merchant-query-provider';
import { slugify } from '@saas/utils';
import { CatalogManagement } from './management';
import { RemoteSelector } from './remote-selector';
import { CategoriesList, GroupsList, PageHeading, ProductsList, type Category, type Product, type Group } from './catalog-lists';
import { ModifierGroupModal, type EditableModifierGroupData } from '@/components/product-editor/modifier-group-modal';

const ProductEditorModal = dynamic(() => import('@/components/product-editor/product-editor-modal').then(module => module.ProductEditorModal), { loading: () => <p role="status">Carregando editor...</p> });

type List<T> = { items: T[]; total: number };
type Variant = { id: string; name: string; availability: { available: boolean; price_override_cents: number | null } | null };
type LabelOption = { id: string; name: string; tone: string; active: boolean };
type FormKind = 'category' | 'product' | 'variant' | 'group' | 'option' | 'association' | 'availability' | 'image' | 'labels';
const selectClass = 'w-full rounded-md border border-input bg-background px-3 py-2 text-foreground';
export function CatalogView({
  section,
  initialProductModal,
}: {
  section: 'products' | 'categories' | 'modifiers';
  initialProductModal?: { mode: 'new' } | { mode: 'edit'; productId: string };
}) {
  const { tenantId, storeId, stores, userId, catalogEnabled, assistedEdit, loading: contextLoading, error: contextError, can } = useMerchantAdmin();
  const activeStore = stores.find(s => s.id === storeId);
  const [productEditorModal, setProductEditorModal] = React.useState<{ open: boolean; productId?: string }>(() =>
    initialProductModal
      ? { open: true, productId: initialProductModal.mode === 'edit' ? initialProductModal.productId : undefined }
      : { open: false },
  );
  const [availableLabels, setAvailableLabels] = React.useState<LabelOption[]>([]);
  const [selectedLabelIds, setSelectedLabelIds] = React.useState<string[]>([]);
  const isAssistedEdit = Boolean(assistedEdit && assistedEdit.approvedByTenantUserId != null);
  const [managedProduct, setManagedProduct] = React.useState<Product | null>(null);
  const [managedGroup, setManagedGroup] = React.useState<Group | null>(null);
  const [groupModal, setGroupModal] = React.useState<{
    open: boolean;
    group: EditableModifierGroupData | null;
  }>({ open: false, group: null });
  const [categorySearch, setCategorySearch] = React.useState('');
  const [categoryActive, setCategoryActive] = React.useState('');
  const [categoryOffset, setCategoryOffset] = React.useState(0);
  const [groupOffset, setGroupOffset] = React.useState(0);
  const [kind, setKind] = React.useState<FormKind | null>(null);
  const [modalStore, setModalStore] = React.useState('');
  const [modalProductName, setModalProductName] = React.useState('');
  const [modalGroupName, setModalGroupName] = React.useState('');
  const [editId, setEditId] = React.useState<string | null>(null);
  const [editUpdatedAt, setEditUpdatedAt] = React.useState<string | null>(null);
  const submitKeyRef = React.useRef<string>('');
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
  const [saving, setSaving] = React.useState(false);
  const savingRef = React.useRef(false);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const [search, setSearch] = React.useState('');
  const [filterStatus, setFilterStatus] = React.useState('');
  const [filterCategory, setFilterCategory] = React.useState('');
  const [filterAvailability, setFilterAvailability] = React.useState('');
  const [offset, setOffset] = React.useState(0);
  React.useEffect(() => { const id = managedProduct ? 'product-management' : managedGroup ? 'group-management' : ''; if (id) document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, [managedProduct, managedGroup]);

  const endpoint = section === 'categories'
    ? `/catalog/categories?${new URLSearchParams({ limit: '20', offset: String(categoryOffset), ...(categorySearch ? { search: categorySearch } : {}), ...(categoryActive ? { active: categoryActive } : {}) })}`
    : section === 'products'
      ? `/catalog/products?${new URLSearchParams({ limit: '20', offset: String(offset), ...(search ? { search } : {}), ...(filterStatus ? { status: filterStatus } : {}), ...(filterCategory ? { categoryId: filterCategory } : {}), ...(filterAvailability ? { availability: filterAvailability } : {}) })}`
      : '/catalog/modifier-groups/overview';
  const query = useMerchantQuery<List<Category | Product | Group>>(endpoint, !contextLoading && catalogEnabled && can(Permissions.CATALOG_VIEW) && !!storeId);
  const categoryResults = section === 'categories' ? (query.data?.items ?? []) as Category[] : [];
  const products = section === 'products' ? (query.data?.items ?? []) as Product[] : [];
  const allGroups = section === 'modifiers' ? (query.data?.items ?? []) as Group[] : [];
  const groups = allGroups.slice(groupOffset, groupOffset + 20);
  const categoryTotal = query.data?.total ?? 0;
  const productTotal = categoryTotal;
  const groupTotal = section === 'modifiers' ? allGroups.length : categoryTotal;
  const loading = query.isLoading;
  const loadedStoreId = query.isSuccess ? storeId : '';
  const dataRevision = query.dataUpdatedAt;
  const load = async () => { await query.refetch(); };
  React.useEffect(() => { if (query.error) setError(query.error.message); }, [query.error]);
  React.useEffect(() => { setManagedProduct(null); setManagedGroup(null); }, [storeId]);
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
  React.useEffect(() => {
    if (kind !== 'labels' || !productId) return;
    let current = true;
    setAvailableLabels([]);
    setSelectedLabelIds([]);
    Promise.all([
      apiClient<{ items: LabelOption[] }>('/catalog/labels?activeOnly=true'),
      apiClient<{ items: { id: string }[] }>(`/catalog/labels/products/${productId}`),
    ])
      .then(([allLabels, prodLabels]) => {
        if (!current) return;
        setAvailableLabels(allLabels.items ?? []);
        setSelectedLabelIds((prodLabels.items ?? []).map(item => item.id));
      })
      .catch(err => {
        if (current) setError(err instanceof Error ? err.message : 'Falha ao carregar etiquetas');
      });
    return () => { current = false; };
  }, [kind, productId]);
  async function removeImage() {
    if (!productId || saving || !window.confirm('Remover a imagem deste produto?')) return;
    setSaving(true); setError('');
    try {
      if (modalStore !== storeId) throw new Error('A loja ativa mudou. Feche o formulário e abra novamente para continuar.');
      const result = await apiClient<{ cleanupPending: boolean; updated_at?: string }>(`/catalog/products/${productId}/image`, {
        method: 'DELETE',
        headers: {
          ...(submitKeyRef.current ? { 'x-idempotency-key': submitKeyRef.current } : {}),
          ...(editUpdatedAt ? { 'x-expected-updated-at': editUpdatedAt } : {}),
        },
      });
      if (result.updated_at) setEditUpdatedAt(result.updated_at);
      setCurrentImage(''); setFile(null); setImageRevision(value => value + 1); setNotice(result.cleanupPending ? 'Imagem removida; limpeza do arquivo pendente.' : 'Imagem removida.'); setKind(null); await load();
    } catch (err) { setError(err instanceof Error ? err.message : 'Falha ao remover imagem'); }
    finally { setSaving(false); }
  }

  function open(type: FormKind, existing?: Category | Product | Group) {
    const editing = (type === 'category' && !!existing && 'slug' in existing) || (type === 'product' && !!existing && 'category_id' in existing);
    setKind(type); setModalStore(storeId); setEditId(editing ? existing!.id : null);
    setEditUpdatedAt(existing && 'updated_at' in existing ? (existing.updated_at ?? null) : null);
    submitKeyRef.current = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : '';
    setName(editing ? existing!.name : '');
    setDescription(editing ? existing!.description ?? '' : ''); setPosition(editing ? existing!.position : 0);
    setCategoryId(editing && existing && 'category_id' in existing ? existing.category_id : '');
    setStatus(editing && existing && 'status' in existing ? existing.status : 'draft');
    setActive(editing && existing && 'active' in existing ? existing.active : true);
    setProductId(!editing && existing && 'category_id' in existing ? existing.id : '');
    setModalProductName(!editing && existing && 'category_id' in existing ? existing.name : '');
    setGroupId(!editing && existing && 'min_quantity' in existing ? existing.id : ''); setModalGroupName(!editing && existing && 'min_quantity' in existing ? existing.name : ''); setPrice(''); setMin('0'); setMax('1'); setFree('0'); setPerOption('1'); setError(''); setNotice('');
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
      if (modalStore !== storeId) throw new Error('A loja ativa mudou. Feche o formulário e abra novamente para continuar.');
      const cents = () => {
        if (!/^\d+(?:[.,]\d{1,2})?$/.test(price)) throw new Error('Informe um preço válido com até duas casas decimais.');
        const [whole, decimal = ''] = price.replace(',', '.').split('.');
        const value = Number(whole) * 100 + Number(decimal.padEnd(2, '0'));
        if (!Number.isSafeInteger(value) || value > 100_000_000) throw new Error('Preço fora do limite permitido.');
        return value;
      };
      let endpoint = ''; let payload: Record<string, unknown> = {}; let method = 'POST';
      if (kind === 'category') { endpoint = editId ? `/catalog/categories/${editId}` : '/catalog/categories'; payload = { name: name.trim(), slug: slugify(name), description: description || null, position, active, ...(editId && editUpdatedAt ? { expectedUpdatedAt: editUpdatedAt } : {}) }; }
      if (kind === 'product') { endpoint = editId ? `/catalog/products/${editId}` : '/catalog/products'; payload = { name: name.trim(), category_id: categoryId, description: description || null, status, position, ...(editId && editUpdatedAt ? { expectedUpdatedAt: editUpdatedAt } : {}) }; }
      if (kind === 'variant') { endpoint = `/catalog/products/${productId}/variants`; payload = { name: name.trim(), price_cents: cents(), active: true, position: 0 }; }
      if (kind === 'group') { endpoint = '/catalog/modifier-groups'; payload = { name: name.trim(), min_quantity: Number(min), max_quantity: Number(max), free_quantity: Number(free), max_per_option: Number(perOption), active: true, position: 0 }; }
      if (kind === 'option') { endpoint = `/catalog/modifier-groups/${groupId}/options`; payload = { name: name.trim(), price_cents: cents(), active: true, position: 0 }; }
      if (kind === 'association') { endpoint = `/catalog/products/${productId}/modifier-groups/${groupId}`; }
      if (kind === 'labels') { endpoint = `/catalog/labels/products/${productId}`; method = 'PUT'; payload = { labelIds: selectedLabelIds }; }
      if (kind === 'availability') { endpoint = `/catalog/products/${productId}/variants/${variantId}/availability`; method = 'PUT'; payload = { available, price_override_cents: price ? cents() : null }; }
      if (kind === 'image') {
        if (!file) throw new Error('Escolha uma imagem.');
        const body = new FormData(); body.append('image', file);
        const result = await apiClient<{ cleanupPending: boolean }>(`/catalog/products/${productId}/image`, {
          method: 'POST', body,
          headers: {
            ...(submitKeyRef.current ? { 'x-idempotency-key': submitKeyRef.current } : {}),
            ...(editUpdatedAt ? { 'x-expected-updated-at': editUpdatedAt } : {}),
          },
        });
        submitKeyRef.current = '';
        setKind(null); setImageRevision(value => value + 1); setNotice(result.cleanupPending ? 'Imagem salva; a limpeza da imagem anterior está pendente.' : 'Imagem salva.'); await load(); return;
      }
      if (editId) method = 'PUT';
      await apiClient(endpoint, {
        method,
        body: JSON.stringify(payload),
        headers: submitKeyRef.current ? { 'x-idempotency-key': submitKeyRef.current } : undefined,
      });
      submitKeyRef.current = '';
      setKind(null); setNotice('Alteração salva.'); await load();
    } catch (err) { setError(err instanceof Error ? err.message : 'Falha ao salvar'); }
    finally { savingRef.current = false; setSaving(false); }
  }
  const copyBusy = React.useRef(false);
  const copyEpoch = React.useRef(0);
  React.useEffect(() => { copyEpoch.current++; }, [tenantId, storeId]);
  const copyRequests = React.useRef(new Map<string, string>());
  async function duplicateProduct(item: Product) {
    if (copyBusy.current) return;
    copyBusy.current = true;
    const context = storeId;
    const epoch = copyEpoch.current;
    const requestKey = `${tenantId}:${storeId}:${item.id}`;
    const requestId = copyRequests.current.get(requestKey) ?? crypto.randomUUID();
    copyRequests.current.set(requestKey, requestId);
    try {
      const result = await apiClient<{ id: string }>(`/catalog/products/${item.id}/duplicate`, { tenantId, storeId, method: 'POST', body: JSON.stringify({ requestId }) });
      if (copyEpoch.current !== epoch || localStorage.getItem('saas_store_id') !== context) return;
      copyRequests.current.delete(requestKey);
      await load();
      if (copyEpoch.current !== epoch) return;
      setProductEditorModal({ open: true, productId: result.id });
    } catch (err) { if (copyEpoch.current === epoch) setError(err instanceof Error ? err.message : 'Não foi possível duplicar o produto.'); }
    finally { copyBusy.current = false; }
  }
  const titles: Record<FormKind, string> = { category: 'Categoria', product: 'Produto', variant: 'Variação', group: 'Grupo de complementos', option: 'Complemento', association: 'Associar grupo ao produto', availability: 'Disponibilidade na loja', image: 'Imagem do produto', labels: 'Etiquetas comerciais' };
  async function toggleCategory(item: Category) {
    setError('');
    try { await apiClient(`/catalog/categories/${item.id}`, { method: 'PUT', body: JSON.stringify({ name: item.name, slug: item.slug, description: item.description, position: item.position, active: !item.active }) }); setNotice('Categoria atualizada.'); await load(); }
    catch (err) { setError(err instanceof Error ? err.message : 'Não foi possível atualizar a categoria.'); }
  }
  async function toggleProduct(item: Product) {
    setError('');
    try { await apiClient(`/catalog/products/${item.id}`, { method: 'PUT', body: JSON.stringify({ name: item.name, category_id: item.category_id, description: item.description, position: item.position, status: item.status === 'active' ? 'inactive' : 'active' }) }); setNotice('Produto atualizado.'); await load(); }
    catch (err) { setError(err instanceof Error ? err.message : 'Não foi possível atualizar o produto.'); }
  }
  const canCreate = can(Permissions.CATALOG_CREATE);
  const canUpdate = can(Permissions.CATALOG_UPDATE);
  const canModifiers = can(Permissions.CATALOG_MANAGE_MODIFIERS);
  const canCommercial = can(Permissions.CATALOG_COMMERCIAL_MANAGE);
  const labels = { products: ['Produtos', 'Gerencie os itens e preços disponíveis para suas lojas.'], categories: ['Categorias', 'Organize os produtos para facilitar a navegação no cardápio.'], modifiers: ['Complementos', 'Configure grupos de escolhas para seus produtos.'] } as const;
  const primary = !contextLoading && catalogEnabled && can(Permissions.CATALOG_VIEW) && !!storeId ? (section === 'products' ? (canCreate ? () => setProductEditorModal({ open: true }) : undefined) : section === 'categories' ? (canCreate ? () => open('category') : undefined) : (canModifiers ? () => setGroupModal({ open: true, group: null }) : undefined)) : undefined;
  return <div className="space-y-6">
    <PageHeading eyebrow="Cardápio" title={labels[section][0]} description={labels[section][1]} action={primary} actionLabel={section === 'products' ? 'Novo produto' : section === 'categories' ? 'Nova categoria' : 'Novo grupo'} />
    {section==='modifiers'&&canModifiers&&!assistedEdit&&<Link className="inline-flex min-h-10 items-center rounded-lg border border-border px-3 text-sm font-medium" href="/catalog/organize?section=groups">Organizar complementos</Link>}
    {(error || contextError) && !kind && <p role="alert" className="rounded-xl border border-destructive/20 bg-destructive/5 p-4 text-sm text-destructive">{error || contextError}</p>}
    {notice && <p role="status" className="text-sm text-primary">{notice}</p>}
    {contextLoading && <p className="text-sm text-muted-foreground">Carregando catálogo...</p>}
    {!contextLoading && !catalogEnabled && <p role="status" className="rounded-xl border border-border bg-card p-6 text-sm text-muted-foreground">O módulo de catálogo não está disponível para esta empresa.</p>}
    {!contextLoading && catalogEnabled && !can(Permissions.CATALOG_VIEW) && <p role="alert" className="rounded-xl border border-border bg-card p-6 text-sm">Você não tem permissão para consultar o catálogo.</p>}
    {!contextLoading && catalogEnabled && can(Permissions.CATALOG_VIEW) && !storeId && <p role="alert" className="rounded-xl border border-border bg-card p-6 text-sm">Selecione uma loja para continuar.</p>}
    {!contextLoading && catalogEnabled && can(Permissions.CATALOG_VIEW) && !!storeId && (loading || (!error && loadedStoreId !== storeId)) && <p className="text-sm text-muted-foreground">Carregando catálogo...</p>}
    {!contextLoading && catalogEnabled && can(Permissions.CATALOG_VIEW) && !!storeId && !loading && loadedStoreId === storeId && <>
      {section === 'categories' && <CategoriesList items={categoryResults} total={categoryTotal} offset={categoryOffset} onOffset={setCategoryOffset} search={categorySearch} onSearch={value => { setCategoryOffset(0); setCategorySearch(value); }} active={categoryActive} onActive={value => { setCategoryOffset(0); setCategoryActive(value); }} actions={item => canUpdate ? [{ label: 'Editar categoria', run: () => open('category', item) }, ...(!isAssistedEdit ? [{ label: item.active ? 'Desativar categoria' : 'Ativar categoria', run: () => void toggleCategory(item) }] : [])] : []} />}
      {section === 'products' && <ProductsList items={products} total={productTotal} offset={offset} onOffset={setOffset} search={search} onSearch={value => { setOffset(0); setSearch(value); }} status={filterStatus} onStatus={value => { setOffset(0); setFilterStatus(value); }} category={filterCategory} onCategory={value => { setOffset(0); setFilterCategory(value); }} availability={filterAvailability} onAvailability={value => { setOffset(0); setFilterAvailability(value); }} revision={dataRevision} storeId={storeId} imageRevision={imageRevision} actions={item => [
        ...(canCreate && canModifiers && canCommercial && !isAssistedEdit ? [{ label: 'Duplicar produto', run: () => void duplicateProduct(item) }] : []),
        ...(canUpdate ? [{ label: 'Editar produto', run: () => setProductEditorModal({ open: true, productId: item.id }) }] : []),
        { label: item.sales_mode === 'single' ? 'Preço e complementos' : 'Opções e complementos', run: () => { if (item.sales_mode === 'single' && canUpdate) setProductEditorModal({ open: true, productId: item.id }); else { setManagedProduct(item); setManagedGroup(null); } } },
        ...(canCreate && item.sales_mode !== 'single' ? [{ label: 'Adicionar opção', run: () => open('variant', item) }] : []),
        ...(canModifiers && !isAssistedEdit ? [{ label: 'Associar complementos', run: () => open('association', item) }] : []),
        ...(canCommercial && !isAssistedEdit ? [{ label: 'Etiquetas comerciais', run: () => open('labels', item) }] : []),
        ...(canUpdate ? [{ label: 'Gerenciar imagem', run: () => open('image', item) }, ...(!isAssistedEdit ? [{ label: 'Disponibilidade na loja', run: () => open('availability', item) }, { label: item.status === 'active' ? 'Desativar produto' : 'Ativar produto', run: () => void toggleProduct(item) }] : [])] : []),
      ]} />}
      {section === 'modifiers' && <GroupsList items={groups} total={groupTotal} offset={groupOffset} onOffset={setGroupOffset} revision={dataRevision} canManage={canModifiers && !isAssistedEdit} tenantId={tenantId} storeId={storeId} onChanged={load} actions={item => [
        ...(canModifiers ? [{ label: 'Editar grupo e opções', run: () => setGroupModal({ open: true, group: item as EditableModifierGroupData }) }] : []),
      ]} />}
      {section === 'products' && managedProduct && <Card id="product-management"><CardContent className="space-y-4 p-5 sm:p-6"><div className="flex flex-wrap items-start justify-between gap-4"><div><p className="text-xs font-semibold uppercase tracking-widest text-primary">Produto</p><h2 className="mt-1 text-xl font-semibold">{managedProduct.name}</h2><p className="mt-1 text-sm text-muted-foreground">Configure opções e grupos para este produto.</p></div><div className="flex flex-wrap gap-2">{canCreate && managedProduct.sales_mode !== 'single' && <Button variant="outline" size="sm" onClick={() => open('variant', managedProduct)}>Adicionar opção</Button>}{canModifiers && <Button variant="outline" size="sm" onClick={() => open('association', managedProduct)}>Associar grupo</Button>}<Button variant="ghost" size="sm" onClick={() => setManagedProduct(null)}>Fechar</Button></div></div><CatalogManagement key={storeId + managedProduct.id} mode="product" productId={managedProduct.id} canEdit={canUpdate} canManageLinks={canModifiers} onChanged={load} revision={dataRevision} /></CardContent></Card>}
      {section === 'modifiers' && managedGroup && <Card id="group-management"><CardContent className="space-y-4 p-5 sm:p-6"><div className="flex flex-wrap items-start justify-between gap-4"><div><p className="text-xs font-semibold uppercase tracking-widest text-primary">Grupo de complementos</p><h2 className="mt-1 text-xl font-semibold">{managedGroup.name}</h2><p className="mt-1 text-sm text-muted-foreground">Organize as opções disponíveis neste grupo.</p></div><div className="flex gap-2">{canModifiers && <Button variant="outline" size="sm" onClick={() => setGroupModal({ open: true, group: managedGroup as EditableModifierGroupData })}>Editar grupo e opções</Button>}<Button variant="ghost" size="sm" onClick={() => setManagedGroup(null)}>Fechar</Button></div></div><CatalogManagement key={storeId + managedGroup.id} mode="group" groupId={managedGroup.id} canEdit={canModifiers} onChanged={load} revision={dataRevision} /></CardContent></Card>}
    </>}
    <ModalForm open={kind !== null} onOpenChange={openState => { if (!openState) close(); }} title={kind ? (kind === 'labels' ? 'Etiquetas comerciais' : `${editId ? 'Editar' : 'Adicionar'} ${titles[kind]}`) : ''} description={kind === 'product' ? 'Preencha as informações básicas. Depois de salvar, configure tamanhos, complementos e imagem nas ações do produto.' : undefined} maxWidth={kind === 'product' ? 'xl' : 'md'} isLoading={saving} onSubmit={save}>
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {kind === 'product' && <div><p className="text-sm font-semibold">Informações básicas</p><p className="mt-1 text-xs text-muted-foreground">Identifique o produto para sua equipe e seus clientes.</p></div>}
      {kind !== 'association' && kind !== 'availability' && kind !== 'image' && kind !== 'labels' && <div><Label htmlFor="catalog-name" required>Nome</Label><Input id="catalog-name" value={name} onChange={e => setName(e.target.value)} required minLength={2} maxLength={120} /></div>}
      {(kind === 'category' || kind === 'product') && <div><Label htmlFor="catalog-description">Descrição</Label><Input id="catalog-description" value={description} onChange={e => setDescription(e.target.value)} /></div>}
      {(kind === 'category' || kind === 'product') && <div><Label htmlFor="catalog-position">Ordem</Label><Input id="catalog-position" type="number" min="0" max="1000000" value={position} onChange={e => setPosition(Number(e.target.value))} /></div>}
      {kind === 'category' && <label className="flex gap-2"><input type="checkbox" checked={active} disabled={isAssistedEdit && !!editId} onChange={e => setActive(e.target.checked)} /> Categoria ativa {isAssistedEdit && !!editId ? '(alteração restrita ao lojista)' : ''}</label>}
      {kind === 'product' && <><div className="border-t border-border pt-4"><p className="text-sm font-semibold">Organização e publicação</p><p className="mt-1 text-xs text-muted-foreground">Escolha a categoria e a situação inicial do produto.</p></div><RemoteSelector id="category" label="Categoria" endpoint="categories" value={categoryId} onChange={setCategoryId} required /><Label htmlFor="status">Situação</Label><select id="status" className={selectClass} value={status} disabled={isAssistedEdit} onChange={e => setStatus(e.target.value as Product['status'])}><option value="draft">Rascunho</option><option value="active">Ativo</option><option value="inactive">Inativo</option><option value="archived">Arquivado</option></select></>}
      {(kind === 'variant' || kind === 'association' || kind === 'availability' || kind === 'image' || kind === 'labels') && (modalProductName ? <p className="rounded-lg bg-muted p-3 text-sm">Produto: <strong>{modalProductName}</strong></p> : <RemoteSelector id="product" label="Produto" endpoint="products" value={productId} onChange={id => { setProductId(id); setVariantId(''); setVariantOffset(0); }} required />)}
      {kind === 'labels' && (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">Selecione até 5 etiquetas ativas para destacar este produto nas vitrines e cardápio.</p>
          {availableLabels.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">Nenhuma etiqueta ativa cadastrada. Crie etiquetas na tela de Vitrines e destaques.</p>
          ) : (
            <div className="space-y-1.5">
              {availableLabels.map(lbl => {
                const checked = selectedLabelIds.includes(lbl.id);
                return (
                  <label key={lbl.id} className="flex items-center justify-between gap-2 rounded-lg border border-border px-3 py-2 text-sm hover:bg-muted/40">
                    <span className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!checked && selectedLabelIds.length >= 5}
                        onChange={e => {
                          setSelectedLabelIds(prev => e.target.checked ? [...prev, lbl.id].slice(0, 5) : prev.filter(id => id !== lbl.id));
                        }}
                      />
                      <span>{lbl.name}</span>
                    </span>
                    <span className="text-xs text-muted-foreground">{lbl.tone}</span>
                  </label>
                );
              })}
            </div>
          )}
        </div>
      )}
      {kind === 'availability' && <><Label htmlFor="variant">Variação</Label><select id="variant" className={selectClass} value={variantId} onChange={e => { const selected = variants.find(v => v.id === e.target.value); setVariantId(e.target.value); setAvailable(selected?.availability?.available ?? true); const override = selected?.availability?.price_override_cents; setPrice(override == null ? '' : (override / 100).toFixed(2).replace('.', ',')); }} required><option value="">Selecione</option>{variants.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}</select><label className="flex gap-2"><input type="checkbox" checked={available} onChange={e => setAvailable(e.target.checked)} /> Disponível nesta loja</label><Label htmlFor="override">Preço específico em reais (opcional)</Label><Input id="override" inputMode="decimal" value={price} onChange={e => setPrice(e.target.value)} placeholder="Usar preço da variação" /></>}
      {kind === 'image' && <>{currentImage && <><p>Imagem atual</p><img src={currentImage} alt="Imagem atual do produto" className="max-h-48 rounded-md object-contain" /><Button type="button" variant="outline" onClick={removeImage} disabled={saving}>Remover imagem</Button></>}<Label htmlFor="image">Imagem PNG, JPEG ou WebP (até 5 MB)</Label><Input id="image" type="file" accept="image/png,image/jpeg,image/webp" onChange={e => setFile(e.target.files?.[0] ?? null)} required />{preview && <img src={preview} alt="Prévia da imagem selecionada" className="max-h-48 rounded-md object-contain" />}</>}
      {kind === 'availability' && productId && <div className="flex flex-wrap gap-2 items-center"><Button type="button" variant="outline" size="sm" disabled={variantOffset === 0} onClick={() => { setVariantId(''); setVariantOffset(Math.max(0, variantOffset - 20)); }}>Variações anteriores</Button><span>{variantTotal ? variantOffset + 1 : 0}–{Math.min(variantOffset + 20, variantTotal)} de {variantTotal}</span><Button type="button" variant="outline" size="sm" disabled={variantOffset + 20 >= variantTotal} onClick={() => { setVariantId(''); setVariantOffset(variantOffset + 20); }}>Próximas variações</Button></div>}
      {(kind === 'option' || kind === 'association') && (modalGroupName ? <p className="rounded-lg bg-muted p-3 text-sm">Grupo: <strong>{modalGroupName}</strong></p> : <RemoteSelector id="group" label="Grupo" endpoint="modifier-groups" value={groupId} onChange={setGroupId} required />)}
      {(kind === 'variant' || kind === 'option') && <div><Label htmlFor="price" required>Preço em reais</Label><Input id="price" inputMode="decimal" value={price} onChange={e => setPrice(e.target.value)} placeholder="0,00" required /></div>}
      {kind === 'group' && <div className="grid grid-cols-2 gap-3">{[['Mínimo', min, setMin], ['Máximo', max, setMax], ['Unidades grátis', free, setFree], ['Máximo por opção', perOption, setPerOption]].map(([label, value, setter]) => <div key={label as string}><Label htmlFor={`group-${label}`}>{label as string}</Label><Input id={`group-${label}`} type="number" min="0" max="100" value={value as string} onChange={e => (setter as (value: string) => void)(e.target.value)} required /></div>)}</div>}
    </ModalForm>
    {section === 'modifiers' && (
      <ModifierGroupModal
        open={groupModal.open}
        onOpenChange={(openState) => {
          if (!openState) setGroupModal({ open: false, group: null });
        }}
        group={groupModal.group}
        onCreated={() => {
          setNotice('Grupo de complementos e opções salvos.');
          void load();
        }}
      />
    )}
    {section === 'products' && storeId && productEditorModal.open && (
      <ProductEditorModal
        open={productEditorModal.open}
        onOpenChange={openState => {
          if (!openState) setProductEditorModal({ open: false });
        }}
        tenantId={tenantId}
        storeId={storeId}
        storeName={activeStore?.name || 'Loja selecionada'}
        productId={productEditorModal.productId}
        userId={userId}
        isAssistedEdit={isAssistedEdit}
        onSaved={(msg) => {
          if (msg) setNotice(msg);
          return load();
        }}
      />
    )}
  </div>;
}
