import { z } from 'zod';
import type {
  DeliveryOwnership,
  DeliveryOwnershipSource,
  ExternalCollectionResponsibility,
  ExternalPaymentStatus,
  OrderFulfillmentType,
  OrderOperationalStatus,
} from './orders.js';

export const DELIVERY_ASSIGNABLE_ORDER_STATUSES = [
  'accepted',
  'preparing',
  'ready',
  'dispatched',
] as const;

export type DeliveryAssignableOrderStatus = (typeof DELIVERY_ASSIGNABLE_ORDER_STATUSES)[number];

export const DELIVERY_DRIVER_AVAILABILITY_STATUSES = ['available', 'on_delivery'] as const;
export type DeliveryDriverAvailabilityStatus =
  (typeof DELIVERY_DRIVER_AVAILABILITY_STATUSES)[number];

export const DELIVERY_AVAILABILITY_LABELS: Record<DeliveryDriverAvailabilityStatus, string> = {
  available: 'Disponível',
  on_delivery: 'Em rota',
};

export const assignOrderDriverSchema = z
  .object({
    driverId: z.string().uuid('Selecione um entregador válido.'),
    expectedAssignmentVersion: z
      .number()
      .int('Versão de atribuição inválida.')
      .min(0, 'Versão de atribuição inválida.')
      .max(1_000_000),
    reason: z.string().trim().max(500, 'A justificativa deve ter no máximo 500 caracteres.').optional(),
  })
  .strict();

export type AssignOrderDriverInput = z.infer<typeof assignOrderDriverSchema>;

export const deliveryStatusTransitionSchema = z
  .object({
    expectedStatus: z.enum(['ready', 'dispatched']),
    nextStatus: z.enum(['dispatched', 'delivered']),
    reason: z.string().trim().max(500).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const valid =
      (value.expectedStatus === 'ready' && value.nextStatus === 'dispatched') ||
      (value.expectedStatus === 'dispatched' && value.nextStatus === 'delivered');
    if (!valid) {
      ctx.addIssue({
        code: 'custom',
        path: ['nextStatus'],
        message: 'Transição de entrega inválida. Use ready -> dispatched ou dispatched -> delivered.',
      });
    }
  });

export type DeliveryStatusTransitionInput = z.infer<typeof deliveryStatusTransitionSchema>;

const LEGACY_MARKETPLACE_PARTNER_ZONES = ['Logística 99Food', 'Entrega parceira'] as const;

export type OrderDeliveryOwnershipContext = {
  fulfillment_type?: OrderFulfillmentType | string | null;
  source?: string | null;
  external_provider?: string | null;
  delivery_ownership?: DeliveryOwnership | 'platform' | string | null;
  delivery_zone_name?: string | null;
};

/**
 * Resolve a responsabilidade da entrega por pedido de forma estrita (nunca presume
 * logística da plataforma apenas por `source === '99food'` ou `'ifood'`).
 */
export function resolveOrderDeliveryOwnership(
  order: OrderDeliveryOwnershipContext,
): DeliveryOwnership | null {
  if (order.fulfillment_type && order.fulfillment_type !== 'delivery') {
    return null;
  }

  const explicit = typeof order.delivery_ownership === 'string'
    ? order.delivery_ownership.trim().toLowerCase()
    : '';
  if (explicit === 'merchant') return 'merchant';
  if (explicit === 'marketplace' || explicit === 'platform') return 'marketplace';
  if (explicit === 'unknown') return 'unknown';

  const origin = order.source ?? order.external_provider ?? null;
  if (!origin || origin === 'storefront' || origin === 'pos') {
    return 'merchant';
  }

  // Compatibilidade estrita para registros históricos gravados antes da coluna `delivery_ownership`:
  // apenas rótulos legados inequívocos são interpretados; `'Entrega 99Food'` genérico ou vazio => `'unknown'`.
  const zone = typeof order.delivery_zone_name === 'string' ? order.delivery_zone_name.trim() : '';
  if (zone === 'Entrega própria 99Food' || zone.startsWith('Entrega própria')) {
    return 'merchant';
  }
  if (LEGACY_MARKETPLACE_PARTNER_ZONES.some((prefix) => zone.startsWith(prefix))) {
    return 'marketplace';
  }

  return 'unknown';
}

export function isMarketplacePlatformDelivery(order: OrderDeliveryOwnershipContext): boolean {
  if (order.fulfillment_type !== 'delivery') return false;
  return resolveOrderDeliveryOwnership(order) === 'marketplace';
}

export function isDeliveryOwnershipUnknown(order: OrderDeliveryOwnershipContext): boolean {
  if (order.fulfillment_type !== 'delivery') return false;
  return resolveOrderDeliveryOwnership(order) === 'unknown';
}

export function canAssignDriverToOrder(
  order: OrderDeliveryOwnershipContext & {
    fulfillment_type: OrderFulfillmentType;
    operational_status: OrderOperationalStatus | string;
  },
): boolean {
  if (order.fulfillment_type !== 'delivery') return false;
  if (resolveOrderDeliveryOwnership(order) !== 'merchant') return false;
  return (DELIVERY_ASSIGNABLE_ORDER_STATUSES as readonly string[]).includes(order.operational_status);
}

export function getNextDeliveryAction(
  status: OrderOperationalStatus | string,
  hasAssignedDriver: boolean,
): { nextStatus: 'dispatched' | 'delivered'; label: string } | null {
  if (!hasAssignedDriver) return null;
  if (status === 'ready') return { nextStatus: 'dispatched', label: 'Saiu para entrega' };
  if (status === 'dispatched') return { nextStatus: 'delivered', label: 'Confirmar entrega' };
  return null;
}

export interface DeliveryDriverRef {
  userId: string;
  fullName: string;
  email: string;
}

export interface DeliveryDriverSummary extends DeliveryDriverRef {
  availability: DeliveryDriverAvailabilityStatus;
  activeAssignedCount: number;
  readyCount: number;
  dispatchedCount: number;
  completedCount: number;
}

export interface DeliveryOrderItem {
  id: string;
  orderNumber: number;
  customerName: string;
  customerPhone: string;
  fulfillmentType: OrderFulfillmentType;
  source?: string | null;
  externalProvider?: string | null;
  deliveryOwnership?: DeliveryOwnership | null;
  deliveryOwnershipSource?: DeliveryOwnershipSource | null;
  deliveryZoneName: string | null;
  deliveryAddress: Record<string, unknown> | null;
  deliveryFeeCents: number;
  totalCents: number;
  amountToCollectCents?: number | null;
  collectionResponsibility?: ExternalCollectionResponsibility | null;
  externalPaymentStatus?: ExternalPaymentStatus | null;
  paymentMethod: string;
  paymentStatus: string;
  operationalStatus: OrderOperationalStatus;
  notes: string | null;
  assignedDriverId: string | null;
  assignedAt: string | null;
  assignmentVersion: number;
  assignedDriver: DeliveryDriverRef | null;
  createdAt: string;
  updatedAt: string;
  itemsSummary: Array<{
    quantity: number;
    productName: string;
    variantName: string;
  }>;
}

export interface DeliveryAssignmentHistoryItem {
  id: string;
  orderId: string;
  orderNumber: number | null;
  driverId: string;
  driverName: string;
  driverEmail: string;
  previousDriverId: string | null;
  previousDriverName: string | null;
  assignedByUserId: string;
  assignedByName: string;
  orderStatus: string;
  assignmentVersion: number;
  reason: string | null;
  createdAt: string;
}

export interface DeliveriesOverviewResponse {
  scope: 'dispatcher' | 'driver';
  drivers: DeliveryDriverSummary[];
  awaitingAssignment: DeliveryOrderItem[];
  unknownOwnershipDeliveries?: DeliveryOrderItem[];
  activeDeliveries: DeliveryOrderItem[];
  completedDeliveries: DeliveryOrderItem[];
  assignmentHistory: DeliveryAssignmentHistoryItem[];
}

export interface DriverMyOrdersResponse {
  driverId: string;
  active: DeliveryOrderItem[];
  completed: DeliveryOrderItem[];
}

// =============================================================================
// MVP-20 / MVP-22 — logística própria: jornada, corridas, lote, GPS operacional
// =============================================================================

/** TTLs espelham public.driver_presence_ttl_seconds() / driver_location_ttl_seconds() (migration 72). */
export const DRIVER_PRESENCE_TTL_SECONDS = 90;
export const DRIVER_LOCATION_TTL_SECONDS = 120;
export const DRIVER_HEARTBEAT_INTERVAL_SECONDS = 30;
export const DRIVER_LOCATION_INTERVAL_SECONDS = 20;
export const DELIVERY_BATCH_MAX_ORDERS = 10;

export const DRIVER_PRESENCE_STATUSES = ['offline', 'available', 'on_route', 'paused', 'no_signal'] as const;
export type DriverPresenceStatus = (typeof DRIVER_PRESENCE_STATUSES)[number];
export const DRIVER_PRESENCE_LABELS: Record<DriverPresenceStatus, string> = {
  offline: 'Offline',
  available: 'Disponível',
  on_route: 'Em rota',
  paused: 'Em pausa',
  no_signal: 'Sem sinal',
};

export const DELIVERY_RUN_STATES = [
  'offered',
  'accepted',
  'picked_up',
  'en_route',
  'at_destination',
  'exception',
  'delivered',
  'rejected',
  'invalidated',
] as const;
export type DeliveryRunState = (typeof DELIVERY_RUN_STATES)[number];
export const DELIVERY_RUN_STATE_LABELS: Record<DeliveryRunState, string> = {
  offered: 'Aguardando aceite',
  accepted: 'Aceita',
  picked_up: 'Retirada confirmada',
  en_route: 'A caminho do cliente',
  at_destination: 'No destino',
  exception: 'Ocorrência',
  delivered: 'Entregue',
  rejected: 'Recusada',
  invalidated: 'Cancelada/invalidada',
};
export const DELIVERY_RUN_ACTIVE_STATES: readonly DeliveryRunState[] = [
  'offered',
  'accepted',
  'picked_up',
  'en_route',
  'at_destination',
  'exception',
];

export const DELIVERY_EXCEPTION_KINDS = ['customer_absent', 'wrong_address', 'delivery_problem', 'other'] as const;
export type DeliveryExceptionKind = (typeof DELIVERY_EXCEPTION_KINDS)[number];
export const DELIVERY_EXCEPTION_LABELS: Record<DeliveryExceptionKind, string> = {
  customer_absent: 'Cliente ausente',
  wrong_address: 'Endereço incorreto',
  delivery_problem: 'Problema na entrega',
  other: 'Outro motivo',
};

const idempotencyKeySchema = z.string().trim().min(8, 'Chave de idempotência inválida.').max(128);
const sessionRefShape = {
  sessionId: z.string().uuid('Sessão operacional inválida.'),
  generation: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
};

export const driverSessionStartSchema = z
  .object({ installationId: z.string().trim().min(8).max(128) })
  .strict();
export type DriverSessionStartInput = z.infer<typeof driverSessionStartSchema>;

export const driverSessionStateSchema = z
  .object({
    ...sessionRefShape,
    next: z.enum(['online', 'paused', 'ended', 'returned']),
    reason: z.string().trim().max(500).optional(),
  })
  .strict();
export type DriverSessionStateInput = z.infer<typeof driverSessionStateSchema>;

export const driverSessionRefSchema = z
  .object({
    ...sessionRefShape,
    revokeConsent: z.boolean().optional(),
  })
  .strict();
export type DriverSessionRefInput = z.infer<typeof driverSessionRefSchema>;

export const driverGpsConsentSchema = z
  .object({ ...sessionRefShape, granted: z.boolean() })
  .strict();
export type DriverGpsConsentInput = z.infer<typeof driverGpsConsentSchema>;

export const DRIVER_RUN_COMMANDS = [
  'accept',
  'reject',
  'pickup',
  'depart',
  'arrive_destination',
  'exception',
  'resume',
  'complete',
] as const;
export type DriverRunCommand = (typeof DRIVER_RUN_COMMANDS)[number];

export const driverRunCommandSchema = z
  .object({
    ...sessionRefShape,
    expectedAssignmentVersion: z.number().int().min(1).max(1_000_000),
    command: z.enum(DRIVER_RUN_COMMANDS),
    reason: z.string().trim().max(500, 'O motivo deve ter no máximo 500 caracteres.').optional(),
    exceptionKind: z.enum(DELIVERY_EXCEPTION_KINDS).optional(),
    idempotencyKey: idempotencyKeySchema,
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.command === 'reject' && !v.reason) {
      ctx.addIssue({ code: 'custom', path: ['reason'], message: 'Informe o motivo da recusa.' });
    }
    if (v.command === 'exception') {
      if (!v.exceptionKind) {
        ctx.addIssue({ code: 'custom', path: ['exceptionKind'], message: 'Informe o tipo da ocorrência.' });
      } else if ((v.exceptionKind === 'other' || v.exceptionKind === 'delivery_problem') && !v.reason) {
        ctx.addIssue({ code: 'custom', path: ['reason'], message: 'Descreva a ocorrência.' });
      }
    }
  });
export type DriverRunCommandInput = z.infer<typeof driverRunCommandSchema>;

export const driverLocationReportSchema = z
  .object({
    ...sessionRefShape,
    orderId: z.string().uuid().nullable().optional(),
    assignmentVersion: z.number().int().min(1).max(1_000_000).nullable().optional(),
    latitude: z.number().finite().min(-90).max(90),
    longitude: z.number().finite().min(-180).max(180),
    accuracyM: z.number().finite().min(0).max(500),
    capturedAt: z.string().datetime({ offset: true }),
  })
  .strict()
  .superRefine((val, ctx) => {
    const hasOrder = val.orderId !== undefined && val.orderId !== null;
    const hasVersion = val.assignmentVersion !== undefined && val.assignmentVersion !== null;
    if (hasOrder !== hasVersion) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'orderId e assignmentVersion devem ser informados juntos ou omitidos juntos.',
      });
    }
  });
export type DriverLocationReportInput = z.infer<typeof driverLocationReportSchema>;

export const batchAssignOrdersSchema = z
  .object({
    driverId: z.string().uuid('Selecione um entregador válido.'),
    items: z
      .array(
        z
          .object({
            orderId: z.string().uuid(),
            expectedAssignmentVersion: z.number().int().min(0).max(1_000_000),
          })
          .strict(),
      )
      .min(1, 'Selecione ao menos um pedido.')
      .max(DELIVERY_BATCH_MAX_ORDERS, `Selecione no máximo ${DELIVERY_BATCH_MAX_ORDERS} pedidos por lote.`),
    allowOffline: z.boolean().optional(),
    reason: z.string().trim().max(500).optional(),
  })
  .strict();
export type BatchAssignOrdersInput = z.infer<typeof batchAssignOrdersSchema>;

export const resequenceStopsSchema = z
  .object({
    driverId: z.string().uuid(),
    orderIds: z.array(z.string().uuid()).min(1).max(DELIVERY_BATCH_MAX_ORDERS * 3),
  })
  .strict();
export type ResequenceStopsInput = z.infer<typeof resequenceStopsSchema>;

export const resolveDeliveryExceptionSchema = z
  .object({
    expectedAssignmentVersion: z.number().int().min(1).max(1_000_000),
    resolution: z.enum(['resume', 'unassign']),
    reason: z.string().trim().max(500).optional(),
  })
  .strict();
export type ResolveDeliveryExceptionInput = z.infer<typeof resolveDeliveryExceptionSchema>;

/** Corrida exibida ao ENTREGADOR (PII mínima, somente a atribuída a ele). */
export interface DriverAppRun {
  orderId: string;
  orderNumber: number;
  assignmentVersion: number;
  runState: DeliveryRunState;
  orderStatus: OrderOperationalStatus;
  stopSequence: number;
  isCurrentStop: boolean;
  offeredAt: string;
  customerName: string | null;
  customerPhone: string | null;
  deliveryAddress: Record<string, unknown> | null;
  notes: string | null;
  items: Array<{ quantity: number; productName: string; variantName: string }>;
  /** Valor a conferir/receber. null quando desconhecido: conferir com a loja. */
  collect: {
    mode: 'none' | 'collect' | 'unknown';
    amountCents: number | null;
    paymentMethod: string;
    label: string;
  };
  exception: { kind: DeliveryExceptionKind; reason: string | null; at: string } | null;
  allowedCommands: DriverRunCommand[];
  /** Coordenada de destino autorizada: presente somente após o aceite da corrida. */
  destinationCoordinates?: { latitude: number; longitude: number } | null;
  /** Ganho operacional estimado antes da conclusão (centavos). Null quando não configurado ou pendente. */
  estimatedEarning?: {
    status: 'not_configured' | 'estimated' | 'pending_resolution';
    amountCents: number | null;
    pendingReason?: 'missing_road_distance' | 'missing_normal_fee' | null;
  };
  routeDistanceMeters?: number | null;
  routeDurationSeconds?: number | null;
}

export interface DeliveryRouteSnapshot {
  available: boolean;
  provider: string | null;
  quality: 'road' | 'unavailable';
  distanceMeters: number | null;
  durationSeconds: number | null;
  geometry: Array<{ latitude: number; longitude: number }>;
  reason?: string;
}

export interface DriverAppStateResponse {
  driverId: string;
  presence: {
    sessionId: string | null;
    generation: number | null;
    status: 'online' | 'paused' | 'ended' | 'none';
    heartbeatExpired?: boolean;
    gpsConsent: boolean;
    storeId: string;
    presenceTtlSeconds: number;
  };
  active: DriverAppRun[];
  completed: Array<{ orderId: string; orderNumber: number; completedAt: string | null }>;
  storeOrigin?: {
    storeName: string;
    latitude: number;
    longitude: number;
    source: 'store_address' | 'delivery_area';
  } | null;
  currentRoute?: DeliveryRouteSnapshot | null;
  returnRoute?: DeliveryRouteSnapshot | null;
  earningsSummary?: DriverEarningsOverviewResponse;
  serverTime: string;
}

export interface FleetDriverItem {
  userId: string;
  fullName: string;
  presence: DriverPresenceStatus;
  lastContactAt: string | null;
  returnedToStoreAt: string | null;
  gpsConsent: boolean;
  location: null | {
    latitude: number;
    longitude: number;
    accuracyM: number;
    capturedAt: string;
    expiresAt: string;
    stale: boolean;
    orderId: string | null;
    trackingMode?: 'en_route' | 'idle';
  };
  activeRuns: number;
  pendingOffers: number;
  inRouteRuns: number;
  exceptionRuns: number;
  /** true quando saiu da jornada com corridas ainda em andamento (exige intervenção do gestor). */
  offlineWithActiveRuns: boolean;
}

export interface FleetRunItem {
  orderId: string;
  orderNumber: number;
  driverId: string;
  assignmentVersion: number;
  runState: DeliveryRunState;
  stopSequence: number;
  isCurrentStop: boolean;
  offeredAt: string;
  rejectionReason: string | null;
  exception: { kind: DeliveryExceptionKind; reason: string | null; at: string } | null;
}

export interface FleetStoreOrigin {
  storeName: string;
  latitude: number;
  longitude: number;
  source: 'store_address' | 'delivery_area' | 'geocoding';
}

export interface FleetOverviewResponse {
  storeOrigin?: FleetStoreOrigin | null;
  drivers: FleetDriverItem[];
  runs: FleetRunItem[];
  rejections: Array<{ orderId: string; orderNumber: number | null; driverId: string; reason: string | null; at: string }>;
  etaAvailable: false;
  serverTime: string;
}

/** Projeção pública (consumidor) — apenas o próprio trecho, sem identificadores. */
export interface PublicDeliveryLocation {
  latitude: number;
  longitude: number;
  capturedAt: string;
  ageSeconds: number;
  approximate: true;
}

// =============================================================================
// MVP-20B / MVP-22B — Cadastro de entregadores, remuneração, turnos e rota
// =============================================================================

export const DRIVER_VEHICLE_TYPES = ['motorcycle', 'bicycle', 'car', 'on_foot', 'other'] as const;
export type DriverVehicleType = (typeof DRIVER_VEHICLE_TYPES)[number];
export const DRIVER_VEHICLE_LABELS: Record<DriverVehicleType, string> = {
  motorcycle: 'Moto',
  bicycle: 'Bicicleta',
  car: 'Carro',
  on_foot: 'A pé',
  other: 'Outro',
};

export const DRIVER_PAY_MODES = [
  'none',
  'fixed',
  'normal_fee',
  'percentage_normal_fee',
  'distance_table',
] as const;
export type DriverPayMode = (typeof DRIVER_PAY_MODES)[number];
export const DRIVER_PAY_MODE_LABELS: Record<DriverPayMode, string> = {
  none: 'Somente diária / sem variável',
  fixed: 'Valor fixo por entrega',
  normal_fee: 'Repasse integral da taxa normal',
  percentage_normal_fee: 'Percentual da taxa normal',
  distance_table: 'Tabela por faixas de distância',
};

export const driverPayRateTierSchema = z
  .object({
    upToKm: z.number().finite().positive('Distância deve ser maior que zero.').max(1000).nullable(),
    amountCents: z.number().int().min(0, 'Valor inválido.').max(100_000_000),
  })
  .strict();
export type DriverPayRateTier = z.infer<typeof driverPayRateTierSchema>;

export const driverPayConfigShape = {
  payMode: z.enum(DRIVER_PAY_MODES),
  dailyRateCents: z.number().int().min(0).max(100_000_000),
  fixedAmountCents: z.number().int().min(0).max(100_000_000),
  percentageBps: z.number().int().min(0).max(10000),
  rateTable: z.array(driverPayRateTierSchema).max(20),
};

function validateRateTableTiers(
  payMode: DriverPayMode,
  tiers: DriverPayRateTier[],
  ctx: z.RefinementCtx,
  pathPrefix: string[] = ['rateTable'],
): void {
  if (payMode !== 'distance_table') return;
  if (tiers.length === 0) {
    ctx.addIssue({ code: 'custom', path: pathPrefix, message: 'Adicione ao menos uma faixa de distância.' });
    return;
  }
  if (tiers[tiers.length - 1]?.upToKm !== null) {
    ctx.addIssue({
      code: 'custom',
      path: pathPrefix,
      message: 'A última faixa deve ficar em aberto (demais distâncias).',
    });
  }
  let prev: number | null = null;
  for (let i = 0; i < tiers.length; i++) {
    const t = tiers[i]!;
    if (t.upToKm === null) {
      if (i !== tiers.length - 1) {
        ctx.addIssue({
          code: 'custom',
          path: [...pathPrefix, String(i), 'upToKm'],
          message: 'Somente a última faixa pode ficar sem limite máximo.',
        });
      }
      continue;
    }
    if (prev !== null && t.upToKm <= prev) {
      ctx.addIssue({
        code: 'custom',
        path: [...pathPrefix, String(i), 'upToKm'],
        message: 'As faixas devem estar em ordem crescente e não podem se sobrepor.',
      });
    }
    prev = t.upToKm;
  }
}

export const upsertStorePaySettingsSchema = z
  .object({
    enabled: z.boolean(),
    ...driverPayConfigShape,
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.enabled) validateRateTableTiers(v.payMode, v.rateTable, ctx);
  });
export type UpsertStorePaySettingsInput = z.infer<typeof upsertStorePaySettingsSchema>;

export const driverPayOverrideSchema = z
  .object({
    overrideEnabled: z.boolean(),
    ...driverPayConfigShape,
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.overrideEnabled) validateRateTableTiers(v.payMode, v.rateTable, ctx);
  });
export type DriverPayOverrideInput = z.infer<typeof driverPayOverrideSchema>;

export const createDriverMemberSchema = z
  .object({
    fullName: z.string().trim().min(2, 'Informe o nome completo.').max(120),
    email: z.string().trim().email('E-mail inválido.').max(160),
    phone: z.string().trim().max(30).optional().nullable(),
    vehicleType: z.enum(DRIVER_VEHICLE_TYPES).default('motorcycle'),
    storeIds: z.array(z.string().uuid()).min(1, 'Selecione ao menos uma unidade.'),
    notes: z.string().trim().max(500).optional().nullable(),
    payOverride: driverPayOverrideSchema.optional(),
  })
  .strict();
export type CreateDriverMemberInput = z.infer<typeof createDriverMemberSchema>;

export const updateDriverMemberSchema = z
  .object({
    fullName: z.string().trim().min(2, 'Informe o nome completo.').max(120).optional(),
    phone: z.string().trim().max(30).optional().nullable(),
    vehicleType: z.enum(DRIVER_VEHICLE_TYPES).optional(),
    operationalActive: z.boolean().optional(),
    storeIds: z.array(z.string().uuid()).min(1, 'Selecione ao menos uma unidade.').optional(),
    notes: z.string().trim().max(500).optional().nullable(),
    payOverride: driverPayOverrideSchema.optional(),
  })
  .strict();
export type UpdateDriverMemberInput = z.infer<typeof updateDriverMemberSchema>;

export const deactivateDriverSchema = z
  .object({
    mode: z.enum(['deactivate', 'revoke']),
    confirmActiveRuns: z.boolean().optional(),
    reason: z.string().trim().max(500).optional(),
  })
  .strict();
export type DeactivateDriverInput = z.infer<typeof deactivateDriverSchema>;

export const openDriverShiftSchema = z
  .object({
    driverId: z.string().uuid('Selecione um entregador válido.'),
    notes: z.string().trim().max(500).optional(),
  })
  .strict();
export type OpenDriverShiftInput = z.infer<typeof openDriverShiftSchema>;

export const closeDriverShiftSchema = z
  .object({
    notes: z.string().trim().max(500).optional(),
  })
  .strict();
export type CloseDriverShiftInput = z.infer<typeof closeDriverShiftSchema>;

export const resolveDriverEarningSchema = z
  .object({
    amountCents: z.number().int().min(0).max(100_000_000).optional(),
    roadDistanceMeters: z.number().int().min(0).max(1_000_000).optional(),
    normalFeeCents: z.number().int().min(0).max(100_000_000).optional(),
    note: z.string().trim().min(3, 'Informe uma justificativa com ao menos 3 caracteres.').max(500),
  })
  .strict();
export type ResolveDriverEarningInput = z.infer<typeof resolveDriverEarningSchema>;

export interface DriverPayRuleDto {
  enabled: boolean;
  source: 'driver_override' | 'store_default' | 'unconfigured';
  payMode: DriverPayMode;
  dailyRateCents: number;
  fixedAmountCents: number;
  percentageBps: number;
  rateTable: DriverPayRateTier[];
}

export interface DriverPayShiftDto {
  id: string;
  driverId: string;
  driverName?: string;
  status: 'open' | 'closed' | 'canceled';
  competenceDate: string;
  dailyRateCents: number;
  dailyConsolidatedCents: number;
  openedAt: string;
  closedAt: string | null;
  notes: string | null;
}

export interface DriverEarningItemDto {
  id: string;
  orderId: string;
  orderNumber: number | null;
  driverId: string;
  driverName?: string;
  assignmentVersion: number;
  shiftId: string | null;
  status: 'confirmed' | 'pending_resolution' | 'adjusted';
  pendingReason: 'missing_road_distance' | 'missing_normal_fee' | 'other' | null;
  payMode: DriverPayMode;
  normalDeliveryFeeCents: number | null;
  roadDistanceMeters: number | null;
  amountCents: number;
  completedAt: string;
  resolutionNote: string | null;
}

export interface DriverEarningsOverviewResponse {
  configured: boolean;
  rule: DriverPayRuleDto;
  openShift: DriverPayShiftDto | null;
  totals: {
    estimatedActiveCents: number;
    confirmedDeliveriesCents: number;
    dailyConsolidatedCents: number;
    totalAccruedCents: number;
    pendingCount: number;
    deliveredCount: number;
  };
  disclaimer: string;
  earnings: DriverEarningItemDto[];
  shifts: DriverPayShiftDto[];
}

export interface ManagedDriverItem {
  userId: string;
  fullName: string;
  email: string;
  phone: string | null;
  vehicleType: DriverVehicleType;
  membershipStatus: string;
  operationalActive: boolean;
  storeIds: string[];
  stores: Array<{ storeId: string; storeName: string }>;
  presence: DriverPresenceStatus;
  activeRuns: number;
  openShift: DriverPayShiftDto | null;
  effectiveRule: DriverPayRuleDto;
  payOverride: (DriverPayOverrideInput & { configured: boolean }) | null;
  periodSummary: {
    deliveredCount: number;
    confirmedCents: number;
    dailyConsolidatedCents: number;
    pendingCount: number;
  };
  notes: string | null;
}

export interface ManagedDriversListResponse {
  drivers: ManagedDriverItem[];
  pendingInvitations: Array<{
    id: string;
    email: string;
    displayName: string | null;
    phone: string | null;
    vehicleType: DriverVehicleType;
    storeIds: string[];
    expiresAt: string;
    createdAt: string;
  }>;
  stores: Array<{ id: string; name: string }>;
  storeDefaultRule: DriverPayRuleDto;
  serverTime: string;
}

export interface StoreRemunerationOverviewResponse {
  storeDefaultRule: DriverPayRuleDto;
  openShifts: DriverPayShiftDto[];
  recentShifts: DriverPayShiftDto[];
  earnings: DriverEarningItemDto[];
  totals: {
    confirmedDeliveriesCents: number;
    dailyConsolidatedCents: number;
    totalAccruedCents: number;
    pendingCount: number;
  };
  disclaimer: string;
  serverTime: string;
}