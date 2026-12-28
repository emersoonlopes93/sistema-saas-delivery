'use client';
import * as React from 'react';
import {
  ArrowDown,
  ArrowUp,
  Bike,
  Check,
  MapPin,
  Navigation,
  PackageCheck,
  RefreshCw,
  Route,
  Sparkles,
  UserCheck,
} from 'lucide-react';
import { Button } from './button.js';
import { ModalForm } from './modal-form.js';
import { cn } from './utils.js';

type Order = {
  id: string;
  orderNumber: number;
  customerName: string;
  assignmentVersion: number;
  operationalStatus: string;
  deliveryAddress: Record<string, unknown> | null;
};
type Point = { latitude: number; longitude: number };
type Driver = {
  userId: string;
  fullName: string;
  presence: string;
  activeRuns: number;
  location?: (Point & { stale: boolean }) | null;
};
type Snapshot<O extends Order = Order> = {
  orders: O[];
  drivers: Driver[];
  storeOrigin?: Point | null;
};

function point(raw: Record<string, unknown> | Point | null | undefined): Point | null {
  if (!raw) return null;
  const r = raw as Record<string, unknown>,
    lat = r.latitude ?? r.lat,
    lng = r.longitude ?? r.lng;
  if (lat == null || lng == null || lat === '' || lng === '') return null;
  const latitude = Number(lat),
    longitude = Number(lng);
  return Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    Math.abs(latitude) <= 90 &&
    Math.abs(longitude) <= 180 &&
    (latitude !== 0 || longitude !== 0)
    ? { latitude, longitude }
    : null;
}

function distance(a: Point, b: Point) {
  const t = Math.PI / 180,
    dlat = (b.latitude - a.latitude) * t,
    dlng = (b.longitude - a.longitude) * t;
  const x =
    Math.sin(dlat / 2) ** 2 +
    Math.cos(a.latitude * t) * Math.cos(b.latitude * t) * Math.sin(dlng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(Math.min(1, x)));
}

function suggest(s: Snapshot) {
  const origin = point(s.storeOrigin);
  const km = (d: Driver) =>
    origin && d.location && !d.location.stale && point(d.location)
      ? distance(origin, d.location)
      : Infinity;
  return s.drivers
    .filter((d) => d.presence === 'available')
    .sort((a, b) => a.activeRuns - b.activeRuns || (km(a) - km(b) || 0))[0];
}

function formatCompactAddress(raw: Record<string, unknown> | null): string {
  if (!raw) return 'Endereço do pedido';
  const street = typeof raw.street === 'string' ? raw.street.trim() : '';
  const number =
    typeof raw.number === 'string' || typeof raw.number === 'number'
      ? String(raw.number).trim()
      : '';
  const neighborhood = typeof raw.neighborhood === 'string' ? raw.neighborhood.trim() : '';
  const formatted = typeof raw.formatted === 'string' ? raw.formatted.trim() : '';
  if (street && number) {
    return neighborhood ? `${street}, ${number} · ${neighborhood}` : `${street}, ${number}`;
  }
  if (street) return neighborhood ? `${street} · ${neighborhood}` : street;
  if (neighborhood) return neighborhood;
  if (formatted) return formatted;
  return 'Endereço do pedido';
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'E';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ''}${parts[parts.length - 1]![0] ?? ''}`.toUpperCase();
}

type Payload = {
  driverId: string;
  items: { orderId: string; expectedAssignmentVersion: number }[];
  allowOffline: boolean;
  reason?: string;
};

const PRESENCE_META: Record<string, { label: string; dotClass: string; badgeClass: string }> = {
  available: {
    label: 'Disponível',
    dotClass: 'bg-emerald-500',
    badgeClass: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  },
  on_route: {
    label: 'Em entrega',
    dotClass: 'bg-blue-500',
    badgeClass: 'bg-blue-500/15 text-blue-700 dark:text-blue-300',
  },
  paused: {
    label: 'Pausado',
    dotClass: 'bg-amber-500',
    badgeClass: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  },
  offline: {
    label: 'Offline',
    dotClass: 'bg-slate-400',
    badgeClass: 'bg-muted text-muted-foreground',
  },
  no_signal: {
    label: 'Sem sinal',
    dotClass: 'bg-amber-500',
    badgeClass: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  },
};

export function DispatchDialog<S extends Snapshot>({
  open,
  onClose,
  load,
  submit,
  onDone,
  renderPreview,
}: {
  open: boolean;
  onClose: () => void;
  load: (signal: AbortSignal) => Promise<S>;
  submit: (payload: Payload) => Promise<unknown>;
  onDone: () => void;
  renderPreview?: (snapshot: S, selected: S['orders']) => React.ReactNode;
}) {
  const [snapshot, setSnapshot] = React.useState<S | null>(null);
  const [selected, setSelected] = React.useState<string[]>([]);
  const [driverId, setDriverId] = React.useState('');
  const [reason, setReason] = React.useState('');
  const [offline, setOffline] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const [retry, setRetry] = React.useState(0);
  const requestRef = React.useRef(0);
  const [preview, setPreview] = React.useState(false);

  React.useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const version = ++requestRef.current;
    setSnapshot(null);
    setSelected([]);
    setPreview(false);
    setDriverId('');
    setOffline(false);
    setReason('');
    setError('');
    setBusy(false);
    void load(controller.signal)
      .then((s) => {
        if (controller.signal.aborted || version !== requestRef.current) return;
        setSnapshot(s);
        const suggested = suggest(s);
        setDriverId(suggested?.userId ?? '');
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          setError(e instanceof Error ? e.message : 'Não foi possível carregar as entregas.');
        }
      });
    return () => {
      controller.abort();
      requestRef.current++;
    };
  }, [open, load, retry]);

  const orders = snapshot?.orders.filter((o) => o.operationalStatus === 'ready') ?? [];
  const drivers = snapshot?.drivers ?? [];
  const current = drivers.find((d) => d.userId === driverId);
  const needsOffline = Boolean(current && !['available', 'on_route'].includes(current.presence));
  const suggested = snapshot ? suggest(snapshot) : undefined;
  const canSubmit = Boolean(
    snapshot &&
      current &&
      selected.length &&
      (!needsOffline || (offline && reason.trim())) &&
      !busy,
  );

  const toggleOrder = (orderId: string) => {
    setSelected((prev) => {
      if (prev.includes(orderId)) return prev.filter((id) => id !== orderId);
      if (prev.length >= 10) return prev;
      return [...prev, orderId];
    });
  };

  const confirm = async () => {
    if (!canSubmit || !current) return;
    const version = requestRef.current;
    setBusy(true);
    setError('');
    try {
      await submit({
        driverId: current.userId,
        items: selected.map((id) => ({
          orderId: id,
          expectedAssignmentVersion: orders.find((o) => o.id === id)!.assignmentVersion,
        })),
        allowOffline: needsOffline && offline,
        ...(reason.trim() ? { reason: reason.trim() } : {}),
      });
      if (version === requestRef.current) {
        onClose();
        onDone();
      }
    } catch (e) {
      if (version === requestRef.current) {
        setError(
          e instanceof Error
            ? e.message
            : 'Não foi possível atribuir a rota. Atualize e tente novamente.',
        );
      }
    } finally {
      if (version === requestRef.current) setBusy(false);
    }
  };

  const suggestSequence = () => {
    if (!snapshot) return;
    let anchor = point(snapshot.storeOrigin);
    if (!anchor) return;
    const pool = selected.filter((id) =>
      point(orders.find((o) => o.id === id)?.deliveryAddress),
    );
    const result: string[] = [];
    while (pool.length && anchor) {
      const from = anchor;
      pool.sort(
        (a, b) =>
          distance(from, point(orders.find((o) => o.id === a)?.deliveryAddress)!) -
          distance(from, point(orders.find((o) => o.id === b)?.deliveryAddress)!),
      );
      const next = pool.shift()!;
      result.push(next);
      anchor = point(orders.find((o) => o.id === next)?.deliveryAddress);
    }
    setSelected([...result, ...selected.filter((id) => !result.includes(id))]);
  };

  const move = (id: string, delta: number) =>
    setSelected((prev) => {
      const next = [...prev],
        i = next.indexOf(id),
        j = i + delta;
      if (j >= 0 && j < next.length) {
        [next[i], next[j]] = [next[j]!, next[i]!];
      }
      return next;
    });

  const selectedOrders = selected
    .map((id) => orders.find((o) => o.id === id))
    .filter(Boolean) as S['orders'];

  return (
    <ModalForm
      open={open}
      onOpenChange={(v) => {
        if (!v && !busy) onClose();
      }}
      maxWidth="lg"
      title="Montar rota"
      description="Escolha os pedidos prontos e quem fará a entrega. A saída é confirmada separadamente."
      submitLabel={
        selected.length > 0
          ? `Confirmar rota (${selected.length})`
          : 'Confirmar rota'
      }
      isLoading={busy}
      footer={
        <div className="flex w-full flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="text-xs text-muted-foreground">
            {selected.length > 0 && current ? (
              <span className="font-medium text-foreground">
                {selected.length} pedido{selected.length > 1 ? 's' : ''} · {current.fullName}
              </span>
            ) : (
              <span>Selecione ao menos 1 pedido e 1 entregador.</span>
            )}
          </div>
          <div className="flex w-full items-center gap-2 sm:w-auto">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={onClose}
              className="h-11 flex-1 sm:flex-none"
            >
              Cancelar
            </Button>
            <Button
              type="submit"
              disabled={!canSubmit}
              isLoading={busy}
              className="h-11 flex-1 sm:flex-none"
            >
              <Route className="mr-1.5 h-4 w-4" aria-hidden="true" />
              {selected.length > 0
                ? `Confirmar (${selected.length})`
                : 'Confirmar rota'}
            </Button>
          </div>
        </div>
      }
      onSubmit={(e) => {
        e.preventDefault();
        void confirm();
      }}
    >
      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
        >
          <span>{error}</span>
          <button
            type="button"
            className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-destructive/30 bg-background px-3 text-xs font-semibold text-foreground hover:bg-muted"
            onClick={() => setRetry((n) => n + 1)}
            disabled={busy}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Atualizar
          </button>
        </div>
      )}

      {!snapshot && !error && (
        <div
          role="status"
          className="flex items-center justify-center gap-2.5 rounded-xl bg-muted/60 px-4 py-8 text-sm text-muted-foreground"
        >
          <RefreshCw className="h-4 w-4 animate-spin" aria-hidden="true" />
          Carregando pedidos prontos e entregadores…
        </div>
      )}

      {snapshot && (
        <div className="space-y-5">
          {/* 1. Pedidos disponíveis */}
          <fieldset disabled={busy} className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <legend className="flex items-center gap-2 text-sm font-bold text-foreground">
                <PackageCheck className="h-4 w-4 text-primary" aria-hidden="true" />
                Pedidos disponíveis
              </legend>
              <span className="rounded-full bg-muted px-2.5 py-0.5 text-xs font-semibold text-muted-foreground">
                {selected.length}/{Math.min(10, orders.length || 10)} selecionado{selected.length === 1 ? '' : 's'}
              </span>
            </div>

            {!orders.length ? (
              <div className="rounded-xl border border-dashed border-border bg-muted/40 px-4 py-6 text-center text-sm text-muted-foreground">
                Nenhum pedido próprio pronto aguardando atribuição.
              </div>
            ) : (
              <div className="grid gap-2">
                {orders.map((o) => {
                  const isSelected = selected.includes(o.id);
                  const stopIndex = selected.indexOf(o.id);
                  const limitReached = !isSelected && selected.length >= 10;
                  return (
                    <button
                      key={o.id}
                      type="button"
                      role="checkbox"
                      aria-checked={isSelected}
                      disabled={limitReached || busy}
                      onClick={() => toggleOrder(o.id)}
                      className={cn(
                        'flex min-h-[58px] w-full items-center gap-3 rounded-xl border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                        isSelected
                          ? 'border-primary bg-primary/10 text-foreground'
                          : 'border-border bg-card text-foreground hover:bg-muted/60',
                        limitReached && 'opacity-50',
                      )}
                    >
                      <span
                        className={cn(
                          'flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-xs font-bold transition-colors',
                          isSelected
                            ? 'border-primary bg-primary text-primary-foreground'
                            : 'border-input bg-background text-muted-foreground',
                        )}
                        aria-hidden="true"
                      >
                        {isSelected ? stopIndex + 1 : <Check className="h-3.5 w-3.5 opacity-0" />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-1.5">
                          <strong className="text-sm font-bold tabular-nums">
                            #{o.orderNumber}
                          </strong>
                          <span className="truncate text-sm font-medium">{o.customerName}</span>
                        </span>
                        <span className="mt-0.5 flex items-center gap-1 truncate text-xs text-muted-foreground">
                          <MapPin className="h-3 w-3 shrink-0" aria-hidden="true" />
                          <span className="truncate">
                            {formatCompactAddress(o.deliveryAddress)}
                          </span>
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </fieldset>

          {/* 2. Seleção e sugestão do entregador */}
          <fieldset className="space-y-2.5" disabled={busy}>
            <legend className="flex items-center gap-2 text-sm font-bold text-foreground">
              <Bike className="h-4 w-4 text-primary" aria-hidden="true" />
              Entregador
            </legend>

            {!drivers.length ? (
              <div className="rounded-xl border border-dashed border-border bg-muted/40 px-4 py-6 text-center text-sm text-muted-foreground">
                Nenhum entregador vinculado a esta loja.
              </div>
            ) : (
              <div className="grid gap-2">
                {drivers.map((d) => {
                  const isChosen = driverId === d.userId;
                  const isSuggested = suggested?.userId === d.userId;
                  const meta = PRESENCE_META[d.presence] ?? {
                    label: d.presence,
                    dotClass: 'bg-slate-400',
                    badgeClass: 'bg-muted text-muted-foreground',
                  };
                  return (
                    <button
                      key={d.userId}
                      type="button"
                      role="radio"
                      aria-checked={isChosen}
                      disabled={busy}
                      onClick={() => {
                        setDriverId(d.userId);
                        setOffline(false);
                        setReason('');
                      }}
                      className={cn(
                        'flex min-h-[60px] w-full items-center gap-3 rounded-xl border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                        isChosen
                          ? 'border-primary bg-primary/10 text-foreground'
                          : 'border-border bg-card text-foreground hover:bg-muted/60',
                      )}
                    >
                      <span
                        className={cn(
                          'flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-xs font-bold',
                          isChosen
                            ? 'bg-primary text-primary-foreground'
                            : 'bg-muted text-foreground',
                        )}
                        aria-hidden="true"
                      >
                        {getInitials(d.fullName)}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-1.5">
                          <strong className="truncate text-sm font-semibold">{d.fullName}</strong>
                          {isSuggested && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-primary/15 px-2 py-0.5 text-[11px] font-semibold text-primary">
                              <Sparkles className="h-3 w-3" aria-hidden="true" />
                              Sugerido
                            </span>
                          )}
                        </span>
                        <span className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          <span
                            className={cn(
                              'inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 font-medium',
                              meta.badgeClass,
                            )}
                          >
                            <span className={cn('h-1.5 w-1.5 rounded-full', meta.dotClass)} />
                            {meta.label}
                          </span>
                          <span>
                            {d.activeRuns} ativa{d.activeRuns === 1 ? '' : 's'}
                          </span>
                        </span>
                      </span>
                      {isChosen && (
                        <UserCheck className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            {needsOffline && (
              <div className="space-y-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3">
                <label className="flex min-h-10 cursor-pointer items-center gap-2.5 text-sm font-medium text-foreground">
                  <input
                    type="checkbox"
                    checked={offline}
                    onChange={(e) => setOffline(e.target.checked)}
                    className="h-4 w-4 rounded accent-primary"
                  />
                  Confirmar atribuição manual sem sinal
                </label>
                <label className="block space-y-1 text-xs font-medium text-foreground">
                  <span>Justificativa obrigatória</span>
                  <input
                    className="h-11 w-full rounded-lg border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    placeholder="Ex.: entregador saiu com rádio / sem dados móveis"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    maxLength={500}
                  />
                </label>
              </div>
            )}
          </fieldset>

          {/* 3. Sequência de paradas */}
          {selected.length > 0 && (
            <section className="space-y-2.5 rounded-xl bg-muted/50 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="flex items-center gap-2 text-sm font-bold text-foreground">
                  <Navigation className="h-4 w-4 text-primary" aria-hidden="true" />
                  Sequência de paradas
                </h3>
                {selected.length > 1 && point(snapshot.storeOrigin) && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={suggestSequence}
                    disabled={busy}
                    className="h-9 text-xs"
                  >
                    <Sparkles className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                    Sugerir ordem
                  </Button>
                )}
              </div>
              {selected.length > 1 && point(snapshot.storeOrigin) && (
                <p className="text-xs text-muted-foreground">
                  Estimativa por proximidade em linha reta; ajuste manualmente se preferir.
                </p>
              )}
              <ol className="space-y-1.5">
                {selected.map((id, i) => {
                  const ord = orders.find((o) => o.id === id);
                  if (!ord) return null;
                  return (
                    <li
                      key={id}
                      className="flex min-h-[48px] items-center justify-between gap-2 rounded-lg bg-card px-3 py-2"
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/15 text-xs font-bold text-primary">
                          {i + 1}
                        </span>
                        <span className="min-w-0">
                          <strong className="block truncate text-sm font-semibold">
                            Pedido #{ord.orderNumber} · {ord.customerName}
                          </strong>
                          <small className="block truncate text-xs text-muted-foreground">
                            {formatCompactAddress(ord.deliveryAddress)}
                          </small>
                        </span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={i === 0 || busy}
                          onClick={() => move(id, -1)}
                          aria-label={`Antecipar parada do pedido ${ord.orderNumber}`}
                          className="h-10 w-10 p-0"
                        >
                          <ArrowUp className="h-4 w-4" aria-hidden="true" />
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={i === selected.length - 1 || busy}
                          onClick={() => move(id, 1)}
                          aria-label={`Adiar parada do pedido ${ord.orderNumber}`}
                          className="h-10 w-10 p-0"
                        >
                          <ArrowDown className="h-4 w-4" aria-hidden="true" />
                        </Button>
                      </span>
                    </li>
                  );
                })}
              </ol>
            </section>
          )}

          {/* 4. Visualização opcional no mapa */}
          {renderPreview && selected.length > 0 && (
            <div className="space-y-2.5">
              <Button
                type="button"
                variant="outline"
                onClick={() => setPreview((p) => !p)}
                className="h-10 w-full sm:w-auto"
              >
                <MapPin className="mr-1.5 h-4 w-4" aria-hidden="true" />
                {preview ? 'Ocultar mapa dos destinos' : 'Ver destinos no mapa'}
              </Button>
              {preview && (
                <div className="overflow-hidden rounded-xl border border-border">
                  {renderPreview(snapshot, selectedOrders)}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </ModalForm>
  );
}
