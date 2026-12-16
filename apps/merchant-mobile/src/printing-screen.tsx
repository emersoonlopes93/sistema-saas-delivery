import { useEffect, useRef, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { useQuery } from "@tanstack/react-query";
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
import { useCan } from "./ui/kit";

type TabKey = "printers" | "agent" | "queue";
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

function randomKey(): string {
  return crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
}

export function PrintingScreen() {
  const { scope, session } = useSession();
  const can = useCan();
  const canManage = can(Permissions.PRINTING_MANAGE);
  const canPrint = can(Permissions.PRINTING_PRINT);
  const isNativeAndroid = !browserTest && Capacitor.isNativePlatform();

  const [tab, setTab] = useState<TabKey>("queue");
  const [queueFilter, setQueueFilter] = useState<QueueFilter>("all");
  const [online, setOnline] = useState(navigator.onLine);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  // Printer form & Bluetooth discovery state
  const [showForm, setShowForm] = useState(false);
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

  // Job detail expansion
  const [expandedJobId, setExpandedJobId] = useState<string | null>(null);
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
    queryKey: ["printing-printers", scope?.storeId],
    queryFn: () => api<{ items: StorePrinterSummary[] }>("/printing/printers"),
    enabled: can(Permissions.PRINTING_VIEW) && Boolean(scope?.storeId),
  });

  const agentsQ = useQuery({
    queryKey: ["printing-agents", scope?.storeId],
    queryFn: () => api<{ items: PrintAgentSummary[] }>("/printing/agents"),
    enabled: can(Permissions.PRINTING_VIEW) && Boolean(scope?.storeId),
  });

  const jobsQ = useQuery({
    queryKey: ["printing-jobs", scope?.storeId],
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
      setShowForm(false);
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
      setMessage({ text: `Modo de impressão ativado com ${printer.name}.` });
    } catch (err) {
      setMessage({
        text: err instanceof Error ? err.message : "Não foi possível ativar o agente Android.",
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

  const toggleJobEvents = async (jobId: string) => {
    if (expandedJobId === jobId) {
      setExpandedJobId(null);
      return;
    }
    setExpandedJobId(jobId);
    try {
      const detail = await api<{ events: typeof jobEvents }>(`/printing/jobs/${jobId}`);
      setJobEvents(detail.events ?? []);
    } catch {
      setJobEvents([]);
    }
  };

  const printers = printersQ.data?.items ?? [];
  const btPrinters = printers.filter((p) => p.connectionType === "bluetooth_classic" && p.isActive);
  const allJobs = jobsQ.data?.items ?? [];
  const filteredJobs = allJobs.filter((j) => {
    if (queueFilter === "all") return true;
    if (queueFilter === "indeterminate") return j.isIndeterminate;
    if (queueFilter === "failed") return j.status === "failed" && !j.isIndeterminate;
    return j.status === queueFilter;
  });

  return (
    <div className="stack">
      <header className="page-title">
        <h1>Impressão</h1>
        <p className="eyebrow">BLUETOOTH ANDROID & FILA DA UNIDADE</p>
      </header>

      <div className="chips" role="tablist" aria-label="Áreas de impressão">
        <button
          type="button"
          className={tab === "printers" ? "chip active" : "chip"}
          onClick={() => setTab("printers")}
        >
          Impressoras ({printers.length})
        </button>
        <button
          type="button"
          className={tab === "agent" ? "chip active" : "chip"}
          onClick={() => setTab("agent")}
        >
          Agente Android
        </button>
        <button
          type="button"
          className={tab === "queue" ? "chip active" : "chip"}
          onClick={() => setTab("queue")}
        >
          Fila ({allJobs.length})
        </button>
      </div>

      {message && (
        <p className={message.error ? "message error" : "message"}>{message.text}</p>
      )}

      {tab === "printers" && (
        <section className="stack">
          {canManage && (
            <div className="actions">
              <button
                type="button"
                disabled={busy || !online}
                onClick={() => {
                  setForm(EMPTY_FORM);
                  setShowForm((s) => !s);
                  if (!showForm) void loadPairedDevices();
                }}
              >
                {showForm ? "Fechar formulário" : "Adicionar impressora Bluetooth"}
              </button>
            </div>
          )}

          {showForm && canManage && (
            <form className="panel stack" onSubmit={(e) => void handleSavePrinter(e)}>
              <h2>{form.id ? "Editar impressora" : "Nova impressora Bluetooth"}</h2>

              {isNativeAndroid && (
                <div className="stack">
                  <div className="actions">
                    <button type="button" onClick={() => void loadPairedDevices()}>
                      Listar pareadas
                    </button>
                    <button
                      type="button"
                      disabled={discovering}
                      onClick={() => void startDiscovery()}
                    >
                      {discovering ? "Buscando (10s)..." : "Buscar dispositivos"}
                    </button>
                  </div>

                  {pairedDevices.length > 0 && (
                    <div className="stack">
                      <p className="muted">Dispositivos já pareados no Android:</p>
                      {pairedDevices.map((d) => (
                        <button
                          key={d.address}
                          type="button"
                          className="chip"
                          onClick={() =>
                            setForm((f) => ({
                              ...f,
                              connectionTarget: d.address,
                              name: f.name || d.name,
                            }))
                          }
                        >
                          {d.name} ({d.address})
                        </button>
                      ))}
                    </div>
                  )}

                  {discoveredDevices.length > 0 && (
                    <div className="stack">
                      <p className="muted">Encontrados na busca:</p>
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
                          {d.name} ({d.address}) {d.bonded ? "· Pareado" : "· Parear"}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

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

              <label>
                Endereço Bluetooth (MAC)
                <input
                  required
                  value={form.connectionTarget}
                  onChange={(e) => setForm({ ...form, connectionTarget: e.target.value })}
                  placeholder="AA:BB:CC:DD:EE:FF"
                />
              </label>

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
                  <option value="58mm">58 mm (32 colunas)</option>
                  <option value="80mm">80 mm (48 colunas)</option>
                </select>
              </label>

              <label>
                Cópias por impressão
                <input
                  type="number"
                  min={1}
                  max={5}
                  value={form.copies}
                  onChange={(e) =>
                    setForm({ ...form, copies: Math.max(1, Math.min(5, Number(e.target.value) || 1)) })
                  }
                />
              </label>

              <label>
                Cabeçalho opcional
                <input
                  maxLength={240}
                  value={form.templateHeader}
                  onChange={(e) => setForm({ ...form, templateHeader: e.target.value })}
                />
              </label>

              <label>
                Rodapé opcional
                <input
                  maxLength={240}
                  value={form.templateFooter}
                  onChange={(e) => setForm({ ...form, templateFooter: e.target.value })}
                />
              </label>

              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={form.cutPaper}
                  onChange={(e) => setForm({ ...form, cutPaper: e.target.checked })}
                />
                Cortar papel ao finalizar
              </label>

              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={form.beepOnPrint}
                  onChange={(e) => setForm({ ...form, beepOnPrint: e.target.checked })}
                />
                Emitir bipe ao imprimir
              </label>

              <p className="muted">Regras automáticas (opt-in):</p>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={form.autoPrintOnOrderCreated}
                  onChange={(e) =>
                    setForm({ ...form, autoPrintOnOrderCreated: e.target.checked })
                  }
                />
                Imprimir ao criar pedido
              </label>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={form.autoPrintOnOrderAccepted}
                  onChange={(e) =>
                    setForm({ ...form, autoPrintOnOrderAccepted: e.target.checked })
                  }
                />
                Imprimir ao aceitar pedido
              </label>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={form.autoPrintOnOrderReady}
                  onChange={(e) =>
                    setForm({ ...form, autoPrintOnOrderReady: e.target.checked })
                  }
                />
                Imprimir quando pedido ficar pronto
              </label>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={form.autoPrintOnPosOrder}
                  onChange={(e) =>
                    setForm({ ...form, autoPrintOnPosOrder: e.target.checked })
                  }
                />
                Imprimir em vendas PDV
              </label>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={form.autoPrintOnCashClose}
                  onChange={(e) =>
                    setForm({ ...form, autoPrintOnCashClose: e.target.checked })
                  }
                />
                Imprimir fechamento de caixa
              </label>

              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={form.isDefaultForDestination}
                  onChange={(e) =>
                    setForm({ ...form, isDefaultForDestination: e.target.checked })
                  }
                />
                Impressora padrão para este destino
              </label>

              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={form.isActive}
                  onChange={(e) => setForm({ ...form, isActive: e.target.checked })}
                />
                Impressora ativa
              </label>

              <button type="submit" disabled={busy || !online}>
                Salvar impressora
              </button>
            </form>
          )}

          {printers.map((p) => (
            <article className="panel" key={p.id}>
              <h2>{p.name}</h2>
              <p>
                {PRINT_DESTINATION_LABELS[p.destination]} · {p.paperWidth} ·{" "}
                {PRINTER_CONNECTION_TYPE_LABELS[p.connectionType]}
              </p>
              <p className="muted">
                Destino: {p.connectionTarget} · {p.isActive ? "Ativa" : "Inativa"}
              </p>
              <div className="actions">
                {canPrint && p.isActive && (
                  <button
                    type="button"
                    disabled={busy || !online}
                    onClick={() => void handleTestPrinter(p)}
                  >
                    Imprimir teste
                  </button>
                )}
                {canManage && p.connectionType === "bluetooth_classic" && p.isActive && isNativeAndroid && (
                  <button
                    type="button"
                    disabled={busy || !online}
                    onClick={() => void handleActivateAndroidPrinting(p)}
                  >
                    Usar neste aparelho
                  </button>
                )}
                {canManage && p.connectionType === "bluetooth_classic" && (
                  <button
                    type="button"
                    disabled={busy || !online}
                    onClick={() => {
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
                      setShowForm(true);
                    }}
                  >
                    Editar
                  </button>
                )}
                {canManage && (
                  <button
                    type="button"
                    disabled={busy || !online}
                    onClick={async () => {
                      if (!window.confirm(`Remover/desativar "${p.name}"?`)) return;
                      setBusy(true);
                      try {
                        await printAgentGateway.deletePrinter(p.id);
                        await printersQ.refetch();
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    Remover
                  </button>
                )}
              </div>
            </article>
          ))}

          {!printersQ.isLoading && printers.length === 0 && (
            <p className="muted">Nenhuma impressora cadastrada nesta unidade.</p>
          )}
        </section>
      )}

      {tab === "agent" && (
        <section className="stack">
          <article className="panel">
            <h2>Unidade atual</h2>
            <p>
              {scope?.tenantName} · {scope?.storeName}
            </p>
            <p className="muted">
              Estado do serviço: {serviceStatus?.running ? "Ativo em segundo plano" : "Parado"} (
              {serviceStatus?.workerState ?? "indisponível"})
            </p>
            <p className="muted">
              API: {serviceStatus?.apiState ?? "desconhecido"} · Bluetooth:{" "}
              {btCaps?.bluetoothEnabled ? "Ligado" : "Desligado"} · Impressora:{" "}
              {serviceStatus?.selectedPrinterName || "Nenhuma selecionada"}
            </p>
            {serviceStatus?.lastCommunicationAt && (
              <p className="muted">
                Última comunicação:{" "}
                {new Date(serviceStatus.lastCommunicationAt).toLocaleString("pt-BR")}
              </p>
            )}
            {serviceStatus?.lastError && (
              <p className="message error">{serviceStatus.lastError}</p>
            )}
          </article>

          {isNativeAndroid && canManage && (
            <article className="panel stack">
              <h2>Controle do Agente Android</h2>
              {btPrinters.length === 0 ? (
                <p className="muted">
                  Cadastre uma impressora Bluetooth na aba "Impressoras" para ativar o serviço neste
                  aparelho.
                </p>
              ) : (
                <div className="actions">
                  {btPrinters.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      disabled={busy || !online}
                      onClick={() => void handleActivateAndroidPrinting(p)}
                    >
                      Ativar com {p.name}
                    </button>
                  ))}
                </div>
              )}

              <div className="actions">
                <button
                  type="button"
                  disabled={busy || !serviceStatus?.running}
                  onClick={() => void BluetoothPrintNative.wakeWorker()}
                >
                  Reconectar / Verificar fila
                </button>
                <button
                  type="button"
                  disabled={busy || !serviceStatus?.running}
                  onClick={() => void handleStopService()}
                >
                  Parar serviço
                </button>
                <button type="button" disabled={busy} onClick={() => void handleDiagnostic()}>
                  Diagnóstico Bluetooth
                </button>
              </div>
              {diagResult && <p className="muted">{diagResult}</p>}
            </article>
          )}
        </section>
      )}

      {tab === "queue" && (
        <section className="stack">
          <div className="chips">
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

          {filteredJobs.map((j) => (
            <article className="panel" key={j.id}>
              <h2>
                {PRINT_DOCUMENT_TYPE_LABELS[j.documentType] ?? j.documentType} ·{" "}
                {j.printerName || PRINT_DESTINATION_LABELS[j.destination]}
              </h2>
              <p>
                {j.isIndeterminate
                  ? "Resultado indeterminado (verifique o papel antes de reimprimir)"
                  : JOB_STATUS_TEXT[j.status] ?? j.status}{" "}
                · {new Date(j.createdAt).toLocaleString("pt-BR")}
              </p>
              <p className="muted">
                {PRINT_DELIVERY_CONFIRMATION_LABELS[j.deliveryConfirmation] ?? "Aguardando agente"}
                {j.isReprint ? ` · 2ª via (#${j.reprintSequence})` : ""}
              </p>
              {j.lastErrorMessage && <p className="message error">{j.lastErrorMessage}</p>}

              <div className="actions">
                <button type="button" onClick={() => void toggleJobEvents(j.id)}>
                  {expandedJobId === j.id ? "Ocultar eventos" : "Ver eventos"}
                </button>
                {canPrint && j.status === "failed" && !j.isIndeterminate && (
                  <button
                    type="button"
                    disabled={busy || !online}
                    onClick={() => void handleJobAction(j, "retry")}
                  >
                    Tentar novamente
                  </button>
                )}
                {canManage && j.isIndeterminate && (
                  <>
                    <button
                      type="button"
                      disabled={busy || !online}
                      onClick={() => void handleJobAction(j, "confirm_printed")}
                    >
                      Confirmar que imprimiu
                    </button>
                    <button
                      type="button"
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

              {expandedJobId === j.id && (
                <ul className="muted">
                  {jobEvents.map((ev) => (
                    <li key={ev.id}>
                      {ev.event_type} · {new Date(ev.created_at).toLocaleTimeString("pt-BR")}
                    </li>
                  ))}
                </ul>
              )}
            </article>
          ))}

          {!jobsQ.isLoading && filteredJobs.length === 0 && (
            <p className="muted">Nenhum trabalho encontrado para este filtro.</p>
          )}
        </section>
      )}
    </div>
  );
}
