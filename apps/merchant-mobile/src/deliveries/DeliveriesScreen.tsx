import { useCallback, useMemo, useState } from "react";
import { NavLink } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Bike,
  CheckCircle2,
  ChevronRight,
  Clock,
  ShoppingBag,
} from "lucide-react";
import {
  DELIVERY_AVAILABILITY_LABELS,
  DELIVERY_BATCH_MAX_ORDERS,
  DELIVERY_EXCEPTION_LABELS,
  DELIVERY_RUN_STATE_LABELS,
  DRIVER_PRESENCE_LABELS,
  type DeliveriesOverviewResponse,
  type DeliveryOrderItem,
  type DeliveryRouteSnapshot,
  type FleetOverviewResponse,
} from "@saas/contracts";
import { Permissions } from "@saas/permissions";
import { api, epoch, queries } from "../client";
import { useSession } from "../session";
import { SectionHeader } from "../ui/domain";
import { getInitials } from "../ui/redesign-helpers";
import {
  Button,
  DataState,
  EmptyState,
  Message,
  PageHeader,
  SegmentedControl,
  Sheet,
  StatusBadge,
  TabBar,
  useCan,
} from "../ui/kit";
import { useToast } from "../ui/toast";
import { FleetRadarMap } from "./FleetRadarMap";

type DeliveriesTab = "radar" | "operation" | "drivers";
type OperationSection = "queue" | "active";

export function DeliveriesScreen() {
  const can = useCan();
  const { scope } = useSession();
  const { showToast } = useToast();
  const [tab, setTab] = useState<DeliveriesTab>("radar");
  const [opSection, setOpSection] = useState<OperationSection>("queue");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [selectedOrders, setSelectedOrders] = useState<string[]>([]);
  const [batchDriverId, setBatchDriverId] = useState("");
  const [allowOffline, setAllowOffline] = useState(false);
  const [batchReason, setBatchReason] = useState("");
  const [singleDriverByOrder, setSingleDriverByOrder] = useState<
    Record<string, string>
  >({});
  const [quickAssignOrder, setQuickAssignOrder] =
    useState<DeliveryOrderItem | null>(null);
  const [quickDriverId, setQuickDriverId] = useState("");

  const canView = can(Permissions.DELIVERIES_VIEW);
  const canDispatch = can(Permissions.DELIVERIES_DISPATCH);

  const overviewQuery = useQuery({
    queryKey: [scope?.tenantId, scope?.storeId, "deliveries-overview"],
    queryFn: ({ signal }) =>
      api<DeliveriesOverviewResponse>("/deliveries/overview", { signal }),
    enabled: Boolean(scope) && canView,
    refetchInterval: (q) =>
      Math.min(30_000, 5000 * 2 ** q.state.fetchFailureCount),
    refetchIntervalInBackground: false,
  });

  const fleetQuery = useQuery({
    queryKey: [scope?.tenantId, scope?.storeId, "deliveries-fleet-overview"],
    queryFn: ({ signal }) =>
      api<FleetOverviewResponse>("/deliveries/fleet/overview", { signal }),
    enabled: Boolean(scope) && canDispatch,
    refetchInterval: (q) =>
      Math.min(30_000, 5000 * 2 ** q.state.fetchFailureCount),
    refetchIntervalInBackground: false,
  });

  const overview = overviewQuery.data;
  const fleet = fleetQuery.data;
  const loadRoute = useCallback(
    (id: string, signal: AbortSignal) =>
      api<DeliveryRouteSnapshot>(
        "/deliveries/fleet/drivers/" + encodeURIComponent(id) + "/route",
        { signal },
      ),
    [scope?.tenantId, scope?.storeId],
  );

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

  const selectedDriverMeta = batchDriverId
    ? fleetDriversById.get(batchDriverId)
    : undefined;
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
        showToast({ title: okMessage, tone: "success" });
        await queries.invalidateQueries();
        await Promise.all([
          overviewQuery.refetch(),
          canDispatch ? fleetQuery.refetch() : Promise.resolve(),
        ]);
      }
    } catch (e) {
      if (captured === epoch.generation) {
        setError(
          e instanceof Error ? e.message : "Não foi possível concluir a ação.",
        );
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

  const assignSingle = (order: DeliveryOrderItem, driverId?: string) => {
    const targetDriverId = driverId ?? singleDriverByOrder[order.id];
    if (!targetDriverId) return;
    void runAction(
      () =>
        api(`/deliveries/orders/${order.id}/assign`, {
          method: "POST",
          body: JSON.stringify({
            driverId: targetDriverId,
            expectedAssignmentVersion: order.assignmentVersion ?? 0,
          }),
        }).then(() => {
          setSingleDriverByOrder((prev) => ({ ...prev, [order.id]: "" }));
          setQuickAssignOrder(null);
          setQuickDriverId("");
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
            allowOffline: selectedDriverNeedsOfflineOverride
              ? allowOffline
              : undefined,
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

  const resolveException = (
    orderId: string,
    expectedAssignmentVersion: number,
    resolution: "resume" | "unassign",
  ) => {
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

  const moveStop = (
    driverId: string,
    driverOrderIds: string[],
    index: number,
    delta: -1 | 1,
  ) => {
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
      <div className="stack">
        <PageHeader title="Entregas e Radar" />
        <EmptyState
          title="Acesso restrito"
          hint="Você não tem permissão para visualizar entregas nesta unidade."
        />
      </div>
    );
  }

  const queueCount = overview?.awaitingAssignment.length ?? 0;
  const activeCount = overview?.activeDeliveries.length ?? 0;
  const unknownOwnershipList = overview?.unknownOwnershipDeliveries ?? [];
  const activeRunsCount = fleet?.runs.length ?? activeCount;

  const lastUpdateTime = overviewQuery.dataUpdatedAt
    ? new Date(overviewQuery.dataUpdatedAt).toLocaleTimeString("pt-BR", {
        hour: "2-digit",
        minute: "2-digit",
      })
    : null;

  return (
    <div className="stack">
      <PageHeader
        title="Entregas e Radar"
        subtitle={
          lastUpdateTime ? `Atualizado às ${lastUpdateTime}` : undefined
        }
      />

      <TabBar
        ariaLabel="Áreas de entregas"
        activeId={tab}
        onChange={setTab}
        items={[
          { id: "radar", label: "Radar" },
          {
            id: "operation",
            label: "Operação",
            count: queueCount + activeCount > 0 ? queueCount + activeCount : undefined,
          },
          {
            id: "drivers",
            label: "Entregadores",
            count: driversList.length > 0 ? driversList.length : undefined,
          },
        ]}
      />

      <div className="fleet-summary-bar" role="status">
        <div className="fleet-summary-cell is-route">
          <Bike size={18} aria-hidden="true" />
          <span className="tabular">{activeRunsCount} em rota</span>
        </div>
        <div className="fleet-summary-cell is-waiting">
          <Clock size={17} aria-hidden="true" />
          <span className="tabular">{queueCount} aguardando</span>
        </div>
      </div>

      {error && <Message error>{error}</Message>}
      {notice && <Message>{notice}</Message>}

      {fleet && fleet.rejections.length > 0 && (
        <Message error>
          <AlertTriangle size={16} />
          <span>
            {fleet.rejections.length} recusa(s) recente(s) nas últimas 24h.
            Verifique a fila na aba Operação.
          </span>
        </Message>
      )}

      {fleet && fleet.drivers.some((d) => d.offlineWithActiveRuns) && (
        <Message error>
          <AlertTriangle size={16} />
          <span>
            Há entregador offline/pausado com entregas ativas. Verifique na aba
            Operação.
          </span>
        </Message>
      )}

      <DataState query={overviewQuery} rows={4}>
        {overview && (
          <>
            {tab === "radar" && (
              <div className="stack">
                {canDispatch ? (
                  <FleetRadarMap
                    key={scope?.tenantId + ":" + scope?.storeId}
                    drivers={driversList}
                    runs={fleet?.runs ?? []}
                    ordersById={ordersById}
                    storeOrigin={fleet?.storeOrigin}
                    loadRoute={loadRoute}
                  />
                ) : (
                  <Message>
                    Permissão de despacho necessária para visualizar o mapa da
                    frota em tempo real.
                  </Message>
                )}

                <section className="stack" style={{ gap: 8 }}>
                  <SectionHeader
                    title="Corridas ativas"
                    className="mt-0 mb-0"
                    action={
                      activeCount > 0 ? (
                        <button
                          type="button"
                          onClick={() => {
                            setOpSection("active");
                            setTab("operation");
                          }}
                        >
                          Gerenciar <ChevronRight size={15} />
                        </button>
                      ) : undefined
                    }
                  />
                  {fleet && fleet.runs.length > 0 ? (
                    fleet.runs.slice(0, 4).map((run) => {
                      const d = fleetDriversById.get(run.driverId);
                      return (
                        <NavLink
                          key={run.orderId}
                          to={`/orders/${run.orderId}`}
                          className="fleet-driver-row"
                        >
                          <span className="fleet-avatar" aria-hidden="true">
                            {getInitials(d?.fullName || "Entregador")}
                          </span>
                          <div className="fleet-driver-info">
                            <strong>{d?.fullName || "Entregador"}</strong>
                            <span>
                              Pedido #{run.orderNumber} ·{" "}
                              <span style={{ color: "var(--accent)", fontWeight: 650 }}>
                                {DELIVERY_RUN_STATE_LABELS[run.runState] ??
                                  run.runState}
                              </span>
                            </span>
                          </div>
                          <ChevronRight size={17} color="var(--muted)" />
                        </NavLink>
                      );
                    })
                  ) : overview.activeDeliveries.length > 0 ? (
                    overview.activeDeliveries.slice(0, 4).map((o) => (
                      <NavLink
                        key={o.id}
                        to={`/orders/${o.id}`}
                        className="fleet-driver-row"
                      >
                        <span className="fleet-avatar" aria-hidden="true">
                          {getInitials(o.assignedDriver?.fullName || "E")}
                        </span>
                        <div className="fleet-driver-info">
                          <strong>
                            {o.assignedDriver?.fullName || "Entregador"}
                          </strong>
                          <span>Pedido #{o.orderNumber} · Em rota</span>
                        </div>
                        <ChevronRight size={17} color="var(--muted)" />
                      </NavLink>
                    ))
                  ) : (
                    <EmptyState
                      title="Nenhuma corrida ativa"
                      hint="Corridas em andamento aparecerão aqui."
                    />
                  )}
                </section>

                <section className="stack" style={{ gap: 8 }}>
                  <SectionHeader
                    title="Aguardando entregador"
                    className="mt-0 mb-0"
                    action={
                      queueCount > 0 ? (
                        <button
                          type="button"
                          onClick={() => {
                            setOpSection("queue");
                            setTab("operation");
                          }}
                        >
                          Ver fila <ChevronRight size={15} />
                        </button>
                      ) : undefined
                    }
                  />
                  {overview.awaitingAssignment.length === 0 ? (
                    <div className="fleet-driver-row">
                      <CheckCircle2 size={18} color="var(--accent)" />
                      <span className="muted" style={{ fontSize: 13 }}>
                        Nenhum pedido aguardando atribuição.
                      </span>
                    </div>
                  ) : (
                    overview.awaitingAssignment.slice(0, 4).map((o) => (
                      <div key={o.id} className="fleet-driver-row">
                        <span className="recent-order-icon" aria-hidden="true">
                          <ShoppingBag size={18} />
                        </span>
                        <div className="fleet-driver-info">
                          <strong className="tabular">
                            Pedido #{o.orderNumber}
                          </strong>
                          <span>{o.customerName}</span>
                        </div>
                        {canDispatch ? (
                          <button
                            type="button"
                            className="compact-btn primary"
                            disabled={busy}
                            onClick={() => {
                              setQuickAssignOrder(o);
                              setQuickDriverId("");
                            }}
                          >
                            Atribuir
                          </button>
                        ) : (
                          <NavLink
                            to={`/orders/${o.id}`}
                            className="compact-btn"
                          >
                            Abrir
                          </NavLink>
                        )}
                      </div>
                    ))
                  )}
                </section>
              </div>
            )}

            {tab === "operation" && (
              <div className="stack">
                <SegmentedControl
                  ariaLabel="Seção operacional"
                  value={opSection}
                  onChange={setOpSection}
                  items={[
                    { id: "queue", label: `Fila (${queueCount})` },
                    { id: "active", label: `Em rota (${activeRunsCount})` },
                  ]}
                />

                {opSection === "queue" && (
                  <>
                    {unknownOwnershipList.length > 0 && (
                      <section className="section-card">
                        <h2>
                          Logística não identificada (
                          {unknownOwnershipList.length})
                        </h2>
                        {unknownOwnershipList.map((o) => (
                          <article className="item" key={o.id}>
                            <div className="order-card-top">
                              <strong>Pedido #{o.orderNumber}</strong>
                              <span className="muted">{o.customerName}</span>
                            </div>
                            <div className="actions">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  void runAction(
                                    () =>
                                      api(
                                        `/orders/${o.id}/delivery-ownership`,
                                        {
                                          method: "PATCH",
                                          body: JSON.stringify({
                                            deliveryOwnership: "merchant",
                                          }),
                                        },
                                      ).then(() => undefined),
                                    `Pedido #${o.orderNumber} definido como entrega própria.`,
                                  )
                                }
                              >
                                Entrega própria
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  void runAction(
                                    () =>
                                      api(
                                        `/orders/${o.id}/delivery-ownership`,
                                        {
                                          method: "PATCH",
                                          body: JSON.stringify({
                                            deliveryOwnership: "marketplace",
                                          }),
                                        },
                                      ).then(() => undefined),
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
                      <section className="section-card">
                        <h2>
                          Atribuir em lote ({selectedOrders.length}{" "}
                          selecionado(s))
                        </h2>
                        <label style={{ marginBottom: 0 }}>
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
                                  {d.fullName} · {presenceLabel} (
                                  {d.activeAssignedCount} ativa(s))
                                </option>
                              );
                            })}
                          </select>
                        </label>
                        {selectedDriverNeedsOfflineOverride && (
                          <>
                            <label className="checkbox" style={{ marginBottom: 0 }}>
                              <input
                                type="checkbox"
                                checked={allowOffline}
                                onChange={(e) =>
                                  setAllowOffline(e.target.checked)
                                }
                              />
                              <span>
                                Autorizar contingência (entregador
                                offline/pausado)
                              </span>
                            </label>
                            <label style={{ marginBottom: 0 }}>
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
                          <Button
                            variant="primary"
                            disabled={
                              busy ||
                              !batchDriverId ||
                              (selectedDriverNeedsOfflineOverride &&
                                (!allowOffline || !batchReason.trim()))
                            }
                            onClick={assignBatch}
                          >
                            Atribuir lote
                          </Button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => setSelectedOrders([])}
                          >
                            Limpar
                          </button>
                        </div>
                      </section>
                    )}

                    <section className="section-card">
                      <h2>
                        Aguardando entregador (
                        {overview.awaitingAssignment.length})
                      </h2>
                      {overview.awaitingAssignment.length === 0 ? (
                        <EmptyState
                          title="Fila vazia"
                          hint="Nenhum pedido aguardando atribuição."
                          icon={<CheckCircle2 size={22} />}
                        />
                      ) : (
                        overview.awaitingAssignment.map((o) => (
                          <article className="item" key={o.id}>
                            <div className="order-card-top">
                              <label
                                className="checkbox"
                                style={{ marginBottom: 0 }}
                              >
                                {canDispatch && (
                                  <input
                                    type="checkbox"
                                    checked={selectedOrders.includes(o.id)}
                                    onChange={() => toggleOrderSelection(o.id)}
                                  />
                                )}
                                <strong className="tabular">
                                  Pedido #{o.orderNumber}
                                </strong>
                              </label>
                              <NavLink
                                to={`/orders/${o.id}`}
                                className="text-button"
                              >
                                Abrir
                              </NavLink>
                            </div>
                            <p style={{ fontSize: 13.5 }}>{o.customerName}</p>
                            {o.deliveryAddress && (
                              <p className="muted" style={{ fontSize: 12 }}>
                                {[
                                  o.deliveryAddress.street,
                                  o.deliveryAddress.number,
                                  o.deliveryAddress.neighborhood,
                                ]
                                  .filter(Boolean)
                                  .join(", ")}
                              </p>
                            )}
                            {canDispatch && (
                              <div
                                style={{
                                  display: "flex",
                                  gap: 8,
                                  marginTop: 6,
                                }}
                              >
                                <select
                                  style={{ flex: 1 }}
                                  value={singleDriverByOrder[o.id] ?? ""}
                                  onChange={(e) =>
                                    setSingleDriverByOrder((prev) => ({
                                      ...prev,
                                      [o.id]: e.target.value,
                                    }))
                                  }
                                >
                                  <option value="">
                                    Selecionar entregador…
                                  </option>
                                  {overview.drivers.map((d) => (
                                    <option key={d.userId} value={d.userId}>
                                      {d.fullName} ·{" "}
                                      {
                                        DELIVERY_AVAILABILITY_LABELS[
                                          d.availability
                                        ]
                                      }{" "}
                                      ({d.activeAssignedCount})
                                    </option>
                                  ))}
                                </select>
                                <button
                                  type="button"
                                  className="compact-btn primary"
                                  disabled={
                                    busy || !singleDriverByOrder[o.id]
                                  }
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

                {opSection === "active" && (
                  <section className="section-card">
                    <h2>Corridas ativas ({activeRunsCount})</h2>
                    {fleet && fleet.runs.length > 0 ? (
                      (() => {
                        const byDriver = new Map<string, typeof fleet.runs>();
                        for (const run of fleet.runs) {
                          const list = byDriver.get(run.driverId) ?? [];
                          list.push(run);
                          byDriver.set(run.driverId, list);
                        }
                        return Array.from(byDriver.entries()).map(
                          ([driverId, driverRuns]) => {
                            const driver = fleetDriversById.get(driverId);
                            const ordered = [...driverRuns].sort(
                              (a, b) => a.stopSequence - b.stopSequence,
                            );
                            const ids = ordered.map((r) => r.orderId);
                            return (
                              <div
                                key={driverId}
                                style={{
                                  border: "1px solid var(--border)",
                                  borderRadius: "var(--r-md)",
                                  padding: 12,
                                  background: "var(--surface-subtle)",
                                }}
                              >
                                <div className="order-card-top">
                                  <strong>
                                    {driver?.fullName || "Entregador"}
                                  </strong>
                                  <StatusBadge tone="info">
                                    {driver
                                      ? DRIVER_PRESENCE_LABELS[driver.presence]
                                      : "Ativo"}
                                  </StatusBadge>
                                </div>
                                {ordered.map((run, idx) => (
                                  <article className="item" key={run.orderId}>
                                    <div className="order-card-top">
                                      <strong className="tabular">
                                        Parada {run.stopSequence} · #
                                        {run.orderNumber}
                                      </strong>
                                      <StatusBadge
                                        tone={
                                          run.runState === "exception"
                                            ? "danger"
                                            : "info"
                                        }
                                      >
                                        {DELIVERY_RUN_STATE_LABELS[
                                          run.runState
                                        ] ?? run.runState}
                                      </StatusBadge>
                                    </div>
                                    {run.exception && (
                                      <Message error>
                                        Ocorrência:{" "}
                                        {DELIVERY_EXCEPTION_LABELS[
                                          run.exception.kind
                                        ] ?? run.exception.kind}
                                        {run.exception.reason
                                          ? ` — ${run.exception.reason}`
                                          : ""}
                                      </Message>
                                    )}
                                    <div className="actions">
                                      <NavLink
                                        to={`/orders/${run.orderId}`}
                                        className="text-button"
                                      >
                                        Ver pedido
                                      </NavLink>
                                      {canDispatch && ordered.length > 1 && (
                                        <>
                                          <button
                                            type="button"
                                            className="compact-btn"
                                            disabled={busy || idx === 0}
                                            onClick={() =>
                                              moveStop(driverId, ids, idx, -1)
                                            }
                                            aria-label="Subir parada"
                                          >
                                            <ArrowUp size={14} />
                                          </button>
                                          <button
                                            type="button"
                                            className="compact-btn"
                                            disabled={
                                              busy || idx === ordered.length - 1
                                            }
                                            onClick={() =>
                                              moveStop(driverId, ids, idx, 1)
                                            }
                                            aria-label="Descer parada"
                                          >
                                            <ArrowDown size={14} />
                                          </button>
                                        </>
                                      )}
                                      {canDispatch &&
                                        run.runState === "exception" && (
                                          <>
                                            <button
                                              type="button"
                                              className="compact-btn primary"
                                              disabled={busy}
                                              onClick={() =>
                                                resolveException(
                                                  run.orderId,
                                                  run.assignmentVersion,
                                                  "resume",
                                                )
                                              }
                                            >
                                              Retomar
                                            </button>
                                            <button
                                              type="button"
                                              className="compact-btn"
                                              disabled={busy}
                                              onClick={() =>
                                                resolveException(
                                                  run.orderId,
                                                  run.assignmentVersion,
                                                  "unassign",
                                                )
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
                          },
                        );
                      })()
                    ) : overview.activeDeliveries.length === 0 ? (
                      <EmptyState
                        title="Sem entregas ativas"
                        hint="Quando um entregador iniciar uma rota, ela aparecerá aqui."
                      />
                    ) : (
                      overview.activeDeliveries.map((o) => (
                        <article className="item" key={o.id}>
                          <div className="order-card-top">
                            <strong className="tabular">
                              Pedido #{o.orderNumber}
                            </strong>
                            <NavLink
                              to={`/orders/${o.id}`}
                              className="text-button"
                            >
                              Abrir
                            </NavLink>
                          </div>
                          <p className="muted" style={{ fontSize: 13 }}>
                            {o.customerName} · Entregador:{" "}
                            {o.assignedDriver?.fullName || "—"}
                          </p>
                        </article>
                      ))
                    )}
                  </section>
                )}
              </div>
            )}

            {tab === "drivers" && (
              <div className="stack">
                {overview.drivers.length === 0 ? (
                  <EmptyState
                    title="Nenhum entregador cadastrado"
                    hint="Cadastre entregadores no Painel Web para acompanhar a frota."
                  />
                ) : (
                  overview.drivers.map((d) => {
                    const f = fleetDriversById.get(d.userId);
                    const presence = f
                      ? DRIVER_PRESENCE_LABELS[f.presence]
                      : DELIVERY_AVAILABILITY_LABELS[d.availability];
                    const tone = f?.location?.stale
                      ? "warn"
                      : f?.presence === "available" || f?.presence === "on_route"
                        ? "success"
                        : "neutral";
                    return (
                      <div className="fleet-driver-row" key={d.userId}>
                        <span className="fleet-avatar" aria-hidden="true">
                          {getInitials(d.fullName)}
                        </span>
                        <div className="fleet-driver-info">
                          <strong>{d.fullName}</strong>
                          <span>
                            {f?.activeRuns ?? d.activeAssignedCount} corrida(s)
                            ativa(s) ·{" "}
                            {f?.location
                              ? f.location.stale
                                ? "Sinal GPS atrasado"
                                : `GPS ${new Date(f.location.capturedAt).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`
                              : "Sem posição recente"}
                          </span>
                        </div>
                        <StatusBadge tone={tone} dot>
                          {presence}
                        </StatusBadge>
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </>
        )}
      </DataState>

      {/* Quick assign sheet from Radar tab */}
      <Sheet
        open={Boolean(quickAssignOrder)}
        title={
          quickAssignOrder
            ? `Atribuir pedido #${quickAssignOrder.orderNumber}`
            : "Atribuir entregador"
        }
        onClose={() => setQuickAssignOrder(null)}
        footer={
          quickAssignOrder && (
            <>
              <button
                type="button"
                className="ghost-btn"
                onClick={() => setQuickAssignOrder(null)}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="primary-btn"
                disabled={busy || !quickDriverId}
                onClick={() => assignSingle(quickAssignOrder, quickDriverId)}
              >
                Confirmar
              </button>
            </>
          )
        }
      >
        {quickAssignOrder && (
          <div className="stack">
            <p className="muted" style={{ fontSize: 13.5 }}>
              Cliente: <strong>{quickAssignOrder.customerName}</strong>
            </p>
            <label style={{ marginBottom: 0 }}>
              Selecione o entregador
              <select
                value={quickDriverId}
                onChange={(e) => setQuickDriverId(e.target.value)}
              >
                <option value="">Escolher entregador…</option>
                {overview?.drivers.map((d) => (
                  <option key={d.userId} value={d.userId}>
                    {d.fullName} · {DELIVERY_AVAILABILITY_LABELS[d.availability]}{" "}
                    ({d.activeAssignedCount} ativa(s))
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}
      </Sheet>
    </div>
  );
}
