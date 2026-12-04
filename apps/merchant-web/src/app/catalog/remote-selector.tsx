'use client';

import * as React from 'react';
import { Button, Input, Label } from '@saas/ui';
import { apiClient } from '@/lib/api-client';

type Item = { id: string; name: string };
type Page = { items: Item[]; total: number };
const selectClass = 'w-full rounded-md border border-input bg-background px-3 py-2 text-foreground';

export function RemoteSelector({ id, label, endpoint, value, onChange, required = false, revision = 0 }: { id: string; label: string; endpoint: 'products' | 'categories' | 'modifier-groups'; value: string; onChange: (id: string) => void; required?: boolean; revision?: number }) {
  const [search, setSearch] = React.useState('');
  const [offset, setOffset] = React.useState(0);
  const [page, setPage] = React.useState<Page>({ items: [], total: 0 });
  const [selected, setSelected] = React.useState<Item | null>(null);
  const [imageUrl, setImageUrl] = React.useState<string | null>(null);
  React.useEffect(() => {
    let active = true; setImageUrl(null);
    if (endpoint === 'products' && value) {
      apiClient<{ url: string | null }>(`/catalog/products/${value}/image`).then(image => { if (active) setImageUrl(image.url); }).catch(() => {});
    }
    return () => { active = false; };
  }, [endpoint, value]);
  const [error, setError] = React.useState('');
  const [loading, setLoading] = React.useState(false);
  React.useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      setLoading(true);
      const query = new URLSearchParams({ limit: '20', offset: String(offset), ...(search ? { search } : {}) });
      apiClient<Page>(`/catalog/${endpoint}?${query}`).then(result => { if (active) { setPage(result); setError(''); } }).catch(err => { if (active) setError(err instanceof Error ? err.message : 'Falha ao consultar opções'); }).finally(() => { if (active) setLoading(false); });
    }, 200);
    return () => { active = false; window.clearTimeout(timer); };
  }, [endpoint, search, offset, revision]);
  React.useEffect(() => {
    if (!value) { setSelected(null); return; }
    const found = page.items.find(item => item.id === value);
    if (found) { setSelected(found); return; }
    let active = true;
    apiClient<Item>(`/catalog/${endpoint}/${value}`).then(item => { if (active) setSelected(item); }).catch(() => { if (active) setSelected(null); });
    return () => { active = false; };
  }, [endpoint, page.items, value]);
  const items = selected && !page.items.some(item => item.id === selected.id) ? [selected, ...page.items] : page.items;
  return <div className="space-y-2">
    {imageUrl && <img src={imageUrl} alt={selected?.name || label} className="h-16 w-16 rounded-lg border border-border object-contain" />}
    <Label htmlFor={`${id}-lookup`}>Buscar {label.toLocaleLowerCase('pt-BR')}</Label><Input id={`${id}-lookup`} value={search} onChange={e => { setOffset(0); setSearch(e.target.value); }} maxLength={100} />
    <Label htmlFor={id}>{label}</Label><select id={id} className={selectClass} value={value} onChange={e => onChange(e.target.value)} required={required}><option value="">Selecione</option>{value && !items.some(item => item.id === value) && <option value={value}>Carregando seleção...</option>}{items.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    <div className="flex flex-wrap items-center gap-2"><Button type="button" variant="outline" size="sm" disabled={loading || offset === 0} onClick={() => setOffset(Math.max(0, offset - 20))}>Anterior</Button><span>{loading ? 'Carregando...' : `${page.total ? offset + 1 : 0}–${Math.min(offset + 20, page.total)} de ${page.total}`}</span><Button type="button" variant="outline" size="sm" disabled={loading || offset + 20 >= page.total} onClick={() => setOffset(offset + 20)}>Próxima</Button></div>
  </div>;
}
