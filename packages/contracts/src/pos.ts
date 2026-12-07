import { z } from 'zod';
import { paymentMethodSchema, paymentStatusSchema } from './payments.js';
import { checkoutPizzaItemSchema } from './pizzas.js';

const uuid = z.string().uuid();
const cents = z.number().int().min(0).max(100_000_000);

export const posSelectionSchema = z
  .object({
    optionId: uuid,
    quantity: z.number().int().min(1).max(100),
  })
  .strict();
export type PosSelectionInput = z.infer<typeof posSelectionSchema>;

export const posSimpleItemInputSchema = z
  .object({
    productId: uuid,
    variantId: uuid,
    quantity: z.number().int().min(1).max(50),
    notes: z.string().trim().max(300).optional(),
    selections: z.array(posSelectionSchema).max(50).default([]),
  })
  .strict();
export type PosItemInput = z.infer<typeof posItemInputSchema>;
export const posItemInputSchema = z.union([posSimpleItemInputSchema, checkoutPizzaItemSchema]);

export const posQuoteInputSchema = z
  .object({
    items: z.array(posItemInputSchema).min(1).max(30),
    couponCode: z.string().trim().min(3).max(32).optional(),
    customerId: uuid.nullable().optional(),
    cashbackRedeemedCents: cents.optional(),
    pointsRewardId: uuid.nullable().optional(),
  })
  .strict();
export type PosQuoteInput = z.infer<typeof posQuoteInputSchema>;

export const posCustomerSearchQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(30).default(10),
});
export type PosCustomerSearchQuery = z.infer<typeof posCustomerSearchQuerySchema>;

export const posCreateOrderInputSchema = z
  .object({
    idempotencyKey: uuid,
    customerId: uuid.nullable().optional(),
    customerName: z.string().trim().min(2).max(160).optional(),
    customerPhone: z
      .string()
      .trim()
      .min(8)
      .max(30)
      .regex(/^[0-9+()\-\s]+$/, 'Telefone inválido')
      .optional(),
    paymentMethod: paymentMethodSchema,
    confirmPayment: z.boolean().default(false),
    changeForCents: cents.nullable().optional(),
    proofReference: z.string().trim().max(100).optional(),
    notes: z.string().trim().max(1000).optional(),
    couponCode: z.string().trim().min(3).max(32).optional(),
    cashbackRedeemedCents: cents.optional(),
    pointsRewardId: uuid.nullable().optional(),
    expectedTotalCents: cents.optional(),
    items: z.array(posItemInputSchema).min(1).max(30),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.changeForCents != null && data.paymentMethod !== 'cash') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['changeForCents'],
        message: 'Troco só pode ser informado para pagamento em dinheiro',
      });
    }
    const promoCount =
      (data.couponCode ? 1 : 0) +
      ((data.cashbackRedeemedCents ?? 0) > 0 ? 1 : 0) +
      (data.pointsRewardId ? 1 : 0);
    if (promoCount > 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Selecione apenas um benefício por pedido (cupom, cashback ou recompensa em pontos)',
      });
    }
  });
export type PosCreateOrderInput = z.infer<typeof posCreateOrderInputSchema>;

export interface PosCatalogModifierOption {
  id: string;
  name: string;
  description: string | null;
  priceCents: number;
  maxQuantity: number | null;
}

export interface PosCatalogModifierGroup {
  id: string;
  name: string;
  description: string | null;
  minQuantity: number;
  maxQuantity: number;
  freeQuantity: number;
  maxPerOption: number;
  options: PosCatalogModifierOption[];
}

export interface PosCatalogVariant {
  id: string;
  name: string;
  sku: string | null;
  priceCents: number;
  available: boolean;
}

export interface PosCatalogProduct {
  id: string;
  categoryId: string;
  name: string;
  description: string | null;
  imageUrl: string | null;
  available: boolean;
  minPriceCents: number | null;
  variants: PosCatalogVariant[];
  modifierGroups: PosCatalogModifierGroup[];
}

export interface PosCatalogCategory {
  id: string;
  name: string;
  position: number;
}

export interface PosCatalogResponse {
  pizzas?: import('./pizzas.js').PizzaPublicDetail[];
  categories: PosCatalogCategory[];
  products: PosCatalogProduct[];
  storeOrderSettings: {
    pickupEnabled: boolean;
    cashEnabled: boolean;
    cardEnabled: boolean;
    pixEnabled: boolean;
  };
  openCashSession: {
    id: string;
    openedAt: string;
    openingBalanceCents: number;
  } | null;
  capabilities: {
    fractionalPizzaEnabled: boolean;
    fractionalPizzaLimitationNote: string;
  };
}

export interface PosCustomerCandidate {
  id: string;
  name: string;
  phone: string;
  createdAt: string;
}

export interface PosCustomersSearchResponse {
  items: PosCustomerCandidate[];
}

export interface PosQuoteLineItem {
  productId: string;
  productName: string;
  variantId: string;
  variantName: string;
  quantity: number;
  unitPriceCents: number;
  extrasCents: number;
  lineTotalCents: number;
}

export interface PosQuoteResponse {
  currency: 'BRL';
  subtotalCents: number;
  discountCents: number;
  totalCents: number;
  couponCode?: string | null;
  cashbackRedeemedCents?: number;
  pointsRewardId?: string | null;
  pointsRedeemed?: number;
  items: PosQuoteLineItem[];
}

export interface PosCreateOrderResponse {
  id: string;
  publicToken: string;
  orderNumber: number;
  source: 'pos';
  fulfillmentType: 'pickup';
  customerId: string | null;
  customerName: string;
  subtotalCents: number;
  totalCents: number;
  operationalStatus: 'accepted';
  paymentMethod: z.infer<typeof paymentMethodSchema>;
  paymentStatus: z.infer<typeof paymentStatusSchema>;
  changeForCents: number | null;
  changeCents: number;
  cashSessionId: string | null;
  replayed: boolean;
}

