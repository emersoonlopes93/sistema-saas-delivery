import { z } from 'zod';
import { orderOperationalStatusSchema } from './orders.js';
import { paymentMethodSchema } from './payments.js';

const uuid = z.string().uuid();
const cents = z.number().int().min(0).max(100_000_000);

export const INTEGRATION_PROVIDERS = ['99food', 'ifood', 'pix_gateway', 'escpos_printer'] as const;
export const integrationProviderSchema = z.enum(INTEGRATION_PROVIDERS);
export type IntegrationProvider = z.infer<typeof integrationProviderSchema>;

export const INTEGRATION_CONNECTION_STATUSES = [
  'not_configured',
  'awaiting_authorization',
  'connected',
  'error',
  'disconnected',
] as const;
export const integrationConnectionStatusSchema = z.enum(INTEGRATION_CONNECTION_STATUSES);
export type IntegrationConnectionStatus = z.infer<typeof integrationConnectionStatusSchema>;

export const INTEGRATION_ENVIRONMENTS = ['sandbox', 'production'] as const;
export const integrationEnvironmentSchema = z.enum(INTEGRATION_ENVIRONMENTS);
export type IntegrationEnvironment = z.infer<typeof integrationEnvironmentSchema>;

export const INTEGRATION_OPERATION_MODES = ['sandbox_simulation', 'live_api'] as const;
export const integrationOperationModeSchema = z.enum(INTEGRATION_OPERATION_MODES);
export type IntegrationOperationMode = z.infer<typeof integrationOperationModeSchema>;

export const INTEGRATION_EVENT_STATUSES = [
  'received',
  'processed',
  'duplicate_ignored',
  'out_of_order_ignored',
  'unmapped_pending',
  'failed',
] as const;
export const integrationEventStatusSchema = z.enum(INTEGRATION_EVENT_STATUSES);
export type IntegrationEventStatus = z.infer<typeof integrationEventStatusSchema>;

export const INTEGRATION_SYNC_JOB_STATUSES = [
  'pending',
  'processing',
  'completed',
  'failed',
  'dead_letter',
  'skipped',
] as const;
export const integrationSyncJobStatusSchema = z.enum(INTEGRATION_SYNC_JOB_STATUSES);
export type IntegrationSyncJobStatus = z.infer<typeof integrationSyncJobStatusSchema>;

export const NINE9FOOD_PAYMENT_TYPES = [
  'platform_online',
  'store_cash',
  'store_pos_card',
  'unknown',
] as const;
export const nine9FoodPaymentTypeSchema = z.enum(NINE9FOOD_PAYMENT_TYPES);
export type Nine9FoodPaymentType = z.infer<typeof nine9FoodPaymentTypeSchema>;

export const upsert99FoodConnectionSchema = z
  .object({
    enabled: z.boolean().default(true),
    environment: integrationEnvironmentSchema.default('sandbox'),
    mode: integrationOperationModeSchema.default('sandbox_simulation'),
    externalStoreId: z.string().trim().min(2).max(120).optional(),
    externalStoreName: z.string().trim().min(2).max(160).optional(),
    clientId: z.string().trim().min(2).max(160).optional(),
    clientSecret: z.string().trim().min(4).max(255).optional(),
    webhookSecret: z.string().trim().min(8).max(255).optional(),
    autoAcceptOrders: z.boolean().default(false),
    pollingEnabled: z.boolean().default(true),
    syncMenuAvailability: z.boolean().default(true),
    defaultDeliveryFeeCents: cents.default(0),
    providerFeeRateBps: z.number().int().min(0).max(5000).default(1200),
    markAuthorized: z.boolean().optional(),
  })
  .strict();
export type Upsert99FoodConnectionInput = z.infer<typeof upsert99FoodConnectionSchema>;

export const start99FoodAuthorizationSchema = z
  .object({
    environment: integrationEnvironmentSchema.default('sandbox'),
  })
  .strict();
export type Start99FoodAuthorizationInput = z.infer<typeof start99FoodAuthorizationSchema>;

export const verify99FoodAuthorizationSchema = z
  .object({
    state: z.string().trim().min(8).max(160),
    simulatedOutcome: z
      .enum(['single_shop', 'multiple_shops', 'denied', 'expired', 'api_error'])
      .optional(),
    simulatedCandidates: z
      .array(
        z.object({
          shopId: z.string().trim().min(1).max(120),
          shopName: z.string().trim().min(1).max(160).nullable().optional(),
        }),
      )
      .max(20)
      .optional(),
  })
  .strict();
export type Verify99FoodAuthorizationInput = z.infer<typeof verify99FoodAuthorizationSchema>;

export const bind99FoodShopSchema = z
  .object({
    shopId: z.string().trim().min(1).max(120),
    shopName: z.string().trim().min(1).max(160).nullable().optional(),
    state: z.string().trim().min(8).max(160),
  })
  .strict();
export type Bind99FoodShopInput = z.infer<typeof bind99FoodShopSchema>;

export const update99FoodOperationalSettingsSchema = z
  .object({
    autoAcceptOrders: z.boolean().optional(),
    syncMenuAvailability: z.boolean().optional(),
    externalStoreId: z.string().trim().min(2).max(120).optional(),
    externalStoreName: z.string().trim().min(2).max(160).optional(),
  })
  .strict();
export type Update99FoodOperationalSettingsInput = z.infer<typeof update99FoodOperationalSettingsSchema>;

export const upsertIntegrationProductMappingSchema = z
  .object({
    provider: integrationProviderSchema.default('99food'),
    externalProductId: z.string().trim().min(1).max(120),
    externalProductName: z.string().trim().min(1).max(180),
    externalVariantId: z.string().trim().min(1).max(120).nullable().optional(),
    externalVariantName: z.string().trim().max(180).nullable().optional(),
    externalModifierOptionId: z.string().trim().min(1).max(120).nullable().optional(),
    externalModifierName: z.string().trim().max(180).nullable().optional(),
    productId: uuid,
    variantId: uuid,
    modifierOptionId: uuid.nullable().optional(),
    active: z.boolean().default(true),
  })
  .strict();
export type UpsertIntegrationProductMappingInput = z.infer<typeof upsertIntegrationProductMappingSchema>;

export const trigger99FoodPollSchema = z
  .object({
    events: z
      .array(
        z
          .object({
            eventId: z.string().trim().min(1).max(120),
            eventType: z.enum([
              'ORDER_CREATED',
              'ORDER_CONFIRMED',
              'ORDER_PREPARING',
              'ORDER_READY',
              'ORDER_DISPATCHED',
              'ORDER_DELIVERED',
              'ORDER_CANCELLED',
              'STORE_AVAILABILITY_CHECK',
            ]),
            occurredAt: z.string().datetime().optional(),
            order: z
              .object({
                externalOrderId: z.string().trim().min(1).max(120),
                displayId: z.string().trim().min(1).max(40).optional(),
                fulfillmentType: z.enum(['delivery', 'pickup']).default('delivery'),
                deliveryOwnership: z.enum(['marketplace', 'merchant', 'unknown', 'platform']).optional(),
                paymentType: nine9FoodPaymentTypeSchema.default('platform_online'),
                paymentMethod: paymentMethodSchema.default('pix'),
                customerName: z.string().trim().min(1).max(140).default('Cliente 99Food'),
                customerPhone: z.string().trim().max(30).nullable().optional(),
                deliveryAddressText: z.string().trim().max(300).nullable().optional(),
                notes: z.string().trim().max(500).nullable().optional(),
                subtotalCents: cents,
                deliveryFeeCents: cents.default(0),
                discountCents: cents.default(0),
                totalCents: cents,
                platformFeeCents: cents.default(0),
                cancellationReason: z.string().trim().max(300).optional(),
                items: z
                  .array(
                    z
                      .object({
                        externalProductId: z.string().trim().max(120).nullable().optional(),
                        externalVariantId: z.string().trim().max(120).nullable().optional(),
                        externalCode: z.string().trim().max(120).nullable().optional(),
                        sku: z.string().trim().max(120).nullable().optional(),
                        name: z.string().trim().min(1).max(180),
                        variantName: z.string().trim().max(140).nullable().optional(),
                        quantity: z.number().int().min(1).max(50),
                        unitPriceCents: cents,
                        totalCents: cents,
                        notes: z.string().trim().max(300).nullable().optional(),
                        modifiers: z
                          .array(
                            z.object({
                              externalModifierOptionId: z.string().trim().max(120).nullable().optional(),
                              externalCode: z.string().trim().max(120).nullable().optional(),
                              sku: z.string().trim().max(120).nullable().optional(),
                              name: z.string().trim().min(1).max(140),
                              quantity: z.number().int().min(1).max(50).default(1),
                              unitPriceCents: cents.default(0),
                            }),
                          )
                          .max(30)
                          .default([]),
                      })
                      .strict(),
                  )
                  .min(1)
                  .max(50),
              })
              .optional(),
          })
          .strict(),
      )
      .max(50)
      .optional(),
  })
  .strict();
export type Trigger99FoodPollInput = z.infer<typeof trigger99FoodPollSchema>;

export const simulate99FoodOrderSchema = z
  .object({
    externalOrderId: z.string().trim().min(3).max(120).optional(),
    displayId: z.string().trim().min(2).max(40).optional(),
    fulfillmentType: z.enum(['delivery', 'pickup']).default('delivery'),
    paymentType: nine9FoodPaymentTypeSchema.default('platform_online'),
    customerName: z.string().trim().min(2).max(120).default('Cliente 99Food Simulado'),
    customerPhone: z.string().trim().max(30).nullable().optional(),
    deliveryAddressText: z.string().trim().max(300).optional(),
    notes: z.string().trim().max(400).optional(),
    includeUnmappedItem: z.boolean().default(false),
    autoAccept: z.boolean().optional(),
  })
  .strict();
export type Simulate99FoodOrderInput = z.infer<typeof simulate99FoodOrderSchema>;

export const nine9FoodWebhookPayloadSchema = z
  .object({
    eventId: z.string().trim().min(1).max(120),
    eventType: z.enum([
      'ORDER_CREATED',
      'ORDER_CONFIRMED',
      'ORDER_PREPARING',
      'ORDER_READY',
      'ORDER_DISPATCHED',
      'ORDER_DELIVERED',
      'ORDER_CANCELLED',
      'STORE_AVAILABILITY_CHECK',
    ]),
    externalStoreId: z.string().trim().min(1).max(120),
    occurredAt: z.string().optional(),
    order: z
      .object({
        externalOrderId: z.string().trim().min(1).max(120),
        displayId: z.string().trim().max(40).optional(),
        fulfillmentType: z.enum(['delivery', 'pickup']).default('delivery'),
        deliveryOwnership: z.enum(['marketplace', 'merchant', 'unknown', 'platform']).optional(),
        paymentType: nine9FoodPaymentTypeSchema.default('platform_online'),
        paymentMethod: paymentMethodSchema.default('pix'),
        customerName: z.string().trim().min(1).max(140).default('Cliente 99Food'),
        customerPhone: z.string().trim().max(30).nullable().optional(),
        deliveryAddressText: z.string().trim().max(300).nullable().optional(),
        notes: z.string().trim().max(500).nullable().optional(),
        subtotalCents: cents,
        deliveryFeeCents: cents.default(0),
        discountCents: cents.default(0),
        totalCents: cents,
        platformFeeCents: cents.default(0),
        cancellationReason: z.string().trim().max(300).optional(),
        items: z
          .array(
            z.object({
              externalProductId: z.string().trim().max(120).nullable().optional(),
              externalVariantId: z.string().trim().max(120).nullable().optional(),
              externalCode: z.string().trim().max(120).nullable().optional(),
              sku: z.string().trim().max(120).nullable().optional(),
              name: z.string().trim().min(1).max(180),
              variantName: z.string().trim().max(140).nullable().optional(),
              quantity: z.number().int().min(1).max(50),
              unitPriceCents: cents,
              totalCents: cents,
              notes: z.string().trim().max(300).nullable().optional(),
              modifiers: z
                .array(
                  z.object({
                    externalModifierOptionId: z.string().trim().max(120).nullable().optional(),
                    externalCode: z.string().trim().max(120).nullable().optional(),
                    sku: z.string().trim().max(120).nullable().optional(),
                    name: z.string().trim().min(1).max(140),
                    quantity: z.number().int().min(1).max(50).default(1),
                    unitPriceCents: cents.default(0),
                  }),
                )
                .default([]),
            }),
          )
          .min(1),
      })
      .optional(),
  })
  .passthrough();

export const integrationEventsQuerySchema = z.object({
  provider: integrationProviderSchema.optional(),
  status: integrationEventStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).default(0),
});

export const integrationMappingsQuerySchema = z.object({
  provider: integrationProviderSchema.default('99food'),
  activeOnly: z.coerce.boolean().optional(),
  search: z.string().trim().max(100).optional(),
});

export const resolveUnmappedOrderItemSchema = z
  .object({
    orderItemId: uuid,
    productId: uuid,
    variantId: uuid,
    saveMapping: z.boolean().default(true),
    updateVariantSku: z.boolean().default(false),
  })
  .strict();
export type ResolveUnmappedOrderItemInput = z.infer<typeof resolveUnmappedOrderItemSchema>;

export interface UnmappedOrderItemRecord {
  orderItemId: string;
  orderId: string;
  orderNumber: number;
  provider: IntegrationProvider;
  externalOrderId: string | null;
  externalDisplayId: string | null;
  externalItemId: string | null;
  productName: string;
  variantName: string;
  quantity: number;
  unitPriceCents: number;
  totalCents: number;
  createdAt: string;
}

export const syncAvailabilitySchema = z
  .object({
    storeOpen: z.boolean(),
    reason: z.string().trim().max(250).optional(),
  })
  .strict();

export interface IntegrationConnectionSummary {
  id: string;
  provider: IntegrationProvider;
  priorityOrder: number;
  label: string;
  availableInMvp10: boolean;
  status: IntegrationConnectionStatus;
  environment: IntegrationEnvironment;
  mode: IntegrationOperationMode;
  enabled: boolean;
  externalStoreId: string | null;
  externalStoreName: string | null;
  clientIdPreview: string | null;
  hasClientSecret: boolean;
  hasWebhookSecret: boolean;
  hasOAuthToken: boolean;
  tokenExpiresAt: string | null;
  webhookUrl: string | null;
  autoAcceptOrders: boolean;
  pollingEnabled: boolean;
  syncMenuAvailability: boolean;
  defaultDeliveryFeeCents: number;
  providerFeeRateBps: number;
  lastSyncAt: string | null;
  lastError: string | null;
  updatedAt: string | null;
  sandboxEndpointConfigured?: boolean;
}

export interface IntegrationsOverviewResponse {
  priorityOrder: Array<{
    rank: number;
    provider: IntegrationProvider;
    name: string;
    description: string;
    status: 'active_priority' | 'planned_roadmap';
    connectionStatus: IntegrationConnectionStatus;
    mode: IntegrationOperationMode | null;
  }>;
  nine9Food: IntegrationConnectionSummary;
  metrics: {
    totalExternalOrders: number;
    ordersLast24h: number;
    unmappedOrdersCount: number;
    mappedProductsCount: number;
    pendingSyncJobsCount: number;
    failedSyncJobsCount: number;
    failedEventsCount: number;
  };
  officialPrerequisites: string[];
}

export interface Nine9FoodAuthorizedShopCandidate {
  shopId: string;
  shopName: string | null;
}

export interface Start99FoodAuthorizationResponse {
  connection: IntegrationConnectionSummary;
  authorizationUrl: string;
  state: string;
  expiresAt: string;
  simulated: boolean;
}

export interface Verify99FoodAuthorizationResponse {
  authorized: boolean;
  state: 'CONNECTED' | 'AUTHORIZED_SHOP_SELECTION_REQUIRED' | 'AWAITING_AUTHORIZATION';
  requiresShopIdConfirmation?: boolean;
  candidates: Nine9FoodAuthorizedShopCandidate[];
  connection: IntegrationConnectionSummary;
  message: string;
  simulated?: boolean;
}

export interface IntegrationMappingRecord {
  id: string;
  provider: IntegrationProvider;
  externalProductId: string;
  externalProductName: string;
  externalVariantId: string | null;
  externalVariantName: string | null;
  externalModifierOptionId: string | null;
  externalModifierName: string | null;
  productId: string;
  productName: string | null;
  variantId: string;
  variantName: string | null;
  modifierOptionId: string | null;
  modifierOptionName: string | null;
  active: boolean;
  updatedAt: string;
}

export interface IntegrationEventRecord {
  id: string;
  provider: IntegrationProvider;
  externalEventId: string;
  externalOrderId: string | null;
  eventType: string;
  sourceChannel: 'webhook' | 'polling' | 'simulation';
  status: IntegrationEventStatus;
  orderId: string | null;
  orderNumber: number | null;
  attemptCount: number;
  errorMessage: string | null;
  occurredAt: string;
  processedAt: string | null;
  createdAt: string;
}

export interface IntegrationSyncJobRecord {
  id: string;
  provider: IntegrationProvider;
  orderId: string | null;
  orderNumber: number | null;
  externalOrderId: string | null;
  jobType: 'status_sync' | 'store_availability' | 'event_ack';
  targetExternalStatus: string | null;
  internalStatus: z.infer<typeof orderOperationalStatusSchema> | null;
  status: IntegrationSyncJobStatus;
  attemptCount: number;
  maxAttempts: number;
  lastError: string | null;
  nextRetryAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export const NINE9FOOD_ALLOWED_STATUS_MAP: Record<
  z.infer<typeof orderOperationalStatusSchema>,
  string | null
> = {
  pending: null,
  accepted: 'confirm',
  preparing: 'preparing',
  ready: 'readyForPickup',
  dispatched: 'dispatch',
  delivered: 'delivered',
  canceled: 'cancel',
};

