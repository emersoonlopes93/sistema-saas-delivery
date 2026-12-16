import { z } from 'zod';

export const PRINTER_PAPER_WIDTHS = ['58mm', '80mm'] as const;
export const printerPaperWidthEnum = z.enum(PRINTER_PAPER_WIDTHS);
export type PrinterPaperWidth = z.infer<typeof printerPaperWidthEnum>;

export const PRINT_DESTINATIONS = ['kitchen', 'counter', 'cashier', 'dispatch'] as const;
export const printDestinationEnum = z.enum(PRINT_DESTINATIONS);
export type PrintDestination = z.infer<typeof printDestinationEnum>;

export const PRINT_DESTINATION_LABELS: Record<PrintDestination, string> = {
  kitchen: 'Cozinha',
  counter: 'Balcão',
  cashier: 'Caixa',
  dispatch: 'Expedição',
};

export const PRINT_DOCUMENT_TYPES = [
  'kitchen_ticket',
  'order_summary',
  'counter_receipt',
  'cash_closure',
] as const;
export const printDocumentTypeEnum = z.enum(PRINT_DOCUMENT_TYPES);
export type PrintDocumentType = z.infer<typeof printDocumentTypeEnum>;

export const PRINT_DOCUMENT_TYPE_LABELS: Record<PrintDocumentType, string> = {
  kitchen_ticket: 'Comanda de Cozinha',
  order_summary: 'Resumo de Expedição',
  counter_receipt: 'Comprovante Não Fiscal',
  cash_closure: 'Fechamento de Caixa (Não Fiscal)',
};

export const PRINTER_CONNECTION_TYPES = [
  'tcp_raw',
  'windows_spooler',
  'simulator',
  'bluetooth_classic',
] as const;
export const printerConnectionTypeEnum = z.enum(PRINTER_CONNECTION_TYPES);
export type PrinterConnectionType = z.infer<typeof printerConnectionTypeEnum>;

export const PRINTER_CONNECTION_TYPE_LABELS: Record<PrinterConnectionType, string> = {
  tcp_raw: 'Rede TCP/IP (Porta 9100 RAW)',
  windows_spooler: 'Spooler Windows (USB / Fila Local)',
  simulator: 'Simulador ESC/POS Local',
  bluetooth_classic: 'Bluetooth Clássico (ESC/POS)',
};

export const PRINT_AGENT_TYPES = ['windows_desktop', 'android_mobile'] as const;
export const printAgentTypeEnum = z.enum(PRINT_AGENT_TYPES);
export type PrintAgentType = z.infer<typeof printAgentTypeEnum>;

export const PRINT_AGENT_TYPE_LABELS: Record<PrintAgentType, string> = {
  windows_desktop: 'Agente Windows',
  android_mobile: 'Gestor Android',
};

export const PRINT_JOB_ATTEMPT_PHASES = [
  'none',
  'claimed',
  'dispatch_authorized',
  'completed',
  'failed_before_dispatch',
  'indeterminate',
] as const;
export const printJobAttemptPhaseEnum = z.enum(PRINT_JOB_ATTEMPT_PHASES);
export type PrintJobAttemptPhase = z.infer<typeof printJobAttemptPhaseEnum>;

export const PRINT_JOB_RESOLUTION_ACTIONS = ['confirmed_printed', 'marked_failed'] as const;
export const printJobResolutionActionEnum = z.enum(PRINT_JOB_RESOLUTION_ACTIONS);
export type PrintJobResolutionAction = z.infer<typeof printJobResolutionActionEnum>;

export const PRINT_JOB_STATUSES = [
  'pending',
  'processing',
  'completed',
  'failed',
  'canceled',
] as const;
export const printJobStatusEnum = z.enum(PRINT_JOB_STATUSES);
export type PrintJobStatus = z.infer<typeof printJobStatusEnum>;

export const PRINT_TRIGGER_SOURCES = [
  'manual',
  'auto_order_created',
  'auto_order_accepted',
  'auto_order_ready',
  'auto_pos_order',
  'auto_cash_close',
  'reprint',
] as const;
export const printTriggerSourceEnum = z.enum(PRINT_TRIGGER_SOURCES);
export type PrintTriggerSource = z.infer<typeof printTriggerSourceEnum>;

/**
 * Nível de confirmação reportado pelo agente local:
 * - `none`: trabalho ainda não concluído pelo agente.
 * - `device_handoff`: bytes entregues ao socket TCP/spooler/simulador sem retorno de status do dispositivo.
 * - `hardware_confirmed`: status online da impressora confirmado via resposta ESC/POS (`DLE EOT 1`);
 *   nao comprova mecanicamente saída de papel nem corte físico.
 */
export const PRINT_DELIVERY_CONFIRMATIONS = [
  'none',
  'device_handoff',
  'hardware_confirmed',
] as const;
export const printDeliveryConfirmationEnum = z.enum(PRINT_DELIVERY_CONFIRMATIONS);
export type PrintDeliveryConfirmation = z.infer<typeof printDeliveryConfirmationEnum>;

export const PRINT_DELIVERY_CONFIRMATION_LABELS: Record<PrintDeliveryConfirmation, string> = {
  none: 'Aguardando agente',
  device_handoff: 'Entregue ao dispositivo (Spooler/Socket)',
  hardware_confirmed: 'Status da impressora confirmado (ESC/POS)',
};

export const PAPER_WIDTH_DEFAULT_COLUMNS: Record<PrinterPaperWidth, number> = {
  '58mm': 32,
  '80mm': 48,
};

export const DESTINATION_DEFAULT_DOCUMENT_TYPE: Record<PrintDestination, PrintDocumentType> = {
  kitchen: 'kitchen_ticket',
  counter: 'counter_receipt',
  cashier: 'counter_receipt',
  dispatch: 'order_summary',
};

const SAFE_CONNECTION_TARGET_REGEX = /^[A-Za-z0-9._:\\/\- ()[\]]+$/;
const TCP_TARGET_REGEX = /^[A-Za-z0-9._\-]+:\d{1,5}$/;
const BLUETOOTH_MAC_SEPARATED_REGEX = /^([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}$/;
const BLUETOOTH_MAC_COMPACT_REGEX = /^[0-9A-Fa-f]{12}$/;

export function normalizeBluetoothMac(rawTarget: string): string | null {
  const trimmed = rawTarget.trim();
  if (BLUETOOTH_MAC_SEPARATED_REGEX.test(trimmed)) {
    return trimmed.replace(/-/g, ':').toUpperCase();
  }
  if (BLUETOOTH_MAC_COMPACT_REGEX.test(trimmed)) {
    const upper = trimmed.toUpperCase();
    return `${upper.slice(0, 2)}:${upper.slice(2, 4)}:${upper.slice(4, 6)}:${upper.slice(6, 8)}:${upper.slice(8, 10)}:${upper.slice(10, 12)}`;
  }
  return null;
}

export function validatePrinterConnectionTarget(
  connectionType: PrinterConnectionType,
  rawTarget: string,
): { valid: boolean; normalized: string; message?: string } {
  const target = rawTarget.trim();
  if (!target || target.length > 200) {
    return { valid: false, normalized: target, message: 'Destino de conexão deve ter entre 1 e 200 caracteres' };
  }
  if (!SAFE_CONNECTION_TARGET_REGEX.test(target)) {
    return { valid: false, normalized: target, message: 'Destino de conexão contém caracteres não permitidos' };
  }
  if (connectionType === 'tcp_raw') {
    if (!TCP_TARGET_REGEX.test(target)) {
      return {
        valid: false,
        normalized: target,
        message: 'Conexão TCP/IP exige formato host:porta (ex: 192.168.1.50:9100)',
      };
    }
    const portStr = target.split(':').pop() ?? '';
    const port = Number(portStr);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return { valid: false, normalized: target, message: 'Porta TCP deve estar entre 1 e 65535' };
    }
  }
  if (connectionType === 'bluetooth_classic') {
    const normalizedMac = normalizeBluetoothMac(target);
    if (!normalizedMac) {
      return {
        valid: false,
        normalized: target,
        message: 'Conexão Bluetooth exige endereço MAC válido (ex: AA:BB:CC:DD:EE:FF)',
      };
    }
    if (normalizedMac === '00:00:00:00:00:00' || normalizedMac === 'FF:FF:FF:FF:FF:FF') {
      return {
        valid: false,
        normalized: normalizedMac,
        message: 'Endereço MAC Bluetooth reservado não é permitido',
      };
    }
    return { valid: true, normalized: normalizedMac };
  }
  return { valid: true, normalized: target };
}

export const upsertStorePrinterSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    destination: printDestinationEnum,
    paperWidth: printerPaperWidthEnum.default('80mm'),
    charactersPerLine: z.number().int().min(24).max(64).optional(),
    connectionType: printerConnectionTypeEnum,
    connectionTarget: z.string().trim().min(1).max(200),
    supportsBidirectionalAck: z.boolean().default(false),
    cutPaper: z.boolean().default(true),
    beepOnPrint: z.boolean().default(false),
    copies: z.number().int().min(1).max(5).default(1),
    autoPrintOnOrderCreated: z.boolean().default(false),
    autoPrintOnOrderAccepted: z.boolean().default(false),
    autoPrintOnOrderReady: z.boolean().default(false),
    autoPrintOnPosOrder: z.boolean().default(false),
    autoPrintOnCashClose: z.boolean().default(false),
    isDefaultForDestination: z.boolean().default(false),
    isActive: z.boolean().default(true),
    templateHeader: z.string().trim().max(240).nullable().optional(),
    templateFooter: z.string().trim().max(240).nullable().optional(),
  })
  .superRefine((val, ctx) => {
    const targetCheck = validatePrinterConnectionTarget(val.connectionType, val.connectionTarget);
    if (!targetCheck.valid) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['connectionTarget'],
        message: targetCheck.message ?? 'Destino de conexão inválido',
      });
    }
  });

export type UpsertStorePrinterInput = z.infer<typeof upsertStorePrinterSchema>;

export const createPrintAgentSchema = z.object({
  name: z.string().trim().min(2).max(80),
  hostname: z.string().trim().max(120).optional(),
  platform: z.string().trim().max(60).optional(),
  agentType: printAgentTypeEnum.default('windows_desktop'),
});
export type CreatePrintAgentInput = z.input<typeof createPrintAgentSchema>;

export const createAndroidAgentBootstrapSchema = z.object({
  name: z.string().trim().min(2).max(80).default('Gestor Android'),
  deviceInstallationId: z.string().trim().min(8).max(128).optional(),
  printerIds: z.array(z.string().uuid()).max(20).optional(),
});
export type CreateAndroidAgentBootstrapInput = z.infer<typeof createAndroidAgentBootstrapSchema>;

export const exchangeAndroidAgentPairingSchema = z.object({
  pairingCode: z.string().trim().min(16).max(160),
  deviceInstallationId: z.string().trim().min(8).max(128).optional(),
  platform: z.string().trim().max(60).optional(),
  agentVersion: z.string().trim().max(40).optional(),
});
export type ExchangeAndroidAgentPairingInput = z.infer<typeof exchangeAndroidAgentPairingSchema>;

export const setAgentPrintersSchema = z.object({
  printerIds: z.array(z.string().uuid()).max(30),
});
export type SetAgentPrintersInput = z.infer<typeof setAgentPrintersSchema>;

export const agentAuthorizeDispatchSchema = z.object({
  leaseToken: z.string().trim().min(8).max(128),
  attemptNumber: z.number().int().min(1).max(100),
  printerId: z.string().uuid().optional(),
  payloadSha256: z.string().trim().length(64).optional(),
});
export type AgentAuthorizeDispatchInput = z.infer<typeof agentAuthorizeDispatchSchema>;

export const agentReconcileCompletionSchema = z.object({
  attemptNumber: z.number().int().min(1).max(100),
  leaseToken: z.string().trim().min(8).max(128).optional(),
  deliveryConfirmation: z.enum(['device_handoff', 'hardware_confirmed']),
  hardwareStatusNote: z.string().trim().max(240).optional(),
});
export type AgentReconcileCompletionInput = z.infer<typeof agentReconcileCompletionSchema>;

export const resolveIndeterminateJobSchema = z.object({
  resolution: printJobResolutionActionEnum,
  note: z.string().trim().max(240).optional(),
});
export type ResolveIndeterminateJobInput = z.infer<typeof resolveIndeterminateJobSchema>;

export const enqueueOrderPrintSchema = z.object({
  printerId: z.string().uuid().optional(),
  destination: printDestinationEnum.optional(),
  documentType: printDocumentTypeEnum.optional(),
  copies: z.number().int().min(1).max(5).optional(),
  idempotencyKey: z.string().trim().min(4).max(180).optional(),
});
export type EnqueueOrderPrintInput = z.infer<typeof enqueueOrderPrintSchema>;

export const enqueueCashClosurePrintSchema = z.object({
  printerId: z.string().uuid().optional(),
  copies: z.number().int().min(1).max(5).optional(),
  idempotencyKey: z.string().trim().min(4).max(180).optional(),
});
export type EnqueueCashClosurePrintInput = z.infer<typeof enqueueCashClosurePrintSchema>;

export const reprintJobSchema = z.object({
  printerId: z.string().uuid().optional(),
  reason: z.string().trim().max(180).optional(),
  idempotencyKey: z.string().trim().min(4).max(180).optional(),
});
export type ReprintJobInput = z.infer<typeof reprintJobSchema>;

export const agentClaimJobsSchema = z.object({
  limit: z.number().int().min(1).max(20).default(1),
  leaseSeconds: z.number().int().min(15).max(300).default(60),
  destination: printDestinationEnum.optional(),
  hostname: z.string().trim().max(120).optional(),
  platform: z.string().trim().max(60).optional(),
  agentVersion: z.string().trim().max(40).optional(),
});
export type AgentClaimJobsInput = z.infer<typeof agentClaimJobsSchema>;

export const agentRenewLeaseSchema = z.object({
  leaseToken: z.string().trim().min(8).max(128),
  leaseSeconds: z.number().int().min(15).max(300).default(60),
});
export type AgentRenewLeaseInput = z.infer<typeof agentRenewLeaseSchema>;

export const agentCompleteJobSchema = z.object({
  leaseToken: z.string().trim().min(8).max(128),
  deliveryConfirmation: z.enum(['device_handoff', 'hardware_confirmed']),
  hardwareStatusNote: z.string().trim().max(240).optional(),
});
export type AgentCompleteJobInput = z.infer<typeof agentCompleteJobSchema>;

export const agentFailJobSchema = z.object({
  leaseToken: z.string().trim().min(8).max(128),
  errorCode: z.string().trim().min(2).max(60),
  errorMessage: z.string().trim().min(1).max(240),
  retryDelaySeconds: z.number().int().min(5).max(3600).default(15),
});
export type AgentFailJobInput = z.infer<typeof agentFailJobSchema>;

export const agentHeartbeatSchema = z.object({
  hostname: z.string().trim().max(120).optional(),
  platform: z.string().trim().max(60).optional(),
  agentVersion: z.string().trim().max(40).optional(),
  printersDetected: z.array(z.string().trim().max(120)).max(50).optional(),
  uptimeSeconds: z.number().int().min(0).optional(),
});
export type AgentHeartbeatInput = z.infer<typeof agentHeartbeatSchema>;

export const printJobsQuerySchema = z.object({
  status: z.enum(['all', ...PRINT_JOB_STATUSES]).default('all'),
  destination: z.enum(['all', ...PRINT_DESTINATIONS]).default('all'),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).default(0),
});
export type PrintJobsQuery = z.infer<typeof printJobsQuerySchema>;

export type StorePrinterSummary = {
  id: string;
  tenantId: string;
  storeId: string;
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
  templateHeader: string | null;
  templateFooter: string | null;
  createdAt: string;
  updatedAt: string;
};

export type PrintAgentSummary = {
  id: string;
  tenantId: string;
  storeId: string;
  name: string;
  tokenPrefix: string;
  status: 'active' | 'revoked';
  agentType: PrintAgentType;
  allowedTransports: PrinterConnectionType[];
  assignedPrinterIds: string[];
  ownerUserId: string | null;
  deviceInstallationId: string | null;
  hostname: string | null;
  platform: string | null;
  agentVersion: string | null;
  lastSeenAt: string | null;
  lastHeartbeatMetadata: Record<string, unknown> | null;
  revokedAt: string | null;
  createdAt: string;
};

export type PrintJobSummary = {
  id: string;
  tenantId: string;
  storeId: string;
  printerId: string;
  printerName?: string | null;
  orderId: string | null;
  cashSessionId: string | null;
  destination: PrintDestination;
  documentType: PrintDocumentType;
  paperWidth: PrinterPaperWidth;
  triggerSource: PrintTriggerSource;
  isReprint: boolean;
  reprintSequence: number;
  reprintOfJobId: string | null;
  copies: number;
  status: PrintJobStatus;
  attemptPhase: PrintJobAttemptPhase;
  isIndeterminate: boolean;
  indeterminateReason: string | null;
  indeterminateAt: string | null;
  dispatchAuthorizedAt: string | null;
  resolvedAt: string | null;
  resolutionAction: PrintJobResolutionAction | null;
  deliveryConfirmation: PrintDeliveryConfirmation;
  attemptCount: number;
  maxAttempts: number;
  nextRetryAt: string | null;
  hardwareStatusNote: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  renderedText: string;
  payloadSha256: string;
  completedAt: string | null;
  canceledAt: string | null;
  createdAt: string;
  updatedAt: string;
};
