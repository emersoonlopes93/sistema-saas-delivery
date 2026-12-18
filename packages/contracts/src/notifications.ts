import { z } from 'zod';

const uuid = z.string().uuid();

export const OPERATIONAL_NOTIFICATION_EVENT_TYPES = [
  'order.created',
  'order.canceled',
  'order.ready',
  'courier.arrived_at_store',
  'integration.degraded',
  'integration.recovered',
  'inventory.low_stock',
  'inventory.out_of_stock',
  'inventory.negative_stock',
  'inventory.production_needed',
  'order.acceptance_delayed',
  'order.preparation_delayed',
  'courier.waiting_pickup_delayed',
  'printing.job_failed',
  'pricing.margin_below_target',
  'pricing.negative_contribution',
  'delivery.assigned',
  'delivery.unassigned',
] as const;

export const operationalNotificationEventTypeSchema = z.enum(OPERATIONAL_NOTIFICATION_EVENT_TYPES);
export type OperationalNotificationEventType = z.infer<typeof operationalNotificationEventTypeSchema>;

export const OPERATIONAL_NOTIFICATION_ORIGINS = [
  'storefront',
  'pos',
  '99food',
  'ifood',
  'system',
  'inventory',
  'printing',
  'pricing',
] as const;

export const operationalNotificationOriginSchema = z.enum(OPERATIONAL_NOTIFICATION_ORIGINS);
export type OperationalNotificationOrigin = z.infer<typeof operationalNotificationOriginSchema>;

export const OPERATIONAL_NOTIFICATION_MODULES = [
  'orders',
  'inventory',
  'integrations',
  'printing',
  'pricing',
] as const;

export const operationalNotificationModuleSchema = z.enum(OPERATIONAL_NOTIFICATION_MODULES);
export type OperationalNotificationModule = z.infer<typeof operationalNotificationModuleSchema>;

export const OPERATIONAL_NOTIFICATION_VIEWS = ['pending', 'history', 'events'] as const;
export const operationalNotificationViewSchema = z.enum(OPERATIONAL_NOTIFICATION_VIEWS);
export type OperationalNotificationView = z.infer<typeof operationalNotificationViewSchema>;

export const OPERATIONAL_NOTIFICATION_PRIORITIES = ['critical', 'high', 'medium', 'low'] as const;
export const operationalNotificationPrioritySchema = z.enum(OPERATIONAL_NOTIFICATION_PRIORITIES);
export type OperationalNotificationPriority = z.infer<typeof operationalNotificationPrioritySchema>;

export const OPERATIONAL_NOTIFICATION_STATES = ['active', 'acknowledged', 'resolved'] as const;
export const operationalNotificationStateSchema = z.enum(OPERATIONAL_NOTIFICATION_STATES);
export type OperationalNotificationState = z.infer<typeof operationalNotificationStateSchema>;

export const ALERT_SOUND_PROFILES = [
  'classic_chime',
  'bell_double',
  'urgent_pulse',
  'soft_marimba',
] as const;

export const alertSoundProfileSchema = z.enum(ALERT_SOUND_PROFILES);
export type AlertSoundProfile = z.infer<typeof alertSoundProfileSchema>;

export const ALERT_SOUND_PROFILE_LABELS: Record<AlertSoundProfile, string> = {
  classic_chime: 'Carrilhão clássico',
  bell_double: 'Campainha dupla',
  urgent_pulse: 'Pulso de destaque',
  soft_marimba: 'Marimba suave',
};

export const OPERATIONAL_NOTIFICATION_EVENT_LABELS: Record<
  OperationalNotificationEventType,
  string
> = {
  'order.created': 'Novo pedido',
  'order.canceled': 'Pedido cancelado',
  'order.ready': 'Pedido pronto',
  'courier.arrived_at_store': 'Entregador chegou',
  'integration.degraded': 'Integração instável',
  'integration.recovered': 'Integração recuperada',
  'inventory.low_stock': 'Estoque baixo',
  'inventory.out_of_stock': 'Estoque zerado',
  'inventory.negative_stock': 'Saldo negativo no estoque',
  'inventory.production_needed': 'Necessidade de produção',
  'order.acceptance_delayed': 'Pedido aguardando aceite',
  'order.preparation_delayed': 'Preparo atrasado',
  'courier.waiting_pickup_delayed': 'Entregador aguardando retirada',
  'printing.job_failed': 'Falha na impressão',
  'pricing.margin_below_target': 'Margem abaixo da meta',
  'pricing.negative_contribution': 'Contribuição negativa',
  'delivery.assigned': 'Nova corrida atribuída',
  'delivery.unassigned': 'Corrida atualizada',
};

export const userOperationalAlertPreferencesSchema = z
  .object({
    soundEnabled: z.boolean().default(false),
    soundVolume: z.number().min(0).max(1).default(0.8),
    soundProfile: alertSoundProfileSchema.default('classic_chime'),
    newOrderSoundEnabled: z.boolean().default(true),
    orderCanceledSoundEnabled: z.boolean().default(true),
    orderReadySoundEnabled: z.boolean().default(true),
    courierArrivedSoundEnabled: z.boolean().default(true),
    integrationDegradedSoundEnabled: z.boolean().default(true),
    inventorySoundEnabled: z.boolean().default(false),
    pricingSoundEnabled: z.boolean().default(false),
    orderDelaySoundEnabled: z.boolean().default(true),
    printingFailedSoundEnabled: z.boolean().default(true),
    repeatNewOrderUntilAccepted: z.boolean().default(false),
    repeatIntervalSeconds: z.number().int().min(15).max(120).default(25),
    maxRepeatCount: z.number().int().min(1).max(6).default(3),
    voiceEnabled: z.boolean().default(false),
    voiceVolume: z.number().min(0).max(1).default(0.9),
    browserNotificationsEnabled: z.boolean().default(false),
    snoozedUntil: z.string().datetime().nullable().default(null),
  })
  .strict();

export type UserOperationalAlertPreferences = z.infer<
  typeof userOperationalAlertPreferencesSchema
>;

export const updateUserOperationalAlertPreferencesSchema = z
  .object({
    soundEnabled: z.boolean().optional(),
    soundVolume: z.number().min(0).max(1).optional(),
    soundProfile: alertSoundProfileSchema.optional(),
    newOrderSoundEnabled: z.boolean().optional(),
    orderCanceledSoundEnabled: z.boolean().optional(),
    orderReadySoundEnabled: z.boolean().optional(),
    courierArrivedSoundEnabled: z.boolean().optional(),
    integrationDegradedSoundEnabled: z.boolean().optional(),
    inventorySoundEnabled: z.boolean().optional(),
    pricingSoundEnabled: z.boolean().optional(),
    orderDelaySoundEnabled: z.boolean().optional(),
    printingFailedSoundEnabled: z.boolean().optional(),
    repeatNewOrderUntilAccepted: z.boolean().optional(),
    repeatIntervalSeconds: z.number().int().min(15).max(120).optional(),
    maxRepeatCount: z.number().int().min(1).max(6).optional(),
    voiceEnabled: z.boolean().optional(),
    voiceVolume: z.number().min(0).max(1).optional(),
    browserNotificationsEnabled: z.boolean().optional(),
    snoozedUntil: z.string().datetime().nullable().optional(),
  })
  .strict();

export type UpdateUserOperationalAlertPreferencesInput = z.infer<
  typeof updateUserOperationalAlertPreferencesSchema
>;

export const DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES: UserOperationalAlertPreferences = {
  soundEnabled: false,
  soundVolume: 0.8,
  soundProfile: 'classic_chime',
  newOrderSoundEnabled: true,
  orderCanceledSoundEnabled: true,
  orderReadySoundEnabled: true,
  courierArrivedSoundEnabled: true,
  integrationDegradedSoundEnabled: true,
  inventorySoundEnabled: false,
  pricingSoundEnabled: false,
  orderDelaySoundEnabled: true,
  printingFailedSoundEnabled: true,
  repeatNewOrderUntilAccepted: false,
  repeatIntervalSeconds: 25,
  maxRepeatCount: 3,
  voiceEnabled: false,
  voiceVolume: 0.9,
  browserNotificationsEnabled: false,
  snoozedUntil: null,
};

export function getOperationalVoiceAnnouncement(
  eventType: OperationalNotificationEventType,
  origin?: OperationalNotificationOrigin | string | null,
): string | null {
  switch (eventType) {
    case 'order.created':
      return 'Novo pedido recebido.';
    case 'courier.arrived_at_store':
      if (origin === '99food') return 'Entregador da 99Food chegou.';
      if (origin === 'ifood') return 'Entregador do iFood chegou.';
      return 'Entregador chegou.';
    case 'order.canceled':
      return 'Pedido cancelado.';
    case 'order.ready':
      return 'Pedido pronto.';
    case 'integration.degraded':
      return 'Atenção: integração precisa de verificação.';
    case 'integration.recovered':
      return 'Integração recuperada.';
    case 'order.acceptance_delayed':
      return 'Atenção: pedido aguardando aceite além do limite.';
    case 'order.preparation_delayed':
      return 'Atenção: preparo em atraso.';
    case 'courier.waiting_pickup_delayed':
      return 'Entregador aguardando retirada.';
    case 'printing.job_failed':
      return 'Atenção: falha na impressão de pedido.';
    case 'inventory.negative_stock':
      return 'Alerta crítico de saldo negativo no estoque.';
    case 'inventory.out_of_stock':
      return 'Alerta: item de estoque zerado.';
    case 'inventory.low_stock':
      return 'Alerta de estoque baixo.';
    case 'inventory.production_needed':
      return 'Necessidade de produção no estoque.';
    case 'pricing.margin_below_target':
      return 'Atenção: margem estimada abaixo da meta.';
    case 'pricing.negative_contribution':
      return 'Atenção: produto com contribuição estimada negativa.';
    default:
      return null;
  }
}

export const listNotificationsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(40),
  offset: z.coerce.number().int().min(0).default(0),
  view: operationalNotificationViewSchema.optional(),
  module: z.enum(['all', ...OPERATIONAL_NOTIFICATION_MODULES]).optional(),
  origin: z.enum(['all', ...OPERATIONAL_NOTIFICATION_ORIGINS]).optional(),
  unreadOnly: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  activeOnly: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  since: z.string().datetime().optional(),
});

export type ListNotificationsQuery = z.infer<typeof listNotificationsQuerySchema>;

export const reportCourierArrivedInputSchema = z
  .object({
    notes: z.string().trim().max(240).optional(),
  })
  .strict();

export type ReportCourierArrivedInput = z.infer<typeof reportCourierArrivedInputSchema>;

export interface OperationalNotificationRecord {
  id: string;
  tenantId: string;
  storeId: string;
  eventType: OperationalNotificationEventType;
  origin: OperationalNotificationOrigin;
  priority: OperationalNotificationPriority;
  orderId: string | null;
  orderNumber: number | null;
  connectionId: string | null;
  provider: string | null;
  ingredientId?: string | null;
  printJobId?: string | null;
  productId?: string | null;
  channelKey?: string | null;
  moduleKey?: OperationalNotificationModule | null;
  isBellPending?: boolean;
  title: string;
  message: string;
  targetPath: string;
  idempotencyKey: string;
  dedupeScopeKey: string | null;
  operationalState: OperationalNotificationState;
  requiresAcknowledgment: boolean;
  acknowledgedAt: string | null;
  acknowledgedByUserId: string | null;
  resolvedAt: string | null;
  resolvedReason: string | null;
  isRead: boolean;
  readAt: string | null;
  metadataSanitized: Record<string, unknown> | null;
  occurredAt: string;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OperationalNotificationsFeedResponse {
  items: OperationalNotificationRecord[];
  realtimeEvents: OperationalNotificationRecord[];
  unreadCount: number;
  activeActionableCount: number;
  inboxPendingCount: number;
  inboxHistoryCount: number;
  totalMatchingCount: number;
  preferences: UserOperationalAlertPreferences;
  serverTime: string;
}

export interface StoreOperationalAlertSettings {
  acceptanceDelayMinutes: number;
  courierPickupDelayMinutes: number;
  preparationDelayToleranceMinutes: number;
  defaultPreparationMinutes: number;
  inventoryAlertsEnabled: boolean;
  delayAlertsEnabled: boolean;
  printingAlertsEnabled: boolean;
  marginAlertsEnabled?: boolean;
  marginAlertToleranceBps?: number;
  delaysMonitoringStartedAt: string;
  updatedAt: string | null;
}

export const updateStoreOperationalAlertSettingsSchema = z
  .object({
    acceptanceDelayMinutes: z.coerce.number().int().min(1).max(120).optional(),
    courierPickupDelayMinutes: z.coerce.number().int().min(1).max(180).optional(),
    preparationDelayToleranceMinutes: z.coerce.number().int().min(0).max(120).optional(),
    defaultPreparationMinutes: z.coerce.number().int().min(5).max(240).optional(),
    inventoryAlertsEnabled: z.boolean().optional(),
    delayAlertsEnabled: z.boolean().optional(),
    printingAlertsEnabled: z.boolean().optional(),
    marginAlertsEnabled: z.boolean().optional(),
    marginAlertToleranceBps: z.coerce.number().int().min(0).max(5000).optional(),
  })
  .strict();

export type UpdateStoreOperationalAlertSettingsInput = z.infer<
  typeof updateStoreOperationalAlertSettingsSchema
>;

export const notificationIdParamSchema = z.object({
  id: uuid,
});

export const WEB_PUSH_DEFAULT_CATEGORIES: readonly OperationalNotificationEventType[] = [
  'order.created',
  'order.canceled',
  'order.ready',
  'courier.arrived_at_store',
  'integration.degraded',
  'integration.recovered',
];

export const registerWebPushSubscriptionSchema = z
  .object({
    endpoint: z.string().trim().url().max(1024).refine((v) => v.startsWith('https://'), {
      message: 'Endpoint de Web Push deve usar HTTPS.',
    }),
    keys: z
      .object({
        p256dh: z.string().trim().min(16).max(256).regex(/^[A-Za-z0-9_-]+={0,2}$/),
        auth: z.string().trim().min(8).max(128).regex(/^[A-Za-z0-9_-]+={0,2}$/),
      })
      .strict(),
    userAgentLabel: z.string().trim().min(1).max(120).optional(),
    categories: z.array(operationalNotificationEventTypeSchema).min(1).max(18).optional(),
  })
  .strict();

export type RegisterWebPushSubscriptionInput = z.infer<typeof registerWebPushSubscriptionSchema>;

export const revokeCurrentWebPushSubscriptionSchema = z
  .object({
    endpoint: z.string().trim().url().max(1024),
    allStoresForUser: z.boolean().optional(),
  })
  .strict();

export type RevokeCurrentWebPushSubscriptionInput = z.infer<typeof revokeCurrentWebPushSubscriptionSchema>;

export interface WebPushPublicConfig {
  enabled: boolean;
  workerEnabled: boolean;
  vapidPublicKey: string | null;
}

export interface WebPushSubscriptionSummary {
  id: string;
  endpointHint: string;
  endpointFingerprint: string;
  userAgentLabel: string | null;
  categories: OperationalNotificationEventType[];
  status: 'active' | 'revoked' | 'expired';
  lastSeenAt: string;
  lastDeliveredAt: string | null;
  createdAt: string;
}

export const updateWebPushSubscriptionCategoriesSchema = z
  .object({
    categories: z.array(operationalNotificationEventTypeSchema).min(1).max(18),
  })
  .strict();

export type UpdateWebPushSubscriptionCategoriesInput = z.infer<typeof updateWebPushSubscriptionCategoriesSchema>;

/** Lock-screen-safe generic payload; never carries PII, tokens or financial figures. */
export interface GenericWebPushPayload {
  title: string;
  body: string;
  eventType: OperationalNotificationEventType;
  targetPath: string;
  tag: string;
}
