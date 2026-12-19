'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Button, Card, CardContent, Input, ModalForm } from '@saas/ui';
import { parseBrlReaisToCents } from '@saas/utils';
import { platformApiClient } from '@/lib/api-client';

interface PendingCompetence {
  id: string;
  tenant_id: string;
  competence: string;
  status: 'blocked' | 'retry';
  cause: string;
}

function readString(form: FormData, name: string) {
  return String(form.get(name) ?? '').trim();
}

export function BillingReconciliationQueue({ refresh }: { refresh: number }) {
  const [items, setItems] = useState<PendingCompetence[]>([]);
  const [selected, setSelected] = useState<PendingCompetence | null>(null);
  const [action, setAction] = useState<'retry' | 'waive' | 'attest'>('retry');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      const result = await platformApiClient<{ items: PendingCompetence[] }>('/platform/billing/reconciliation');
      setItems(result.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao consultar pendências.');
    }
  }, []);

  useEffect(() => { void load(); }, [load, refresh]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!selected || !(event.currentTarget instanceof HTMLFormElement)) return;
    const form = new FormData(event.currentTarget);
    const stores = readString(form, 'stores');
    const users = readString(form, 'users');
    const snapshot = action === 'attest' ? {
      subscriptionId: readString(form, 'subscriptionId'),
      planVersionId: readString(form, 'planVersionId'),
      addOnCodes: readString(form, 'addOnCodes').split(',').map((code) => code.trim()).filter(Boolean),
      ...(stores ? { stores: Number(stores) } : {}),
      ...(users ? { users: Number(users) } : {}),
      wholePeriodVerified: form.get('verified') === 'on',
    } : undefined;
    setBusy(true);
    setError('');
    try {
      await platformApiClient('/platform/billing/reconciliation/' + selected.id + '/resolve', {
        method: 'POST', body: JSON.stringify({ action, snapshot, reason: readString(form, 'reason'), evidenceRef: readString(form, 'evidence') }),
      });
      setSelected(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao registrar a decisão.');
    } finally {
      setBusy(false);
    }
  }

  return <Card><CardContent className="space-y-3 p-4 sm:p-6">
    <h2 className="font-semibold">Pendências de conciliação</h2>
    {!selected && error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {items.length === 0 && !error && <p className="text-sm text-muted-foreground">Nenhuma pendência na fila.</p>}
    {items.map((item) => <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 border-t pt-3 text-sm">
      <div className="min-w-0">
        <p className="font-medium">{item.competence} · {item.status === 'blocked' ? 'Emissão bloqueada' : 'Pendente de nova apuração'}</p>
        <p className="break-all text-muted-foreground">{item.tenant_id}</p>
        <p>{item.cause}</p>
      </div>
      <Button variant="outline" type="button" onClick={() => { setError(''); setAction('retry'); setSelected(item); }}>Conciliar</Button>
    </div>)}
    <ModalForm open={selected !== null} onOpenChange={(open) => { if (!open) setSelected(null); }}
      title={'Conciliar competência ' + (selected?.competence ?? '')}
      description="Registre a referência da conferência. A emissão refaz as verificações da competência."
      submitLabel="Registrar decisão" isLoading={busy} onSubmit={submit}>
      <div className="space-y-3">
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <label className="block text-sm">Decisão
          <select aria-label="Decisão" value={action} onChange={(event) => setAction(event.target.value as typeof action)}
            className="block w-full rounded border bg-background p-2">
            <option value="retry">Tentar novamente após correção dos dados</option>
            <option value="attest">Atestar condições históricas com evidência</option>
            <option value="waive">Encerrar a competência sem cobrança</option>
          </select>
        </label>
        {action === 'attest' && <div className="space-y-2">
          <label className="block text-sm">ID da assinatura histórica<Input name="subscriptionId" required /></label>
          <label className="block text-sm">ID da versão histórica<Input name="planVersionId" required /></label>
          <label className="block text-sm">Códigos dos adicionais, separados por vírgula<Input name="addOnCodes" /></label>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="block text-sm">Lojas apuradas<Input name="stores" type="number" min={0} step={1} /></label>
            <label className="block text-sm">Usuários apurados<Input name="users" type="number" min={0} step={1} /></label>
          </div>
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="verified" required />
            Conferi a cobertura integral do período e os adicionais na evidência indicada.
          </label>
        </div>}
        <label className="block text-sm">Referência da evidência<Input name="evidence" required minLength={3} maxLength={160} /></label>
        <label className="block text-sm">Justificativa<Input name="reason" required minLength={5} maxLength={500} /></label>
      </div>
    </ModalForm>
  </CardContent></Card>;
}

export function RefundCreditAction({ invoiceId }: { invoiceId: string }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!(event.currentTarget instanceof HTMLFormElement)) return;
    const form = new FormData(event.currentTarget);
    const parsed = parseBrlReaisToCents(readString(form, 'amount'), 100_000_000_000);
    if (!parsed.ok) return setError('Informe o impacto comercial apurado em reais.');
    setBusy(true);
    setError('');
    try {
      const credit = await platformApiClient<{ available_from?: string; assessed?: boolean }>(
        '/platform/billing/invoices/' + invoiceId + '/refund-credits',
        { method: 'POST', body: JSON.stringify({
          refundEventId: readString(form, 'refund'), creditCents: parsed.cents,
          reason: readString(form, 'reason'), evidenceRef: readString(form, 'evidence'),
        }) },
      );
      setNotice(credit.assessed ? 'Estorno apurado sem crédito imediato.' : 'Crédito registrado. Disponível a partir da competência ' + credit.available_from + '.');
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao registrar o crédito.');
    } finally {
      setBusy(false);
    }
  }

  return <>
    <Button type="button" variant="outline" onClick={() => { setError(''); setOpen(true); }}>Registrar crédito por estorno</Button>
    {notice && <p role="status" className="text-sm">{notice}</p>}
    <ModalForm open={open} onOpenChange={setOpen} title="Crédito por estorno"
      description="Use o evento de estorno confirmado e a diferença apurada da assinatura. O crédito será usado em uma competência posterior com saldo suficiente."
      submitLabel="Registrar crédito" isLoading={busy} onSubmit={submit}>
      <div className="space-y-3">
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <label className="block text-sm">ID do evento de estorno<Input name="refund" required /></label>
        <label className="block text-sm">Impacto comercial integral em reais (zero quando não houver crédito)<Input name="amount" inputMode="decimal" required /></label>
        <label className="block text-sm">Referência da evidência<Input name="evidence" required minLength={3} maxLength={160} /></label>
        <label className="block text-sm">Justificativa<Input name="reason" required minLength={5} maxLength={500} /></label>
      </div>
    </ModalForm>
  </>;
}
