import { whatsappConsentSchema } from './transactional-whatsapp.js';
import { z } from 'zod';
import { checkoutComboItemSchema } from './combos.js';
import { checkoutPizzaItemSchema } from './pizzas.js';
import { checkoutConversionContextSchema } from './conversion.js';

const uuid = z.string().uuid();
const cents = z.number().int().min(0).max(100_000_000);
const phone = z.string().trim().min(8).max(30).regex(/^[0-9+()\-\s]+$/);

export const brazilianCepSchema = z
  .string()
  .trim()
  .regex(/^\d{5}-?\d{3}$/, 'CEP brasileiro inválido')
  .transform((val) => val.replace(/\D/g, ''));

export const structuredDeliveryAddressSchema = z
  .object({
    zipCode: brazilianCepSchema,
    street: z
      .string()
      .trim()
      .min(2)
      .max(160)
      .refine((val) => /[A-Za-zÀ-ÖØ-öø-ÿ]/.test(val), {
        message: 'Logradouro deve conter nome válido (CEP isolado não é aceito)',
      }),
    number: z
      .string()
      .trim()
      .min(1)
      .max(30)
      .refine((val) => /^(?:s\/n|sn|[0-9]+[A-Za-z0-9\-\/\s]*)$/i.test(val), {
        message: 'Número do endereço inválido',
      }),
    complement: z.string().trim().max(100).optional(),
    neighborhood: z.string().trim().min(2).max(100),
    city: z.string().trim().min(2).max(100),
    state: z
      .string()
      .trim()
      .regex(/^[A-Za-z]{2}$/, 'UF inválida')
      .transform((val) => val.toUpperCase())
      .optional(),
    reference: z.string().trim().max(250).optional(),
  })
  .strict();
export type StructuredDeliveryAddress = z.infer<typeof structuredDeliveryAddressSchema>;

export const confirmedCoordinatesSchema = z
  .object({
    longitude: z.number().finite().min(-180).max(180),
    latitude: z.number().finite().min(-90).max(90),
  })
  .strict();
export type ConfirmedCoordinates = z.infer<typeof confirmedCoordinatesSchema>;

export const GEOAPIFY_ATTRIBUTION_TEXT =
  'Powered by Geoapify · © OpenStreetMap contributors' as const;

export const deliveryAddressAutocompleteQuerySchema = z
  .object({
    text: z
      .string()
      .trim()
      .min(3, 'Digite ao menos 3 caracteres para buscar o endereço')
      .max(160),
    zipCode: brazilianCepSchema.optional(),
    city: z.string().trim().min(2).max(100).optional(),
    state: z
      .string()
      .trim()
      .regex(/^[A-Za-z]{2}$/, 'UF inválida')
      .transform((val) => val.toUpperCase())
      .optional(),
  })
  .strict();
export type DeliveryAddressAutocompleteQuery = z.infer<
  typeof deliveryAddressAutocompleteQuerySchema
>;

export const deliveryAddressSuggestionSchema = z
  .object({
    suggestionId: z.string().trim().min(1).max(160),
    label: z.string().trim().min(1).max(300),
    zipCode: z
      .string()
      .regex(/^\d{8}$/)
      .nullable(),
    street: z.string().trim().min(1).max(160).nullable(),
    number: z.string().trim().min(1).max(30).nullable(),
    neighborhood: z.string().trim().min(1).max(100).nullable(),
    city: z.string().trim().min(1).max(100).nullable(),
    state: z
      .string()
      .regex(/^[A-Z]{2}$/)
      .nullable(),
    resultType: z.enum([
      'building',
      'amenity',
      'street',
      'postcode',
      'district',
      'suburb',
      'city',
      'unknown',
    ]),
    confidence: z.number().min(0).max(1),
    precision: z.enum([
      'rooftop',
      'range_interpolated',
      'geometric_center',
      'approximate',
    ]),
    isConfirmableBuildingLevel: z.boolean(),
  })
  .strict();
export type DeliveryAddressSuggestion = z.infer<
  typeof deliveryAddressSuggestionSchema
>;

export const deliveryAddressAutocompleteResponseSchema = z
  .object({
    suggestions: z.array(deliveryAddressSuggestionSchema).max(10),
    attribution: z.string().min(1).max(160),
  })
  .strict();
export type DeliveryAddressAutocompleteResponse = z.infer<
  typeof deliveryAddressAutocompleteResponseSchema
>;

export const deliveryQuoteInputSchema = z
  .object({
    address: structuredDeliveryAddressSchema,
    confirmedLocation: confirmedCoordinatesSchema.optional(),
  })
  .strict();
export type DeliveryQuoteInput = z.infer<typeof deliveryQuoteInputSchema>;

export const deliveryQuoteResponseSchema = z.discriminatedUnion('decision', [
  z
    .object({
      quoteId: uuid,
      mode: z.enum(['LEGACY', 'SHADOW', 'GEOGRAPHIC']),
      decision: z.literal('allowed'),
      covered: z.literal(true),
      areaId: uuid,
      areaName: z.string().min(1),
      ruleKind: z.enum(['polygon', 'multipolygon', 'radius', 'distance_band']),
      ruleVersion: z.number().int().positive(),
      priority: z.number().int(),
      feeCents: cents,
      confirmedCoordinates: confirmedCoordinatesSchema,
      addressHash: z.string().regex(/^[0-9a-f]{64}$/),
      expiresAt: z.string(),
    })
    .strict(),
  z
    .object({
      quoteId: uuid,
      mode: z.enum(['LEGACY', 'SHADOW', 'GEOGRAPHIC']),
      decision: z.literal('excluded'),
      covered: z.literal(false),
      exclusionId: uuid,
      ruleVersion: z.number().int().positive(),
      confirmedCoordinates: confirmedCoordinatesSchema,
      addressHash: z.string().regex(/^[0-9a-f]{64}$/),
      expiresAt: z.string(),
    })
    .strict(),
  z
    .object({
      quoteId: uuid,
      mode: z.enum(['LEGACY', 'SHADOW', 'GEOGRAPHIC']),
      decision: z.literal('outside'),
      covered: z.literal(false),
      confirmedCoordinates: confirmedCoordinatesSchema,
      addressHash: z.string().regex(/^[0-9a-f]{64}$/),
      expiresAt: z.string(),
    })
    .strict(),
]);
export type DeliveryQuoteResponse = z.infer<typeof deliveryQuoteResponseSchema>;

export function normalizeDeliveryAddressForHash(address: {
  zipCode: string;
  street: string;
  number: string;
  complement?: string | undefined;
  neighborhood: string;
  city: string;
  state?: string | undefined;
}): Record<string, string> {
  const collapse = (v?: string) => (v ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  return {
    zipCode: (address.zipCode ?? '').replace(/\D/g, ''),
    street: collapse(address.street),
    number: collapse(address.number),
    complement: collapse(address.complement),
    neighborhood: collapse(address.neighborhood),
    city: collapse(address.city),
    state: collapse(address.state),
  };
}

export const checkoutSimpleItemSchema = z.object({
  itemKind: z.literal('simple').optional(),
  productId: uuid,
  variantId: uuid,
  quantity: z.number().int().min(1).max(50),
  selections: z.array(z.object({ optionId: uuid, quantity: z.number().int().min(1).max(100) }).strict()).max(100),
}).strict();

export const checkoutItemInputSchema = z.union([checkoutSimpleItemSchema, checkoutComboItemSchema, checkoutPizzaItemSchema]);
export type CheckoutItemInput = z.infer<typeof checkoutItemInputSchema>;

export const checkoutInputSchema = z.object({
  idempotencyKey: uuid,
  whatsappConsent: whatsappConsentSchema,
  expectedSubtotalCents: cents,
  expectedDeliveryFeeCents: cents.optional(),
  customer: z.object({ name: z.string().trim().min(2).max(160), phone }).strict(),
  fulfillmentType: z.enum(['delivery', 'pickup']),
  deliveryZoneId: uuid.optional(),
  deliveryQuoteId: uuid.optional(),
  deliveryAddress: z.object({
    zipCode: z.string().trim().min(3).max(20), street: z.string().trim().min(2).max(160),
    number: z.string().trim().min(1).max(30), complement: z.string().trim().max(100).optional(),
    neighborhood: z.string().trim().min(2).max(100), city: z.string().trim().min(2).max(100),
    state: z.string().trim().regex(/^[A-Za-z]{2}$/, 'UF inválida').transform((val) => val.toUpperCase()).optional(),
    reference: z.string().trim().max(250).optional(),
  }).strict().optional(),
  paymentMethod: z.enum(['cash', 'card', 'pix']),
  changeForCents: cents.optional(),
  couponCode: z.string().trim().min(3).max(32).optional(),
  notes: z.string().trim().max(1000).optional(),
  items: z.array(checkoutItemInputSchema).min(1).max(30),
  conversion: checkoutConversionContextSchema.optional(),
}).strict().superRefine((value, ctx) => {
  if (value.fulfillmentType === 'delivery' && (!value.deliveryAddress || (!value.deliveryZoneId && !value.deliveryQuoteId))) {
    ctx.addIssue({ code: 'custom', message: 'Entrega exige zona e endereço' });
  }
  if (value.fulfillmentType === 'delivery' && value.deliveryQuoteId && !value.deliveryZoneId && value.expectedDeliveryFeeCents === undefined) {
    ctx.addIssue({ code: 'custom', message: 'Confirmação geográfica exige confirmação da taxa de entrega cotada' });
  }
  if (value.fulfillmentType === 'pickup' && (value.deliveryZoneId || value.deliveryQuoteId || value.deliveryAddress || value.expectedDeliveryFeeCents !== undefined)) {
    ctx.addIssue({ code: 'custom', message: 'Retirada não usa endereço' });
  }
  if (value.paymentMethod !== 'cash' && value.changeForCents !== undefined) ctx.addIssue({ code: 'custom', message: 'Troco é exclusivo para dinheiro' });
});
export type CheckoutInput = z.infer<typeof checkoutInputSchema>;

const CHECKOUT_FIELD_LABELS: Record<string, string> = {
  'customer.name': 'Nome do cliente (mínimo 2 caracteres)',
  'customer.phone': 'Telefone válido (mínimo 8 dígitos)',
  deliveryZoneId: 'Região de entrega',
  deliveryQuoteId: 'Cotação de entrega',
  expectedDeliveryFeeCents: 'Taxa de entrega cotada',
  'deliveryAddress.zipCode': 'CEP do endereço',
  'deliveryAddress.street': 'Rua/logradouro',
  'deliveryAddress.number': 'Número do endereço',
  'deliveryAddress.neighborhood': 'Bairro',
  'deliveryAddress.city': 'Cidade',
  'deliveryAddress.state': 'UF (2 letras, ex.: SP)',
  changeForCents: 'Valor para troco',
  couponCode: 'Cupom promocional',
  notes: 'Observações',
  items: 'Itens do carrinho',
};

export function formatCheckoutZodError(error: z.ZodError): string {
  const first = error.issues[0];
  if (!first) return 'Dados de checkout inválidos. Revise os campos e tente novamente.';
  const path = first.path.join('.');
  const label = CHECKOUT_FIELD_LABELS[path];
  if (label) {
    return `Revise o campo "${label}": ${first.message}.`;
  }
  if (first.code === 'custom' && first.message) {
    return first.message;
  }
  return first.message || 'Dados de checkout inválidos. Revise os campos e tente novamente.';
}

export const ORDER_OPERATIONAL_STATUSES = [
  'pending',
  'accepted',
  'preparing',
  'ready',
  'dispatched',
  'delivered',
  'canceled',
] as const;

export const ACTIVE_ORDER_STATUSES = [
  'pending',
  'accepted',
  'preparing',
  'ready',
  'dispatched',
] as const;

export const ORDER_SOURCES = ['storefront', 'pos', '99food', 'ifood'] as const;
export const orderSourceSchema = z.enum(ORDER_SOURCES);
export type OrderSource = z.infer<typeof orderSourceSchema>;

export const MARKETPLACE_PROVIDER_LABELS: Record<string, string> = {
  '99food': '99Food',
  ifood: 'iFood',
  storefront: 'Cardápio Digital',
  pos: 'PDV',
};

export function getMarketplaceProviderLabel(provider?: string | null): string | null {
  if (!provider) return null;
  return MARKETPLACE_PROVIDER_LABELS[provider] ?? provider;
}

export const DELIVERY_OWNERSHIPS = ['merchant', 'marketplace', 'unknown'] as const;
export const deliveryOwnershipSchema = z.enum(DELIVERY_OWNERSHIPS);
export type DeliveryOwnership = z.infer<typeof deliveryOwnershipSchema>;

export const DELIVERY_OWNERSHIP_SOURCES = [
  'official_api',
  'webhook_event',
  'operator_manual',
  'legacy_inferred',
  'unavailable',
] as const;
export type DeliveryOwnershipSource = (typeof DELIVERY_OWNERSHIP_SOURCES)[number];

export interface DeliveryOwnershipEvidence {
  provider?: string | null;
  rawDeliveryType?: number | string | null;
  deliveredBy?: string | null;
  deliveryStatusCode?: string | null;
  detectedAt?: string | null;
  operatorNote?: string | null;
}

export const updateOrderDeliveryOwnershipSchema = z
  .object({
    deliveryOwnership: z.enum(['merchant', 'marketplace']),
    reason: z.string().trim().min(3, 'Informe o motivo com ao menos 3 caracteres').max(500).optional(),
  })
  .strict();
export type UpdateOrderDeliveryOwnershipInput = z.infer<typeof updateOrderDeliveryOwnershipSchema>;

export const EXTERNAL_COLLECTION_RESPONSIBILITIES = ['marketplace', 'merchant', 'unknown'] as const;
export type ExternalCollectionResponsibility =
  (typeof EXTERNAL_COLLECTION_RESPONSIBILITIES)[number];

export const EXTERNAL_PAYMENT_STATUSES = [
  'paid',
  'pending',
  'unknown',
  'refund_pending',
  'refunded',
  'canceled',
] as const;
export type ExternalPaymentStatus = (typeof EXTERNAL_PAYMENT_STATUSES)[number];

export const FINANCIAL_RECONCILIATION_STATUSES = [
  'pending_settlement',
  'estimated',
  'settled',
  'not_applicable',
  'refund_pending',
  'refunded',
  'canceled',
  'unknown',
] as const;
export type FinancialReconciliationStatus = (typeof FINANCIAL_RECONCILIATION_STATUSES)[number];

export interface OrderExternalFinancialSnapshot {
  provider: string;
  grossItemsCents: number;
  deliveryFeeCents: number;
  serviceFeeCents: number | null;
  totalDiscountCents: number;
  merchantFundedDiscountCents: number | null;
  platformFundedDiscountCents: number | null;
  customerPayableCents: number | null;
  customerPaidCents: number | null;
  amountToCollectCents: number | null;
  platformCommissionCents: number | null;
  expectedPayoutCents: number | null;
  confirmedPayoutCents: number | null;
  payChannelCode?: string | number | null;
  payTypeCode?: string | number | null;
  collectionResponsibility: ExternalCollectionResponsibility;
  externalPaymentStatus: ExternalPaymentStatus;
  reconciliationStatus: FinancialReconciliationStatus;
  commissionRateAvailable: boolean;
  notes?: string | null;
}

export const orderOperationalStatusSchema = z.enum(ORDER_OPERATIONAL_STATUSES);
export type OrderOperationalStatus = z.infer<typeof orderOperationalStatusSchema>;
export type OrderFulfillmentType = 'delivery' | 'pickup';

export function getNextOrderStatus(
  currentStatus: OrderOperationalStatus,
  fulfillmentType: OrderFulfillmentType,
): OrderOperationalStatus | null {
  if (currentStatus === 'pending') return 'accepted';
  if (currentStatus === 'accepted') return 'preparing';
  if (currentStatus === 'preparing') return 'ready';
  if (currentStatus === 'ready') return fulfillmentType === 'delivery' ? 'dispatched' : 'delivered';
  if (currentStatus === 'dispatched' && fulfillmentType === 'delivery') return 'delivered';
  return null;
}

export function isValidOrderTransition(
  currentStatus: OrderOperationalStatus,
  nextStatus: OrderOperationalStatus,
  fulfillmentType: OrderFulfillmentType,
): boolean {
  if (nextStatus === 'canceled') {
    return currentStatus === 'pending' || currentStatus === 'accepted';
  }
  return getNextOrderStatus(currentStatus, fulfillmentType) === nextStatus;
}

export const orderStatusTransitionSchema = z.object({
  expectedStatus: orderOperationalStatusSchema,
  nextStatus: orderOperationalStatusSchema,
  reason: z.string().trim().min(3).max(500).optional(),
}).strict().superRefine((value, ctx) => {
  if (value.nextStatus === 'canceled' && !value.reason) ctx.addIssue({ code: 'custom', message: 'Cancelamento exige justificativa' });
});
export type OrderStatusTransition = z.infer<typeof orderStatusTransitionSchema>;

export function isTerminalOrderStatus(status: OrderOperationalStatus | string): boolean {
  return status === 'delivered' || status === 'canceled';
}

export function sanitizeDriverPublicDisplayName(rawName?: string | null): string {
  const cleaned = typeof rawName === 'string' ? rawName.trim() : '';
  if (!cleaned || cleaned.includes('@')) {
    return 'Entregador da loja';
  }
  const tokens = cleaned
    .split(/\s+/)
    .map((part) => part.replace(/[^A-Za-zÀ-ÖØ-öø-ÿ0-9-]/g, ''))
    .filter(Boolean);
  const first = tokens[0];
  if (!first || first.length < 2) {
    return 'Entregador da loja';
  }
  return first.slice(0, 32);
}

export interface PublicOrderStatusHistoryItem {
  status: OrderOperationalStatus;
  previousStatus: OrderOperationalStatus | null;
  timestamp: string;
  reason: string | null;
}

export interface PublicOrderDeliveryInfo {
  driverAssigned: boolean;
  driverDisplayName: string | null;
  assignedAt: string | null;
  zoneName: string | null;
}

export interface PublicOrderTrackingItem {
  product_name: string;
  variant_name: string;
  quantity: number;
  total_cents: number;
  item_kind?: 'simple' | 'combo' | 'pizza';
  combo_version?: number | null;
  combo_components?: Array<{
    group_name: string;
    product_name: string;
    variant_name: string;
    modifiers: Array<{ option_name: string; quantity: number }>;
  }>;
  modifiers?: Array<{
    option_name: string;
    quantity: number;
  }>;
}

export interface PublicOrderTrackingResponse {
  publicToken: string;
  orderNumber: number;
  fulfillmentType: OrderFulfillmentType;
  subtotalCents: number;
  deliveryFeeCents: number;
  totalCents: number;
  paymentMethod: 'cash' | 'card' | 'pix';
  paymentStatus: 'pending' | 'paid' | 'canceled' | 'refunded';
  operationalStatus: OrderOperationalStatus;
  createdAt: string;
  updatedAt: string;
  storeName: string;
  storePhone?: string | null;
  items: PublicOrderTrackingItem[];
  delivery: PublicOrderDeliveryInfo | null;
  statusHistory: PublicOrderStatusHistoryItem[];
  /** MVP-22: posição aproximada do entregador, somente entrega própria despachada e trecho do próprio pedido. */
  deliveryLocation?: {
    latitude: number;
    longitude: number;
    capturedAt: string;
    ageSeconds: number;
    approximate: true;
  } | null;
  /** Pontos aproximados da loja e do próprio pedido, exclusivos ao trecho público ativo. */
  deliveryMap?: { store: {latitude:number;longitude:number} | null; destination: {latitude:number;longitude:number} | null } | null;
  /** ETA só com estimativa defensável de provedor de rotas autorizado; hoje sempre indisponível. */
  etaAvailable?: false;
}

export const DASHBOARD_PERIODS = ['today', '7d', '30d'] as const;
export type DashboardPeriod = (typeof DASHBOARD_PERIODS)[number];

export const dashboardQuerySchema = z.object({
  period: z.enum(DASHBOARD_PERIODS).default('7d'),
});

export interface DashboardDailyMetric {
  date: string;
  label: string;
  ordersCount: number;
  eligibleOrdersCount: number;
  eligibleTotalCents: number;
  canceledOrdersCount: number;
}

export interface CommercialDashboardResponse {
  period: DashboardPeriod;
  timezone: string;
  timezoneSource: 'store_settings' | 'default';
  rangeStart: string;
  rangeEnd: string;
  generatedAt: string;
  summary: {
    totalOrders: number;
    activeOrders: number;
    completedOrders: number;
    canceledOrders: number;
    eligibleOrders: number;
    eligibleTotalCents: number;
    averageTicketCents: number;
    canceledTotalCents: number;
  };
  fulfillment: {
    deliveryOrders: number;
    pickupOrders: number;
  };
  financial: {
    hasOnlinePaymentConfirmation: boolean;
    paidTotalCents: number;
    paidOrdersCount: number;
    pendingPaymentTotalCents: number;
    pendingPaymentOrdersCount: number;
    refundedTotalCents: number;
    canceledPaymentTotalCents: number;
  };
  byStatus: Record<OrderOperationalStatus, number>;
  dailySeries: DashboardDailyMetric[];
}
