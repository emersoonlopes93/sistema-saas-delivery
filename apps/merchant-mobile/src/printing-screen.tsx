import { useEffect, useMemo, useRef, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  Bluetooth,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  Edit3,
  ListChecks,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Search,
  Smartphone,
  Square,
  Trash2,
  Wifi,
} from "lucide-react";
import {
  PRINT_DELIVERY_CONFIRMATION_LABELS,
  PRINT_DESTINATION_LABELS,
  PRINT_DOCUMENT_TYPE_LABELS,
  PRINTER_CONNECTION_TYPE_LABELS,
  type PrintAgentSummary,
  type PrintDestination,
  type PrinterPaperWidth,
  type PrintJobSummary,
  type StorePrinterSummary,
} from "@saas/contracts";
import { Permissions } from "@saas/permissions";
import { api, apiBaseOrigin, epoch } from "./client";
import { BluetoothPrintNative, browserTest } from "./native";
import { printAgentGateway } from "./printing";
import { useSession } from "./session";
import { Sheet, useCan } from "./ui/kit";
import {
  classifyJobTransport,
  filterJobsByScopeAndStatus,
  splitPrintersByPlatform,
  type QueueScopeFilter,
} from "./ui-refinement";

type TabKey = "printers" | "device" | "queue";
type QueueFilter = "all" | "pending" | "processing" | "completed" | "failed" | "indeterminate";

interface BluetoothDeviceItem {
  name: string;
  address: string;
  bonded: boolean;
}

interface PrinterForm {
  id?: string;
  name: string;
  destination: PrintDestination;
  paperWidth: PrinterPaperWidth;
  connectionTarget: string;
  copies: number;
  cutPaper: boolean;
  beepOnPrint: boolean;
  autoPrintOnOrderCreated: boolean;
  autoPrintOnOrderAccepted: boolean;
  autoPrintOnOrderReady: boolean;
  autoPrintOnPosOrder: boolean;
  autoPrintOnCashClose: boolean;
  isDefaultForDestination: boolean;
  isActive: boolean;
  templateHeader: string;
  templateFooter: string;
}

const EMPTY_FORM: PrinterForm = {
  name: "",
  destination: "kitchen",
  paperWidth: "80mm",
  connectionTarget: "",
  copies: 1,
  cutPaper: true,
  beepOnPrint: false,
  autoPrintOnOrderCreated: false,
  autoPrintOnOrderAccepted: false,
  autoPrintOnOrderReady: false,
  autoPrintOnPosOrder: false,
  autoPrintOnCashClose: false,
  isDefaultForDestination: false,
  isActive: true,
  templateHeader: "",
  templateFooter: "",
};

const JOB_STATUS_TEXT: Record<string, string> = {
  pending: "Na fila",
  processing: "Em processamento",
  completed: "Entregue ao dispositivo",
  failed: "Falha",
  canceled: "Cancelado",
};

const SERVICE_STATE_TEXT: Record<string, string> = {
  stopped: "Parado",
  starting: "Iniciando",
  stopping_pending: "Encerrando envio anterior",
  running: "Ativo em segundo plano",
  backoff: "Reconectando",
  revoked: "Acesso revogado",
  permission_revoked: "Permissão Bluetooth revogada",
};

function randomKey(): string {
  return crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
}

export function PrintingScreen() {
  const { scope, session } = useSession();
  const can = useCan();
  const canManage = can(Permissions.PRINTING_MANAGE);
  const canPrint = can(Permissions.PRINTING_PRINT);
  const isNativeAndroid = !browserTest && Capacitor.isNativePlatform();

  // Default to Impressoras so merchants immediately see selected printer & device status
  const [tab, setTab] = useState<TabKey>("printers");
  const [queueScope, setQueueScope] = useState<QueueScopeFilter>("bluetooth");
  const [queueFilter, setQueueFilter] = useState<QueueFilter>("all");
  const [online, setOnline] = useState(navigator.onLine);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  // Printer modal & Bluetooth discovery state
  const [showFormModal, setShowFormModal] = useState(false);
  const [showAdvancedFields, setShowAdvancedFields] = useState(false);
  const [showManualMac, setShowManualMac] = useState(false);
  const [showWindowsPrinters, setShowWindowsPrinters] = useState(false);
  const [expandedPrinterId, setExpandedPrinterId] = useState<string | null>(null);
  const [form, setForm] = useState<PrinterForm>(EMPTY_FORM);
  const [pairedDevices, setPairedDevices] = useState<BluetoothDeviceItem[]>([]);
  const [discoveredDevices, setDiscoveredDevices] = useState<BluetoothDeviceItem[]>([]);
  const [discovering, setDiscovering] = useState(false);
  const [btCaps, setBtCaps] = useState<{
    bluetoothAvailable: boolean;
    bluetoothEnabled: boolean;
    connectPermissionGranted: boolean;
    scanPermissionGranted: boolean;
  } | null>(null);

  // Native service status
  const [serviceStatus, setServiceStatus] = useState<{
    running: boolean;
    workerState: string;
    apiState: string;
    bluetoothState: string;
    printerState: string;
    lastCommunicationAt: string | null;
    lastError: string | null;
    hasCredential: boolean;
    contextKey: string | null;
    agentId: string | null;
    selectedPrinterId: string | null;
    selectedPrinterName: string | null;
    selectedPrinterMac: string | null;
  } | null>(null);
  const [diagResult, setDiagResult] = useState<string>("");

  // Job detail modal
  const [detailJob, setDetailJob] = useState<PrintJobSummary | null>(null);
  const [jobEvents, setJobEvents] = useState<
    Array<{ id: string; event_type: string; created_at: string; status_after?: string | null }>
  >([]);
  const intents = useRef(new Map<string, string>());

  const contextKey =
    scope && session?.user?.id ? `${scope.tenantId}:${scope.storeId}:${session.user.id}` : "";

  useEffect(() => {
    const onNet = () => setOnline(navigator.onLine);
    window.addEventListener("online", onNet);
    window.addEventListener("offline", onNet);
    return () => {
      window.removeEventListener("online", onNet);
      window.removeEventListener("offline", onNet);
    };
  }, []);

  const printersQ = useQuery({
    queryKey: [scope?.tenantId, scope?.storeId, "printing-printers"],
    queryFn: () => api<{ items: StorePrinterSummary[] }>("/printing/printers"),
    enabled: can(Permissions.PRINTING_VIEW) && Boolean(scope?.storeId),
  });

  const agentsQ = useQuery({
    queryKey: [scope?.tenantId, scope?.storeId, "printing-agents"],
    queryFn: () => api<{ items: PrintAgentSummary[] }>("/printing/agents"),
    enabled: can(Permissions.PRINTING_VIEW) && Boolean(scope?.storeId),
  });

  const jobsQ = useQuery({
    queryKey: [scope?.tenantId, scope?.storeId, "printing-jobs"],
    queryFn: () => api<{ items: PrintJobSummary[] }>("/printing/jobs?limit=40"),
    enabled: can(Permissions.PRINTING_VIEW) && Boolean(scope?.storeId),
    refetchInterval: tab === "queue" ? 5000 : false,
  });

  const refreshNativeStatus = async () => {
    if (!isNativeAndroid) return;
    try {
      const [caps, status] = await Promise.all([
        BluetoothPrintNative.getCapabilities(),
        BluetoothPrintNative.getServiceStatus(),
      ]);
      setBtCaps(caps);
      setServiceStatus(status);
    } catch {
      // ignore if native bridge unavailable
    }
  };

  useEffect(() => {
    void refreshNativeStatus();
    if (!isNativeAndroid) return;
    const timer = window.setInterval(() => void refreshNativeStatus(), 5000);
    return () => window.clearInterval(timer);
  }, [isNativeAndroid, tab, scope?.storeId]);

  useEffect(() => {
    if (!isNativeAndroid) return;
    let handle: { remove(): Promise<void> } | null = null;
    void BluetoothPrintNative.addListener("btDeviceFound", (dev) => {
      setDiscoveredDevices((prev) => {
        if (prev.some((d) => d.address === dev.address)) return prev;
        return [...prev, dev];
      });
    }).then((h) => {
      handle = h;
    });
    return () => {
      void handle?.remove();
    };
  }, [isNativeAndroid]);

  const loadPairedDevices = async () => {
    if (!isNativeAndroid) return;
    setMessage(null);
    try {
      const caps = await BluetoothPrintNative.requestPermissions();
      setBtCaps(caps);
      if (!caps.connectPermissionGranted) {
        setMessage({ text: "Permissão Bluetooth negada pelo sistema.", error: true });
        return;
      }
      if (!caps.bluetoothEnabled) {
        setMessage({ text: "Ative o Bluetooth do aparelho para listar impressoras.", error: true });
        return;
      }
      const { devices } = await BluetoothPrintNative.listPairedDevices();
      setPairedDevices(devices);
    } catch (e) {
      setMessage({
        text: e instanceof Error ? e.message : "Não foi possível listar dispositivos pareados.",
        error: true,
      });
    }
  };

  const startDiscovery = async () => {
    if (!isNativeAndroid || discovering) return;
    setMessage(null);
    try {
      const caps = await BluetoothPrintNative.requestPermissions();
      setBtCaps(caps);
      if (!caps.connectPermissionGranted || !caps.scanPermissionGranted) {
        setMessage({ text: "Permissões de busca Bluetooth não concedidas.", error: true });
        return;
      }
      setDiscoveredDevices([]);
      setDiscovering(true);
      await BluetoothPrintNative.discoverDevices();
      window.setTimeout(() => {
        void BluetoothPrintNative.stopDiscovery().catch(() => undefined);
        setDiscovering(false);
      }, 10000);
    } catch (e) {
      setDiscovering(false);
      setMessage({
        text: e instanceof Error ? e.message : "Falha ao buscar impressoras Bluetooth.",
        error: true,
      });
    }
  };

  const openCreateModal = () => {
    setForm(EMPTY_FORM);
    setShowAdvancedFields(false);
    setShowManualMac(!isNativeAndroid);
    setShowFormModal(true);
    if (isNativeAndroid) void loadPairedDevices();
  };

  const openEditModal = (p: StorePrinterSummary) => {
    setForm({
      id: p.id,
      name: p.name,
      destination: p.destination,
      paperWidth: p.paperWidth,
      connectionTarget: p.connectionTarget,
      copies: p.copies,
      cutPaper: p.cutPaper,
      beepOnPrint: p.beepOnPrint,
      autoPrintOnOrderCreated: p.autoPrintOnOrderCreated,
      autoPrintOnOrderAccepted: p.autoPrintOnOrderAccepted,
      autoPrintOnOrderReady: p.autoPrintOnOrderReady,
      autoPrintOnPosOrder: p.autoPrintOnPosOrder,
      autoPrintOnCashClose: p.autoPrintOnCashClose,
      isDefaultForDestination: p.isDefaultForDestination,
      isActive: p.isActive,
      templateHeader: p.templateHeader ?? "",
      templateFooter: p.templateFooter ?? "",
    });
    setShowAdvancedFields(false);
    setShowManualMac(true);
    setShowFormModal(true);
    if (isNativeAndroid) void loadPairedDevices();
  };

  const handleSavePrinter = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !canManage) return;
    setBusy(true);
    setMessage(null);
    try {
      const payload = {
        name: form.name.trim(),
        destination: form.destination,
        paperWidth: form.paperWidth,
        connectionType: "bluetooth_classic" as const,
        connectionTarget: form.connectionTarget.trim(),
        supportsBidirectionalAck: false,
        cutPaper: form.cutPaper,
        beepOnPrint: form.beepOnPrint,
        copies: form.copies,
        autoPrintOnOrderCreated: form.autoPrintOnOrderCreated,
        autoPrintOnOrderAccepted: form.autoPrintOnOrderAccepted,
        autoPrintOnOrderReady: form.autoPrintOnOrderReady,
        autoPrintOnPosOrder: form.autoPrintOnPosOrder,
        autoPrintOnCashClose: form.autoPrintOnCashClose,
        isDefaultForDestination: form.isDefaultForDestination,
        isActive: form.isActive,
        templateHeader: form.templateHeader.trim() || null,
        templateFooter: form.templateFooter.trim() || null,
      };
      if (form.id) {
        await printAgentGateway.updatePrinter(form.id, payload);
        setMessage({ text: "Impressora Bluetooth atualizada." });
      } else {
        await printAgentGateway.createPrinter(payload);
        setMessage({ text: "Impressora Bluetooth adicionada." });
      }
      setShowFormModal(false);
      setForm(EMPTY_FORM);
      await printersQ.refetch();
    } catch (err) {
      setMessage({
        text: err instanceof Error ? err.message : "Erro ao salvar impressora.",
        error: true,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleTestPrinter = async (printer: StorePrinterSummary) => {
    if (busy || !canPrint) return;
    setBusy(true);
    setMessage(null);
    try {
      await printAgentGateway.testPrinter(printer.id);
      if (isNativeAndroid) {
        await BluetoothPrintNative.wakeWorker().catch(() => undefined);
      }
      setMessage({ text: `Impressão de teste enviada para ${printer.name}.` });
      await jobsQ.refetch();
    } catch (err) {
      setMessage({
        text: err instanceof Error ? err.message : "Falha ao solicitar teste de impressão.",
        error: true,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleActivateAndroidPrinting = async (printer: StorePrinterSummary) => {
    if (!isNativeAndroid || !canManage || busy || !scope) return;
    setBusy(true);
    setMessage(null);
    try {
      const caps = await BluetoothPrintNative.requestPermissions();
      setBtCaps(caps);
      if (!caps.connectPermissionGranted) {
        throw new Error("Conceda a permissão Bluetooth para ativar a impressão.");
      }
      if (!caps.bluetoothEnabled) {
        throw new Error("Ative o Bluetooth do celular antes de iniciar.");
      }

      const currentStatus = await BluetoothPrintNative.getServiceStatus();
      const needsPairing =
        !currentStatus.hasCredential || currentStatus.contextKey !== contextKey;

      if (needsPairing) {
        const { installationId } = await BluetoothPrintNative.getInstallationId();
        const bootstrap = await printAgentGateway.bootstrapAndroidAgent({
          name: `Gestor Android (${scope.storeName})`,
          deviceInstallationId: installationId,
          printerIds: [printer.id],
        });
        await BluetoothPrintNative.exchangePairing({
          apiBaseUrl: apiBaseOrigin,
          pairingCode: bootstrap.pairingCode,
          printerId: printer.id,
          printerName: printer.name,
          printerMac: printer.connectionTarget,
        });
      } else {
        if (currentStatus.agentId) {
          await printAgentGateway.setAgentPrinters(currentStatus.agentId, [printer.id]);
        }
        await BluetoothPrintNative.selectPrinter({
          printerId: printer.id,
          printerName: printer.name,
          printerMac: printer.connectionTarget,
        });
      }

      await BluetoothPrintNative.startService({ contextKey });
      await Promise.all([refreshNativeStatus(), agentsQ.refetch()]);
      setMessage({ text: `Impressão ativada neste aparelho com ${printer.name}.` });
    } catch (err) {
      setMessage({
        text: err instanceof Error ? err.message : "Não foi possível ativar o dispositivo.",
        error: true,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleStopService = async () => {
    if (!isNativeAndroid || busy) return;
    setBusy(true);
    try {
      await BluetoothPrintNative.stopService();
      await refreshNativeStatus();
      setMessage({ text: "Serviço de impressão parado." });
    } catch (err) {
      setMessage({ text: err instanceof Error ? err.message : "Erro ao parar serviço.", error: true });
    } finally {
      setBusy(false);
    }
  };

  const handleDiagnostic = async () => {
    if (!isNativeAndroid || busy) return;
    setBusy(true);
    setDiagResult("Testando conexão Bluetooth...");
    try {
      const res = await BluetoothPrintNative.runDiagnostic();
      setDiagResult(res.ok ? `OK (${res.latencyMs ?? 0} ms): ${res.message}` : `Falha: ${res.message}`);
    } catch (err) {
      setDiagResult(err instanceof Error ? err.message : "Falha no diagnóstico.");
    } finally {
      setBusy(false);
    }
  };

  const handleJobAction = async (
    job: PrintJobSummary,
    kind: "retry" | "reprint" | "confirm_printed" | "mark_failed",
  ) => {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    const generation = epoch.generation;
    const intent = intents.current.get(job.id) ?? randomKey();
    intents.current.set(job.id, intent);
    try {
      if (kind === "reprint") {
        await printAgentGateway.reprint(job.id, {
          reason: "Segunda via solicitada no Gestor Android",
          idempotencyKey: intent,
        });
        if (isNativeAndroid) await BluetoothPrintNative.wakeWorker().catch(() => undefined);
      } else if (kind === "retry") {
        await printAgentGateway.retry(job.id);
        if (isNativeAndroid) await BluetoothPrintNative.wakeWorker().catch(() => undefined);
      } else if (kind === "confirm_printed") {
        await printAgentGateway.resolveIndeterminate(job.id, {
          resolution: "confirmed_printed",
          note: "Confirmado manualmente no Gestor Android",
        });
      } else {
        await printAgentGateway.resolveIndeterminate(job.id, {
          resolution: "marked_failed",
          note: "Marcado como não impresso no Gestor Android",
        });
      }
      intents.current.delete(job.id);
      await jobsQ.refetch();
      setMessage({ text: "Ação registrada na fila de impressão." });
    } catch (err) {
      setMessage({
        text: err instanceof Error ? err.message : "Consulte a fila antes de repetir.",
        error: true,
      });
      await jobsQ.refetch();
    } finally {
      if (epoch.generation === generation) setBusy(false);
    }
  };

  const openJobDetails = async (job: PrintJobSummary) => {
    setDetailJob(job);
    setJobEvents([]);
    try {
      const detail = await api<{ events: typeof jobEvents }>(`/printing/jobs/${job.id}`);
      setJobEvents(detail.events ?? []);
    } catch {
      setJobEvents([]);
    }
  };

  const printers = printersQ.data?.items ?? [];
  const { bluetooth: btPrintersAll, windows: winPrintersAll } = useMemo(
    () => splitPrintersByPlatform(printers),
    [printers],
  );
  const btPrintersActive = btPrintersAll.filter((p) => p.isActive);
  const printersById = useMemo(
    () => new Map(printers.map((p) => [p.id, p])),
    [printers],
  );

  const allJobs = jobsQ.data?.items ?? [];
  const btJobs = useMemo(
    () =>
      allJobs.filter(
        (j) => classifyJobTransport(j, printersById) === "bluetooth_classic",
      ),
    [allJobs, printersById],
  );
  const pendingBtCount = btJobs.filter(
    (j) => j.status === "pending" || j.status === "processing",
  ).length;
  const indeterminateBtCount = btJobs.filter((j) => j.isIndeterminate).length;

  const filteredJobs = useMemo(
    () =>
      filterJobsByScopeAndStatus(
        allJobs,
        printersById,
        queueScope,
        serviceStatus?.selectedPrinterId,
        queueFilter,
      ),
    [allJobs, printersById, queueScope, serviceStatus?.selectedPrinterId, queueFilter],
  );

  const selectedPrinter = serviceStatus?.selectedPrinterId
    ? printersById.get(serviceStatus.selectedPrinterId) ?? null
    : null;
  const isPhysicallyConnected =
    Boolean(serviceStatus?.running) && serviceStatus?.printerState === "connected";

  return (
    <div className="stack">
      <header className="page-title">
        <div>
          <p className="eyebrow">IMPRESSÃO TÉRMICA · {scope?.storeName ?? "UNIDADE"}</p>
          <h1>Central de impressão</h1>
        </div>
        <button
          type="button"
          className="orders-refresh-btn"
          onClick={() => {
            void printersQ.refetch();
            void jobsQ.refetch();
            void refreshNativeStatus();
          }}
        >
          <RefreshCw size={16} />
          <span>Atualizar</span>
        </button>
      </header>

      {/* Compact operational summary strip with real counts and explicit scope */}
      <div className="print-summary-strip">
        <div className="print-summary-card">
          <span className="print-summary-label">Dispositivo</span>
          <strong>
            {serviceStatus?.running
              ? serviceStatus.selectedPrinterName || "Ativo"
              : selectedPrinter?.name || "Parado"}
          </strong>
          <small>
            {serviceStatus?.running
              ? isPhysicallyConnected
                ? "Conectada via Bluetooth"
                : SERVICE_STATE_TEXT[serviceStatus.workerState] ?? "Serviço ativo"
              : "Serviço inativo neste aparelho"}
          </small>
        </div>
        <div className="print-summary-card">
          <span className="print-summary-label">Fila Bluetooth</span>
          <strong>{pendingBtCount} pendente{pendingBtCount === 1 ? "" : "s"}</strong>
          <small>
            {indeterminateBtCount > 0
              ? `${indeterminateBtCount} indeterminado(s) · últimos 40`
              : `${btJobs.length} trabalho(s) · últimos 40`}
          </small>
        </div>
      </div>

      <div className="print-tabs" role="tablist" aria-label="Áreas de impressão">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "printers"}
          className={tab === "printers" ? "print-tab active" : "print-tab"}
          onClick={() => setTab("printers")}
        >
          <Printer size={16} />
          <span>Impressoras ({btPrintersAll.length})</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "device"}
          className={tab === "device" ? "print-tab active" : "print-tab"}
          onClick={() => setTab("device")}
        >
          <Smartphone size={16} />
          <span>Dispositivo</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "queue"}
          className={tab === "queue" ? "print-tab active" : "print-tab"}
          onClick={() => setTab("queue")}
        >
          <ListChecks size={16} />
          <span>Fila ({btJobs.length})</span>
        </button>
      </div>

      {message && (
        <p className={message.error ? "message error" : "message"}>{message.text}</p>
      )}

      {/* AREA 1: IMPRESSORAS (Bluetooth principal + Windows secundário) */}
      {tab === "printers" && (
        <section className="stack">
          <div className="section-title">
            <h2>Impressoras Bluetooth</h2>
            {canManage && (
              <button
                type="button"
                className="compact-primary-btn"
                disabled={busy || !online}
                onClick={openCreateModal}
              >
                <Plus size={16} />
                <span>Adicionar impressora Bluetooth</span>
              </button>
            )}
          </div>

          {btPrintersAll.map((p) => {
            const isSelectedOnDevice = serviceStatus?.selectedPrinterId === p.id;
            const isExpanded = expandedPrinterId === p.id;
            const provenLabel = isSelectedOnDevice
              ? isPhysicallyConnected
                ? "Conectada neste aparelho"
                : serviceStatus?.running
                  ? "Selecionada · aguardando conexão Bluetooth"
                  : "Selecionada neste aparelho · serviço parado"
              : p.isActive
                ? "Cadastrada e ativa (sem conexão física verificada)"
                : "Inativa";

            return (
              <article
                className={`panel print-card ${isSelectedOnDevice ? "selected-printer" : ""}`}
                key={p.id}
              >
                <div className="print-card-head">
                  <div>
                    <div className="print-card-title-row">
                      <h3>{p.name}</h3>
                      {isSelectedOnDevice && (
                        <span className="pill-badge success">Neste aparelho</span>
                      )}
                      {!p.isActive && <span className="pill-badge muted">Inativa</span>}
                    </div>
                    <p className="muted">
                      {PRINT_DESTINATION_LABELS[p.destination]} · {p.paperWidth} ·{" "}
                      {PRINTER_CONNECTION_TYPE_LABELS[p.connectionType]}
                    </p>
                  </div>
                </div>

                <p className="print-proven-status">{provenLabel}</p>

                <div className="print-card-actions">
                  {canPrint && p.isActive && (
                    <button
                      type="button"
                      className="compact-btn"
                      disabled={busy || !online}
                      onClick={() => void handleTestPrinter(p)}
                    >
                      <Printer size={15} />
                      Testar
                    </button>
                  )}
                  {canManage && p.isActive && isNativeAndroid && !isSelectedOnDevice && (
                    <button
                      type="button"
                      className="compact-btn primary"
                      disabled={busy || !online}
                      onClick={() => void handleActivateAndroidPrinting(p)}
                    >
                      <Bluetooth size={15} />
                      Usar neste aparelho
                    </button>
                  )}
                  {canManage && (
                    <button
                      type="button"
                      className="compact-btn"
                      disabled={busy || !online}
                      onClick={() => openEditModal(p)}
                    >
                      <Edit3 size={15} />
                      Configurar
                    </button>
                  )}
                  <button
                    type="button"
                    className="compact-btn ghost"
                    onClick={() =>
                      setExpandedPrinterId(isExpanded ? null : p.id)
                    }
                  >
                    {isExpanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                    Detalhes
                  </button>
                </div>

                {isExpanded && (
                  <div className="print-tech-details">
                    <p>
                      <strong>MAC Bluetooth:</strong> {p.connectionTarget}
                    </p>
                    <p>
                      <strong>Cópias:</strong> {p.copies} ·{" "}
                      <strong>Corte:</strong> {p.cutPaper ? "Sim" : "Não"} ·{" "}
                      <strong>Bipe:</strong> {p.beepOnPrint ? "Sim" : "Não"}
                    </p>
                    {canManage && (
                      <button
                        type="button"
                        className="compact-btn danger"
                        disabled={busy || !online}
                        onClick={async () => {
                          if (!window.confirm(`Remover ou desativar "${p.name}"?`)) return;
                          setBusy(true);
                          try {
                            await printAgentGateway.deletePrinter(p.id);
                            await printersQ.refetch();
                            setMessage({ text: "Impressora atualizada." });
                          } catch (err) {
                            setMessage({
                              text:
                                err instanceof Error
                                  ? err.message
                                  : "Não foi possível remover a impressora.",
                              error: true,
                            });
                          } finally {
                            setBusy(false);
                          }
                        }}
                      >
                        <Trash2 size={14} />
                        Remover / desativar
                      </button>
                    )}
                  </div>
                )}
              </article>
            );
          })}

          {!printersQ.isLoading && btPrintersAll.length === 0 && (
            <article className="panel">
              <p className="muted">
                Nenhuma impressora Bluetooth cadastrada nesta unidade. Toque em{" "}
                <strong>Adicionar impressora Bluetooth</strong> para parear e usar neste celular.
              </p>
            </article>
          )}

          {/* Consulta secundária das impressoras Windows da unidade */}
          {winPrintersAll.length > 0 && (
            <div className="panel stack">
              <button
                type="button"
                className="collapse-toggle"
                onClick={() => setShowWindowsPrinters((v) => !v)}
              >
                <span>
                  <Cpu size={16} /> Impressoras da unidade no Windows ({winPrintersAll.length})
                </span>
                {showWindowsPrinters ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
              </button>
              {showWindowsPrinters && (
                <div className="stack">
                  <p className="muted">
                    Gerenciadas pelo Merchant Web e atendidas pelo Print Agent Windows.
                  </p>
                  {winPrintersAll.map((wp) => (
                    <div className="win-printer-row" key={wp.id}>
                      <div>
                        <strong>{wp.name}</strong>
                        <p className="muted">
                          {PRINT_DESTINATION_LABELS[wp.destination]} · {wp.paperWidth} ·{" "}
                          {PRINTER_CONNECTION_TYPE_LABELS[wp.connectionType]} ·{" "}
                          {wp.isActive ? "Ativa" : "Inativa"}
                        </p>
                      </div>
                      <span className="pill-badge muted">Windows</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* AREA 2: DISPOSITIVO (Agente Android) */}
      {tab === "device" && (
        <section className="stack">
          <article className="panel stack">
            <div className="print-card-head">
              <div>
                <h2>Este aparelho</h2>
                <p className="muted">
                  {scope?.tenantName} · {scope?.storeName}
                </p>
              </div>
              <span
                className={`pill-badge ${serviceStatus?.running ? "success" : "muted"}`}
              >
                {serviceStatus?.running ? "Ativo" : "Parado"}
              </span>
            </div>

            <div className="device-status-grid">
              <div className="device-stat">
                <span>Impressora selecionada</span>
                <strong>{serviceStatus?.selectedPrinterName || "Nenhuma selecionada"}</strong>
              </div>
              <div className="device-stat">
                <span>Serviço de impressão</span>
                <strong>
                  {SERVICE_STATE_TEXT[serviceStatus?.workerState ?? "stopped"] ??
                    serviceStatus?.workerState ??
                    "Parado"}
                </strong>
              </div>
              <div className="device-stat">
                <span>Bluetooth do celular</span>
                <strong>
                  <Bluetooth size={14} />{" "}
                  {btCaps?.bluetoothEnabled ? "Ligado" : "Desligado"}
                </strong>
              </div>
              <div className="device-stat">
                <span>Comunicação com servidor</span>
                <strong>
                  <Wifi size={14} />{" "}
                  {serviceStatus?.apiState === "online"
                    ? "Conectado"
                    : serviceStatus?.apiState === "unauthorized"
                      ? "Não autorizado"
                      : "Aguardando"}
                </strong>
              </div>
            </div>

            {serviceStatus?.lastCommunicationAt && (
              <p className="muted">
                Última comunicação:{" "}
                {new Date(serviceStatus.lastCommunicationAt).toLocaleString("pt-BR")}
              </p>
            )}
            {serviceStatus?.lastError && (
              <p className="message error">{serviceStatus.lastError}</p>
            )}

            {isNativeAndroid && canManage && (
              <div className="stack">
                {btPrintersActive.length === 0 ? (
                  <p className="muted">
                    Cadastre uma impressora Bluetooth na aba Impressoras para ativar este aparelho.
                  </p>
                ) : (
                  <div className="print-card-actions">
                    {btPrintersActive.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        className="compact-btn primary"
                        disabled={busy || !online}
                        onClick={() => void handleActivateAndroidPrinting(p)}
                      >
                        <CheckCircle2 size={15} />
                        Ativar com {p.name}
                      </button>
                    ))}
                  </div>
                )}

                <div className="print-card-actions">
                  <button
                    type="button"
                    className="compact-btn"
                    disabled={busy || !serviceStatus?.running}
                    onClick={() => void BluetoothPrintNative.wakeWorker()}
                  >
                    <RotateCcw size={15} />
                    Reconectar
                  </button>
                  <button
                    type="button"
                    className="compact-btn danger"
                    disabled={busy || !serviceStatus?.running}
                    onClick={() => void handleStopService()}
                  >
                    <Square size={15} />
                    Parar serviço
                  </button>
                  <button
                    type="button"
                    className="compact-btn"
                    disabled={busy}
                    onClick={() => void handleDiagnostic()}
                  >
                    <Activity size={15} />
                    Diagnóstico
                  </button>
                </div>
                {diagResult && <p className="muted">{diagResult}</p>}
              </div>
            )}

            <details className="print-tech-details">
              <summary>Detalhes técnicos do dispositivo</summary>
              <p>
                Estado interno: {serviceStatus?.workerState ?? "indisponível"} · Impressora:{" "}
                {serviceStatus?.printerState ?? "idle"}
              </p>
              <p>
                Permissão Bluetooth:{" "}
                {btCaps?.connectPermissionGranted ? "Concedida" : "Pendente"} · Agentes ativos
                na loja: {agentsQ.data?.items.filter((a) => a.status === "active").length ?? 0}
              </p>
            </details>
          </article>
        </section>
      )}

      {/* AREA 3: FILA */}
      {tab === "queue" && (
        <section className="stack">
          {/* Scope filter: Bluetooth default vs Selected printer vs Full unit (with Windows clearly badged) */}
          <div className="chips" role="group" aria-label="Escopo da fila">
            <button
              type="button"
              className={queueScope === "bluetooth" ? "chip active" : "chip"}
              onClick={() => setQueueScope("bluetooth")}
            >
              Bluetooth
            </button>
            {serviceStatus?.selectedPrinterId && (
              <button
                type="button"
                className={queueScope === "selected" ? "chip active" : "chip"}
                onClick={() => setQueueScope("selected")}
              >
                Impressora selecionada
              </button>
            )}
            <button
              type="button"
              className={queueScope === "unit" ? "chip active" : "chip"}
              onClick={() => setQueueScope("unit")}
            >
              Toda a unidade (inclui Windows)
            </button>
          </div>

          <div className="chips" role="group" aria-label="Status dos trabalhos">
            {(
              [
                ["all", "Todos"],
                ["pending", "Pendentes"],
                ["processing", "Em processamento"],
                ["completed", "Entregues"],
                ["failed", "Falhas"],
                ["indeterminate", "Indeterminados"],
              ] as Array<[QueueFilter, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={queueFilter === key ? "chip active" : "chip"}
                onClick={() => setQueueFilter(key)}
              >
                {label}
              </button>
            ))}
          </div>

          {filteredJobs.map((j) => {
            const origin = classifyJobTransport(j, printersById);
            return (
              <article className="panel print-card" key={j.id}>
                <div className="print-card-head">
                  <div>
                    <div className="print-card-title-row">
                      <h3>
                        {PRINT_DOCUMENT_TYPE_LABELS[j.documentType] ?? j.documentType} ·{" "}
                        {j.printerName || PRINT_DESTINATION_LABELS[j.destination]}
                      </h3>
                      {origin === "windows" && (
                        <span className="pill-badge muted">Windows</span>
                      )}
                      {origin === "unknown" && (
                        <span className="pill-badge muted">Histórico</span>
                      )}
                      {j.isReprint && (
                        <span className="pill-badge warn">2ª via #{j.reprintSequence}</span>
                      )}
                    </div>
                    <p className="muted">
                      {j.isIndeterminate
                        ? "Resultado indeterminado (verifique o papel antes de reimprimir)"
                        : JOB_STATUS_TEXT[j.status] ?? j.status}{" "}
                      · {new Date(j.createdAt).toLocaleString("pt-BR")}
                    </p>
                  </div>
                </div>

                <p className="muted">
                  {j.resolutionAction === "confirmed_printed"
                    ? "Resolvido manualmente: impresso confirmado"
                    : j.resolutionAction === "marked_failed"
                      ? "Resolvido manualmente: não impresso"
                      : PRINT_DELIVERY_CONFIRMATION_LABELS[j.deliveryConfirmation] ??
                        "Aguardando dispositivo"}
                </p>

                {j.lastErrorMessage && (
                  <p className="message error">{j.lastErrorMessage}</p>
                )}

                <div className="print-card-actions">
                  <button
                    type="button"
                    className="compact-btn ghost"
                    onClick={() => void openJobDetails(j)}
                  >
                    Detalhes e eventos
                  </button>
                  {canPrint && j.status === "failed" && !j.isIndeterminate && (
                    <button
                      type="button"
                      className="compact-btn"
                      disabled={busy || !online}
                      onClick={() => void handleJobAction(j, "retry")}
                    >
                      Tentar novamente
                    </button>
                  )}
                  {canManage && j.isIndeterminate && !j.resolvedAt && (
                    <>
                      <button
                        type="button"
                        className="compact-btn primary"
                        disabled={busy || !online}
                        onClick={() => void handleJobAction(j, "confirm_printed")}
                      >
                        Confirmar que imprimiu
                      </button>
                      <button
                        type="button"
                        className="compact-btn danger"
                        disabled={busy || !online}
                        onClick={() => void handleJobAction(j, "mark_failed")}
                      >
                        Não imprimiu
                      </button>
                    </>
                  )}
                  {canPrint && (
                    <button
                      type="button"
                      className="compact-btn"
                      disabled={busy || !online}
                      onClick={() => {
                        if (
                          window.confirm(
                            j.isIndeterminate
                              ? "Deseja gerar uma 2ª via identificada deste documento?"
                              : "Gerar uma nova impressão intencional (2ª via) deste documento?",
                          )
                        ) {
                          void handleJobAction(j, "reprint");
                        }
                      }}
                    >
                      Reimprimir
                    </button>
                  )}
                </div>
              </article>
            );
          })}

          {!jobsQ.isLoading && filteredJobs.length === 0 && (
            <article className="panel">
              <p className="muted">Nenhum trabalho encontrado para este filtro.</p>
            </article>
          )}
        </section>
      )}

      {/* MODAL: Adicionar / Editar Impressora Bluetooth (3 grupos) */}
      <Sheet
        open={showFormModal && canManage}
        title={form.id ? "Configurar impressora Bluetooth" : "Adicionar impressora Bluetooth"}
        onClose={() => setShowFormModal(false)}
      >
        <form className="stack" onSubmit={(e) => void handleSavePrinter(e)}>
          {/* Grupo 1: Conexão */}
          <fieldset className="modal-group">
            <legend>1. Conexão Bluetooth</legend>
            {isNativeAndroid && (
              <div className="stack">
                <div className="print-card-actions">
                  <button
                    type="button"
                    className="compact-btn"
                    onClick={() => void loadPairedDevices()}
                  >
                    <Bluetooth size={15} />
                    Dispositivos pareados
                  </button>
                  <button
                    type="button"
                    className="compact-btn"
                    disabled={discovering}
                    onClick={() => void startDiscovery()}
                  >
                    <Search size={15} />
                    {discovering ? "Buscando (10s)..." : "Buscar novos"}
                  </button>
                </div>

                {pairedDevices.length > 0 && (
                  <div className="stack">
                    <small className="muted">Pareados neste Android:</small>
                    <div className="chips">
                      {pairedDevices.map((d) => (
                        <button
                          key={d.address}
                          type="button"
                          className={
                            form.connectionTarget.toUpperCase() === d.address.toUpperCase()
                              ? "chip active"
                              : "chip"
                          }
                          onClick={() =>
                            setForm((f) => ({
                              ...f,
                              connectionTarget: d.address,
                              name: f.name || d.name,
                            }))
                          }
                        >
                          {d.name}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {discoveredDevices.length > 0 && (
                  <div className="stack">
                    <small className="muted">Encontrados na busca:</small>
                    <div className="chips">
                      {discoveredDevices.map((d) => (
                        <button
                          key={d.address}
                          type="button"
                          className="chip"
                          onClick={async () => {
                            if (!d.bonded) {
                              await BluetoothPrintNative.pairDevice({ address: d.address }).catch(
                                () => undefined,
                              );
                            }
                            setForm((f) => ({
                              ...f,
                              connectionTarget: d.address,
                              name: f.name || d.name,
                            }));
                          }}
                        >
                          {d.name} {d.bonded ? "· Pareado" : "· Parear"}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            <button
              type="button"
              className="collapse-toggle"
              onClick={() => setShowManualMac((v) => !v)}
            >
              <span>Informar endereço MAC manualmente</span>
              {showManualMac ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
            </button>

            {(showManualMac || !isNativeAndroid) && (
              <label>
                Endereço Bluetooth (MAC)
                <input
                  required
                  value={form.connectionTarget}
                  onChange={(e) => setForm({ ...form, connectionTarget: e.target.value })}
                  placeholder="AA:BB:CC:DD:EE:FF"
                />
              </label>
            )}
          </fieldset>

          {/* Grupo 2: Configuração básica */}
          <fieldset className="modal-group">
            <legend>2. Configuração básica</legend>
            <label>
              Nome amigável
              <input
                required
                minLength={2}
                maxLength={80}
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="Ex: Cozinha Bluetooth"
              />
            </label>

            <div className="form-two-cols">
              <label>
                Destino operacional
                <select
                  value={form.destination}
                  onChange={(e) =>
                    setForm({ ...form, destination: e.target.value as PrintDestination })
                  }
                >
                  {Object.entries(PRINT_DESTINATION_LABELS).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>

              <label>
                Largura do papel
                <select
                  value={form.paperWidth}
                  onChange={(e) =>
                    setForm({ ...form, paperWidth: e.target.value as PrinterPaperWidth })
                  }
                >
                  <option value="58mm">58 mm (32 col.)</option>
                  <option value="80mm">80 mm (48 col.)</option>
                </select>
              </label>
            </div>

            <label>
              Cópias por impressão
              <input
                type="number"
                min={1}
                max={5}
                value={form.copies}
                onChange={(e) =>
                  setForm({
                    ...form,
                    copies: Math.max(1, Math.min(5, Number(e.target.value) || 1)),
                  })
                }
              />
            </label>
          </fieldset>

          {/* Grupo 3: Configurações avançadas (recolhível) */}
          <div className="modal-group">
            <button
              type="button"
              className="collapse-toggle"
              onClick={() => setShowAdvancedFields((v) => !v)}
            >
              <span>3. Configurações avançadas</span>
              {showAdvancedFields ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
            </button>

            {showAdvancedFields && (
              <div className="adv-sections">
                <div className="adv-subsection">
                  <span className="adv-subsection-title">Texto do cupom</span>
                  <div className="stack">
                    <label>
                      Cabeçalho opcional
                      <input
                        maxLength={240}
                        placeholder="Ex: Obrigado pela preferência!"
                        value={form.templateHeader}
                        onChange={(e) => setForm({ ...form, templateHeader: e.target.value })}
                      />
                    </label>
                    <label>
                      Rodapé opcional
                      <input
                        maxLength={240}
                        placeholder="Ex: Volte sempre"
                        value={form.templateFooter}
                        onChange={(e) => setForm({ ...form, templateFooter: e.target.value })}
                      />
                    </label>
                  </div>
                </div>

                <div className="adv-subsection">
                  <span className="adv-subsection-title">Comportamento da impressora</span>
                  <div className="adv-toggle-list">
                    <label className="adv-toggle-row">
                      <span>Cortar papel ao finalizar</span>
                      <input
                        type="checkbox"
                        checked={form.cutPaper}
                        onChange={(e) => setForm({ ...form, cutPaper: e.target.checked })}
                      />
                    </label>
                    <label className="adv-toggle-row">
                      <span>Emitir bipe ao imprimir</span>
                      <input
                        type="checkbox"
                        checked={form.beepOnPrint}
                        onChange={(e) => setForm({ ...form, beepOnPrint: e.target.checked })}
                      />
                    </label>
                    <label className="adv-toggle-row">
                      <span>Impressora padrão para este destino</span>
                      <input
                        type="checkbox"
                        checked={form.isDefaultForDestination}
                        onChange={(e) =>
                          setForm({ ...form, isDefaultForDestination: e.target.checked })
                        }
                      />
                    </label>
                    <label className="adv-toggle-row">
                      <span>Impressora ativa</span>
                      <input
                        type="checkbox"
                        checked={form.isActive}
                        onChange={(e) => setForm({ ...form, isActive: e.target.checked })}
                      />
                    </label>
                  </div>
                </div>

                <div className="adv-subsection">
                  <span className="adv-subsection-title">Regras automáticas (opt-in)</span>
                  <div className="adv-toggle-list">
                    <label className="adv-toggle-row">
                      <span>Imprimir ao criar pedido</span>
                      <input
                        type="checkbox"
                        checked={form.autoPrintOnOrderCreated}
                        onChange={(e) =>
                          setForm({ ...form, autoPrintOnOrderCreated: e.target.checked })
                        }
                      />
                    </label>
                    <label className="adv-toggle-row">
                      <span>Imprimir ao aceitar pedido</span>
                      <input
                        type="checkbox"
                        checked={form.autoPrintOnOrderAccepted}
                        onChange={(e) =>
                          setForm({ ...form, autoPrintOnOrderAccepted: e.target.checked })
                        }
                      />
                    </label>
                    <label className="adv-toggle-row">
                      <span>Imprimir quando pedido ficar pronto</span>
                      <input
                        type="checkbox"
                        checked={form.autoPrintOnOrderReady}
                        onChange={(e) =>
                          setForm({ ...form, autoPrintOnOrderReady: e.target.checked })
                        }
                      />
                    </label>
                    <label className="adv-toggle-row">
                      <span>Imprimir em vendas PDV</span>
                      <input
                        type="checkbox"
                        checked={form.autoPrintOnPosOrder}
                        onChange={(e) =>
                          setForm({ ...form, autoPrintOnPosOrder: e.target.checked })
                        }
                      />
                    </label>
                    <label className="adv-toggle-row">
                      <span>Imprimir fechamento de caixa</span>
                      <input
                        type="checkbox"
                        checked={form.autoPrintOnCashClose}
                        onChange={(e) =>
                          setForm({ ...form, autoPrintOnCashClose: e.target.checked })
                        }
                      />
                    </label>
                  </div>
                </div>
              </div>
            )}
          </div>

          <button type="submit" className="action-btn primary" disabled={busy || !online}>
            {busy ? "Salvando..." : "Salvar impressora"}
          </button>
        </form>
      </Sheet>

      {/* MODAL: Detalhes e Eventos do Trabalho */}
      <Sheet
        open={Boolean(detailJob)}
        title="Detalhes da impressão"
        onClose={() => setDetailJob(null)}
      >
        {detailJob && (
          <div className="stack">
            <p>
              <strong>Documento:</strong>{" "}
              {PRINT_DOCUMENT_TYPE_LABELS[detailJob.documentType] ?? detailJob.documentType}
            </p>
            <p>
              <strong>Impressora:</strong>{" "}
              {detailJob.printerName || PRINT_DESTINATION_LABELS[detailJob.destination]} ·{" "}
              {detailJob.paperWidth}
            </p>
            <p>
              <strong>Tentativas:</strong> {detailJob.attemptCount} / {detailJob.maxAttempts}
            </p>
            <p>
              <strong>Confirmação:</strong>{" "}
              {PRINT_DELIVERY_CONFIRMATION_LABELS[detailJob.deliveryConfirmation] ??
                detailJob.deliveryConfirmation}
            </p>
            <div>
              <strong>Eventos registrados</strong>
              {jobEvents.length === 0 ? (
                <p className="muted">Nenhum evento técnico adicional.</p>
              ) : (
                <ul className="muted">
                  {jobEvents.map((ev) => (
                    <li key={ev.id}>
                      {ev.event_type} ·{" "}
                      {new Date(ev.created_at).toLocaleTimeString("pt-BR")}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </Sheet>
    </div>
  );
}
