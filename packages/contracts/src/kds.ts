import { z } from 'zod';
import { orderOperationalStatusSchema, type OrderFulfillmentType, type OrderOperationalStatus } from './orders.js';
import type { PaymentMethod, PaymentStatus } from './payments.js';

export const KDS_ACTIVE_STATUSES = ['accepted', 'preparing', 'ready'] as const;
export type KdsOperationalStatus = (typeof KDS_ACTIVE_STATUSES)[number];

export const kdsOrdersQuerySchema = z.object({
  status: z.enum(['all', 'pending', 'accepted', 'preparing', 'ready']).default('all'),
  fulfillment: z.enum(['all', 'delivery', 'pickup']).default('all'),
});
export type KdsOrdersQuery = z.infer<typeof kdsOrdersQuerySchema>;

export const kdsTransitionInputSchema = z
  .object({
    expectedStatus: z.enum(['accepted', 'preparing']),
    nextStatus: z.enum(['preparing', 'ready']),
  })
  .strict()
  .superRefine((data, ctx) => {
    const valid =
      (data.expectedStatus === 'accepted' && data.nextStatus === 'preparing') ||
      (data.expectedStatus === 'preparing' && data.nextStatus === 'ready');
    if (!valid) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['nextStatus'],
        message: 'Transição operacional não permitida no monitor de cozinha',
      });
    }
  });
export type KdsTransitionInput = z.infer<typeof kdsTransitionInputSchema>;

export interface KdsOrderItemModifier {
  id: string;
  groupName: string;
  optionName: string;
  quantity: number;
}

export interface KdsOrderItem {
  id: string;
  productName: string;
  variantName: string;
  quantity: number;
  notes: string | null;
  modifiers: KdsOrderItemModifier[];
  itemKind?: 'simple' | 'combo' | 'pizza';
  comboComponents?: Array<{
    groupName: string;
    productName: string;
    variantName: string;
    modifiers: Array<{ groupName: string; optionName: string; quantity: number }>;
  }>;
}

export interface KdsOrderStatusHistoryEntry {
  id: string;
  previousStatus: OrderOperationalStatus | null;
  newStatus: OrderOperationalStatus;
  createdAt: string;
  reason: string | null;
}

export interface KdsOrderCard {
  id: string;
  orderNumber: number;
  source: 'storefront' | 'pos' | '99food';
  externalDisplayId?: string | null;
  hasUnmappedItems?: boolean;
  fulfillmentType: OrderFulfillmentType;
  customerName: string;
  operationalStatus: z.infer<typeof orderOperationalStatusSchema>;
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  acceptedAt: string | null;
  preparingStartedAt: string | null;
  readyAt: string | null;
  items: KdsOrderItem[];
  statusHistory: KdsOrderStatusHistoryEntry[];
}

export interface KdsOrdersResponse {
  items: KdsOrderCard[];
  counts: {
    pending: number;
    accepted: number;
    preparing: number;
    ready: number;
  };
  generatedAt: string;
}

