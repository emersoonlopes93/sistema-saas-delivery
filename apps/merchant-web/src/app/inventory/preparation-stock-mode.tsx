'use client';
import * as React from 'react';
import { Button } from '@saas/ui';
import { apiClient } from '@/lib/api-client';

export function PreparationStockMode({ tenantId, storeId, preparationId, onSaved }: { tenantId: string; storeId: string; preparationId: string; onSaved: () => Promise<void> }) {
  const dialog = React.useRef<HTMLDialogElement>(null);
  const [mode, setMode] = React.useState('virtual'), [error, setError] = React.useState(''), [busy, setBusy] = React.useState(false);
  async function open() {
    setError(''); setBusy(true);
    try {
      const data = await apiClient<{ modes: { preparation_id: string; mode: string }[] }>('/inventory/production', { tenantId, storeId });
      setMode(data.modes.find(m => m.preparation_id === preparationId)?.mode ?? 'virtual'); dialog.current?.showModal();
    } catch(e) { setError(e instanceof Error ? e.message : 'Erro ao carregar configuração.'); } finally { setBusy(false); }
  }
  return <><Button variant="secondary" disabled={busy} onClick={() => void open()}>Modo de consumo nesta loja</Button>{error && !dialog.current?.open && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <dialog ref={dialog} aria-labelledby={`mode-${preparationId}`} className="max-h-[90dvh] w-[calc(100%-2rem)] max-w-lg overflow-y-auto rounded-xl border border-border bg-card p-5 text-foreground backdrop:bg-black/60" onCancel={e => { if (busy) e.preventDefault(); }}>
      <div className="space-y-4"><h3 id={`mode-${preparationId}`} className="font-semibold">Modo de consumo nesta loja</h3><p className="text-sm">Sob demanda expande a receita até os componentes. Produzido antecipadamente usa somente o saldo do preparo, sem baixar novamente os ingredientes.</p><p className="text-sm">Ativar o controle físico não cria estoque. Para preparos já existentes, registre a abertura inicial. Para novas preparações, registre uma produção. A troca de modo exige saldo físico zerado.</p>
        <label className="block text-sm">Como esta receita é usada?<select className="mt-1 w-full rounded-lg border border-border bg-card p-2" value={mode} onChange={e => setMode(e.target.value)}><option value="virtual">Sob demanda</option><option value="physical">Produzido antecipadamente</option></select></label>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex flex-wrap gap-2"><Button disabled={busy} onClick={async () => { setBusy(true); setError(''); try { await apiClient('/inventory/production/mode', { tenantId, storeId, method: 'PUT', body: JSON.stringify({ preparationId, mode }) }); await onSaved(); dialog.current?.close(); } catch(e) { setError(e instanceof Error ? e.message : 'Erro ao salvar.'); } finally { setBusy(false); } }}>Salvar modo desta loja</Button><Button variant="secondary" disabled={busy} onClick={() => dialog.current?.close()}>Fechar</Button></div>
      </div>
    </dialog>
  </>;
}
