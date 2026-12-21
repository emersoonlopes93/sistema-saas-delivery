import { useEffect, useMemo, useRef, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  Bluetooth,
  BluetoothOff,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Edit3,
  Plus,
  Printer,
  RotateCcw,
  Search,
  Square,
  Trash2,
  Wifi,
} from "lucide-react";
import {
  PRINT_DESTINATION_LABELS,
  PRINT_DOCUMENT_TYPE_LABELS,
  type PrintDestination,
  type PrinterPaperWidth,
  type PrintJobSummary,
  type StorePrinterSummary,
} from "@saas/contracts";
import { Permissions } from "@saas/permissions";
import { api, apiBaseOrigin, epoch } from "./client";
import { BluetoothPrintNative, browserTest } from "./native";
import {
  bluetoothPrintGateway,
  filterBluetoothOnlyJobs,
  isBluetoothPrinter,
  type BluetoothQueueStatusFilter,
} from "./printing";
import { useSession } from "./session";
import {
  Button,
  EmptyState,
  FilterChip,
  Message,
  PageHeader,
  Sheet,
  StatusBadge,
  TabBar,
  useCan,
  useOnline,
} from "./ui/kit";
import { useToast } from "./ui/toast";

type PrintingTab = "printers" | "settings" | "activity";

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
  processing: "Enviando",
  completed: "Enviado à impressora",
  failed: "Falha",
  canceled: "Cancelado",
};

const BT_CONFIRMATION_TEXT: Record<string, string> = {
  none: "Aguardando impressora Bluetooth",
  device_handoff:
    "Enviado à impressora Bluetooth (sem confirmação mecânica de papel)",
  hardware_confirmed: "Status da impressora Bluetooth confirmado",
};

const SERVICE_STATE_TEXT: Record<string, string> = {
  stopped: "Parado",
  starting: "Iniciando",
  stopping_pending: "Finalizando envio",
  running: "Ativo",
  backoff: "Reconectando",
  revoked: "Acesso revogado",
  permission_revoked: "Permissão Bluetooth negada",
};

function randomKey(): string {
  return crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random()}`;
}

function formFromPrinter(p: StorePrinterSummary): PrinterForm {
  return {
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
  };
}

export function PrintingScreen() {
  const { scope, session } = useSession();
  const can = useCan();
  const online = useOnline();
  const { showToast } = useToast();
  const canView = can(Permissions.PRINTING_VIEW);
  const canManage = can(Permissions.PRINTING_MANAGE);
  const canPrint = can(Permissions.PRINTING_PRINT);
  const isNativeAndroid = !browserTest && Capacitor.isNativePlatform();

  const [tab, setTab] = useState<PrintingTab>("printers");
  const [onlySelectedPrinter, setOnlySelectedPrinter] = useState(false);
  const [statusFilter, setStatusFilter] =
    useState<BluetoothQueueStatusFilter>("all");
  const [message, setMessage] = useState<{
    text: string;
    error?: boolean;
  } | null>(null);
  const [busy, setBusy] = useState(false);

  // Add/edit Bluetooth printer modal
  const [showFormModal, setShowFormModal] = useState(false);
  const [showManualMac, setShowManualMac] = useState(false);
  const [expandedPrinterId, setExpandedPrinterId] = useState<string | null>(
    null,
  );
  const [form, setForm] = useState<PrinterForm>(EMPTY_FORM);
  const [pairedDevices, setPairedDevices] = useState<BluetoothDeviceItem[]>([]);
  const [discoveredDevices, setDiscoveredDevices] = useState<
    BluetoothDeviceItem[]
  >([]);
  const [discovering, setDiscovering] = useState(false);

  // Settings tab editor
  const [settingsPrinterId, setSettingsPrinterId] = useState<string>("");
  const [settingsForm, setSettingsForm] = useState<PrinterForm | null>(null);

  // Native Bluetooth capabilities & foreground service status
  const [btCaps, setBtCaps] = useState<{
    bluetoothAvailable: boolean;
    bluetoothEnabled: boolean;
    connectPermissionGranted: boolean;
    scanPermissionGranted: boolean;
  } | null>(null);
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
  const [diagResult, setDiagResult] = useState("");

  // Job details modal
  const [detailJob, setDetailJob] = useState<PrintJobSummary | null>(null);
  const [jobEvents, setJobEvents] = useState<
    Array<{
      id: string;
      event_type: string;
      created_at: string;
      status_after?: string | null;
    }>
  >([]);
  const intents = useRef(new Map<string, string>());

  const contextKey =
    scope && session?.user?.id
      ? `${scope.tenantId}:${scope.storeId}:${session.user.id}`
      : "";

  const printersQ = useQuery({
    queryKey: [scope?.tenantId, scope?.storeId, "printing-printers"],
    queryFn: () => api<{ items: StorePrinterSummary[] }>("/printing/printers"),
    enabled: canView && Boolean(scope?.storeId),
    refetchInterval: 15000,
    refetchIntervalInBackground: false,
  });

  const jobsQ = useQuery({
    queryKey: [scope?.tenantId, scope?.storeId, "printing-jobs"],
    queryFn: () =>
      api<{ items: PrintJobSummary[] }>("/printing/jobs?limit=40"),
    enabled: canView && Boolean(scope?.storeId),
    refetchInterval: 5000,
  });

  const allPrinters = printersQ.data?.items ?? [];
  const btPrinters = useMemo(
    () => allPrinters.filter((p) => isBluetoothPrinter(p)),
    [allPrinters],
  );
  const btPrintersActive = useMemo(
    () => btPrinters.filter((p) => p.isActive),
    [btPrinters],
  );
  const printersById = useMemo(
    () => new Map(btPrinters.map((p) => [p.id, p])),
    [btPrinters],
  );

  // Sync settings form when selecting target printer
  useEffect(() => {
    const preferred =
      btPrinters.find((p) => p.id === settingsPrinterId) ??
      btPrinters.find((p) => p.id === serviceStatus?.selectedPrinterId) ??
      btPrinters[0];
    if (preferred) {
      if (preferred.id !== settingsPrinterId) {
        setSettingsPrinterId(preferred.id);
      }
      setSettingsForm(formFromPrinter(preferred));
    } else {
      setSettingsPrinterId("");
      setSettingsForm(null);
    }
  }, [btPrinters, settingsPrinterId, serviceStatus?.selectedPrinterId]);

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
      // native bridge unavailable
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
      setDiscoveredDevices((prev) =>
        prev.some((d) => d.address === dev.address) ? prev : [...prev, dev],
      );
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
        setMessage({
          text: "Permissão Bluetooth negada. Libere o acesso nas configurações do Android.",
          error: true,
        });
        return;
      }
      if (!caps.bluetoothEnabled) {
        setMessage({
          text: "O Bluetooth está desligado. Ative-o para listar impressoras pareadas.",
          error: true,
        });
        return;
      }
      const { devices } = await BluetoothPrintNative.listPairedDevices();
      setPairedDevices(devices);
    } catch (e) {
      setMessage({
        text:
          e instanceof Error
            ? e.message
            : "Não foi possível listar dispositivos Bluetooth pareados.",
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
        setMessage({
          text: "Permissões de busca Bluetooth não concedidas.",
          error: true,
        });
        return;
      }
      if (!caps.bluetoothEnabled) {
        setMessage({
          text: "Ative o Bluetooth do celular antes de buscar impressoras.",
          error: true,
        });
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
        text:
          e instanceof Error
            ? e.message
            : "Falha ao buscar impressoras Bluetooth próximas.",
        error: true,
      });
    }
  };

  const openCreateModal = () => {
    setForm(EMPTY_FORM);
    setShowManualMac(!isNativeAndroid);
    setShowFormModal(true);
    if (isNativeAndroid) void loadPairedDevices();
  };

  const openEditModal = (p: StorePrinterSummary) => {
    setForm(formFromPrinter(p));
    setShowManualMac(true);
    setShowFormModal(true);
    if (isNativeAndroid) void loadPairedDevices();
  };

  const persistPrinterForm = async (data: PrinterForm) => {
    const payload = {
      name: data.name.trim(),
      destination: data.destination,
      paperWidth: data.paperWidth,
      connectionType: "bluetooth_classic" as const,
      connectionTarget: data.connectionTarget.trim(),
      supportsBidirectionalAck: false,
      cutPaper: data.cutPaper,
      beepOnPrint: data.beepOnPrint,
      copies: data.copies,
      autoPrintOnOrderCreated: data.autoPrintOnOrderCreated,
      autoPrintOnOrderAccepted: data.autoPrintOnOrderAccepted,
      autoPrintOnOrderReady: data.autoPrintOnOrderReady,
      autoPrintOnPosOrder: data.autoPrintOnPosOrder,
      autoPrintOnCashClose: data.autoPrintOnCashClose,
      isDefaultForDestination: data.isDefaultForDestination,
      isActive: data.isActive,
      templateHeader: data.templateHeader.trim() || null,
      templateFooter: data.templateFooter.trim() || null,
    };
    if (data.id) {
      await bluetoothPrintGateway.updatePrinter(data.id, payload);
    } else {
      await bluetoothPrintGateway.createPrinter(payload);
    }
    await printersQ.refetch();
  };

  const handleSaveModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !canManage) return;
    setBusy(true);
    setMessage(null);
    try {
      await persistPrinterForm(form);
      const msg = form.id
        ? "Impressora Bluetooth atualizada."
        : "Impressora Bluetooth cadastrada.";
      setMessage({ text: msg });
      showToast({ title: msg, tone: "success" });
      setShowFormModal(false);
      setForm(EMPTY_FORM);
    } catch (err) {
      setMessage({
        text:
          err instanceof Error
            ? err.message
            : "Não foi possível salvar a impressora Bluetooth.",
        error: true,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSettingsTab = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settingsForm || busy || !canManage) return;
    setBusy(true);
    setMessage(null);
    try {
      await persistPrinterForm(settingsForm);
      const msg = "Configurações da impressora Bluetooth salvas.";
      setMessage({ text: msg });
      showToast({ title: msg, tone: "success" });
    } catch (err) {
      setMessage({
        text:
          err instanceof Error
            ? err.message
            : "Erro ao salvar configurações.",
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
      await bluetoothPrintGateway.testPrinter(printer.id);
      if (isNativeAndroid) {
        await BluetoothPrintNative.wakeWorker().catch(() => undefined);
      }
      const msg = `Teste de impressão enviado para ${printer.name}.`;
      setMessage({ text: msg });
      showToast({ title: msg, tone: "success" });
      await jobsQ.refetch();
    } catch (err) {
      setMessage({
        text:
          err instanceof Error
            ? err.message
            : "Falha ao solicitar teste Bluetooth.",
        error: true,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleActivateOnDevice = async (printer: StorePrinterSummary) => {
    if (!isNativeAndroid || !canManage || busy || !scope) return;
    setBusy(true);
    setMessage(null);
    try {
      const caps = await BluetoothPrintNative.requestPermissions();
      setBtCaps(caps);
      if (!caps.connectPermissionGranted) {
        throw new Error(
          "Conceda a permissão Bluetooth para usar esta impressora.",
        );
      }
      if (!caps.bluetoothEnabled) {
        throw new Error("Ative o Bluetooth do aparelho antes de conectar.");
      }

      const currentStatus = await BluetoothPrintNative.getServiceStatus();
      const needsDeviceBinding =
        !currentStatus.hasCredential || currentStatus.contextKey !== contextKey;

      if (needsDeviceBinding) {
        const { installationId } =
          await BluetoothPrintNative.getInstallationId();
        const bootstrap =
          await bluetoothPrintGateway.bootstrapAndroidBluetoothDevice({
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
          await bluetoothPrintGateway.bindDeviceBluetoothPrinter(
            currentStatus.agentId,
            printer.id,
          );
        }
        await BluetoothPrintNative.selectPrinter({
          printerId: printer.id,
          printerName: printer.name,
          printerMac: printer.connectionTarget,
        });
      }

      await BluetoothPrintNative.startService({ contextKey });
      await refreshNativeStatus();
      const msg = `${printer.name} ativada neste aparelho.`;
      setMessage({ text: msg });
      showToast({ title: msg, tone: "success" });
    } catch (err) {
      setMessage({
        text:
          err instanceof Error
            ? err.message
            : "Não foi possível ativar a impressão Bluetooth neste aparelho.",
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
      setMessage({ text: "Serviço Bluetooth parado neste aparelho." });
    } catch (err) {
      setMessage({
        text: err instanceof Error ? err.message : "Erro ao parar serviço.",
        error: true,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDiagnostic = async () => {
    if (!isNativeAndroid || busy) return;
    setBusy(true);
    setDiagResult("Testando conexão Bluetooth…");
    try {
      const res = await BluetoothPrintNative.runDiagnostic();
      setDiagResult(
        res.ok
          ? `Conexão OK (${res.latencyMs ?? 0} ms): ${res.message}`
          : `Falha na conexão: ${res.message}`,
      );
    } catch (err) {
      setDiagResult(
        err instanceof Error ? err.message : "Falha no diagnóstico Bluetooth.",
      );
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
        await bluetoothPrintGateway.reprint(job.id, {
          printerId: job.printerId,
          reason: "Reimpressão solicitada no Gestor Android (Bluetooth)",
          idempotencyKey: intent,
        });
        if (isNativeAndroid) {
          await BluetoothPrintNative.wakeWorker().catch(() => undefined);
        }
      } else if (kind === "retry") {
        await bluetoothPrintGateway.retry(job.id);
        if (isNativeAndroid) {
          await BluetoothPrintNative.wakeWorker().catch(() => undefined);
        }
      } else if (kind === "confirm_printed") {
        await bluetoothPrintGateway.resolveIndeterminate(job.id, {
          resolution: "confirmed_printed",
          note: "Confirmado manualmente no Gestor Android",
        });
      } else {
        await bluetoothPrintGateway.resolveIndeterminate(job.id, {
          resolution: "marked_failed",
          note: "Marcado como não impresso no Gestor Android",
        });
      }
      intents.current.delete(job.id);
      await jobsQ.refetch();
      showToast({ title: "Atividade atualizada.", tone: "success" });
    } catch (err) {
      setMessage({
        text:
          err instanceof Error
            ? err.message
            : "Consulte a atividade antes de repetir.",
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
      const detail = await api<{ events: typeof jobEvents }>(
        `/printing/jobs/${job.id}`,
      );
      setJobEvents(detail.events ?? []);
    } catch {
      setJobEvents([]);
    }
  };

  // Activity strictly scoped to Bluetooth Classic printers (zero desktop/Windows jobs)
  const allJobs = jobsQ.data?.items ?? [];
  const btJobsAll = useMemo(
    () =>
      filterBluetoothOnlyJobs(
        allJobs,
        printersById,
        serviceStatus?.selectedPrinterId,
        false,
        "all",
      ),
    [allJobs, printersById, serviceStatus?.selectedPrinterId],
  );
  const filteredJobs = useMemo(
    () =>
      filterBluetoothOnlyJobs(
        allJobs,
        printersById,
        serviceStatus?.selectedPrinterId,
        onlySelectedPrinter,
        statusFilter,
      ),
    [
      allJobs,
      printersById,
      serviceStatus?.selectedPrinterId,
      onlySelectedPrinter,
      statusFilter,
    ],
  );
  const pendingBtCount = btJobsAll.filter(
    (j) => j.status === "pending" || j.status === "processing",
  ).length;
  const indeterminateBtCount = btJobsAll.filter((j) => j.isIndeterminate).length;

  const selectedPrinter = serviceStatus?.selectedPrinterId
    ? printersById.get(serviceStatus.selectedPrinterId) ?? null
    : null;
  const isConnected =
    Boolean(serviceStatus?.running) &&
    serviceStatus?.printerState === "connected";

  if (!canView) {
    return (
      <div className="stack">
        <PageHeader title="Impressão Bluetooth" />
        <EmptyState
          title="Acesso restrito"
          hint="Seu perfil não possui permissão para acessar a impressão."
        />
      </div>
    );
  }

  return (
    <div className="stack">
      <PageHeader
        title="Impressão Bluetooth"
        subtitle={`ESC/POS nativo · ${scope?.storeName ?? "Unidade"}`}
        actions={
          canManage && tab === "printers" ? (
            <button
              type="button"
              className="compact-primary-btn"
              disabled={busy || !online}
              onClick={openCreateModal}
            >
              <Plus size={16} />
              <span>Adicionar</span>
            </button>
          ) : undefined
        }
      />

      {/* Compact real-time Bluetooth status strip */}
      <div className="print-summary-strip">
        <div className="print-summary-card">
          <span className="print-summary-label">Impressora principal</span>
          <strong>
            {selectedPrinter?.name ||
              (serviceStatus?.selectedPrinterName ?? "Não definida")}
          </strong>
          <small>
            {!isNativeAndroid
              ? "Disponível no app Android"
              : isConnected
                ? "Conectada via Bluetooth"
                : serviceStatus?.running
                  ? SERVICE_STATE_TEXT[serviceStatus.workerState] ?? "Ativo"
                  : "Desconectada · serviço parado"}
          </small>
        </div>
        <div className="print-summary-card">
          <span className="print-summary-label">Atividade Bluetooth</span>
          <strong className="tabular">
            {pendingBtCount} pendente{pendingBtCount === 1 ? "" : "s"}
          </strong>
          <small>
            {indeterminateBtCount > 0
              ? `${indeterminateBtCount} indeterminada(s)`
              : `${btJobsAll.length} registro(s) recentes`}
          </small>
        </div>
      </div>

      {/* Clear native Bluetooth state alerts */}
      {isNativeAndroid && btCaps && !btCaps.connectPermissionGranted && (
        <Message error>
          <BluetoothOff size={17} />
          <span>
            Permissão Bluetooth pendente ou negada. Conceda a permissão para
            conectar impressoras térmicas.
          </span>
        </Message>
      )}
      {isNativeAndroid &&
        btCaps?.connectPermissionGranted &&
        !btCaps.bluetoothEnabled && (
          <Message error>
            <BluetoothOff size={17} />
            <span>
              Bluetooth do celular desligado. Ative-o nas configurações rápidas
              do Android.
            </span>
          </Message>
        )}

      <TabBar
        ariaLabel="Seções de impressão Bluetooth"
        activeId={tab}
        onChange={setTab}
        items={[
          { id: "printers", label: "Impressoras", count: btPrinters.length },
          { id: "settings", label: "Configurações" },
          { id: "activity", label: "Atividade", count: btJobsAll.length },
        ]}
      />

      {message && <Message error={message.error}>{message.text}</Message>}

      {/* TAB 1: IMPRESSORAS BLUETOOTH */}
      {tab === "printers" && (
        <section className="stack">
          {btPrinters.map((p) => {
            const isSelected = serviceStatus?.selectedPrinterId === p.id;
            const isExpanded = expandedPrinterId === p.id;
            const stateLabel = isSelected
              ? isConnected
                ? "Conectada neste aparelho"
                : serviceStatus?.running
                  ? "Principal · aguardando conexão Bluetooth"
                  : "Principal · serviço parado"
              : p.isActive
                ? "Disponível para ativar neste aparelho"
                : "Inativa";
            const badgeTone =
              isSelected && isConnected
                ? "success"
                : isSelected
                  ? "warn"
                  : p.isActive
                    ? "neutral"
                    : "neutral";

            return (
              <article
                className={`panel print-card ${isSelected ? "selected-printer" : ""}`}
                key={p.id}
                style={{ marginBottom: 0 }}
              >
                <div className="print-card-head">
                  <div>
                    <div className="print-card-title-row">
                      <h3>{p.name}</h3>
                      {isSelected && (
                        <StatusBadge tone={badgeTone} dot>
                          Principal
                        </StatusBadge>
                      )}
                      {!p.isActive && (
                        <span className="pill-badge muted">Inativa</span>
                      )}
                    </div>
                    <p className="muted" style={{ fontSize: 12.5 }}>
                      {PRINT_DESTINATION_LABELS[p.destination]} · {p.paperWidth}{" "}
                      · {p.copies} {p.copies === 1 ? "via" : "vias"}
                    </p>
                  </div>
                  <Bluetooth
                    size={20}
                    color={
                      isSelected && isConnected
                        ? "var(--accent)"
                        : "var(--muted)"
                    }
                  />
                </div>

                <p className="print-proven-status">{stateLabel}</p>

                <div className="print-card-actions">
                  {canPrint && p.isActive && (
                    <button
                      type="button"
                      className="compact-btn"
                      disabled={busy || !online}
                      onClick={() => void handleTestPrinter(p)}
                    >
                      <Printer size={15} />
                      Teste
                    </button>
                  )}
                  {canManage &&
                    p.isActive &&
                    isNativeAndroid &&
                    !isSelected && (
                      <button
                        type="button"
                        className="compact-btn primary"
                        disabled={busy || !online}
                        onClick={() => void handleActivateOnDevice(p)}
                      >
                        <Bluetooth size={15} />
                        Usar neste aparelho
                      </button>
                    )}
                  {isSelected && isNativeAndroid && (
                    <button
                      type="button"
                      className="compact-btn"
                      disabled={busy || !serviceStatus?.running}
                      onClick={() => void BluetoothPrintNative.wakeWorker()}
                    >
                      <RotateCcw size={15} />
                      Reconectar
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
                      Editar
                    </button>
                  )}
                  <button
                    type="button"
                    className="compact-btn ghost"
                    onClick={() =>
                      setExpandedPrinterId(isExpanded ? null : p.id)
                    }
                  >
                    {isExpanded ? (
                      <ChevronUp size={15} />
                    ) : (
                      <ChevronDown size={15} />
                    )}
                    Detalhes
                  </button>
                </div>

                {isExpanded && (
                  <div className="print-tech-details">
                    <p>
                      <strong>Endereço Bluetooth:</strong> {p.connectionTarget}
                    </p>
                    <p>
                      <strong>Corte:</strong> {p.cutPaper ? "Ativo" : "Não"} ·{" "}
                      <strong>Bipe:</strong> {p.beepOnPrint ? "Ativo" : "Não"}
                    </p>
                    {canManage && (
                      <button
                        type="button"
                        className="compact-btn danger"
                        disabled={busy || !online}
                        onClick={async () => {
                          if (
                            !window.confirm(
                              `Remover ou desativar "${p.name}"?`,
                            )
                          )
                            return;
                          setBusy(true);
                          try {
                            await bluetoothPrintGateway.deletePrinter(p.id);
                            await printersQ.refetch();
                            showToast({
                              title: "Impressora atualizada.",
                              tone: "info",
                            });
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
                        Remover impressora
                      </button>
                    )}
                  </div>
                )}
              </article>
            );
          })}

          {!printersQ.isLoading && btPrinters.length === 0 && (
            <EmptyState
              title="Nenhuma impressora Bluetooth cadastrada"
              hint="Adicione sua impressora térmica Bluetooth ESC/POS para imprimir pedidos diretamente deste celular."
              icon={<Bluetooth size={24} />}
              action={
                canManage ? (
                  <Button
                    variant="primary"
                    disabled={busy || !online}
                    onClick={openCreateModal}
                  >
                    <Plus size={17} /> Adicionar impressora Bluetooth
                  </Button>
                ) : undefined
              }
            />
          )}
        </section>
      )}

      {/* TAB 2: CONFIGURAÇÕES */}
      {tab === "settings" && (
        <section className="stack">
          {/* Device connection & service control */}
          <article className="section-card">
            <div className="print-card-head">
              <div>
                <h2>Conexão neste aparelho</h2>
                <p className="muted" style={{ fontSize: 12.5 }}>
                  Impressão local direta via Bluetooth Clássico (ESC/POS).
                </p>
              </div>
              <StatusBadge
                tone={
                  isConnected
                    ? "success"
                    : serviceStatus?.running
                      ? "warn"
                      : "neutral"
                }
                dot
              >
                {isConnected
                  ? "Conectada"
                  : serviceStatus?.running
                    ? "Ativo"
                    : "Parado"}
              </StatusBadge>
            </div>

            <div className="device-status-grid">
              <div className="device-stat">
                <span>Bluetooth</span>
                <strong>
                  <Bluetooth size={14} />{" "}
                  {!isNativeAndroid
                    ? "Somente Android"
                    : btCaps?.bluetoothEnabled
                      ? "Ligado"
                      : "Desligado"}
                </strong>
              </div>
              <div className="device-stat">
                <span>Servidor</span>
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
              <small className="muted">
                Última atualização:{" "}
                {new Date(serviceStatus.lastCommunicationAt).toLocaleString(
                  "pt-BR",
                )}
              </small>
            )}
            {serviceStatus?.lastError && (
              <Message error>{serviceStatus.lastError}</Message>
            )}

            {isNativeAndroid && canManage && (
              <div className="stack">
                {btPrintersActive.length > 0 && (
                  <div className="print-card-actions">
                    {btPrintersActive.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        className="compact-btn primary"
                        disabled={busy || !online}
                        onClick={() => void handleActivateOnDevice(p)}
                      >
                        <CheckCircle2 size={15} />
                        Ativar {p.name}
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
                {diagResult && (
                  <small className="muted" role="status">
                    {diagResult}
                  </small>
                )}
              </div>
            )}
          </article>

          {/* Real persisted printer configuration */}
          {settingsForm && btPrinters.length > 0 ? (
            <form
              className="section-card"
              onSubmit={(e) => void handleSaveSettingsTab(e)}
            >
              <h2>Preferências da impressora</h2>
              {btPrinters.length > 1 && (
                <label style={{ marginBottom: 0 }}>
                  Impressora Bluetooth
                  <select
                    value={settingsPrinterId}
                    onChange={(e) => setSettingsPrinterId(e.target.value)}
                  >
                    {btPrinters.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <div className="form-two-cols">
                <label style={{ marginBottom: 0 }}>
                  Largura do papel
                  <select
                    value={settingsForm.paperWidth}
                    disabled={!canManage}
                    onChange={(e) =>
                      setSettingsForm({
                        ...settingsForm,
                        paperWidth: e.target.value as PrinterPaperWidth,
                      })
                    }
                  >
                    <option value="58mm">58 mm (32 colunas)</option>
                    <option value="80mm">80 mm (48 colunas)</option>
                  </select>
                </label>

                <label style={{ marginBottom: 0 }}>
                  Número de vias
                  <input
                    type="number"
                    min={1}
                    max={5}
                    disabled={!canManage}
                    value={settingsForm.copies}
                    onChange={(e) =>
                      setSettingsForm({
                        ...settingsForm,
                        copies: Math.max(
                          1,
                          Math.min(5, Number(e.target.value) || 1),
                        ),
                      })
                    }
                  />
                </label>
              </div>

              <label style={{ marginBottom: 0 }}>
                Destino operacional
                <select
                  value={settingsForm.destination}
                  disabled={!canManage}
                  onChange={(e) =>
                    setSettingsForm({
                      ...settingsForm,
                      destination: e.target.value as PrintDestination,
                    })
                  }
                >
                  {Object.entries(PRINT_DESTINATION_LABELS).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>

              <div className="adv-subsection">
                <span className="adv-subsection-title">Formatação ESC/POS</span>
                <label style={{ marginBottom: 0 }}>
                  Cabeçalho opcional
                  <input
                    maxLength={240}
                    disabled={!canManage}
                    placeholder="Ex: Obrigado pela preferência!"
                    value={settingsForm.templateHeader}
                    onChange={(e) =>
                      setSettingsForm({
                        ...settingsForm,
                        templateHeader: e.target.value,
                      })
                    }
                  />
                </label>
                <label style={{ marginBottom: 0 }}>
                  Rodapé opcional
                  <input
                    maxLength={240}
                    disabled={!canManage}
                    placeholder="Ex: Volte sempre"
                    value={settingsForm.templateFooter}
                    onChange={(e) =>
                      setSettingsForm({
                        ...settingsForm,
                        templateFooter: e.target.value,
                      })
                    }
                  />
                </label>
                <div className="adv-toggle-list">
                  <label className="adv-toggle-row">
                    <span>Cortar papel ao finalizar</span>
                    <input
                      type="checkbox"
                      disabled={!canManage}
                      checked={settingsForm.cutPaper}
                      onChange={(e) =>
                        setSettingsForm({
                          ...settingsForm,
                          cutPaper: e.target.checked,
                        })
                      }
                    />
                  </label>
                  <label className="adv-toggle-row">
                    <span>Emitir bipe ao imprimir</span>
                    <input
                      type="checkbox"
                      disabled={!canManage}
                      checked={settingsForm.beepOnPrint}
                      onChange={(e) =>
                        setSettingsForm({
                          ...settingsForm,
                          beepOnPrint: e.target.checked,
                        })
                      }
                    />
                  </label>
                  <label className="adv-toggle-row">
                    <span>Impressora padrão para este setor</span>
                    <input
                      type="checkbox"
                      disabled={!canManage}
                      checked={settingsForm.isDefaultForDestination}
                      onChange={(e) =>
                        setSettingsForm({
                          ...settingsForm,
                          isDefaultForDestination: e.target.checked,
                        })
                      }
                    />
                  </label>
                </div>
              </div>

              <div className="adv-subsection">
                <span className="adv-subsection-title">
                  Impressão automática (opt-in)
                </span>
                <small className="muted">
                  Trabalhos são vinculados diretamente a esta impressora
                  Bluetooth para evitar duplicidade com outros setores ou
                  dispositivos.
                </small>
                <div className="adv-toggle-list">
                  <label className="adv-toggle-row">
                    <span>Ao criar pedido</span>
                    <input
                      type="checkbox"
                      disabled={!canManage}
                      checked={settingsForm.autoPrintOnOrderCreated}
                      onChange={(e) =>
                        setSettingsForm({
                          ...settingsForm,
                          autoPrintOnOrderCreated: e.target.checked,
                        })
                      }
                    />
                  </label>
                  <label className="adv-toggle-row">
                    <span>Ao aceitar pedido</span>
                    <input
                      type="checkbox"
                      disabled={!canManage}
                      checked={settingsForm.autoPrintOnOrderAccepted}
                      onChange={(e) =>
                        setSettingsForm({
                          ...settingsForm,
                          autoPrintOnOrderAccepted: e.target.checked,
                        })
                      }
                    />
                  </label>
                  <label className="adv-toggle-row">
                    <span>Quando pedido ficar pronto</span>
                    <input
                      type="checkbox"
                      disabled={!canManage}
                      checked={settingsForm.autoPrintOnOrderReady}
                      onChange={(e) =>
                        setSettingsForm({
                          ...settingsForm,
                          autoPrintOnOrderReady: e.target.checked,
                        })
                      }
                    />
                  </label>
                  <label className="adv-toggle-row">
                    <span>Em vendas PDV</span>
                    <input
                      type="checkbox"
                      disabled={!canManage}
                      checked={settingsForm.autoPrintOnPosOrder}
                      onChange={(e) =>
                        setSettingsForm({
                          ...settingsForm,
                          autoPrintOnPosOrder: e.target.checked,
                        })
                      }
                    />
                  </label>
                  <label className="adv-toggle-row">
                    <span>No fechamento de caixa</span>
                    <input
                      type="checkbox"
                      disabled={!canManage}
                      checked={settingsForm.autoPrintOnCashClose}
                      onChange={(e) =>
                        setSettingsForm({
                          ...settingsForm,
                          autoPrintOnCashClose: e.target.checked,
                        })
                      }
                    />
                  </label>
                </div>
              </div>

              {canManage && (
                <Button
                  type="submit"
                  variant="primary"
                  fullWidth
                  disabled={busy || !online}
                >
                  {busy ? "Salvando…" : "Salvar configurações"}
                </Button>
              )}
            </form>
          ) : (
            <EmptyState
              title="Cadastre uma impressora Bluetooth"
              hint="As opções de papel, vias e impressão automática ficam disponíveis após adicionar uma impressora Bluetooth."
              icon={<Printer size={22} />}
            />
          )}
        </section>
      )}

      {/* TAB 3: ATIVIDADE (exclusivamente Bluetooth) */}
      {tab === "activity" && (
        <section className="stack">
          {serviceStatus?.selectedPrinterId && (
            <div className="chips" role="group" aria-label="Escopo da atividade">
              <FilterChip
                active={!onlySelectedPrinter}
                onClick={() => setOnlySelectedPrinter(false)}
              >
                Todas Bluetooth
              </FilterChip>
              <FilterChip
                active={onlySelectedPrinter}
                onClick={() => setOnlySelectedPrinter(true)}
              >
                Apenas principal
              </FilterChip>
            </div>
          )}

          <div className="chips" role="group" aria-label="Status da atividade">
            {(
              [
                ["all", "Todos"],
                ["pending", "Na fila"],
                ["processing", "Enviando"],
                ["completed", "Enviados"],
                ["failed", "Falhas"],
                ["indeterminate", "Indeterminados"],
              ] as Array<[BluetoothQueueStatusFilter, string]>
            ).map(([key, label]) => (
              <FilterChip
                key={key}
                active={statusFilter === key}
                onClick={() => setStatusFilter(key)}
              >
                {label}
              </FilterChip>
            ))}
          </div>

          {filteredJobs.map((j) => {
            const jobTone = j.isIndeterminate
              ? "warn"
              : j.status === "completed"
                ? "success"
                : j.status === "failed"
                  ? "danger"
                  : j.status === "processing"
                    ? "info"
                    : "neutral";
            return (
              <article
                className="panel print-card"
                key={j.id}
                style={{ marginBottom: 0 }}
              >
                <div className="print-card-head">
                  <div>
                    <div className="print-card-title-row">
                      <h3>
                        {PRINT_DOCUMENT_TYPE_LABELS[j.documentType] ??
                          j.documentType}
                      </h3>
                      <StatusBadge tone={jobTone}>
                        {j.isIndeterminate
                          ? "Indeterminado"
                          : JOB_STATUS_TEXT[j.status] ?? j.status}
                      </StatusBadge>
                      {j.isReprint && (
                        <span className="pill-badge warn">
                          2ª via #{j.reprintSequence}
                        </span>
                      )}
                    </div>
                    <p className="muted" style={{ fontSize: 12.5 }}>
                      {j.printerName ||
                        PRINT_DESTINATION_LABELS[j.destination]}{" "}
                      · {new Date(j.createdAt).toLocaleString("pt-BR")}
                    </p>
                  </div>
                </div>

                <p className="muted" style={{ fontSize: 12.5 }}>
                  {j.resolutionAction === "confirmed_printed"
                    ? "Confirmado manualmente como impresso"
                    : j.resolutionAction === "marked_failed"
                      ? "Marcado manualmente como não impresso"
                      : BT_CONFIRMATION_TEXT[j.deliveryConfirmation] ??
                        "Aguardando impressora Bluetooth"}
                </p>

                {j.lastErrorMessage && (
                  <Message error>{j.lastErrorMessage}</Message>
                )}

                <div className="print-card-actions">
                  <button
                    type="button"
                    className="compact-btn ghost"
                    onClick={() => void openJobDetails(j)}
                  >
                    Eventos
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
                        onClick={() =>
                          void handleJobAction(j, "confirm_printed")
                        }
                      >
                        Imprimiu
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
                            "Gerar uma nova impressão (2ª via) nesta impressora Bluetooth?",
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
            <EmptyState
              title="Nenhuma atividade Bluetooth"
              hint="Os trabalhos enviados para impressoras Bluetooth aparecerão aqui."
            />
          )}
        </section>
      )}

      {/* MODAL: Add / Edit Bluetooth Printer */}
      <Sheet
        open={showFormModal && canManage}
        title={
          form.id
            ? "Editar impressora Bluetooth"
            : "Adicionar impressora Bluetooth"
        }
        onClose={() => setShowFormModal(false)}
      >
        <form className="stack" onSubmit={(e) => void handleSaveModal(e)}>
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
                    {discovering ? "Buscando (10s)…" : "Buscar novos"}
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
                            form.connectionTarget.toUpperCase() ===
                            d.address.toUpperCase()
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
                    <small className="muted">Encontrados:</small>
                    <div className="chips">
                      {discoveredDevices.map((d) => (
                        <button
                          key={d.address}
                          type="button"
                          className="chip"
                          onClick={async () => {
                            if (!d.bonded) {
                              await BluetoothPrintNative.pairDevice({
                                address: d.address,
                              }).catch(() => undefined);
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
              {showManualMac ? (
                <ChevronUp size={15} />
              ) : (
                <ChevronDown size={15} />
              )}
            </button>

            {(showManualMac || !isNativeAndroid) && (
              <label style={{ marginBottom: 0 }}>
                Endereço Bluetooth (MAC)
                <input
                  required
                  value={form.connectionTarget}
                  onChange={(e) =>
                    setForm({ ...form, connectionTarget: e.target.value })
                  }
                  placeholder="AA:BB:CC:DD:EE:FF"
                />
              </label>
            )}
          </fieldset>

          <fieldset className="modal-group">
            <legend>2. Identificação e papel</legend>
            <label style={{ marginBottom: 0 }}>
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
              <label style={{ marginBottom: 0 }}>
                Setor
                <select
                  value={form.destination}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      destination: e.target.value as PrintDestination,
                    })
                  }
                >
                  {Object.entries(PRINT_DESTINATION_LABELS).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>

              <label style={{ marginBottom: 0 }}>
                Largura
                <select
                  value={form.paperWidth}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      paperWidth: e.target.value as PrinterPaperWidth,
                    })
                  }
                >
                  <option value="58mm">58 mm</option>
                  <option value="80mm">80 mm</option>
                </select>
              </label>
            </div>

            <label style={{ marginBottom: 0 }}>
              Vias por impressão
              <input
                type="number"
                min={1}
                max={5}
                value={form.copies}
                onChange={(e) =>
                  setForm({
                    ...form,
                    copies: Math.max(
                      1,
                      Math.min(5, Number(e.target.value) || 1),
                    ),
                  })
                }
              />
            </label>
          </fieldset>

          <Button
            type="submit"
            variant="primary"
            fullWidth
            disabled={busy || !online}
          >
            {busy ? "Salvando…" : "Salvar impressora Bluetooth"}
          </Button>
        </form>
      </Sheet>

      {/* MODAL: Job event history */}
      <Sheet
        open={Boolean(detailJob)}
        title="Eventos da impressão"
        onClose={() => setDetailJob(null)}
      >
        {detailJob && (
          <div className="stack">
            <p>
              <strong>Documento:</strong>{" "}
              {PRINT_DOCUMENT_TYPE_LABELS[detailJob.documentType] ??
                detailJob.documentType}
            </p>
            <p>
              <strong>Impressora:</strong>{" "}
              {detailJob.printerName ||
                PRINT_DESTINATION_LABELS[detailJob.destination]}{" "}
              · {detailJob.paperWidth}
            </p>
            <p>
              <strong>Tentativas:</strong> {detailJob.attemptCount} /{" "}
              {detailJob.maxAttempts}
            </p>
            <p>
              <strong>Confirmação:</strong>{" "}
              {BT_CONFIRMATION_TEXT[detailJob.deliveryConfirmation] ??
                detailJob.deliveryConfirmation}
            </p>
            <div>
              <strong>Histórico técnico</strong>
              {jobEvents.length === 0 ? (
                <p className="muted" style={{ fontSize: 13 }}>
                  Nenhum evento adicional registrado.
                </p>
              ) : (
                <ul className="muted" style={{ fontSize: 13 }}>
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
