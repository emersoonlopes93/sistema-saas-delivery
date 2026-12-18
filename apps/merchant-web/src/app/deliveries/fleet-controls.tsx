'use client';

import * as React from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  Navigation,
  RotateCcw,
  Save,
  Sparkles,
  WifiOff,
} from 'lucide-react';
import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@saas/ui';
import {
  DELIVERY_EXCEPTION_LABELS,
  DELIVERY_RUN_STATE_LABELS,
  DRIVER_PRESENCE_LABELS,
  type DeliveryOrderItem,
  type DriverPresenceStatus,
  type FleetDriverItem,
  type FleetRunItem,
} from '@saas/contracts';

const PRESENCE_BADGE: Record<
  DriverPresenceStatus,
  'success' | 'default' | 'secondary' | 'outline' | 'destructive'
> = {
  available: 'success',
  on_route: 'default',
  paused: 'secondary',
  no_signal: 'destructive',
  offline: 'outline',
};

function getOrderCoords(order: DeliveryOrderItem | undefined): { lat: number; lng: number } | null {
  const addr = order?.deliveryAddress;
  if (!addr) return null;
  const lat = Number(addr.latitude);
  const lng = Number(addr.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { lat, lng };
}

function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
}

/**
 * Sugestão aproximada por proximidade (linha reta, usando apenas coordenadas já presentes nos pedidos).
 * Não é rota viária otimizada; a parada atual permanece travada em primeiro lugar e pedidos sem
 * coordenadas continuam ordenáveis manualmente ao final.
 */
export function suggestStopOrderByProximity(
  runs: FleetRunItem[],
  ordersById: Map<string, DeliveryOrderItem>,
  anchor?: { lat: number; lng: number } | null,
): string[] {
  const sorted = [...runs].sort((a, b) => a.stopSequence - b.stopSequence);
  const locked = sorted.find((r) => r.isCurrentStop);
  const remaining = sorted.filter((r) => r !== locked);
  const withCoords: Array<{ orderId: string; coords: { lat: number; lng: number } }> = [];
  const withoutCoords: string[] = [];

  for (const r of remaining) {
    const c = getOrderCoords(ordersById.get(r.orderId));
    if (c) withCoords.push({ orderId: r.orderId, coords: c });
    else withoutCoords.push(r.orderId);
  }

  let ref = (locked ? getOrderCoords(ordersById.get(locked.orderId)) : null) ?? anchor ?? null;
  const orderedWithCoords: string[] = [];
  const pool = [...withCoords];
  if (!ref && pool.length > 0) {
    const first = pool.shift()!;
    orderedWithCoords.push(first.orderId);
    ref = first.coords;
  }
  while (pool.length > 0 && ref) {
    let bestIdx = 0;
    let bestDist = haversineKm(ref, pool[0]!.coords);
    for (let i = 1; i < pool.length; i++) {
      const d = haversineKm(ref, pool[i]!.coords);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    const chosen = pool.splice(bestIdx, 1)[0]!;
    orderedWithCoords.push(chosen.orderId);
    ref = chosen.coords;
  }

  return [...(locked ? [locked.orderId] : []), ...orderedWithCoords, ...withoutCoords];
}

export function BatchAssignModal({
  open,
  orders,
  drivers,
  busy,
  error,
  failures,
  onClose,
  onConfirm,
}: {
  open: boolean;
  orders: DeliveryOrderItem[];
  drivers: FleetDriverItem[];
  busy: boolean;
  error: string;
  failures: Array<{ orderId: string; message: string }>;
  onClose: () => void;
  onConfirm: (payload: { driverId: string; allowOffline: boolean; reason?: string }) => void;
}) {
  const [driverId, setDriverId] = React.useState('');
  const [allowOffline, setAllowOffline] = React.useState(false);
  const [reason, setReason] = React.useState('');

  React.useEffect(() => {
    if (!open) return;
    const online = drivers.find((d) => d.presence === 'available' || d.presence === 'on_route');
    setDriverId(online?.userId ?? drivers[0]?.userId ?? '');
    setAllowOffline(false);
    setReason('');
  }, [open, drivers]);

  if (!open) return null;

  const selectedDriver = drivers.find((d) => d.userId === driverId);
  const isOffline = selectedDriver ? selectedDriver.presence !== 'available' && selectedDriver.presence !== 'on_route' : false;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Atribuição em lote"
    >
      <div className="w-full max-w-lg rounded-xl border border-border bg-card p-5 shadow-lg space-y-4">
        <div>
          <h3 className="text-lg font-semibold text-foreground">
            Atribuir {orders.length} pedido(s) em lote
          </h3>
          <p className="text-xs text-muted-foreground">
            Operação atômica (tudo-ou-nada): se algum pedido conflitar, nenhum é alterado.
          </p>
        </div>

        <div className="max-h-36 overflow-y-auto rounded-lg border border-border p-2 text-xs space-y-1">
          {orders.map((o) => {
            const fail = failures.find((f) => f.orderId === o.id);
            return (
              <div key={o.id} className="flex items-center justify-between gap-2">
                <span className="font-medium text-foreground">
                  #{o.orderNumber} · {o.customerName}
                </span>
                {fail ? <span className="text-destructive">{fail.message}</span> : null}
              </div>
            );
          })}
        </div>

        <label className="block space-y-1 text-sm">
          <span className="font-medium text-foreground">Entregador</span>
          <select
            className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
            value={driverId}
            onChange={(e) => setDriverId(e.target.value)}
            disabled={busy}
          >
            {drivers.map((d) => (
              <option key={d.userId} value={d.userId}>
                {d.fullName} — {DRIVER_PRESENCE_LABELS[d.presence]} ({d.activeRuns} ativa(s))
              </option>
            ))}
          </select>
        </label>

        {isOffline ? (
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs space-y-2">
            <p className="font-medium text-foreground">
              Este entregador está {DRIVER_PRESENCE_LABELS[selectedDriver!.presence].toLowerCase()}.
            </p>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={allowOffline}
                onChange={(e) => setAllowOffline(e.target.checked)}
                disabled={busy}
              />
              <span>Confirmar atribuição manual (entrega sem app / contingência)</span>
            </label>
            {allowOffline ? (
              <input
                type="text"
                className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
                placeholder="Justificativa obrigatória (ex.: entrega manual sem app)"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                maxLength={500}
                disabled={busy}
              />
            ) : null}
          </div>
        ) : null}

        {error ? (
          <p className="rounded-md bg-destructive/10 p-2 text-xs text-destructive" role="alert">
            {error}
          </p>
        ) : null}

        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            Cancelar
          </Button>
          <Button
            type="button"
            disabled={busy || !driverId || (isOffline && (!allowOffline || !reason.trim()))}
            onClick={() =>
              onConfirm({
                driverId,
                allowOffline: isOffline && allowOffline,
                reason: reason.trim() || undefined,
              })
            }
          >
            {busy ? 'Atribuindo...' : 'Confirmar lote'}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function DriverFleetBoard({
  drivers,
  runs,
  ordersById,
  busyKey,
  onSaveOrder,
  onResolveException,
}: {
  drivers: FleetDriverItem[];
  runs: FleetRunItem[];
  ordersById: Map<string, DeliveryOrderItem>;
  busyKey: string | null;
  onSaveOrder: (driverId: string, orderIds: string[]) => Promise<void>;
  onResolveException: (orderId: string, version: number, resolution: 'resume' | 'unassign') => Promise<void>;
}) {
  const [draftOrder, setDraftOrder] = React.useState<Record<string, string[]>>({});
  const [suggestedDriver, setSuggestedDriver] = React.useState<string | null>(null);

  const runsByDriver = React.useMemo(() => {
    const map = new Map<string, FleetRunItem[]>();
    for (const r of runs) {
      const list = map.get(r.driverId) ?? [];
      list.push(r);
      map.set(r.driverId, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.stopSequence - b.stopSequence);
    }
    return map;
  }, [runs]);

  const move = (driverId: string, list: string[], index: number, delta: -1 | 1, lockedFirst: boolean) => {
    const nextIdx = index + delta;
    if (nextIdx < (lockedFirst ? 1 : 0) || nextIdx >= list.length) return;
    const copy = [...list];
    const [item] = copy.splice(index, 1);
    copy.splice(nextIdx, 0, item!);
    setDraftOrder((prev) => ({ ...prev, [driverId]: copy }));
  };

  return (
    <Card data-testid="fleet-drivers-board">
      <CardHeader>
        <CardTitle className="text-lg">Entregadores da unidade, jornada e paradas</CardTitle>
        <CardDescription>
          Presença real por heartbeat, localização operacional (com consentimento) e sequência manual ou sugerida de paradas.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {drivers.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Nenhum entregador com vínculo ativo nesta unidade.
          </p>
        ) : (
          <div className="grid gap-4 lg:grid-cols-2">
            {drivers.map((driver) => {
              const driverRuns = runsByDriver.get(driver.userId) ?? [];
              const runMap = new Map(driverRuns.map((r) => [r.orderId, r]));
              const serverIds = driverRuns.map((r) => r.orderId);
              const draft = draftOrder[driver.userId];
              const orderedIds =
                draft && draft.length === serverIds.length && draft.every((id) => runMap.has(id))
                  ? draft
                  : serverIds;
              const isDirty = orderedIds.some((id, idx) => id !== serverIds[idx]);
              const firstLocked = orderedIds.length > 0 && Boolean(runMap.get(orderedIds[0]!)?.isCurrentStop);

              return (
                <div
                  key={driver.userId}
                  data-testid={`fleet-driver-card-${driver.userId}`}
                  className="rounded-lg border border-border p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p className="font-semibold text-foreground">{driver.fullName}</p>
                      <p className="text-xs text-muted-foreground">
                        {driver.lastContactAt
                          ? `Último contato: ${new Date(driver.lastContactAt).toLocaleTimeString('pt-BR')}`
                          : 'Sem jornada ativa'}
                        {driver.returnedToStoreAt
                          ? ` · Retorno: ${new Date(driver.returnedToStoreAt).toLocaleTimeString('pt-BR')}`
                          : ''}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant={PRESENCE_BADGE[driver.presence]}>
                        {DRIVER_PRESENCE_LABELS[driver.presence]}
                      </Badge>
                      <Badge variant="outline">
                        {driver.location
                          ? `GPS ±${Math.round(driver.location.accuracyM)}m${driver.location.stale ? ' (expirando)' : ''}`
                          : driver.gpsConsent
                            ? 'GPS aguardando rota'
                            : 'Sem GPS'}
                      </Badge>
                    </div>
                  </div>

                  {driver.offlineWithActiveRuns ? (
                    <div className="flex items-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                      <WifiOff className="h-4 w-4 shrink-0" />
                      <span>
                        Entregador saiu de linha com {driver.activeRuns} corrida(s) em andamento. Reatribua ou conclua manualmente se necessário.
                      </span>
                    </div>
                  ) : null}

                  {orderedIds.length > 0 ? (
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-medium text-muted-foreground">
                          Grupo de paradas ({orderedIds.length})
                        </span>
                        <div className="flex flex-wrap gap-1.5">
                          {orderedIds.length > 1 ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                const anchor = driver.location
                                  ? { lat: driver.location.latitude, lng: driver.location.longitude }
                                  : null;
                                const next = suggestStopOrderByProximity(driverRuns, ordersById, anchor);
                                setDraftOrder((prev) => ({ ...prev, [driver.userId]: next }));
                                setSuggestedDriver(driver.userId);
                              }}
                            >
                              <Sparkles className="mr-1 h-3.5 w-3.5" />
                              Sugerir ordem
                            </Button>
                          ) : null}
                          {isDirty ? (
                            <Button
                              type="button"
                              size="sm"
                              disabled={busyKey === `reseq:${driver.userId}`}
                              onClick={() =>
                                void onSaveOrder(driver.userId, orderedIds).then(() => {
                                  setDraftOrder((prev) => {
                                    const copy = { ...prev };
                                    delete copy[driver.userId];
                                    return copy;
                                  });
                                })
                              }
                            >
                              <Save className="mr-1 h-3.5 w-3.5" />
                              Salvar ordem
                            </Button>
                          ) : null}
                        </div>
                      </div>

                      {suggestedDriver === driver.userId ? (
                        <p className="text-[11px] text-muted-foreground">
                          Sugestão aproximada por proximidade (linha reta, não é rota viária). Ajuste manualmente se precisar e clique em Salvar ordem.
                        </p>
                      ) : null}

                      <div className="space-y-1.5">
                        {orderedIds.map((orderId, idx) => {
                          const run = runMap.get(orderId)!;
                          const order = ordersById.get(orderId);
                          const locked = run.isCurrentStop && idx === 0;
                          return (
                            <div
                              key={orderId}
                              className="rounded-md border border-border/80 bg-background/60 p-2.5 text-xs space-y-1.5"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="font-semibold text-foreground">
                                    {idx + 1}. Pedido #{run.orderNumber || order?.orderNumber || '—'}
                                  </span>
                                  <Badge variant={run.isCurrentStop ? 'default' : 'secondary'}>
                                    {DELIVERY_RUN_STATE_LABELS[run.runState]}
                                  </Badge>
                                  {run.isCurrentStop ? (
                                    <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-primary">
                                      <Navigation className="h-3 w-3" /> Destino atual
                                    </span>
                                  ) : null}
                                </div>
                                {!locked && orderedIds.length > 1 ? (
                                  <div className="flex items-center gap-1">
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="ghost"
                                      disabled={idx <= (firstLocked ? 1 : 0)}
                                      onClick={() => move(driver.userId, orderedIds, idx, -1, firstLocked)}
                                      aria-label="Subir parada"
                                    >
                                      <ArrowUp className="h-3.5 w-3.5" />
                                    </Button>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="ghost"
                                      disabled={idx >= orderedIds.length - 1}
                                      onClick={() => move(driver.userId, orderedIds, idx, 1, firstLocked)}
                                      aria-label="Descer parada"
                                    >
                                      <ArrowDown className="h-3.5 w-3.5" />
                                    </Button>
                                  </div>
                                ) : null}
                              </div>

                              {run.exception ? (
                                <div className="flex flex-wrap items-center justify-between gap-2 rounded bg-destructive/10 p-2 text-destructive">
                                  <span className="inline-flex items-center gap-1">
                                    <AlertTriangle className="h-3.5 w-3.5" />
                                    {DELIVERY_EXCEPTION_LABELS[run.exception.kind]}
                                    {run.exception.reason ? `: ${run.exception.reason}` : ''}
                                  </span>
                                  <div className="flex gap-1.5">
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      disabled={busyKey === `exc:${orderId}`}
                                      onClick={() =>
                                        void onResolveException(orderId, run.assignmentVersion, 'resume')
                                      }
                                    >
                                      <Check className="mr-1 h-3 w-3" />
                                      Retomar
                                    </Button>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="destructive"
                                      disabled={busyKey === `exc:${orderId}`}
                                      onClick={() =>
                                        void onResolveException(orderId, run.assignmentVersion, 'unassign')
                                      }
                                    >
                                      <RotateCcw className="mr-1 h-3 w-3" />
                                      Devolver à fila
                                    </Button>
                                  </div>
                                </div>
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">Sem corridas atribuídas no momento.</p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
