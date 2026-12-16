'use client';

import * as React from 'react';
import {
  PRINT_AGENT_TYPE_LABELS,
  PRINT_DELIVERY_CONFIRMATION_LABELS,
  PRINT_DESTINATION_LABELS,
  PRINTER_CONNECTION_TYPE_LABELS,
  type PrintAgentSummary,
  type PrintDestination,
  type PrinterConnectionType,
  type PrinterPaperWidth,
  type PrintJobSummary,
  type StorePrinterSummary,
} from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  ErrorState,
  Input,
  Label,
  LoadingState,
  ModalForm,
} from '@saas/ui';
import {
  CheckCircle2,
  Copy,
  Eye,
  KeyRound,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Trash2,
  XCircle,
} from 'lucide-react';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { apiClient } from '@/lib/api-client';

type PrinterFormState = {
  id?: string;
  name: string;
  destination: PrintDestination;
  paperWidth: PrinterPaperWidth;
  charactersPerLine: number;
  connectionType: PrinterConnectionType;
  connectionTarget: string;
  supportsBidirectionalAck: boolean;
  cutPaper: boolean;
  beepOnPrint: boolean;
  copies: number;
  autoPrintOnOrderCreated: boolean;
  autoPrintOnOrderAccepted: boolean;
  autoPrintOnOrderReady: boolean;
  autoPrintOnPosOrder: boolean;
  autoPrintOnCashClose: boolean;
  isDefaultForDestination: boolean;
  isActive: boolean;
  templateHeader: string;
  templateFooter: string;
};

const EMPTY_PRINTER_FORM: PrinterFormState = {
  name: '',
  destination: 'kitchen',
  paperWidth: '80mm',
  charactersPerLine: 48,
  connectionType: 'tcp_raw',
  connectionTarget: '192.168.1.50:9100',
  supportsBidirectionalAck: false,
  cutPaper: true,
  beepOnPrint: false,
  copies: 1,
  autoPrintOnOrderCreated: false,
  autoPrintOnOrderAccepted: true,
  autoPrintOnOrderReady: false,
  autoPrintOnPosOrder: false,
  autoPrintOnCashClose: false,
  isDefaultForDestination: true,
  isActive: true,
  templateHeader: '',
  templateFooter: '',
};

const JOB_STATUS_LABELS: Record<string, { label: string; variant: 'default' | 'secondary' | 'outline' | 'destructive' | 'success' }> = {
  pending: { label: 'Pendente', variant: 'secondary' },
  processing: { label: 'Processando', variant: 'default' },
  completed: { label: 'Concluída', variant: 'success' },
  failed: { label: 'Falhou', variant: 'destructive' },
  canceled: { label: 'Cancelada', variant: 'outline' },
};

function deliveryBadge(confirmation: string) {
  if (confirmation === 'hardware_confirmed') {
    return (
      <Badge
        variant="success"
        className="gap-1 text-[11px]"
        title="Status online confirmado via ESC/POS (DLE EOT); não comprova mecanicamente saída de papel ou corte."
      >
        <CheckCircle2 className="h-3 w-3" />
        {PRINT_DELIVERY_CONFIRMATION_LABELS.hardware_confirmed}
      </Badge>
    );
  }
  if (confirmation === 'device_handoff') {
    return (
      <Badge variant="outline" className="text-[11px]">
        {PRINT_DELIVERY_CONFIRMATION_LABELS.device_handoff}
      </Badge>
    );
  }
  return (
    <Badge variant="secondary" className="text-[11px]">
      {PRINT_DELIVERY_CONFIRMATION_LABELS.none}
    </Badge>
  );
}

export default function ThermalPrintingPage() {
  const { tenantId, storeId, can, catalogEnabled, loading: shellLoading } = useMerchantAdmin();
  const canView = catalogEnabled && can(Permissions.PRINTING_VIEW);
  const canPrint = catalogEnabled && can(Permissions.PRINTING_PRINT);
  const canManage = catalogEnabled && can(Permissions.PRINTING_MANAGE);

  const [activeTab, setActiveTab] = React.useState<'printers' | 'queue' | 'agents'>('printers');
  const [printers, setPrinters] = React.useState<StorePrinterSummary[]>([]);
  const [agents, setAgents] = React.useState<PrintAgentSummary[]>([]);
  const [jobs, setJobs] = React.useState<PrintJobSummary[]>([]);
  const [summary, setSummary] = React.useState({
    pending: 0,
    processing: 0,
    completed: 0,
    failed: 0,
    canceled: 0,
  });
  const [statusFilter, setStatusFilter] = React.useState('all');
  const [destFilter, setDestFilter] = React.useState('all');
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const [busy, setBusy] = React.useState(false);

  const [printerModalOpen, setPrinterModalOpen] = React.useState(false);
  const [printerForm, setPrinterForm] = React.useState<PrinterFormState>(EMPTY_PRINTER_FORM);

  const [agentModalOpen, setAgentModalOpen] = React.useState(false);
  const [agentName, setAgentName] = React.useState('');
  const [createdTokenOnce, setCreatedTokenOnce] = React.useState<string | null>(null);

  const [inspectJob, setInspectJob] = React.useState<{ job: PrintJobSummary; events: any[] } | null>(null);

  const reqSeqRef = React.useRef(0);
  const ctxRef = React.useRef({ tenantId, storeId });
  ctxRef.current = { tenantId, storeId };

  const loadAll = React.useCallback(async () => {
    const seq = ++reqSeqRef.current;
    const tId = tenantId;
    const sId = storeId;
    if (!tId || !sId || !canView) {
      setPrinters([]);
      setAgents([]);
      setJobs([]);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    setError('');
    try {
      const [prnRes, jobRes, agRes] = await Promise.all([
        apiClient<{ items: StorePrinterSummary[] }>('/printing/printers', {
          tenantId: tId,
          storeId: sId,
          signal: controller.signal,
        }),
        apiClient<{ summary: typeof summary; items: PrintJobSummary[] }>(
          `/printing/jobs?status=${encodeURIComponent(statusFilter)}&destination=${encodeURIComponent(destFilter)}&limit=30`,
          { tenantId: tId, storeId: sId, signal: controller.signal },
        ),
        apiClient<{ items: PrintAgentSummary[] }>('/printing/agents', {
          tenantId: tId,
          storeId: sId,
          signal: controller.signal,
        }),
      ]);

      if (
        controller.signal.aborted ||
        reqSeqRef.current !== seq ||
        ctxRef.current.tenantId !== tId ||
        ctxRef.current.storeId !== sId
      ) {
        return;
      }

      setPrinters(prnRes.items ?? []);
      setJobs(jobRes.items ?? []);
      if (jobRes.summary) setSummary(jobRes.summary);
      setAgents(agRes.items ?? []);
    } catch (err) {
      if (reqSeqRef.current === seq) {
        setError(err instanceof Error ? err.message : 'Falha ao carregar configuração de impressão');
      }
    } finally {
      if (reqSeqRef.current === seq) setLoading(false);
    }
  }, [tenantId, storeId, canView, statusFilter, destFilter]);

  React.useEffect(() => {
    setPrinters([]);
    setAgents([]);
    setJobs([]);
    setNotice('');
    setCreatedTokenOnce(null);
    void loadAll();
  }, [loadAll]);

  function openCreatePrinter() {
    setPrinterForm(EMPTY_PRINTER_FORM);
    setPrinterModalOpen(true);
  }

  function openEditPrinter(p: StorePrinterSummary) {
    setPrinterForm({
      id: p.id,
      name: p.name,
      destination: p.destination,
      paperWidth: p.paperWidth,
      charactersPerLine: p.charactersPerLine,
      connectionType: p.connectionType,
      connectionTarget: p.connectionTarget,
      supportsBidirectionalAck: p.supportsBidirectionalAck,
      cutPaper: p.cutPaper,
      beepOnPrint: p.beepOnPrint,
      copies: p.copies,
      autoPrintOnOrderCreated: p.autoPrintOnOrderCreated,
      autoPrintOnOrderAccepted: p.autoPrintOnOrderAccepted,
      autoPrintOnOrderReady: p.autoPrintOnOrderReady,
      autoPrintOnPosOrder: p.autoPrintOnPosOrder,
      autoPrintOnCashClose: p.autoPrintOnCashClose,
      isDefaultForDestination: p.isDefaultForDestination,
      isActive: p.isActive,
      templateHeader: p.templateHeader ?? '',
      templateFooter: p.templateFooter ?? '',
    });
    setPrinterModalOpen(true);
  }

  async function savePrinter(e: React.FormEvent) {
    e.preventDefault();
    if (!tenantId || !storeId || busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const payload = {
        name: printerForm.name,
        destination: printerForm.destination,
        paperWidth: printerForm.paperWidth,
        charactersPerLine: Number(printerForm.charactersPerLine),
        connectionType: printerForm.connectionType,
        connectionTarget: printerForm.connectionTarget,
        supportsBidirectionalAck: printerForm.supportsBidirectionalAck,
        cutPaper: printerForm.cutPaper,
        beepOnPrint: printerForm.beepOnPrint,
        copies: Number(printerForm.copies),
        autoPrintOnOrderCreated: printerForm.autoPrintOnOrderCreated,
        autoPrintOnOrderAccepted: printerForm.autoPrintOnOrderAccepted,
        autoPrintOnOrderReady: printerForm.autoPrintOnOrderReady,
        autoPrintOnPosOrder: printerForm.autoPrintOnPosOrder,
        autoPrintOnCashClose: printerForm.autoPrintOnCashClose,
        isDefaultForDestination: printerForm.isDefaultForDestination,
        isActive: printerForm.isActive,
        templateHeader: printerForm.templateHeader.trim() || null,
        templateFooter: printerForm.templateFooter.trim() || null,
      };
      if (printerForm.id) {
        await apiClient(`/printing/printers/${printerForm.id}`, {
          method: 'PUT',
          tenantId,
          storeId,
          body: JSON.stringify(payload),
        });
        setNotice('Impressora atualizada com sucesso.');
      } else {
        await apiClient('/printing/printers', {
          method: 'POST',
          tenantId,
          storeId,
          body: JSON.stringify(payload),
        });
        setNotice('Impressora cadastrada com sucesso.');
      }
      setPrinterModalOpen(false);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar impressora');
    } finally {
      setBusy(false);
    }
  }

  async function runPrinterAction(fn: () => Promise<unknown>, okMsg: string) {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await fn();
      setNotice(okMsg);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha na operação de impressão');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateAgent(e: React.FormEvent) {
    e.preventDefault();
    if (!tenantId || !storeId || busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await apiClient<{ agent: PrintAgentSummary; tokenOnce: string }>(
        '/printing/agents',
        {
          method: 'POST',
          tenantId,
          storeId,
          body: JSON.stringify({ name: agentName }),
        },
      );
      setCreatedTokenOnce(res.tokenOnce);
      setAgentName('');
      setAgentModalOpen(false);
      setNotice('Agente criado! Copie o token exibido abaixo (mostrado uma única vez).');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao cadastrar agente local');
    } finally {
      setBusy(false);
    }
  }

  async function openJobDetail(jobId: string) {
    if (!tenantId || !storeId) return;
    try {
      const res = await apiClient<{ job: PrintJobSummary; events: any[] }>(
        `/printing/jobs/${jobId}`,
        { tenantId, storeId },
      );
      setInspectJob(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível carregar detalhes do trabalho');
    }
  }

  if (shellLoading) {
    return <LoadingState message="Carregando contexto da loja..." />;
  }

  if (!canView) {
    return (
      <ErrorState
        title="Acesso não autorizado"
        message="Você não possui permissão para visualizar impressoras e fila de impressão."
      />
    );
  }

  return (
    <div className="space-y-6" data-testid="thermal-printing-page">
      <PageHeader
        eyebrow="Operação & Hardware Local"
        title="Impressão térmica ESC/POS"
        description="Configure impressoras de 58mm e 80mm, acompanhe a fila persistente e pareie o agente local Windows sem expor credenciais no navegador."
        action={
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => void loadAll()} disabled={loading}>
              <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
              Atualizar
            </Button>
            {canManage && (
              <Button size="sm" onClick={openCreatePrinter} data-testid="add-printer-button">
                <Plus className="mr-1.5 h-4 w-4" />
                Nova impressora
              </Button>
            )}
          </div>
        }
      />

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          {error}
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-700 dark:text-emerald-300"
        >
          {notice}
        </div>
      )}

      {createdTokenOnce && (
        <Card className="border-amber-500/50 bg-amber-500/10" data-testid="agent-token-once-card">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-base text-amber-900 dark:text-amber-200">
              <KeyRound className="h-4 w-4" />
              Token do Agente Local (exibido uma única vez)
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            <p className="text-foreground">
              Guarde este token no arquivo <code className="font-mono">.env</code> do agente local da loja. Por segurança, o servidor armazena apenas o hash SHA-256.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <code className="rounded border bg-background px-2.5 py-1.5 font-mono text-xs text-foreground">
                {createdTokenOnce}
              </code>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void navigator.clipboard?.writeText(createdTokenOnce)}
              >
                <Copy className="mr-1.5 h-3.5 w-3.5" />
                Copiar token
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setCreatedTokenOnce(null)}>
                Ocultar
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Abas */}
      <div className="flex flex-wrap gap-2 border-b border-border pb-3">
        {[
          { id: 'printers' as const, label: `Impressoras (${printers.length})` },
          { id: 'queue' as const, label: `Fila & Diagnóstico (${summary.pending + summary.processing + summary.failed})` },
          { id: 'agents' as const, label: `Agentes Locais (${agents.length})` },
        ].map((tab) => (
          <Button
            key={tab.id}
            type="button"
            size="sm"
            variant={activeTab === tab.id ? 'primary' : 'outline'}
            onClick={() => setActiveTab(tab.id)}
            data-testid={`printing-tab-${tab.id}`}
          >
            {tab.label}
          </Button>
        ))}
      </div>

      {activeTab === 'printers' && (
        <div className="space-y-4">
          {printers.length === 0 ? (
            <EmptyState
              icon={Printer}
              title="Nenhuma impressora configurada"
              description="Cadastre uma impressora 58mm ou 80mm para cozinha, balcão, caixa ou expedição."
            />
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              {printers.map((p) => (
                <Card key={p.id} data-testid={`printer-card-${p.id}`}>
                  <CardHeader className="pb-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <CardTitle className="text-base">{p.name}</CardTitle>
                        <p className="mt-0.5 font-mono text-xs text-muted-foreground">
                          {PRINTER_CONNECTION_TYPE_LABELS[p.connectionType]} · {p.connectionTarget}
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        <Badge variant="outline">{PRINT_DESTINATION_LABELS[p.destination]}</Badge>
                        <Badge variant="secondary">{p.paperWidth} ({p.charactersPerLine} cols)</Badge>
                        {p.isDefaultForDestination && <Badge variant="default">Padrão</Badge>}
                        {!p.isActive && <Badge variant="destructive">Inativa</Badge>}
                      </div>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-3 text-xs">
                    <div className="flex flex-wrap gap-1.5 text-muted-foreground">
                      {p.autoPrintOnOrderCreated && <Badge variant="outline">Auto: Novo Pedido</Badge>}
                      {p.autoPrintOnOrderAccepted && <Badge variant="outline">Auto: Pedido Aceito</Badge>}
                      {p.autoPrintOnOrderReady && <Badge variant="outline">Auto: Pedido Pronto</Badge>}
                      {p.autoPrintOnPosOrder && <Badge variant="outline">Auto: PDV Balcão</Badge>}
                      {p.autoPrintOnCashClose && <Badge variant="outline">Auto: Fechamento Caixa</Badge>}
                      {p.supportsBidirectionalAck && <Badge variant="outline">ESC/POS ACK</Badge>}
                    </div>
                    <div className="flex flex-wrap gap-2 border-t border-border/60 pt-3">
                      {canPrint && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={busy || !p.isActive}
                          onClick={() =>
                            void runPrinterAction(
                              () =>
                                apiClient(`/printing/printers/${p.id}/test`, {
                                  method: 'POST',
                                  tenantId,
                                  storeId,
                                }),
                              `Teste enviado para a fila da impressora ${p.name}.`,
                            )
                          }
                        >
                          <Printer className="mr-1.5 h-3.5 w-3.5" />
                          Testar impressão
                        </Button>
                      )}
                      {canManage && (
                        <>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => openEditPrinter(p)}
                          >
                            Editar
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => {
                              if (!window.confirm(`Remover ou desativar a impressora "${p.name}"? Se já houver histórico de trabalhos, ela será apenas desativada para preservar a auditoria.`)) return;
                              void runPrinterAction(
                                async () => {
                                  const res = await apiClient<{ mode?: string }>(
                                    `/printing/printers/${p.id}`,
                                    {
                                      method: 'DELETE',
                                      tenantId,
                                      storeId,
                                    },
                                  );
                                  return res;
                                },
                                'Impressora removida ou desativada com preservação de histórico.',
                              );
                            }}
                          >
                            <Trash2 className="h-3.5 w-3.5 text-destructive" />
                          </Button>
                        </>
                      )}
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </div>
      )}

      {activeTab === 'queue' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            <div className="rounded-lg border p-3 text-xs">
              <p className="text-muted-foreground">Pendentes</p>
              <p className="mt-1 text-lg font-bold">{summary.pending}</p>
            </div>
            <div className="rounded-lg border p-3 text-xs">
              <p className="text-muted-foreground">Processando</p>
              <p className="mt-1 text-lg font-bold">{summary.processing}</p>
            </div>
            <div className="rounded-lg border p-3 text-xs">
              <p className="text-muted-foreground">Concluídas</p>
              <p className="mt-1 text-lg font-bold text-emerald-600 dark:text-emerald-400">{summary.completed}</p>
            </div>
            <div className="rounded-lg border p-3 text-xs">
              <p className="text-muted-foreground">Com falha</p>
              <p className="mt-1 text-lg font-bold text-destructive">{summary.failed}</p>
            </div>
            <div className="rounded-lg border p-3 text-xs">
              <p className="text-muted-foreground">Canceladas</p>
              <p className="mt-1 text-lg font-bold">{summary.canceled}</p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <select
              aria-label="Filtrar status da fila"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="h-9 rounded-md border border-input bg-background px-3 text-xs text-foreground"
            >
              <option value="all">Todos os status</option>
              <option value="pending">Pendente</option>
              <option value="processing">Processando</option>
              <option value="completed">Concluída</option>
              <option value="failed">Falhou</option>
              <option value="canceled">Cancelada</option>
            </select>
            <select
              aria-label="Filtrar destino da fila"
              value={destFilter}
              onChange={(e) => setDestFilter(e.target.value)}
              className="h-9 rounded-md border border-input bg-background px-3 text-xs text-foreground"
            >
              <option value="all">Todos os destinos</option>
              <option value="kitchen">Cozinha</option>
              <option value="counter">Balcão</option>
              <option value="cashier">Caixa</option>
              <option value="dispatch">Expedição</option>
            </select>
          </div>

          {jobs.length === 0 ? (
            <EmptyState
              icon={Printer}
              title="Nenhum trabalho de impressão neste filtro"
              description="Quando houver impressões automáticas ou manuais, elas aparecerão aqui com histórico e diagnóstico."
            />
          ) : (
            <div className="space-y-2.5">
              {jobs.map((job) => {
                const stMeta = JOB_STATUS_LABELS[job.status] ?? { label: job.status, variant: 'outline' as const };
                return (
                  <Card key={job.id} data-testid={`print-job-${job.id}`}>
                    <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                      <div className="space-y-1.5 text-xs">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant={stMeta.variant}>
                            {job.isIndeterminate ? 'Resultado indeterminado' : stMeta.label}
                          </Badge>
                          <Badge variant="outline">{PRINT_DESTINATION_LABELS[job.destination]}</Badge>
                          <Badge variant="secondary">{job.paperWidth}</Badge>
                          {job.isReprint && (
                            <Badge variant="default" data-testid={`reprint-badge-${job.id}`}>
                              2ª via (#{job.reprintSequence})
                            </Badge>
                          )}
                          {deliveryBadge(job.deliveryConfirmation)}
                        </div>
                        <p className="text-sm font-semibold text-foreground">
                          {job.printerName || 'Impressora'} · {job.documentType} ({job.triggerSource})
                        </p>
                        <p className="text-muted-foreground">
                          Tentativas: {job.attemptCount}/{job.maxAttempts} · Criado em{' '}
                          {new Date(job.createdAt).toLocaleString('pt-BR')}
                          {job.hardwareStatusNote ? ` · ${job.hardwareStatusNote}` : ''}
                        </p>
                        {job.lastErrorMessage && (
                          <p className="font-medium text-destructive">
                            [{job.lastErrorCode}] {job.lastErrorMessage}
                          </p>
                        )}
                      </div>

                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => void openJobDetail(job.id)}
                        >
                          <Eye className="mr-1.5 h-3.5 w-3.5" />
                          Cupom & Logs
                        </Button>
                        {canPrint && job.orderId && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busy}
                            onClick={() =>
                              void runPrinterAction(
                                () =>
                                  apiClient(`/printing/jobs/${job.id}/reprint`, {
                                    method: 'POST',
                                    tenantId,
                                    storeId,
                                    body: JSON.stringify({ reason: 'Reimpressão solicitada no painel' }),
                                  }),
                                'Reimpressão (2ª via) enfileirada com sucesso.',
                              )
                            }
                          >
                            <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
                            Reimprimir (2ª via)
                          </Button>
                        )}
                        {canManage && job.isIndeterminate && (
                          <>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              onClick={() =>
                                void runPrinterAction(
                                  () =>
                                    apiClient(`/printing/jobs/${job.id}/resolve-indeterminate`, {
                                      method: 'POST',
                                      tenantId,
                                      storeId,
                                      body: JSON.stringify({
                                        resolution: 'confirmed_printed',
                                        note: 'Confirmado manualmente no painel web',
                                      }),
                                    }),
                                  'Trabalho marcado como impresso.',
                                )
                              }
                            >
                              Confirmar que imprimiu
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              onClick={() =>
                                void runPrinterAction(
                                  () =>
                                    apiClient(`/printing/jobs/${job.id}/resolve-indeterminate`, {
                                      method: 'POST',
                                      tenantId,
                                      storeId,
                                      body: JSON.stringify({
                                        resolution: 'marked_failed',
                                        note: 'Marcado como não impresso no painel web',
                                      }),
                                    }),
                                  'Trabalho marcado como não impresso. Emita uma 2ª via se necessário.',
                                )
                              }
                            >
                              Não imprimiu
                            </Button>
                          </>
                        )}
                        {canPrint && job.status === 'failed' && !job.isIndeterminate && (
                          <Button
                            type="button"
                            size="sm"
                            variant="primary"
                            disabled={busy}
                            onClick={() =>
                              void runPrinterAction(
                                () =>
                                  apiClient(`/printing/jobs/${job.id}/retry`, {
                                    method: 'POST',
                                    tenantId,
                                    storeId,
                                  }),
                                'Trabalho reenviado para a fila.',
                              )
                            }
                          >
                            Tentar novamente
                          </Button>
                        )}
                        {canPrint && (job.status === 'pending' || job.status === 'failed') && (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={busy}
                            onClick={() =>
                              void runPrinterAction(
                                () =>
                                  apiClient(`/printing/jobs/${job.id}/cancel`, {
                                    method: 'POST',
                                    tenantId,
                                    storeId,
                                    body: JSON.stringify({ reason: 'Cancelado no painel' }),
                                  }),
                                'Trabalho cancelado.',
                              )
                            }
                          >
                            <XCircle className="mr-1 h-3.5 w-3.5 text-destructive" />
                            Cancelar
                          </Button>
                        )}
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </div>
      )}

      {activeTab === 'agents' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/20 p-4 text-xs">
            <div className="space-y-1">
              <p className="font-semibold text-foreground">
                Agente Local Windows / Loja (<code className="font-mono">@saas/print-agent</code>)
              </p>
              <p className="text-muted-foreground">
                Cada agente recebe um token vinculado exclusivamente a esta unidade. Impressão USB/Spooler ou IP local requer o agente rodando na máquina da loja.
              </p>
            </div>
            {canManage && (
              <Button size="sm" onClick={() => setAgentModalOpen(true)} data-testid="add-agent-button">
                <Plus className="mr-1.5 h-3.5 w-3.5" />
                Novo agente local
              </Button>
            )}
          </div>

          {agents.length === 0 ? (
            <EmptyState
              icon={ShieldAlert}
              title="Nenhum agente local pareado"
              description="Crie um token de agente para conectar o PC Windows ou computador da loja à fila ESC/POS."
            />
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              {agents.map((ag) => (
                <Card key={ag.id}>
                  <CardContent className="space-y-2 p-4 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-foreground">{ag.name}</span>
                        <Badge variant="outline">
                          {PRINT_AGENT_TYPE_LABELS[ag.agentType] ?? ag.agentType}
                        </Badge>
                      </div>
                      <Badge variant={ag.status === 'active' ? 'success' : 'destructive'}>
                        {ag.status === 'active' ? 'Ativo' : 'Revogado'}
                      </Badge>
                    </div>
                    <p className="font-mono text-muted-foreground">
                      Prefixo: {ag.tokenPrefix}... · Host: {ag.hostname || '—'} · SO: {ag.platform || '—'}
                    </p>
                    <p className="text-muted-foreground">
                      Transportes: {(ag.allowedTransports ?? []).join(', ')}
                    </p>
                    <p className="text-muted-foreground">
                      Último contato: {ag.lastSeenAt ? new Date(ag.lastSeenAt).toLocaleString('pt-BR') : 'Nunca conectou'}
                    </p>
                    {canManage && ag.status === 'active' && ag.agentType === 'android_mobile' && (
                      <div className="space-y-1.5 rounded-md border p-2">
                        <p className="font-medium text-foreground">Impressoras Bluetooth autorizadas:</p>
                        {printers.filter((p) => p.connectionType === 'bluetooth_classic' && p.isActive).length === 0 ? (
                          <p className="text-muted-foreground">Nenhuma impressora Bluetooth ativa.</p>
                        ) : (
                          <div className="flex flex-wrap gap-2">
                            {printers
                              .filter((p) => p.connectionType === 'bluetooth_classic' && p.isActive)
                              .map((p) => {
                                const assigned = (ag.assignedPrinterIds ?? []).includes(p.id);
                                return (
                                  <Button
                                    key={p.id}
                                    type="button"
                                    size="sm"
                                    variant={assigned ? 'primary' : 'outline'}
                                    disabled={busy}
                                    onClick={() => {
                                      const nextIds = assigned
                                        ? (ag.assignedPrinterIds ?? []).filter((id) => id !== p.id)
                                        : [...(ag.assignedPrinterIds ?? []), p.id];
                                      void runPrinterAction(
                                        () =>
                                          apiClient(`/printing/agents/${ag.id}/printers`, {
                                            method: 'PUT',
                                            tenantId,
                                            storeId,
                                            body: JSON.stringify({ printerIds: nextIds }),
                                          }),
                                        'Associação de impressoras atualizada.',
                                      );
                                    }}
                                  >
                                    {assigned ? '✓ ' : ''}
                                    {p.name}
                                  </Button>
                                );
                              })}
                          </div>
                        )}
                      </div>
                    )}
                    {canManage && ag.status === 'active' && (
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive"
                        disabled={busy}
                        onClick={() => {
                          if (!window.confirm(`Revogar acesso do agente "${ag.name}"?`)) return;
                          void runPrinterAction(
                            () =>
                              apiClient(`/printing/agents/${ag.id}/revoke`, {
                                method: 'POST',
                                tenantId,
                                storeId,
                              }),
                            'Agente revogado com sucesso.',
                          );
                        }}
                      >
                        Revogar token
                      </Button>
                    )}
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Modal Cadastro/Edição de Impressora */}
      <ModalForm
        open={printerModalOpen}
        onOpenChange={setPrinterModalOpen}
        title={printerForm.id ? 'Editar impressora térmica' : 'Nova impressora térmica'}
        description="Configure largura de bobina, destino operacional e gatilhos automáticos desta unidade."
        submitLabel={printerForm.id ? 'Salvar alterações' : 'Cadastrar impressora'}
        isLoading={busy}
        onSubmit={(e) => void savePrinter(e)}
      >
        <div className="space-y-4">
          <div>
            <Label htmlFor="printer-name" required>Nome da impressora</Label>
            <Input
              id="printer-name"
              required
              value={printerForm.name}
              onChange={(e) => setPrinterForm((prev) => ({ ...prev, name: e.target.value }))}
              placeholder="Ex.: Elgin Cozinha"
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <Label htmlFor="printer-dest">Destino</Label>
              <select
                id="printer-dest"
                value={printerForm.destination}
                onChange={(e) =>
                  setPrinterForm((prev) => ({ ...prev, destination: e.target.value as PrintDestination }))
                }
                className="mt-1 flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground"
              >
                <option value="kitchen">Cozinha</option>
                <option value="counter">Balcão</option>
                <option value="cashier">Caixa</option>
                <option value="dispatch">Expedição</option>
              </select>
            </div>
            <div>
              <Label htmlFor="printer-width">Largura</Label>
              <select
                id="printer-width"
                value={printerForm.paperWidth}
                onChange={(e) => {
                  const width = e.target.value as PrinterPaperWidth;
                  setPrinterForm((prev) => ({
                    ...prev,
                    paperWidth: width,
                    charactersPerLine: width === '58mm' ? 32 : 48,
                  }));
                }}
                className="mt-1 flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground"
              >
                <option value="58mm">58 mm (32 cols)</option>
                <option value="80mm">80 mm (48 cols)</option>
              </select>
            </div>
            <div>
              <Label htmlFor="printer-copies">Cópias</Label>
              <Input
                id="printer-copies"
                type="number"
                min={1}
                max={5}
                value={printerForm.copies}
                onChange={(e) =>
                  setPrinterForm((prev) => ({ ...prev, copies: Number(e.target.value) || 1 }))
                }
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="printer-conn-type">Conexão</Label>
              <select
                id="printer-conn-type"
                value={printerForm.connectionType}
                onChange={(e) => {
                  const nextType = e.target.value as PrinterConnectionType;
                  setPrinterForm((prev) => ({
                    ...prev,
                    connectionType: nextType,
                    connectionTarget:
                      nextType === 'tcp_raw'
                        ? '192.168.1.50:9100'
                        : nextType === 'simulator'
                          ? 'sim-cozinha'
                          : nextType === 'bluetooth_classic'
                            ? 'AA:BB:CC:DD:EE:FF'
                            : 'ELGIN_I9',
                  }));
                }}
                className="mt-1 flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground"
              >
                <option value="tcp_raw">Rede TCP/IP (9100 RAW)</option>
                <option value="windows_spooler">Spooler Windows (USB/Fila)</option>
                <option value="bluetooth_classic">Bluetooth Clássico (Gestor Android)</option>
                <option value="simulator">Simulador Local</option>
              </select>
            </div>
            <div>
              <Label htmlFor="printer-conn-target" required>
                {printerForm.connectionType === 'bluetooth_classic'
                  ? 'Endereço MAC Bluetooth'
                  : 'Endereço / Fila Windows'}
              </Label>
              <Input
                id="printer-conn-target"
                required
                value={printerForm.connectionTarget}
                onChange={(e) =>
                  setPrinterForm((prev) => ({ ...prev, connectionTarget: e.target.value }))
                }
                placeholder={
                  printerForm.connectionType === 'bluetooth_classic'
                    ? 'AA:BB:CC:DD:EE:FF'
                    : '192.168.1.50:9100'
                }
              />
            </div>
          </div>

          <div className="grid gap-2 sm:grid-cols-2 text-xs">
            {(
              [
                ['autoPrintOnOrderCreated', 'Auto: Novo pedido (Storefront/99Food)'],
                ['autoPrintOnOrderAccepted', 'Auto: Quando pedido for aceito'],
                ['autoPrintOnOrderReady', 'Auto: Quando pedido ficar pronto'],
                ['autoPrintOnPosOrder', 'Auto: Ao registrar venda no PDV'],
                ['autoPrintOnCashClose', 'Auto: Ao fechar sessão de caixa'],
                ['supportsBidirectionalAck', 'Suporta ACK ESC/POS (DLE EOT)'],
                ['cutPaper', 'Corte automático após imprimir'],
                ['beepOnPrint', 'Bipe sonoro ao imprimir'],
                ['isDefaultForDestination', 'Impressora padrão do destino'],
                ['isActive', 'Impressora ativa'],
              ] as const
            ).map(([field, label]) => (
              <label key={field} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={Boolean(printerForm[field])}
                  onChange={(e) =>
                    setPrinterForm((prev) => ({ ...prev, [field]: e.target.checked }))
                  }
                />
                <span>{label}</span>
              </label>
            ))}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="printer-header">Cabeçalho do cupom (opcional)</Label>
              <Input
                id="printer-header"
                value={printerForm.templateHeader}
                onChange={(e) =>
                  setPrinterForm((prev) => ({ ...prev, templateHeader: e.target.value }))
                }
                maxLength={240}
              />
            </div>
            <div>
              <Label htmlFor="printer-footer">Rodapé do cupom (opcional)</Label>
              <Input
                id="printer-footer"
                value={printerForm.templateFooter}
                onChange={(e) =>
                  setPrinterForm((prev) => ({ ...prev, templateFooter: e.target.value }))
                }
                maxLength={240}
              />
            </div>
          </div>
        </div>
      </ModalForm>

      {/* Modal Cadastro Agente */}
      <ModalForm
        open={agentModalOpen}
        onOpenChange={setAgentModalOpen}
        title="Parear novo agente local"
        description="Gera um token exclusivo para esta unidade autenticar o serviço Windows de impressão ESC/POS."
        submitLabel="Gerar token do agente"
        isLoading={busy}
        onSubmit={(e) => void handleCreateAgent(e)}
      >
        <div>
          <Label htmlFor="agent-name" required>Nome do terminal / máquina</Label>
          <Input
            id="agent-name"
            required
            value={agentName}
            onChange={(e) => setAgentName(e.target.value)}
            placeholder="Ex.: PC Caixa Balcão"
          />
        </div>
      </ModalForm>

      {/* Modal Preview Cupom + Eventos */}
      <ModalForm
        open={!!inspectJob}
        onOpenChange={(open) => {
          if (!open) setInspectJob(null);
        }}
        title="Pré-visualização do cupom e auditoria"
        submitLabel="Fechar"
        onSubmit={(e) => {
          e.preventDefault();
          setInspectJob(null);
        }}
      >
        {inspectJob && (
          <div className="space-y-4">
            <pre className="max-h-72 overflow-auto rounded-lg border bg-muted/40 p-3 font-mono text-xs whitespace-pre">
              {inspectJob.job.renderedText}
            </pre>
            <div className="space-y-1.5 text-xs">
              <p className="font-semibold text-foreground">Eventos de fila & diagnóstico</p>
              {inspectJob.events.map((ev) => (
                <div key={ev.id} className="rounded border px-2.5 py-1.5">
                  <span className="font-mono font-semibold">{ev.event_type}</span> ·{' '}
                  {new Date(ev.created_at).toLocaleString('pt-BR')}
                  {ev.delivery_confirmation ? ` · ${ev.delivery_confirmation}` : ''}
                </div>
              ))}
            </div>
          </div>
        )}
      </ModalForm>
    </div>
  );
}
