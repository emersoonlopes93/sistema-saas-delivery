import { useCallback, useMemo, useState } from "react";
import { NavLink } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  MapPin,
  Navigation,
  RefreshCw,
  Truck,
  Users,
} from "lucide-react";
import {
  DELIVERY_AVAILABILITY_LABELS,
  DELIVERY_BATCH_MAX_ORDERS,
  DELIVERY_EXCEPTION_LABELS,
  DELIVERY_RUN_STATE_LABELS,
  DRIVER_PRESENCE_LABELS,
  type DeliveriesOverviewResponse,
  type DeliveryOrderItem,
  type FleetOverviewResponse,
  type DeliveryRouteSnapshot,
} from "@saas/contracts";
import { Permissions } from "@saas/permissions";
import { api, epoch, queries } from "../client";
import { useSession } from "../session";
import { DataState, Message, useCan } from "../ui/kit";
import { FleetRadarMap } from "./FleetRadarMap";

type DeliveriesTab = "radar" | "queue" | "active" | "drivers";

export function DeliveriesScreen() {
  const can = useCan();
  const { scope } = useSession();
  const [tab, setTab] = useState<DeliveriesTab>("radar");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [selectedOrders, setSelectedOrders] = useState<string[]>([]);
  const [batchDriverId, setBatchDriverId] = useState("");
  const [allowOffline, setAllowOffline] = useState(false);
  const [batchReason, setBatchReason] = useState("");
  const [singleDriverByOrder, setSingleDriverByOrder] = useState<Record<string, string>>({});

  const canView = can(Permissions.DELIVERIES_VIEW);
  const canDispatch = can(Permissions.DELIVERIES_DISPATCH);

  const overviewQuery = useQuery({
    queryKey: [scope?.tenantId, scope?.storeId, "deliveries-overview"],
    queryFn: ({ signal }) => api<DeliveriesOverviewResponse>("/deliveries/overview", { signal }),
    enabled: Boolean(scope) && canView,
    refetchInterval: (q) => Math.min(30_000, 5000 * 2 ** q.state.fetchFailureCount),
    refetchIntervalInBackground: false,
  });

  const fleetQuery = useQuery({
    queryKey: [scope?.tenantId, scope?.storeId, "deliveries-fleet-overview"],
    queryFn: ({ signal }) => api<FleetOverviewResponse>("/deliveries/fleet/overview", { signal }),
    enabled: Boolean(scope) && canDispatch,
    refetchInterval: (q) => Math.min(30_000, 5000 * 2 ** q.state.fetchFailureCount),
    refetchIntervalInBackground: false,
  });

  const overview = overviewQuery.data;
  const fleet = fleetQuery.data;
  const loadRoute = useCallback((id:string, signal:AbortSignal)=>api<DeliveryRouteSnapshot>("/deliveries/fleet/drivers/"+encodeURIComponent(id)+"/route",{signal}),[scope?.tenantId,scope?.storeId]);

  const ordersById = useMemo(() => {
    const map = new Map<string, DeliveryOrderItem>();
    if (!overview) return map;
    for (const o of [
      ...overview.awaitingAssignment,
      ...overview.activeDeliveries,
      ...overview.completedDeliveries,
      ...(overview.unknownOwnershipDeliveries ?? []),
    ]) {
      map.set(o.id, o);
    }
    return map;
  }, [overview]);

  const driversList = fleet?.drivers ?? [];
  const fleetDriversById = useMemo(
    () => new Map(driversList.map((d) => [d.userId, d])),
    [driversList],
  );

  const selectedDriverMeta = batchDriverId ? fleetDriversById.get(batchDriverId) : undefined;
  const selectedDriverNeedsOfflineOverride = Boolean(
    selectedDriverMeta &&
      (selectedDriverMeta.presence === "offline" ||
        selectedDriverMeta.presence === "paused" ||
        selectedDriverMeta.presence === "no_signal"),
  );

  async function runAction(fn: () => Promise<void>, okMessage: string) {
    const captured = epoch.generation;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await fn();
      if (captured === epoch.generation) {
        setNotice(okMessage);
        await queries.invalidateQueries();
        await Promise.all([overviewQuery.refetch(), canDispatch ? fleetQuery.refetch() : Promise.resolve()]);
      }
    } catch (e) {
      if (captured === epoch.generation) {
        setError(e instanceof Error ? e.message : "Não foi possível concluir a ação.");
      }
    } finally {
      if (captured === epoch.generation) setBusy(false);
    }
  }

  const toggleOrderSelection = (orderId: string) => {
    setSelectedOrders((prev) => {
      if (prev.includes(orderId)) return prev.filter((id) => id !== orderId);
      if (prev.length >= DELIVERY_BATCH_MAX_ORDERS) return prev;
      return [...prev, orderId];
    });
  };

  const assignSingle = (order: DeliveryOrderItem) => {
    const driverId = singleDriverByOrder[order.id];
    if (!driverId) return;
    void runAction(
      () =>
        api(`/deliveries/orders/${order.id}/assign`, {
          method: "POST",
          body: JSON.stringify({
            driverId,
            expectedAssignmentVersion: order.assignmentVersion ?? 0,
          }),
        }).then(() => {
          setSingleDriverByOrder((prev) => ({ ...prev, [order.id]: "" }));
        }),
      `Entregador atribuído ao pedido #${order.orderNumber}.`,
    );
  };

  const assignBatch = () => {
    if (!batchDriverId || selectedOrders.length === 0) return;
    const items = selectedOrders
      .map((orderId) => ordersById.get(orderId))
      .filter((o): o is DeliveryOrderItem => Boolean(o))
      .map((o) => ({
        orderId: o.id,
        expectedAssignmentVersion: o.assignmentVersion ?? 0,
      }));
    if (items.length === 0) return;
    void runAction(
      () =>
        api("/deliveries/fleet/batch-assign", {
          method: "POST",
          body: JSON.stringify({
            driverId: batchDriverId,
            items,
            allowOffline: selectedDriverNeedsOfflineOverride ? allowOffline : undefined,
            reason: batchReason.trim() || undefined,
          }),
        }).then(() => {
          setSelectedOrders([]);
          setBatchDriverId("");
          setAllowOffline(false);
          setBatchReason("");
        }),
      `${items.length} pedido(s) atribuído(s) em lote.`,
    );
  };

  const resolveException = (orderId: string, expectedAssignmentVersion: number, resolution: "resume" | "unassign") => {
    void runAction(
      () =>
        api(`/deliveries/fleet/orders/${orderId}/resolve-exception`, {
          method: "POST",
          body: JSON.stringify({ expectedAssignmentVersion, resolution }),
        }).then(() => undefined),
      resolution === "resume"
        ? "Entrega retomada pelo entregador."
        : "Pedido devolvido à fila de despacho.",
    );
  };

  const moveStop = (driverId: string, driverOrderIds: string[], index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= driverOrderIds.length) return;
    const nextIds = [...driverOrderIds];
    const tmp = nextIds[index]!;
    nextIds[index] = nextIds[target]!;
    nextIds[target] = tmp;
    void runAction(
      () =>
        api("/deliveries/fleet/resequence", {
          method: "POST",
          body: JSON.stringify({ driverId, orderIds: nextIds }),
        }).then(() => undefined),
      "Ordem das paradas atualizada.",
    );
  };

  if (!canView) {
    return (
      <>
        <div className="page-head">
          <p className="eyebrow">LOGÍSTICA</p>
          <h1>Entregas e Radar</h1>
        </div>
        <Message error>Você não tem permissão para visualizar entregas nesta unidade.</Message>
      </>
    );
  }

  const onlineDriversCount = driversList.filter(
    (d) => d.presence === "available" || d.presence === "on_route",
  ).length;
  const trackedDriversCount = driversList.filter((d) => d.location !== null).length;
  const queueCount = overview?.awaitingAssignment.length ?? 0;
  const activeCount = overview?.activeDeliveries.length ?? 0;
  const unknownOwnershipList = overview?.unknownOwnershipDeliveries ?? [];

  return (
    <>
      <div className="orders-header-row">
        <div className="page-head">
          <p className="eyebrow">LOGÍSTICA EM TEMPO REAL</p>
          <h1>Entregas e Radar</h1>
        </div>
        <button
          type="button"
          className="ghost-btn orders-refresh-btn"
          disabled={busy}
          onClick={() => {
            void overviewQuery.refetch();
            if (canDispatch) void fleetQuery.refetch();
          }}
        >
          <RefreshCw size={16} />
          Atualizar
        </button>
      </div>

      {error && <Message error>{error}</Message>}
      {notice && <Message>{notice}</Message>}

      <section className="panel" style={{ padding: 12 }}>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
            gap: 8,
            textAlign: "center",
          }}
        >
          <div>
            <strong style={{ fontSize: 18 }}>{trackedDriversCount}</strong>
            <div style={{ fontSize: 11, opacity: 0.75 }}>No radar</div>
          </div>
          <div>
            <strong style={{ fontSize: 18 }}>{onlineDriversCount}</strong>
            <div style={{ fontSize: 11, opacity: 0.75 }}>Online</div>
          </div>
          <div>
            <strong style={{ fontSize: 18 }}>{queueCount}</strong>
            <div style={{ fontSize: 11, opacity: 0.75 }}>Na fila</div>
          </div>
          <div>
            <strong style={{ fontSize: 18 }}>{activeCount}</strong>
            <div style={{ fontSize: 11, opacity: 0.75 }}>Em rota</div>
          </div>
        </div>
      </section>

      {fleet && fleet.rejections.length > 0 && (
        <Message error>
          <AlertTriangle size={16} />
          {fleet.rejections.length} recusa(s) recente(s) nas últimas 24h. Verifique a fila de despacho.
        </Message>
      )}

      {fleet && fleet.drivers.some((d) => d.offlineWithActiveRuns) && (
        <Message error>
          <AlertTriangle size={16} />
          Há entregador offline/pausado com entregas ativas. Reatribua ou verifique o status na aba Em rota.
        </Message>
      )}

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
          gap: 6,
          marginBottom: 12,
        }}
      >
        {(
          [
            ["radar", "Radar", MapPin],
            ["queue", `Fila (${queueCount})`, Truck],
            ["active", `Em rota (${activeCount})`, Navigation],
            ["drivers", `Frota (${driversList.length})`, Users],
          ] as const
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 3,
              padding: "8px 4px",
              borderRadius: 10,
              fontSize: 11,
              fontWeight: 700,
              border: "1px solid var(--border, #e5e7eb)",
              background: tab === id ? "var(--accent, #ea580c)" : "var(--card, transparent)",
              color: tab === id ? "#fff" : "inherit",
            }}
          >
            <Icon size={16} />
            <span>{label}</span>
          </button>
        ))}
      </div>

      <DataState query={overviewQuery}>
        {overview && (
          <>
            {tab === "radar" && (
              <>
                {canDispatch ? (
                  <FleetRadarMap
                    key={scope?.tenantId+':'+scope?.storeId}
                    drivers={driversList}
                    runs={fleet?.runs ?? []}
                    ordersById={ordersById}
                    storeOrigin={fleet?.storeOrigin}
                    loadRoute={loadRoute}
                  />
                ) : (
                  <Message>
                    Permissão de despacho necessária para visualizar o mapa da frota em tempo real.
                  </Message>
                )}

                <section className="panel">
                  <h2>Entregadores rastreados agora</h2>
                  {driversList.filter((d) => d.location !== null).length === 0 ? (
                    <p style={{ fontSize: 13, opacity: 0.75 }}>
                      Nenhum entregador enviando GPS neste momento. Assim que ficarem online no app Entregador, aparecerão aqui e no mapa.
                    </p>
                  ) : (
                    <div style={{ display: "grid", gap: 8 }}>
                      {driversList
                        .filter((d) => d.location !== null)
                        .map((d) => (
                          <div
                            key={d.userId}
                            style={{
                              display: "flex",
                              justifyContent: "space-between",
                              alignItems: "center",
                              gap: 8,
                              padding: "8px 10px",
                              borderRadius: 10,
                              border: "1px solid var(--border, #e5e7eb)",
                            }}
                          >
                            <div>
                              <strong>{d.fullName}</strong>
                              <div style={{ fontSize: 12, opacity: 0.75 }}>
                                {DRIVER_PRESENCE_LABELS[d.presence] ?? d.presence} ·{" "}
                                {d.inRouteRuns > 0
                                  ? `${d.inRouteRuns} em rota`
                                  : "Disponível / retornando"}
                              </div>
                            </div>
                            <span className="badge">
                              {d.location?.stale
                                ? "Sinal atrasado"
                                : new Date(d.location!.capturedAt).toLocaleTimeString("pt-BR", {
                                    hour: "2-digit",
                                    minute: "2-digit",
                                  })}
                            </span>
                          </div>
                        ))}
                    </div>
                  )}
                </section>
              </>
            )}

            {tab === "queue" && (
              <>
                {unknownOwnershipList.length > 0 && (
                  <section className="panel">
                    <h2>Logística não identificada ({unknownOwnershipList.length})</h2>
                    {unknownOwnershipList.map((o) => (
                      <article className="item" key={o.id}>
                        <div className="card-top">
                          <strong>Pedido #{o.orderNumber}</strong>
                          <span>{o.customerName}</span>
                        </div>
                        <div className="actions">
                          <button
                            disabled={busy}
                            onClick={() =>
                              void runAction(
                                () =>
                                  api(`/orders/${o.id}/delivery-ownership`, {
                                    method: "PATCH",
                                    body: JSON.stringify({ deliveryOwnership: "merchant" }),
                                  }).then(() => undefined),
                                `Pedido #${o.orderNumber} definido como entrega própria.`,
                              )
                            }
                          >
                            Entrega própria
                          </button>
                          <button
                            disabled={busy}
                            onClick={() =>
                              void runAction(
                                () =>
                                  api(`/orders/${o.id}/delivery-ownership`, {
                                    method: "PATCH",
                                    body: JSON.stringify({ deliveryOwnership: "marketplace" }),
                                  }).then(() => undefined),
                                `Pedido #${o.orderNumber} definido como entrega parceira.`,
                              )
                            }
                          >
                            Entrega parceira
                          </button>
                        </div>
                      </article>
                    ))}
                  </section>
                )}

                {canDispatch && selectedOrders.length > 0 && (
                  <section className="panel">
                    <h2>Atribuir em lote ({selectedOrders.length} selecionado(s))</h2>
                    <label>
                      Entregador
                      <select
                        value={batchDriverId}
                        onChange={(e) => setBatchDriverId(e.target.value)}
                      >
                        <option value="">Selecione um entregador</option>
                        {overview.drivers.map((d) => {
                          const f = fleetDriversById.get(d.userId);
                          const presenceLabel = f
                            ? DRIVER_PRESENCE_LABELS[f.presence]
                            : DELIVERY_AVAILABILITY_LABELS[d.availability];
                          return (
                            <option key={d.userId} value={d.userId}>
                              {d.fullName} · {presenceLabel} ({d.activeAssignedCount} ativa(s))
                            </option>
                          );
                        })}
                      </select>
                    </label>
                    {selectedDriverNeedsOfflineOverride && (
                      <>
                        <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <input
                            type="checkbox"
                            checked={allowOffline}
                            onChange={(e) => setAllowOffline(e.target.checked)}
                          />
                          Autorizar contingência (entregador offline/pausado)
                        </label>
                        <label>
                          Justificativa da contingência
                          <input
                            type="text"
                            value={batchReason}
                            onChange={(e) => setBatchReason(e.target.value)}
                            placeholder="Ex.: Entregador saindo da loja agora"
                          />
                        </label>
                      </>
                    )}
                    <div className="actions">
                      <button
                        className="primary"
                        disabled={
                          busy ||
                          !batchDriverId ||
                          (selectedDriverNeedsOfflineOverride && (!allowOffline || !batchReason.trim()))
                        }
                        onClick={assignBatch}
                      >
                        Atribuir lote
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setSelectedOrders([])}
                      >
                        Limpar seleção
                      </button>
                    </div>
                  </section>
                )}

                <section className="panel">
                  <h2>Aguardando entregador ({overview.awaitingAssignment.length})</h2>
                  {overview.awaitingAssignment.length === 0 ? (
                    <p style={{ fontSize: 13, opacity: 0.75 }}>
                      <CheckCircle2 size={14} style={{ verticalAlign: "text-bottom", marginRight: 4 }} />
                      Nenhum pedido aguardando atribuição.
                    </p>
                  ) : (
                    overview.awaitingAssignment.map((o) => (
                      <article className="item" key={o.id}>
                        <div className="card-top">
                          <label style={{ display: "flex", alignItems: "center", gap: 8, margin: 0 }}>
                            {canDispatch && (
                              <input
                                type="checkbox"
                                checked={selectedOrders.includes(o.id)}
                                onChange={() => toggleOrderSelection(o.id)}
                              />
                            )}
                            <strong>Pedido #{o.orderNumber}</strong>
                          </label>
                          <NavLink to={`/orders/${o.id}`} className="text-button">
                            Abrir
                          </NavLink>
                        </div>
                        <p>{o.customerName}</p>
                        {o.deliveryAddress && (
                          <p style={{ fontSize: 12, opacity: 0.8 }}>
                            {[o.deliveryAddress.street, o.deliveryAddress.number, o.deliveryAddress.neighborhood]
                              .filter(Boolean)
                              .join(", ")}
                          </p>
                        )}
                        {canDispatch && (
                          <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
                            <select
                              style={{ flex: 1 }}
                              value={singleDriverByOrder[o.id] ?? ""}
                              onChange={(e) =>
                                setSingleDriverByOrder((prev) => ({ ...prev, [o.id]: e.target.value }))
                              }
                            >
                              <option value="">Selecionar entregador…</option>
                              {overview.drivers.map((d) => (
                                <option key={d.userId} value={d.userId}>
                                  {d.fullName} · {DELIVERY_AVAILABILITY_LABELS[d.availability]} ({d.activeAssignedCount})
                                </option>
                              ))}
                            </select>
                            <button
                              className="primary"
                              disabled={busy || !singleDriverByOrder[o.id]}
                              onClick={() => assignSingle(o)}
                            >
                              Atribuir
                            </button>
                          </div>
                        )}
                      </article>
                    ))
                  )}
                </section>
              </>
            )}

            {tab === "active" && (
              <section className="panel">
                <h2>Corridas ativas ({fleet?.runs.length ?? overview.activeDeliveries.length})</h2>
                {fleet && fleet.runs.length > 0 ? (
                  (() => {
                    const byDriver = new Map<string, typeof fleet.runs>();
                    for (const run of fleet.runs) {
                      const list = byDriver.get(run.driverId) ?? [];
                      list.push(run);
                      byDriver.set(run.driverId, list);
                    }
                    return Array.from(byDriver.entries()).map(([driverId, driverRuns]) => {
                      const driver = fleetDriversById.get(driverId);
                      const ordered = [...driverRuns].sort((a, b) => a.stopSequence - b.stopSequence);
                      const ids = ordered.map((r) => r.orderId);
                      return (
                        <div
                          key={driverId}
                          style={{
                            border: "1px solid var(--border, #e5e7eb)",
                            borderRadius: 12,
                            padding: 10,
                            marginBottom: 10,
                          }}
                        >
                          <div className="card-top">
                            <strong>{driver?.fullName || "Entregador"}</strong>
                            <span className="badge">
                              {driver ? DRIVER_PRESENCE_LABELS[driver.presence] : "Ativo"}
                            </span>
                          </div>
                          {ordered.map((run, idx) => (
                            <article className="item" key={run.orderId} style={{ marginTop: 8 }}>
                              <div className="card-top">
                                <strong>
                                  Parada {run.stopSequence} · Pedido #{run.orderNumber}
                                </strong>
                                <span className="badge">
                                  {DELIVERY_RUN_STATE_LABELS[run.runState] ?? run.runState}
                                </span>
                              </div>
                              {run.exception && (
                                <Message error>
                                  Ocorrência:{" "}
                                  {DELIVERY_EXCEPTION_LABELS[run.exception.kind] ?? run.exception.kind}
                                  {run.exception.reason ? ` — ${run.exception.reason}` : ""}
                                </Message>
                              )}
                              <div className="actions" style={{ marginTop: 6 }}>
                                <NavLink to={`/orders/${run.orderId}`} className="text-button">
                                  Ver pedido
                                </NavLink>
                                {canDispatch && ordered.length > 1 && (
                                  <>
                                    <button
                                      type="button"
                                      disabled={busy || idx === 0}
                                      onClick={() => moveStop(driverId, ids, idx, -1)}
                                      aria-label="Subir parada"
                                    >
                                      <ArrowUp size={14} />
                                    </button>
                                    <button
                                      type="button"
                                      disabled={busy || idx === ordered.length - 1}
                                      onClick={() => moveStop(driverId, ids, idx, 1)}
                                      aria-label="Descer parada"
                                    >
                                      <ArrowDown size={14} />
                                    </button>
                                  </>
                                )}
                                {canDispatch && run.runState === "exception" && (
                                  <>
                                    <button
                                      className="primary"
                                      disabled={busy}
                                      onClick={() =>
                                        resolveException(run.orderId, run.assignmentVersion, "resume")
                                      }
                                    >
                                      Retomar
                                    </button>
                                    <button
                                      disabled={busy}
                                      onClick={() =>
                                        resolveException(run.orderId, run.assignmentVersion, "unassign")
                                      }
                                    >
                                      Devolver à fila
                                    </button>
                                  </>
                                )}
                              </div>
                            </article>
                          ))}
                        </div>
                      );
                    });
                  })()
                ) : overview.activeDeliveries.length === 0 ? (
                  <p style={{ fontSize: 13, opacity: 0.75 }}>Nenhuma entrega ativa no momento.</p>
                ) : (
                  overview.activeDeliveries.map((o) => (
                    <article className="item" key={o.id}>
                      <div className="card-top">
                        <strong>Pedido #{o.orderNumber}</strong>
                        <NavLink to={`/orders/${o.id}`} className="text-button">
                          Abrir
                        </NavLink>
                      </div>
                      <p>
                        {o.customerName} · Entregador: {o.assignedDriver?.fullName || "—"}
                      </p>
                    </article>
                  ))
                )}
              </section>
            )}

            {tab === "drivers" && (
              <section className="panel">
                <h2>Entregadores da unidade ({overview.drivers.length})</h2>
                {overview.drivers.length === 0 ? (
                  <p style={{ fontSize: 13, opacity: 0.75 }}>
                    Nenhum entregador cadastrado nesta unidade.
                  </p>
                ) : (
                  overview.drivers.map((d) => {
                    const f = fleetDriversById.get(d.userId);
                    return (
                      <article className="item" key={d.userId}>
                        <div className="card-top">
                          <strong>{d.fullName}</strong>
                          <span className="badge">
                            {f
                              ? DRIVER_PRESENCE_LABELS[f.presence]
                              : DELIVERY_AVAILABILITY_LABELS[d.availability]}
                          </span>
                        </div>
                        <p style={{ fontSize: 12, opacity: 0.8 }}>
                          Corridas ativas: {f?.activeRuns ?? d.activeAssignedCount} · GPS:{" "}
                          {f?.location
                            ? f.location.stale
                              ? "Sinal atrasado"
                              : "Ativo no radar"
                            : "Sem posição"}
                        </p>
                      </article>
                    );
                  })
                )}
              </section>
            )}
          </>
        )}
      </DataState>
    </>
  );
}
