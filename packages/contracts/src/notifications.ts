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

export const ALERT_DELIVERY_MODES = [
  'sound_and_voice',
  'sound_only',
  'voice_only',
  'silent',
  'off',
] as const;

export const alertDeliveryModeSchema = z.enum(ALERT_DELIVERY_MODES);
export type AlertDeliveryMode = z.infer<typeof alertDeliveryModeSchema>;

export const ALERT_DELIVERY_MODE_LABELS: Record<AlertDeliveryMode, string> = {
  sound_and_voice: 'Som + voz',
  sound_only: 'Somente som',
  voice_only: 'Somente voz',
  silent: 'Notificação silenciosa',
  off: 'Desativado',
};

export interface AlertEventBehavior {
  mode: AlertDeliveryMode;
  enabled: boolean;
  visual: boolean;
  sound: boolean;
  voice: boolean;
}

export interface AlertEventGroup {
  id: string;
  label: string;
  description: string;
  events: readonly OperationalNotificationEventType[];
  moduleKey: OperationalNotificationModule | 'deliveries';
  recommendedDefault?: AlertDeliveryMode;
}

export const ALERT_EVENT_GROUPS: readonly AlertEventGroup[] = [
  {
    id: 'new_orders',
    label: 'Novos pedidos',
    description: 'Quando um pedido chega na loja.',
    events: ['order.created'],
    moduleKey: 'orders',
    recommendedDefault: 'sound_and_voice',
  },
  {
    id: 'acceptance_pending',
    label: 'Aguardando aceite',
    description: 'Pedidos que passaram do limite sem confirmação.',
    events: ['order.acceptance_delayed'],
    moduleKey: 'orders',
  },
  {
    id: 'prep_delays',
    label: 'Atrasos no preparo e retirada',
    description: 'Preparo atrasado ou entregador aguardando retirada.',
    events: ['order.preparation_delayed', 'courier.waiting_pickup_delayed'],
    moduleKey: 'orders',
  },
  {
    id: 'order_ready',
    label: 'Pedidos prontos',
    description: 'Quando o pedido fica pronto para retirada ou entrega.',
    events: ['order.ready'],
    moduleKey: 'orders',
  },
  {
    id: 'courier_arrived',
    label: 'Chegada do entregador',
    description: 'Aviso quando o entregador chega à loja.',
    events: ['courier.arrived_at_store'],
    moduleKey: 'orders',
  },
  {
    id: 'order_canceled',
    label: 'Cancelamentos',
    description: 'Pedidos cancelados pela loja, cliente ou plataforma.',
    events: ['order.canceled'],
    moduleKey: 'orders',
  },
  {
    id: 'deliveries',
    label: 'Entregas',
    description: 'Atualizações e atribuições de corridas.',
    events: ['delivery.assigned', 'delivery.unassigned'],
    moduleKey: 'deliveries',
  },
  {
    id: 'integrations',
    label: 'Problemas de integração',
    description: 'Instabilidade ou recuperação de canais externos.',
    events: ['integration.degraded', 'integration.recovered'],
    moduleKey: 'integrations',
  },
  {
    id: 'printing',
    label: 'Impressão',
    description: 'Falhas no envio de comandas para impressoras.',
    events: ['printing.job_failed'],
    moduleKey: 'printing',
  },
  {
    id: 'inventory',
    label: 'Estoque e produção',
    description: 'Insumos baixos, zerados ou necessidade de produção.',
    events: [
      'inventory.low_stock',
      'inventory.out_of_stock',
      'inventory.negative_stock',
      'inventory.production_needed',
    ],
    moduleKey: 'inventory',
  },
  {
    id: 'pricing',
    label: 'Margem e precificação',
    description: 'Alertas de margem abaixo da meta ou contribuição negativa.',
    events: ['pricing.margin_below_target', 'pricing.negative_contribution'],
    moduleKey: 'pricing',
  },
];

export const MERCHANT_NATIVE_PUSH_CATEGORIES: readonly OperationalNotificationEventType[] = [
  'order.created',
  'order.canceled',
  'order.ready',
  'courier.arrived_at_store',
  'integration.degraded',
  'integration.recovered',
  'order.acceptance_delayed',
  'order.preparation_delayed',
  'courier.waiting_pickup_delayed',
  'printing.job_failed',
  'inventory.low_stock',
  'inventory.out_of_stock',
  'inventory.negative_stock',
  'inventory.production_needed',
  'pricing.margin_below_target',
  'pricing.negative_contribution',
];

export const LEGACY_NATIVE_PUSH_CORE_CATEGORIES: readonly OperationalNotificationEventType[] = [
  'order.created',
  'order.canceled',
  'order.ready',
  'courier.arrived_at_store',
  'integration.degraded',
  'integration.recovered',
];

export const alertEventModesSchema = z
  .object({
    'order.created': alertDeliveryModeSchema.optional(),
    'order.canceled': alertDeliveryModeSchema.optional(),
    'order.ready': alertDeliveryModeSchema.optional(),
    'courier.arrived_at_store': alertDeliveryModeSchema.optional(),
    'integration.degraded': alertDeliveryModeSchema.optional(),
    'integration.recovered': alertDeliveryModeSchema.optional(),
    'inventory.low_stock': alertDeliveryModeSchema.optional(),
    'inventory.out_of_stock': alertDeliveryModeSchema.optional(),
    'inventory.negative_stock': alertDeliveryModeSchema.optional(),
    'inventory.production_needed': alertDeliveryModeSchema.optional(),
    'order.acceptance_delayed': alertDeliveryModeSchema.optional(),
    'order.preparation_delayed': alertDeliveryModeSchema.optional(),
    'courier.waiting_pickup_delayed': alertDeliveryModeSchema.optional(),
    'printing.job_failed': alertDeliveryModeSchema.optional(),
    'pricing.margin_below_target': alertDeliveryModeSchema.optional(),
    'pricing.negative_contribution': alertDeliveryModeSchema.optional(),
    'delivery.assigned': alertDeliveryModeSchema.optional(),
    'delivery.unassigned': alertDeliveryModeSchema.optional(),
  })
  .strict();
export type AlertEventModes = z.infer<typeof alertEventModesSchema>;

const LEGACY_CATEGORY_PREF_KEY: Partial<
  Record<OperationalNotificationEventType, keyof Omit<UserOperationalAlertPreferences, 'eventModes'>>
> = {
  'order.created': 'newOrderSoundEnabled',
  'order.canceled': 'orderCanceledSoundEnabled',
  'order.ready': 'orderReadySoundEnabled',
  'order.acceptance_delayed': 'orderDelaySoundEnabled',
  'order.preparation_delayed': 'orderDelaySoundEnabled',
  'courier.arrived_at_store': 'courierArrivedSoundEnabled',
  'courier.waiting_pickup_delayed': 'orderDelaySoundEnabled',
  'integration.degraded': 'integrationDegradedSoundEnabled',
  'integration.recovered': 'integrationDegradedSoundEnabled',
  'inventory.low_stock': 'inventorySoundEnabled',
  'inventory.out_of_stock': 'inventorySoundEnabled',
  'inventory.negative_stock': 'inventorySoundEnabled',
  'inventory.production_needed': 'inventorySoundEnabled',
  'printing.job_failed': 'printingFailedSoundEnabled',
  'pricing.margin_below_target': 'pricingSoundEnabled',
  'pricing.negative_contribution': 'pricingSoundEnabled',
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
    eventModes: alertEventModesSchema.optional(),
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
    eventModes: alertEventModesSchema.optional(),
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

/**
 * Resolve comportamento independente por evento (som, voz, visual, elegibilidade).
 * - Se `eventModes[eventType]` existir, tem precedência total (ex.: `voice_only` NÃO é bloqueado por `soundEnabled=false`).
 * - Caso contrário, deriva retrocompatibilidade fiel das flags legadas sem sobrescrever preferências salvas.
 */
export function resolveEventAlertBehavior(
  eventType: OperationalNotificationEventType,
  prefs: UserOperationalAlertPreferences,
): AlertEventBehavior {
  const explicit = prefs.eventModes?.[eventType];
  if (explicit) {
    switch (explicit) {
      case 'sound_and_voice':
        return { mode: explicit, enabled: true, visual: true, sound: true, voice: true };
      case 'sound_only':
        return { mode: explicit, enabled: true, visual: true, sound: true, voice: false };
      case 'voice_only':
        return { mode: explicit, enabled: true, visual: true, sound: false, voice: true };
      case 'silent':
        return { mode: explicit, enabled: true, visual: true, sound: false, voice: false };
      case 'off':
        return { mode: explicit, enabled: false, visual: false, sound: false, voice: false };
    }
  }

  const legacyKey = LEGACY_CATEGORY_PREF_KEY[eventType];
  const categoryAllowed = legacyKey ? prefs[legacyKey] !== false : true;
  if (!categoryAllowed) {
    return { mode: 'off', enabled: false, visual: false, sound: false, voice: false };
  }
  const sound = Boolean(prefs.soundEnabled);
  const voice = Boolean(prefs.voiceEnabled);
  const mode: AlertDeliveryMode =
    sound && voice ? 'sound_and_voice' : sound ? 'sound_only' : voice ? 'voice_only' : 'silent';
  return { mode, enabled: true, visual: true, sound, voice };
}

export function getEffectiveEventAlertMode(
  eventType: OperationalNotificationEventType,
  prefs: UserOperationalAlertPreferences,
): AlertDeliveryMode {
  return resolveEventAlertBehavior(eventType, prefs).mode;
}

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

export type NotificationPaymentCondition = 'online_paid' | 'cod' | 'unknown';

export function normalizeNotificationPaymentCondition(
  raw: unknown,
): NotificationPaymentCondition {
  return raw === 'online_paid' || raw === 'cod' ? raw : 'unknown';
}

/**
 * Deriva de forma autoritativa a condição de pagamento para roteamento de voz operacional.
 * Nunca infere pagamento online por origem de marketplace ou método isolado:
 * - online_paid: somente quando o pagamento está efetivamente confirmado/pago online.
 * - cod: quando há cobrança na entrega/retirada confirmada (mount_to_collect_cents > 0,
 *   ou pagamento pendente em dinheiro/cartão/offline).
 * - unknown: qualquer estado ambíguo, parcial ou ausente.
 */
export function deriveNotificationPaymentCondition(input: {
  paymentStatus?: string | null;
  paymentMethod?: string | null;
  externalPaymentType?: string | null;
  externalPaymentStatus?: string | null;
  collectionResponsibility?: string | null;
  amountToCollectCents?: number | null;
  /** Somente verdadeiro quando há evidência autoritativa de gateway online confirmado (ex.: Pix gateway pago). */
  onlinePaymentConfirmed?: boolean | null;
}): NotificationPaymentCondition {
  const payStatus = String(input.paymentStatus ?? '').trim().toLowerCase();
  const extType = String(input.externalPaymentType ?? '').trim().toLowerCase();
  const extStatus = String(input.externalPaymentStatus ?? '').trim().toLowerCase();
  const payMethod = String(input.paymentMethod ?? '').trim().toLowerCase();
  const collection = String(input.collectionResponsibility ?? '').trim().toLowerCase();
  const toCollect = input.amountToCollectCents;
  const hasAmountToCollect = typeof toCollect === 'number' && Number.isFinite(toCollect) && toCollect > 0;

  // Estorno, cancelamento ou falha nunca autorizam anúncio de pagamento online.
  if (payStatus === 'canceled' || payStatus === 'refunded' || payStatus === 'failed') {
    return 'unknown';
  }

  // Pagamento online de marketplace: exige enum real do domínio (platform_online + paid) coerente e sem cobrança.
  if (extType === 'platform_online') {
    const hasContradiction =
      hasAmountToCollect ||
      collection === 'merchant' ||
      collection === 'courier' ||
      extStatus === 'pending' ||
      payStatus === 'pending';
    if (hasContradiction) return 'unknown';
    if (extStatus === 'paid' && (payStatus === '' || payStatus === 'paid')) {
      return 'online_paid';
    }
    return 'unknown';
  }

  // Cobrança presencial/manual em marketplace (store_cash / store_pos_card).
  if (extType === 'store_cash' || extType === 'store_pos_card') {
    if (payStatus === 'pending' || extStatus === 'pending' || hasAmountToCollect) {
      return 'cod';
    }
    // Pago presencialmente ou estado ambíguo nunca autoriza áudio de pagamento online.
    return 'unknown';
  }

  // Valor explícito a cobrar na entrega/retirada.
  if (hasAmountToCollect) {
    return 'cod';
  }

  // Pedido próprio pendente em dinheiro/cartão/cobrança local.
  if (
    payStatus === 'pending' &&
    (payMethod === 'cash' || payMethod === 'card' || collection === 'courier' || collection === 'merchant')
  ) {
    return 'cod';
  }

  // Pedido próprio só é online_paid com evidência autoritativa de pagamento efetivamente online.
  if (
    input.onlinePaymentConfirmed === true &&
    payStatus === 'paid' &&
    extType === '' &&
    collection !== 'merchant' &&
    collection !== 'courier'
  ) {
    return 'online_paid';
  }

  return 'unknown';
}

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
  paymentCondition?: NotificationPaymentCondition | null;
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
