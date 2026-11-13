import { z } from 'zod';

export const paymentStatusSchema = z.enum(['pending', 'paid', 'canceled', 'refunded']);
export type PaymentStatus = z.infer<typeof paymentStatusSchema>;

export const paymentMethodSchema = z.enum(['cash', 'card', 'pix']);
export type PaymentMethod = z.infer<typeof paymentMethodSchema>;

export const confirmPaymentInputSchema = z.object({
  proofReference: z.string().trim().max(100).optional(),
  idempotencyKey: z.string().uuid().optional(),
});
export type ConfirmPaymentInput = z.infer<typeof confirmPaymentInputSchema>;

export const refundPaymentInputSchema = z.object({
  reason: z.string().trim().min(3, 'O motivo do estorno deve ter pelo menos 3 caracteres').max(500),
  idempotencyKey: z.string().uuid().optional(),
});
export type RefundPaymentInput = z.infer<typeof refundPaymentInputSchema>;

export const paymentsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
  search: z.string().trim().max(100).optional(),
  status: z.enum(['all', 'pending', 'paid', 'canceled', 'refunded']).default('all'),
  method: z.enum(['all', 'cash', 'card', 'pix']).default('all'),
  period: z.enum(['all', 'today', '7d', '30d']).default('all'),
});
export type PaymentsQuery = z.infer<typeof paymentsQuerySchema>;

export interface PaymentEventItem {
  id: string;
  action: 'confirm' | 'cancel' | 'refund';
  method: PaymentMethod;
  amountCents: number;
  changeCents: number;
  performedByUserId: string;
  performedByName?: string | null;
  cashSessionId?: string | null;
  proofReference?: string | null;
  reason?: string | null;
  createdAt: string;
}

export interface PaymentListItem {
  id: string;
  orderId: string;
  orderNumber: number;
  customerName: string;
  customerPhone: string;
  method: PaymentMethod;
  status: PaymentStatus;
  amountCents: number;
  operationalStatus: string;
  fulfillmentType: 'delivery' | 'pickup';
  cashSessionId?: string | null;
  proofReference?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PaymentsOverviewMetrics {
  totalRevenueCents: number;
  paidTotalCents: number;
  paidCount: number;
  pendingTotalCents: number;
  pendingCount: number;
  refundedTotalCents: number;
  refundedCount: number;
  canceledTotalCents: number;
  canceledCount: number;
  cashPaidCents: number;
  pixPaidCents: number;
  cardPaidCents: number;
}

export interface PaymentsListResponse {
  data: PaymentListItem[];
  total: number;
  limit: number;
  offset: number;
  metrics: PaymentsOverviewMetrics;
}

export interface PaymentDetail {
  payment: PaymentListItem;
  order: {
    id: string;
    orderNumber: number;
    subtotalCents: number;
    deliveryFeeCents: number;
    totalCents: number;
    changeForCents?: number | null;
    operationalStatus: string;
    fulfillmentType: 'delivery' | 'pickup';
    customerName: string;
    customerPhone: string;
    deliveryZoneName?: string | null;
    createdAt: string;
    items: Array<{
      id: string;
      productName: string;
      variantName: string;
      quantity: number;
      unitPriceCents: number;
      totalCents: number;
    }>;
  };
  events: PaymentEventItem[];
}

