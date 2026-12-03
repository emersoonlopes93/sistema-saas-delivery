'use client';

import * as React from 'react';
import { Edit2, Plus } from 'lucide-react';
import { Button, Input, Label, ModalForm } from '@saas/ui';
import { apiClient } from '@/lib/api-client';

interface LabelItem {
  id: string;
  name: string;
  tone: 'neutral' | 'highlight' | 'success' | 'warning' | 'info';
  active: boolean;
}

const selectClass = 'h-10 w-full rounded-lg border border-input bg-background px-3 text-sm text-foreground';
const TONE_LABELS: Record<LabelItem['tone'], string> = {
  neutral: 'Neutro',
  highlight: 'Destaque (Primário)',
  success: 'Sucesso / Economia',
  warning: 'Urgência / Oferta',
  info: 'Informativo',
};

export function LabelsManagerModal({
  open,
  onOpenChange,
  canManage,
  onChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  canManage: boolean;
  onChanged?: () => void | Promise<void>;
}) {
  const [items, setItems] = React.useState<LabelItem[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState('');

  const [editId, setEditId] = React.useState<string | null>(null);
  const [name, setName] = React.useState('');
  const [tone, setTone] = React.useState<LabelItem['tone']>('highlight');
  const [active, setActive] = React.useState(true);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiClient<{ items: LabelItem[] }>('/catalog/labels');
      setItems(res.items ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao carregar etiquetas.');
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    if (open) {
      setEditId(null);
      setName('');
      setTone('highlight');
      setActive(true);
      void load();
    }
  }, [open, load]);

  async function saveLabel() {
    if (saving || !canManage) return;
    if (name.trim().length < 1) {
      setError('Informe o nome da etiqueta.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await apiClient(editId ? `/catalog/labels/${editId}` : '/catalog/labels', {
        method: editId ? 'PUT' : 'POST',
        body: JSON.stringify({ name: name.trim(), tone, active }),
      });
      setEditId(null);
      setName('');
      setTone('highlight');
      setActive(true);
      await load();
      await onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao salvar etiqueta.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalForm
      open={open}
      onOpenChange={onOpenChange}
      title="Etiquetas comerciais"
      description="Crie badges reutilizáveis (ex.: Mais pedido, Novo, Oferta) para destacar produtos e combos."
      maxWidth="xl"
      isLoading={saving}
      hideFooter
      disableDirtyGuard
      onBeforeClose={() => !saving}
    >
      {error && <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}

      {canManage && (
        <div className="space-y-3 rounded-xl border border-border bg-muted/20 p-4">
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            {editId ? 'Editar etiqueta selecionada' : 'Nova etiqueta'}
          </p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="lbl-name" required>Texto da etiqueta</Label>
              <Input id="lbl-name" value={name} maxLength={40} placeholder="Ex.: Mais pedido" onChange={(e) => setName(e.target.value)} />
            </div>
            <div>
              <Label htmlFor="lbl-tone">Estilo visual</Label>
              <select id="lbl-tone" className={selectClass} value={tone} onChange={(e) => setTone(e.target.value as LabelItem['tone'])}>
                {Object.entries(TONE_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>{label}</option>
                ))}
              </select>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
              <span>Etiqueta ativa</span>
            </label>
            <div className="flex gap-2">
              {editId && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setEditId(null);
                    setName('');
                    setTone('highlight');
                    setActive(true);
                  }}
                >
                  Cancelar edição
                </Button>
              )}
              <Button type="button" size="sm" isLoading={saving} onClick={() => void saveLabel()}>
                <Plus className="mr-1 h-4 w-4" /> {editId ? 'Atualizar etiqueta' : 'Criar etiqueta'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {loading ? (
        <p className="py-6 text-center text-sm text-muted-foreground">Carregando etiquetas...</p>
      ) : items.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground">Nenhuma etiqueta cadastrada.</p>
      ) : (
        <div className="divide-y divide-border rounded-xl border border-border">
          {items.map((item) => (
            <div key={item.id} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
              <div className="flex items-center gap-2">
                <span className="rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-semibold text-primary">
                  {item.name}
                </span>
                <span className="text-xs text-muted-foreground">{TONE_LABELS[item.tone]}</span>
                {!item.active && <span className="text-xs text-muted-foreground">(Inativa)</span>}
              </div>
              {canManage && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setEditId(item.id);
                    setName(item.name);
                    setTone(item.tone);
                    setActive(item.active);
                  }}
                  aria-label={`Editar etiqueta ${item.name}`}
                >
                  <Edit2 className="h-4 w-4" />
                </Button>
              )}
            </div>
          ))}
        </div>
      )}

      <div className="flex justify-end pt-2">
        <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Fechar</Button>
      </div>
    </ModalForm>
  );
}
