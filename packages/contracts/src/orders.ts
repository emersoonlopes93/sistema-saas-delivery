import { z } from 'zod';

const uuid = z.string().uuid();
const cents = z.number().int().min(0).max(100_000_000);
const phone = z.string().trim().min(8).max(30).regex(/^[0-9+()\-\s]+$/);

export const checkoutInputSchema = z.object({
  idempotencyKey: uuid,
  expectedSubtotalCents: cents,
  customer: z.object({ name: z.string().trim().min(2).max(160), phone }).strict(),
  fulfillmentType: z.enum(['delivery', 'pickup']),
  deliveryZoneId: uuid.optional(),
  deliveryAddress: z.object({
    zipCode: z.string().trim().min(3).max(20), street: z.string().trim().min(2).max(160),
    number: z.string().trim().min(1).max(30), complement: z.string().trim().max(100).optional(),
    neighborhood: z.string().trim().min(2).max(100), city: z.string().trim().min(2).max(100), reference: z.string().trim().max(250).optional(),
  }).strict().optional(),
  paymentMethod: z.enum(['cash', 'card', 'pix']),
  changeForCents: cents.optional(),
  notes: z.string().trim().max(1000).optional(),
  items: z.array(z.object({ productId: uuid, variantId: uuid, quantity: z.number().int().min(1).max(50), selections: z.array(z.object({ optionId: uuid, quantity: z.number().int().min(1).max(100) }).strict()).max(100) }).strict()).min(1).max(30),
}).strict().superRefine((value, ctx) => {
  if (value.fulfillmentType === 'delivery' && (!value.deliveryZoneId || !value.deliveryAddress)) ctx.addIssue({ code: 'custom', message: 'Entrega exige zona e endereço' });
  if (value.fulfillmentType === 'pickup' && (value.deliveryZoneId || value.deliveryAddress)) ctx.addIssue({ code: 'custom', message: 'Retirada não usa endereço' });
  if (value.paymentMethod !== 'cash' && value.changeForCents !== undefined) ctx.addIssue({ code: 'custom', message: 'Troco é exclusivo para dinheiro' });
});
export type CheckoutInput = z.infer<typeof checkoutInputSchema>;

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
  items: PublicOrderTrackingItem[];
  delivery: PublicOrderDeliveryInfo | null;
  statusHistory: PublicOrderStatusHistoryItem[];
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
