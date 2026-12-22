'use client';

import * as React from 'react';
import { describeStoreOperatingState, type OperatingBreak, type OperatingException, type OperatingShift, type StoreOperatingConfiguration } from '@saas/contracts';
import { Badge, Button, Card, CardContent, Input, Label } from '@saas/ui';
import { Permissions } from '@saas/permissions';
import { PageHeader } from '@/components/page-header';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { apiClient } from '@/lib/api-client';

const DAYS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
const DEFAULT_SHIFT: OperatingShift = { openTime: '09:00', closeTime: '18:00', spansNextDay: false, breaks: [] };

function copyConfig(value: StoreOperatingConfiguration): StoreOperatingConfiguration {
  return structuredClone(value);
}

function todayInTimezone(timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${value.year}-${value.month}-${value.day}`;
}

export default function OperatingHoursPage() {
  const { tenantId, storeId, can } = useMerchantAdmin();
  const [config, setConfig] = React.useState<StoreOperatingConfiguration | null>(null);
  const [loadedContext, setLoadedContext] = React.useState<{ tenantId: string; storeId: string } | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const [saving, setSaving] = React.useState(false);
  const requestSeqRef = React.useRef(0);
  const activeContextRef = React.useRef({ tenantId, storeId });
  activeContextRef.current = { tenantId, storeId };

  const contextReady = Boolean(
    tenantId &&
    storeId &&
    loadedContext &&
    loadedContext.tenantId === tenantId &&
    loadedContext.storeId === storeId &&
    config &&
    !loading
  );

  React.useEffect(() => {
    const seq = ++requestSeqRef.current;
    setConfig(null);
    setLoadedContext(null);
    setError('');
    setNotice('');

    if (!tenantId || !storeId || !can(Permissions.STORE_SETTINGS_MANAGE)) {
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    setLoading(true);

    apiClient<StoreOperatingConfiguration>('/operating-hours', {
      tenantId,
      storeId,
      signal: controller.signal,
    })
      .then((value) => {
        if (
          controller.signal.aborted ||
          requestSeqRef.current !== seq ||
          activeContextRef.current.tenantId !== tenantId ||
          activeContextRef.current.storeId !== storeId
        ) {
          return;
        }
        setConfig(value);
        setLoadedContext({ tenantId, storeId });
      })
      .catch((cause) => {
        if (controller.signal.aborted || requestSeqRef.current !== seq) return;
        setError(cause instanceof Error ? cause.message : 'Não foi possível carregar os horários.');
      })
      .finally(() => {
        if (!controller.signal.aborted && requestSeqRef.current === seq) {
          setLoading(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [tenantId, storeId, can]);

  function change(mutator: (draft: StoreOperatingConfiguration) => void) {
    if (!contextReady) return;
    setConfig((current) => {
      if (!current) return current;
      const draft = copyConfig(current);
      mutator(draft);
      return draft;
    });
  }

  async function saveSchedule() {
    if (!config || !contextReady) return;
    const targetTenantId = tenantId;
    const targetStoreId = storeId;
    const expectedSeq = requestSeqRef.current;
    setSaving(true); setError(''); setNotice('');
    try {
      const updated = await apiClient<StoreOperatingConfiguration>('/operating-hours/schedule', {
        method: 'PUT',
        tenantId: targetTenantId,
        storeId: targetStoreId,
        body: JSON.stringify({
          expectedVersion: config.version,
          timezone: config.timezone,
          scheduleEnforced: config.scheduleEnforced,
          deliveryOutsideHoursPolicy: config.deliveryOutsideHoursPolicy,
          pickupOutsideHoursPolicy: config.pickupOutsideHoursPolicy,
          weekly: config.weekly,
          exceptions: config.exceptions,
        }),
      });
      if (
        requestSeqRef.current !== expectedSeq ||
        activeContextRef.current.tenantId !== targetTenantId ||
        activeContextRef.current.storeId !== targetStoreId
      ) {
        return;
      }
      setConfig(updated);
      setLoadedContext({ tenantId: targetTenantId, storeId: targetStoreId });
      window.dispatchEvent(new Event('saas:operating-status-changed'));
      setNotice('Horários salvos com nova versão de controle.');
    } catch (cause) {
      if (requestSeqRef.current === expectedSeq) {
        setError(cause instanceof Error ? cause.message : 'Não foi possível salvar os horários.');
      }
    } finally {
      setSaving(false);
    }
  }

  async function saveStatus(next: Partial<Pick<StoreOperatingConfiguration, 'manualOverride' | 'isPaused'>>) {
    if (!config || !contextReady) return;
    const targetTenantId = tenantId;
    const targetStoreId = storeId;
    const expectedSeq = requestSeqRef.current;
    setSaving(true); setError(''); setNotice('');
    try {
      const manualOverride = next.manualOverride ?? config.manualOverride;
      const isPaused = next.isPaused ?? config.isPaused;
      const updated = await apiClient<StoreOperatingConfiguration>('/operating-hours/status', {
        method: 'PUT',
        tenantId: targetTenantId,
        storeId: targetStoreId,
        body: JSON.stringify({
          expectedVersion: config.version,
          manualOverride,
          manualOverrideReason: manualOverride === 'none' ? null : config.manualOverrideReason,
          manualOverrideUntil: manualOverride === 'none' ? null : config.manualOverrideUntil,
          isPaused,
          pauseReason: isPaused ? config.pauseReason : null,
          pauseUntil: isPaused ? config.pauseUntil : null,
        }),
      });
      if (
        requestSeqRef.current !== expectedSeq ||
        activeContextRef.current.tenantId !== targetTenantId ||
        activeContextRef.current.storeId !== targetStoreId
      ) {
        return;
      }
      setConfig(updated);
      setLoadedContext({ tenantId: targetTenantId, storeId: targetStoreId });
      window.dispatchEvent(new Event('saas:operating-status-changed'));
      setNotice('Estado operacional atualizado.');
    } catch (cause) {
      if (requestSeqRef.current === expectedSeq) {
        setError(cause instanceof Error ? cause.message : 'Não foi possível alterar o estado da loja.');
      }
    } finally {
      setSaving(false);
    }
  }

  if (!can(Permissions.STORE_SETTINGS_MANAGE)) {
    return <p role="alert">Você não possui permissão para gerenciar horários.</p>;
  }

  return (
    <div className="space-y-6">
      <PageHeader eyebrow="Configurações da loja" title="Horários e estado operacional" description="Defina turnos, pausas, feriados e quando o checkout pode receber pedidos." />
      {error && <p role="alert" className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">{error}</p>}
      {notice && <p role="status" className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-4 text-sm text-emerald-700">{notice}</p>}
      {!config ? <p className="text-sm text-muted-foreground">Carregando horários...</p> : <>
        <Card><CardContent className="space-y-5 p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div><h2 className="font-semibold">Estado atual</h2><p className="text-sm text-muted-foreground">Calculado pelo servidor no fuso da loja.</p></div>
            <Badge variant={config.state.status === 'open' ? 'default' : 'secondary'}>{describeStoreOperatingState(config.state).panelLabel}</Badge>
          </div>
          <p className="text-sm">Motivo: <b>{describeStoreOperatingState(config.state).reasonText}</b> · versão {config.version}</p>
          {config.state.reason === 'schedule_not_configured' && (
            <p role="status" className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-800 dark:text-amber-200">
              Sua loja permanece fechada até que você cadastre pelo menos um turno na grade semanal abaixo (ou abra manualmente).
            </p>
          )}
          <div className="grid gap-3 md:grid-cols-2">
            <div><Label htmlFor="overrideReason">Motivo da abertura/fechamento manual</Label><Input id="overrideReason" value={config.manualOverrideReason ?? ''} maxLength={300} onChange={(event) => change((draft) => { draft.manualOverrideReason = event.target.value || null; })} /></div>
            <div><Label htmlFor="pauseReason">Motivo da pausa</Label><Input id="pauseReason" value={config.pauseReason ?? ''} maxLength={300} onChange={(event) => change((draft) => { draft.pauseReason = event.target.value || null; })} /></div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={saving || !contextReady} onClick={() => void saveStatus({ manualOverride: 'open', isPaused: false })}>Abrir manualmente</Button>
            <Button type="button" variant="outline" disabled={saving || !contextReady} onClick={() => void saveStatus({ manualOverride: 'closed', isPaused: false })}>Fechar manualmente</Button>
            <Button type="button" variant="outline" disabled={saving || !contextReady} onClick={() => void saveStatus({ manualOverride: 'none' })}>Seguir horário</Button>
            <Button type="button" variant="outline" disabled={saving || !contextReady} onClick={() => void saveStatus({ isPaused: !config.isPaused })}>{config.isPaused ? 'Retomar atendimento' : 'Pausar atendimento'}</Button>
          </div>
        </CardContent></Card>

        <Card><CardContent className="space-y-5 p-6">
          <div><h2 className="font-semibold">Regras do checkout</h2><p className="text-sm text-muted-foreground">A validação final ocorre no banco no instante de criação do pedido, inclusive se o horário mudar durante o checkout.</p></div>
          <label className="flex items-center gap-3"><input type="checkbox" checked={config.scheduleEnforced} onChange={(event) => change((draft) => { draft.scheduleEnforced = event.target.checked; })} /><span>Aplicar a grade de horários ao checkout</span></label>
          <div className="grid gap-4 md:grid-cols-3">
            <div><Label htmlFor="timezone">Fuso IANA</Label><Input id="timezone" value={config.timezone} onChange={(event) => change((draft) => { draft.timezone = event.target.value; })} /></div>
            <div><Label htmlFor="deliveryPolicy">Delivery fora do horário</Label><select id="deliveryPolicy" className="h-10 w-full rounded-md border border-input bg-background px-3" value={config.deliveryOutsideHoursPolicy} onChange={(event) => change((draft) => { draft.deliveryOutsideHoursPolicy = event.target.value as 'reject' | 'accept'; })}><option value="reject">Rejeitar</option><option value="accept">Aceitar</option></select></div>
            <div><Label htmlFor="pickupPolicy">Retirada fora do horário</Label><select id="pickupPolicy" className="h-10 w-full rounded-md border border-input bg-background px-3" value={config.pickupOutsideHoursPolicy} onChange={(event) => change((draft) => { draft.pickupOutsideHoursPolicy = event.target.value as 'reject' | 'accept'; })}><option value="reject">Rejeitar</option><option value="accept">Aceitar</option></select></div>
          </div>
          <p className="text-xs text-muted-foreground">Agendamento futuro ainda não é suportado pelo checkout atual; nenhuma promessa de horário é criada silenciosamente.</p>
        </CardContent></Card>

        <Card><CardContent className="space-y-5 p-6">
          <div><h2 className="font-semibold">Grade semanal</h2><p className="text-sm text-muted-foreground">Um dia sem turnos permanece fechado. Adicione quantos turnos e pausas forem necessários.</p></div>
          {config.weekly.map((day) => <div key={day.dayOfWeek} className="space-y-3 rounded-xl border border-border p-4">
            <div className="flex items-center justify-between"><b>{DAYS[day.dayOfWeek]}</b><Button type="button" size="sm" variant="outline" onClick={() => change((draft) => { const hadShifts = draft.weekly.some((item) => item.shifts.length > 0); draft.weekly.find((item) => item.dayOfWeek === day.dayOfWeek)?.shifts.push(structuredClone(DEFAULT_SHIFT)); if (!hadShifts) draft.scheduleEnforced = true; })}>Adicionar turno</Button></div>
            {!day.shifts.length && <p className="text-sm text-muted-foreground">Fechado</p>}
            {day.shifts.map((shift, shiftIndex) => <ShiftEditor key={`${day.dayOfWeek}-${shiftIndex}`} shift={shift} onChange={(next) => change((draft) => { const target = draft.weekly.find((item) => item.dayOfWeek === day.dayOfWeek); if (target) target.shifts[shiftIndex] = next; })} onRemove={() => change((draft) => { const target = draft.weekly.find((item) => item.dayOfWeek === day.dayOfWeek); if (target) target.shifts.splice(shiftIndex, 1); })} />)}
          </div>)}
        </CardContent></Card>

        <Card><CardContent className="space-y-5 p-6">
          <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="font-semibold">Exceções e feriados</h2><p className="text-sm text-muted-foreground">A exceção substitui integralmente a grade do dia.</p></div><Button type="button" variant="outline" onClick={() => change((draft) => { draft.exceptions.push({ date: todayInTimezone(draft.timezone), isClosed: true, description: '', shifts: [] }); })}>Adicionar exceção</Button></div>
          {config.exceptions.map((item, index) => <ExceptionEditor key={`${item.date}-${index}`} value={item} onChange={(next) => change((draft) => { draft.exceptions[index] = next; })} onRemove={() => change((draft) => { draft.exceptions.splice(index, 1); })} />)}
          {!config.exceptions.length && <p className="text-sm text-muted-foreground">Nenhuma exceção cadastrada.</p>}
        </CardContent></Card>
        <Button disabled={saving || !contextReady} onClick={() => void saveSchedule()}>{saving ? 'Salvando...' : 'Salvar horários e regras'}</Button>
      </>}
    </div>
  );
}

function ShiftEditor({ shift, onChange, onRemove }: { shift: OperatingShift; onChange: (value: OperatingShift) => void; onRemove: () => void }) {
  const fieldId = React.useId();
  const update = (patch: Partial<OperatingShift>) => onChange({ ...shift, ...patch });
  return <div className="space-y-3 rounded-lg bg-muted/30 p-3">
    <div className="grid gap-3 sm:grid-cols-4"><div><Label htmlFor={`${fieldId}-open`}>Abertura</Label><Input id={`${fieldId}-open`} type="time" value={shift.openTime} onChange={(event) => update({ openTime: event.target.value })} /></div><div><Label htmlFor={`${fieldId}-close`}>Fechamento</Label><Input id={`${fieldId}-close`} type="time" value={shift.closeTime} onChange={(event) => update({ closeTime: event.target.value })} /></div><label className="flex items-end gap-2 pb-2"><input type="checkbox" checked={shift.spansNextDay} onChange={(event) => update({ spansNextDay: event.target.checked })} />Vira o dia</label><div className="flex items-end"><Button type="button" size="sm" variant="outline" onClick={onRemove}>Remover</Button></div></div>
    {shift.breaks.map((item, index) => <div key={index} className="flex flex-wrap items-end gap-2"><div><Label htmlFor={`${fieldId}-break-start-${index}`}>Início da pausa</Label><Input id={`${fieldId}-break-start-${index}`} type="time" value={item.startTime} onChange={(event) => { const breaks = structuredClone(shift.breaks); const target = breaks[index]; if (target) target.startTime = event.target.value; update({ breaks }); }} /></div><div><Label htmlFor={`${fieldId}-break-end-${index}`}>Fim da pausa</Label><Input id={`${fieldId}-break-end-${index}`} type="time" value={item.endTime} onChange={(event) => { const breaks = structuredClone(shift.breaks); const target = breaks[index]; if (target) target.endTime = event.target.value; update({ breaks }); }} /></div><label className="flex items-center gap-2 pb-2"><input type="checkbox" checked={item.spansNextDay} onChange={(event) => { const breaks = structuredClone(shift.breaks); const target = breaks[index]; if (target) target.spansNextDay = event.target.checked; update({ breaks }); }} />Vira o dia</label><Button type="button" size="sm" variant="outline" onClick={() => { const breaks = shift.breaks.filter((_, position) => position !== index); update({ breaks }); }}>Remover pausa</Button></div>)}
    <Button type="button" size="sm" variant="outline" onClick={() => update({ breaks: [...shift.breaks, { startTime: '12:00', endTime: '13:00', spansNextDay: false } satisfies OperatingBreak] })}>Adicionar pausa</Button>
  </div>;
}

function ExceptionEditor({ value, onChange, onRemove }: { value: OperatingException; onChange: (value: OperatingException) => void; onRemove: () => void }) {
  const fieldId = React.useId();
  return <div className="space-y-3 rounded-xl border border-border p-4"><div className="grid gap-3 md:grid-cols-4"><div><Label htmlFor={`${fieldId}-date`}>Data</Label><Input id={`${fieldId}-date`} type="date" value={value.date} onChange={(event) => onChange({ ...value, date: event.target.value })} /></div><div><Label htmlFor={`${fieldId}-description`}>Descrição</Label><Input id={`${fieldId}-description`} value={value.description ?? ''} onChange={(event) => onChange({ ...value, description: event.target.value })} /></div><label className="flex items-end gap-2 pb-2"><input type="checkbox" checked={value.isClosed} onChange={(event) => onChange({ ...value, isClosed: event.target.checked, shifts: event.target.checked ? [] : [structuredClone(DEFAULT_SHIFT)] })} />Fechado o dia todo</label><div className="flex items-end"><Button type="button" size="sm" variant="outline" onClick={onRemove}>Remover exceção</Button></div></div>{!value.isClosed && <div className="space-y-3">{value.shifts.map((shift, index) => <ShiftEditor key={index} shift={shift} onChange={(next) => { const shifts = structuredClone(value.shifts); shifts[index] = next; onChange({ ...value, shifts }); }} onRemove={() => onChange({ ...value, shifts: value.shifts.filter((_, position) => position !== index) })} />)}<Button type="button" size="sm" variant="outline" onClick={() => onChange({ ...value, shifts: [...value.shifts, structuredClone(DEFAULT_SHIFT)] })}>Adicionar turno especial</Button></div>}</div>;
}
