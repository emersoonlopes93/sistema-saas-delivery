'use client';

import * as React from 'react';
import { Button, Card, CardContent, CardHeader, CardTitle, Input, Label, ModalForm } from '@saas/ui';
import { apiClient } from '@/lib/api-client';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { RemoteSelector } from './remote-selector';

type Named = { id: string; name: string; updated_at?: string };
type Variant = Named & { price_cents: number; sku: string | null; position: number; active: boolean; availability: { available: boolean; price_override_cents: number | null } | null };
type Option = Named & { price_cents: number; description: string | null; position: number; active: boolean; max_quantity: number | null };
type Group = Named & { description: string | null; position: number; active: boolean; min_quantity: number; max_quantity: number; free_quantity: number; max_per_option: number };
type Editable = Variant | Option | Group;
type List<T> = { items: T[]; total: number };
const money = (value: number) => (value / 100).toFixed(2).replace('.', ',');

export function CatalogManagement({ onChanged, revision, mode, productId: initialProductId = '', groupId: initialGroupId = '', canEdit = true, canManageLinks = canEdit }: { onChanged: () => Promise<void>; revision: number; mode: 'product' | 'group' | 'maintenance'; productId?: string; groupId?: string; canEdit?: boolean; canManageLinks?: boolean }) {
  const { assistedEdit } = useMerchantAdmin();
  const isAssistedEdit = Boolean(assistedEdit && assistedEdit.approvedByTenantUserId != null);
  const submitKeyRef = React.useRef('');
  const [productId, setProductId] = React.useState(initialProductId);
  const [groupId, setGroupId] = React.useState(initialGroupId);
  const [selectedGroup, setSelectedGroup] = React.useState<Group | null>(null);
  const [variants, setVariants] = React.useState<Variant[]>([]);
  const [options, setOptions] = React.useState<Option[]>([]);
  const [variantOffset, setVariantOffset] = React.useState(0);
  const [variantTotal, setVariantTotal] = React.useState(0);
  const [optionOffset, setOptionOffset] = React.useState(0);
  const [optionTotal, setOptionTotal] = React.useState(0);
  const [links, setLinks] = React.useState<{ group_id: string; name: string }[]>([]);
  const [editing, setEditing] = React.useState<{ type: 'variant' | 'option' | 'group'; value: Editable } | null>(null);
  const [name, setName] = React.useState('');
  const [price, setPrice] = React.useState('');
  const [position, setPosition] = React.useState('0');
  const [active, setActive] = React.useState(true);
  const [maxOption, setMaxOption] = React.useState('');
  const [min, setMin] = React.useState('0');
  const [max, setMax] = React.useState('1');
  const [free, setFree] = React.useState('0');
  const [perOption, setPerOption] = React.useState('1');
  const [busy, setBusy] = React.useState(false);
  const busyRef = React.useRef(false);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const [scanCursor, setScanCursor] = React.useState<{ folderOffset: number; fileOffset: number } | null>(null);
  const [cleanup, setCleanup] = React.useState<{ id: string; state: string; attempts: number; next_attempt_at: string; last_error: string | null }[] | null>(null);
  const productRequest = React.useRef(0);
  const groupRequest = React.useRef(0);

  const refreshProduct = React.useCallback(async (id: string) => {
    const current = ++productRequest.current;
    if (!id) { setVariants([]); setLinks([]); return; }
    const [v, l] = await Promise.all([apiClient<List<Variant>>(`/catalog/products/${id}/variants?limit=20&offset=${variantOffset}`), apiClient<{ items: { group_id: string; name: string }[] }>(`/catalog/products/${id}/modifier-groups`)]);
    if (current === productRequest.current) { setVariants(v.items); setVariantTotal(v.total); setLinks(l.items); }
  }, [variantOffset]);
  const refreshGroup = React.useCallback(async (id: string) => {
    const current = ++groupRequest.current;
    if (!id) { setOptions([]); setSelectedGroup(null); return; }
    const [result, group] = await Promise.all([apiClient<List<Option>>(`/catalog/modifier-groups/${id}/options?limit=20&offset=${optionOffset}`), apiClient<Group>(`/catalog/modifier-groups/${id}`)]);
    if (current === groupRequest.current) { setOptions(result.items); setOptionTotal(result.total); setSelectedGroup(group); }
  }, [optionOffset]);
  React.useEffect(() => { let current = true; refreshProduct(productId).catch(e => { if (current) setError(e.message); }); return () => { current = false; }; }, [productId, refreshProduct, revision]);
  React.useEffect(() => { let current = true; refreshGroup(groupId).catch(e => { if (current) setError(e.message); }); return () => { current = false; }; }, [groupId, refreshGroup, revision]);
  function edit(type: 'variant' | 'option' | 'group', value: Editable) {
    setEditing({ type, value }); setName(value.name); setPosition(String(value.position)); setActive(value.active); setError('');
    submitKeyRef.current = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : '';
    if ('price_cents' in value) setPrice(money(value.price_cents));
    if ('max_quantity' in value && 'price_cents' in value) setMaxOption(value.max_quantity === null ? '' : String(value.max_quantity));
    if ('min_quantity' in value) { setMin(String(value.min_quantity)); setMax(String(value.max_quantity)); setFree(String(value.free_quantity)); setPerOption(String(value.max_per_option)); }
  }
  function close() { if (!busyRef.current && !busy && window.confirm('Descartar as alterações não salvas?')) { setEditing(null); setError(''); } }
  async function save(event: React.FormEvent) {
    event.preventDefault(); if (!editing || busyRef.current) return;
    busyRef.current = true;
    setBusy(true); setError('');
    try {
      const base = { name: name.trim(), position: Number(position), active, ...(editing.value.updated_at ? { expectedUpdatedAt: editing.value.updated_at } : {}) };
      let endpoint = ''; let payload: Record<string, unknown> = base;
      if (editing.type === 'group') {
        const value = editing.value as Group;
        endpoint = `/catalog/modifier-groups/${value.id}`;
        payload = { ...base, description: value.description, min_quantity: Number(min), max_quantity: Number(max), free_quantity: Number(free), max_per_option: Number(perOption) };
      } else {
        if (!/^\d+(?:[.,]\d{1,2})?$/.test(price)) throw new Error('Informe um preço válido com até duas casas decimais.');
        const [whole, fraction = ''] = price.replace(',', '.').split('.');
        const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
        if (!Number.isSafeInteger(cents) || cents > 100_000_000) throw new Error('Preço fora do limite permitido.');
        if (editing.type === 'variant') { const value = editing.value as Variant; endpoint = `/catalog/variants/${value.id}`; payload = { ...base, price_cents: cents, sku: value.sku }; }
        else { const value = editing.value as Option; endpoint = `/catalog/modifier-options/${value.id}`; payload = { ...base, price_cents: cents, description: value.description, max_quantity: maxOption ? Number(maxOption) : null }; }
      }
      await apiClient(endpoint, {
        method: 'PUT',
        body: JSON.stringify(payload),
        headers: submitKeyRef.current ? { 'x-idempotency-key': submitKeyRef.current } : undefined,
      });
      submitKeyRef.current = '';
      setEditing(null); await Promise.all([refreshProduct(productId), refreshGroup(groupId), onChanged()]);
    } catch (e) { setError(e instanceof Error ? e.message : 'Falha ao salvar'); }
    finally { busyRef.current = false; setBusy(false); }
  }
  async function unlink(id: string) {
    if (busy || !window.confirm('Desassociar este grupo do produto?')) return;
    setBusy(true); setError('');
    try { await apiClient(`/catalog/products/${productId}/modifier-groups/${id}`, { method: 'DELETE' }); await refreshProduct(productId); }
    catch (e) { setError(e instanceof Error ? e.message : 'Falha ao desassociar'); } finally { setBusy(false); }
  }
  async function loadCleanup() {
    try { const result = await apiClient<{ items: NonNullable<typeof cleanup> }>('/catalog/image-cleanup'); setCleanup(result.items); }
    catch (e) { setError(e instanceof Error ? e.message : 'Falha ao consultar limpezas'); }
  }
  async function retryCleanup(id: string) {
    if (busy) return; setBusy(true); setError('');
    try { await apiClient(`/catalog/image-cleanup/${id}/retry`, { method: 'POST' }); await loadCleanup(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Falha ao tentar limpeza'); } finally { setBusy(false); }
  }
  async function discoverOrphans(continueScan = false) {
    if (busy || (!continueScan && !window.confirm('Procurar imagens sem produto associado e agendá-las para limpeza?'))) return;
    setBusy(true); setError('');
    try {
      const result = await apiClient<{ inspected: number; queued: number; truncated: boolean; nextCursor: { folderOffset: number; fileOffset: number } | null }>('/catalog/image-cleanup/discover', { method: 'POST', body: JSON.stringify(continueScan && scanCursor ? { cursor: scanCursor } : {}) });
      setScanCursor(result.nextCursor);
      setNotice(`Imagens verificadas: ${result.inspected}. Agendadas: ${result.queued}.${result.truncated ? ' Continue a varredura para verificar os demais arquivos.' : ''}`);
      await loadCleanup();
    } catch (e) { setError(e instanceof Error ? e.message : 'Falha ao procurar imagens'); } finally { setBusy(false); }
  }
  return <Card className="border-0 shadow-none"><CardHeader className="px-0 pt-0"><CardTitle>{mode === 'product' ? 'Tamanhos e complementos' : mode === 'group' ? 'Opções do grupo' : 'Manutenção de imagens'}</CardTitle></CardHeader><CardContent className="space-y-4 px-0 pb-0">
    {error && !editing && <p role="alert" className="text-destructive">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {mode === 'product' && !initialProductId && <RemoteSelector id="manage-product" label="Produto" endpoint="products" value={productId} onChange={id => { if (id === productId) return; setVariants([]); setLinks([]); setVariantOffset(0); setProductId(id); }} revision={revision} />}
    {productId && <><h3 className="font-semibold">Variações na loja selecionada</h3>{variants.length === 0 && <p>Nenhuma variação cadastrada.</p>}{variants.map(v => <div key={v.id} className="flex flex-wrap justify-between gap-2 border-b border-border py-2"><span>{v.name} · R$ {money(v.price_cents)} · {v.active ? 'Ativa' : 'Inativa'} · ordem {v.position} · {v.availability?.available ? `Disponível, preço efetivo R$ ${money(v.availability.price_override_cents ?? v.price_cents)}` : 'Indisponível'}</span>{canEdit && <Button variant="outline" size="sm" onClick={() => edit('variant', v)}>Editar variação</Button>}</div>)}<h3 className="font-semibold">Grupos associados</h3>{links.length === 0 && <p>Nenhum grupo associado.</p>}{links.map(link => <div key={link.group_id} className="flex justify-between gap-2"><span>{link.name || 'Grupo'}</span>{canManageLinks && !isAssistedEdit && <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => unlink(link.group_id)}>Desassociar</Button>}</div>)}</>}
    {productId && <div className="flex flex-wrap gap-2 items-center"><Button type="button" variant="outline" size="sm" disabled={variantOffset === 0} onClick={() => setVariantOffset(Math.max(0, variantOffset - 20))}>Variações anteriores</Button><span>{variantTotal ? variantOffset + 1 : 0}–{Math.min(variantOffset + 20, variantTotal)} de {variantTotal}</span><Button type="button" variant="outline" size="sm" disabled={variantOffset + 20 >= variantTotal} onClick={() => setVariantOffset(variantOffset + 20)}>Próximas variações</Button></div>}
    {mode === 'group' && !initialGroupId && <RemoteSelector id="manage-group" label="Grupo de complementos" endpoint="modifier-groups" value={groupId} onChange={id => { if (id === groupId) return; setOptions([]); setSelectedGroup(null); setOptionOffset(0); setGroupId(id); }} revision={revision} />}
    {groupId && <>{canEdit && <Button variant="outline" disabled={!selectedGroup} onClick={() => { if (selectedGroup) edit('group', selectedGroup); }}>Editar grupo</Button>}{options.length === 0 && <p>Nenhum complemento cadastrado.</p>}{options.map(o => <div key={o.id} className="flex justify-between gap-2 border-b border-border py-2"><span>{o.name} · R$ {money(o.price_cents)} · {o.active ? 'Ativo' : 'Inativo'} · ordem {o.position}</span>{canEdit && <Button variant="outline" size="sm" onClick={() => edit('option', o)}>Editar complemento</Button>}</div>)}</>}
    {groupId && <div className="flex flex-wrap gap-2 items-center"><Button type="button" variant="outline" size="sm" disabled={optionOffset === 0} onClick={() => setOptionOffset(Math.max(0, optionOffset - 20))}>Complementos anteriores</Button><span>{optionTotal ? optionOffset + 1 : 0}–{Math.min(optionOffset + 20, optionTotal)} de {optionTotal}</span><Button type="button" variant="outline" size="sm" disabled={optionOffset + 20 >= optionTotal} onClick={() => setOptionOffset(optionOffset + 20)}>Próximos complementos</Button></div>}
    {mode === 'maintenance' && <div className="space-y-2"><div className="flex flex-wrap gap-2"><Button type="button" variant="outline" onClick={loadCleanup}>Consultar limpezas de imagens</Button><Button type="button" variant="outline" disabled={busy} onClick={() => discoverOrphans()}>Procurar imagens órfãs</Button>{scanCursor && <Button type="button" variant="outline" disabled={busy} onClick={() => discoverOrphans(true)}>Continuar varredura</Button>}</div>{cleanup && (cleanup.length === 0 ? <p>Nenhuma limpeza pendente.</p> : cleanup.map(task => <div key={task.id} className="border-b border-border py-2"><span>{task.state === 'failed' ? 'Falhou após cinco tentativas' : 'Pendente'} · tentativas: {task.attempts} · próxima: {new Date(task.next_attempt_at).toLocaleString('pt-BR')}</span>{task.last_error && <p>{task.last_error}</p>}{task.state === 'pending' && <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => retryCleanup(task.id)}>Tentar novamente</Button>}</div>))}</div>}
    <ModalForm open={!!editing} onOpenChange={open => { if (!open) close(); }} title="Editar configuração" onSubmit={save} isLoading={busy}>
      {error && <p role="alert" className="text-destructive">{error}</p>}
      <Label htmlFor="manage-name">Nome</Label><Input id="manage-name" value={name} onChange={e => setName(e.target.value)} required minLength={2} maxLength={120} />
      {editing?.type !== 'group' && <><Label htmlFor="manage-price">Preço em reais</Label><Input id="manage-price" value={price} onChange={e => setPrice(e.target.value)} inputMode="decimal" required /></>}
      <Label htmlFor="manage-position">Ordem</Label><Input id="manage-position" type="number" min="0" max="1000000" value={position} onChange={e => setPosition(e.target.value)} required />
      <label className="flex gap-2"><input type="checkbox" checked={active} disabled={isAssistedEdit} onChange={e => setActive(e.target.checked)} /> Ativo {isAssistedEdit ? '(alteração restrita ao lojista)' : ''}</label>
      {editing?.type === 'option' && <><Label htmlFor="manage-option-limit">Limite individual (vazio usa o limite do grupo)</Label><Input id="manage-option-limit" type="number" min="1" max="100" value={maxOption} onChange={e => setMaxOption(e.target.value)} /></>}
      {editing?.type === 'group' && <div className="grid grid-cols-2 gap-2">{([['Mínimo', min, setMin], ['Máximo', max, setMax], ['Unidades grátis', free, setFree], ['Máximo por opção', perOption, setPerOption]] as const).map(([label, value, setter]) => <div key={label}><Label htmlFor={`edit-${label}`}>{label}</Label><Input id={`edit-${label}`} type="number" min="0" max="100" value={value} onChange={e => setter(e.target.value)} required /></div>)}</div>}
    </ModalForm>
  </CardContent></Card>;
}
