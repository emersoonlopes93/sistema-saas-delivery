import { z } from 'zod';

const uuid = z.string().uuid('Identificador inválido');
const cents = z.number().int().min(0).max(100_000_000);

export const couponCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9_-]{3,32}$/, 'Código deve ter 3 a 32 caracteres (A-Z, 0-9, _ ou -)');

export const couponDiscountTypeSchema = z.enum(['percentage', 'fixed']);
export const couponFulfillmentScopeSchema = z.enum(['delivery', 'pickup', 'both']);

export const createCouponInputSchema = z
  .object({
    code: couponCodeSchema,
    name: z.string().trim().min(2).max(120),
    description: z.string().trim().max(500).nullable().optional(),
    discountType: couponDiscountTypeSchema,
    discountValue: z.number().int().positive(),
    maxDiscountCents: z.number().int().positive().nullable().optional(),
    minOrderCents: cents.default(0),
    appliesToFulfillment: couponFulfillmentScopeSchema.default('both'),
    firstOrderOnly: z.boolean().default(false),
    maxTotalUses: z.number().int().positive().nullable().optional(),
    maxUsesPerCustomer: z.number().int().positive().nullable().optional(),
    eligibleProductIds: z.array(uuid).max(100).default([]),
    eligibleCategoryIds: z.array(uuid).max(100).default([]),
    startsAt: z.string().datetime().nullable().optional(),
    expiresAt: z.string().datetime().nullable().optional(),
    active: z.boolean().default(true),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.discountType === 'percentage' && val.discountValue > 100) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['discountValue'],
        message: 'Desconto percentual não pode exceder 100%',
      });
    }
    if (val.discountType === 'fixed' && val.maxDiscountCents != null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['maxDiscountCents'],
        message: 'Teto máximo aplica-se apenas a descontos percentuais',
      });
    }
    if (val.startsAt && val.expiresAt && new Date(val.expiresAt) <= new Date(val.startsAt)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['expiresAt'],
        message: 'A expiração deve ser posterior ao início',
      });
    }
  });

export type CreateCouponInput = z.infer<typeof createCouponInputSchema>;

export const updateCouponInputSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    description: z.string().trim().max(500).nullable().optional(),
    discountType: couponDiscountTypeSchema.optional(),
    discountValue: z.number().int().positive().optional(),
    maxDiscountCents: z.number().int().positive().nullable().optional(),
    minOrderCents: cents.optional(),
    appliesToFulfillment: couponFulfillmentScopeSchema.optional(),
    firstOrderOnly: z.boolean().optional(),
    maxTotalUses: z.number().int().positive().nullable().optional(),
    maxUsesPerCustomer: z.number().int().positive().nullable().optional(),
    eligibleProductIds: z.array(uuid).max(100).optional(),
    eligibleCategoryIds: z.array(uuid).max(100).optional(),
    startsAt: z.string().datetime().nullable().optional(),
    expiresAt: z.string().datetime().nullable().optional(),
    active: z.boolean().optional(),
  })
  .strict();

export type UpdateCouponInput = z.infer<typeof updateCouponInputSchema>;

export const validateCouponInputSchema = z
  .object({
    code: couponCodeSchema,
    fulfillmentType: z.enum(['delivery', 'pickup']).default('delivery'),
    customerId: uuid.nullable().optional(),
    customerPhone: z.string().trim().max(30).optional(),
    items: z
      .array(
        z
          .object({
            productId: uuid,
            categoryId: uuid.optional(),
            lineTotalCents: cents,
          })
          .strict(),
      )
      .min(1)
      .max(50),
  })
  .strict();

export type ValidateCouponInput = z.infer<typeof validateCouponInputSchema>;

export const cashbackSettingsInputSchema = z
  .object({
    enabled: z.boolean(),
    percentBps: z.number().int().min(0).max(10000),
    maxCashbackPerOrderCents: z.number().int().min(0).max(100_000_000).nullable().optional(),
    minOrderCents: cents.default(0),
    expirationDays: z.number().int().min(1).max(3650).nullable().optional(),
    allowWithCoupon: z.boolean().default(false),
  })
  .strict();

export type CashbackSettingsInput = z.infer<typeof cashbackSettingsInputSchema>;

export const loyaltyPointsSettingsInputSchema = z
  .object({
    enabled: z.boolean(),
    pointsPerReal: z.number().int().min(0).max(1000),
    minPointsToRedeem: z.number().int().min(1).max(1_000_000),
    expirationDays: z.number().int().min(1).max(3650).nullable().optional(),
  })
  .strict();

export type LoyaltyPointsSettingsInput = z.infer<typeof loyaltyPointsSettingsInputSchema>;

export const createLoyaltyRewardInputSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    description: z.string().trim().max(500).nullable().optional(),
    pointsCost: z.number().int().min(1).max(1_000_000),
    discountCents: z.number().int().min(1).max(100_000_000),
    active: z.boolean().default(true),
  })
  .strict();

export type CreateLoyaltyRewardInput = z.infer<typeof createLoyaltyRewardInputSchema>;

export const updateLoyaltyRewardInputSchema = createLoyaltyRewardInputSchema.partial().strict();
export type UpdateLoyaltyRewardInput = z.infer<typeof updateLoyaltyRewardInputSchema>;

export const crmSegmentTypeSchema = z.enum([
  'all',
  'new',
  'recurring',
  'inactive',
  'top_frequency',
  'top_spend',
  'near_reward',
]);

export type CrmSegmentType = z.infer<typeof crmSegmentTypeSchema>;

export const crmSegmentsQuerySchema = z.object({
  segment: crmSegmentTypeSchema.default('all'),
  period: z.enum(['7d', '30d', '90d', '180d', 'all']).default('all'),
  minOrders: z.coerce.number().int().min(0).optional(),
  minSpentCents: z.coerce.number().int().min(0).optional(),
  inactiveDays: z.coerce.number().int().min(1).max(3650).default(30),
  search: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).default(0),
});

export type CrmSegmentsQuery = z.infer<typeof crmSegmentsQuerySchema>;

export const campaignStatusSchema = z.enum(['draft', 'active', 'paused', 'ended']);

export const createCampaignInputSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    description: z.string().trim().max(500).nullable().optional(),
    segmentType: crmSegmentTypeSchema.default('all'),
    couponId: uuid.nullable().optional(),
    status: campaignStatusSchema.default('draft'),
    startsAt: z.string().datetime().nullable().optional(),
    endsAt: z.string().datetime().nullable().optional(),
  })
  .strict();

export type CreateCampaignInput = z.infer<typeof createCampaignInputSchema>;

export const updateCampaignInputSchema = createCampaignInputSchema.partial().strict();
export type UpdateCampaignInput = z.infer<typeof updateCampaignInputSchema>;

export interface CouponRecord {
  id: string;
  tenantId: string;
  storeId: string;
  code: string;
  name: string;
  description: string | null;
  discountType: 'percentage' | 'fixed';
  discountValue: number;
  maxDiscountCents: number | null;
  minOrderCents: number;
  appliesToFulfillment: 'delivery' | 'pickup' | 'both';
  firstOrderOnly: boolean;
  maxTotalUses: number | null;
  maxUsesPerCustomer: number | null;
  eligibleProductIds: string[];
  eligibleCategoryIds: string[];
  startsAt: string | null;
  expiresAt: string | null;
  active: boolean;
  totalRedemptions: number;
  totalDiscountGrantedCents: number;
  createdAt: string;
  updatedAt: string;
}

export interface CouponValidationResult {
  valid: boolean;
  couponId: string | null;
  code: string;
  name: string | null;
  discountType: 'percentage' | 'fixed' | null;
  eligibleSubtotalCents: number;
  discountCents: number;
  reason: string | null;
}

export interface CustomerLoyaltyWallet {
  customerId: string;
  customerName: string;
  customerPhone: string;
  cashbackBalanceCents: number;
  cashbackExpiringSoonCents: number;
  pointsBalance: number;
  pointsExpiringSoon: number;
  totalEarnedCashbackCents: number;
  totalRedeemedCashbackCents: number;
  totalEarnedPoints: number;
  totalRedeemedPoints: number;
  cashbackHistory: Array<{
    id: string;
    type: string;
    amountCents: number;
    remainingCents: number;
    orderId: string | null;
    expiresAt: string | null;
    description: string | null;
    createdAt: string;
  }>;
  pointsHistory: Array<{
    id: string;
    type: string;
    points: number;
    remainingPoints: number;
    orderId: string | null;
    rewardId: string | null;
    expiresAt: string | null;
    description: string | null;
    createdAt: string;
  }>;
  couponsUsed: Array<{
    id: string;
    code: string;
    orderId: string;
    discountCents: number;
    status: string;
    createdAt: string;
  }>;
}

export interface MarketingOverview {
  activeCouponsCount: number;
  totalCouponRedemptions: number;
  totalDiscountGrantedCents: number;
  participatingCustomersCount: number;
  availableCashbackCents: number;
  totalPointsEarned: number;
  totalPointsRedeemed: number;
  recurringCustomersCount: number;
  activeCampaignsCount: number;
  recentCoupons: CouponRecord[];
  capabilities: {
    publicCashbackRedeemEnabled: boolean;
    publicCashbackRedeemNote: string;
  };
}

