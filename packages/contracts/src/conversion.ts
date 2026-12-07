import { z } from 'zod';
import { commercialScheduleSchema } from './combos.js';

// MVP-17 Fase 4 — Contratos de regras de conversão, recomendações, telemetria pseudônima e indicadores.
const uuid = z.string().uuid();
const cents = z.number().int().min(0).max(100_000_000);

export const pseudonymousHexSchema = z
  .string()
  .trim()
  .regex(/^[a-f0-9]{16,64}$/, 'Identificador pseudônimo inválido');

export const CONVERSION_RULE_KINDS = ['upsell', 'cross_sell'] as const;
export const conversionRuleKindSchema = z.enum(CONVERSION_RULE_KINDS);
export type ConversionRuleKind = z.infer<typeof conversionRuleKindSchema>;

export const CONVERSION_PLACEMENTS = ['product_detail', 'post_add', 'cart'] as const;
export const conversionPlacementSchema = z.enum(CONVERSION_PLACEMENTS);
export type ConversionPlacement = z.infer<typeof conversionPlacementSchema>;

export const checkoutAcceptedConversionItemSchema = z
  .object({
    lineIndex: z.number().int().min(0).max(99),
    productId: uuid,
    variantId: uuid.optional(),
    itemKind: z.enum(['simple', 'combo', 'pizza']),
    sourceKind: z.enum(['manual_rule', 'co_purchase']),
    ruleId: uuid.nullable().optional(),
    placement: conversionPlacementSchema,
    acceptEventKey: z.string().trim().min(8).max(160),
  })
  .strict();
export type CheckoutAcceptedConversionItem = z.infer<typeof checkoutAcceptedConversionItemSchema>;

export const checkoutConversionContextSchema = z
  .object({
    sessionHash: pseudonymousHexSchema.optional(),
    attributionToken: pseudonymousHexSchema.optional(),
    acceptedItems: z.array(checkoutAcceptedConversionItemSchema).max(30).optional(),
  })
  .strict();
export type CheckoutConversionContext = z.infer<typeof checkoutConversionContextSchema>;

export const CONVERSION_RULE_STATUSES = ['draft', 'active', 'paused', 'archived'] as const;
export const conversionRuleStatusSchema = z.enum(CONVERSION_RULE_STATUSES);
export type ConversionRuleStatus = z.infer<typeof conversionRuleStatusSchema>;

export const CONVERSION_ACTION_MODES = ['add', 'replace'] as const;
export const conversionActionModeSchema = z.enum(CONVERSION_ACTION_MODES);
export type ConversionActionMode = z.infer<typeof conversionActionModeSchema>;

const conversionRuleBaseObject = z
  .object({
    name: z.string().trim().min(2).max(140),
    description: z.string().trim().max(500).nullable().optional(),
    kind: conversionRuleKindSchema,
    placement: conversionPlacementSchema,
    priority: z.number().int().min(0).max(10000).default(100),
    triggerProductId: uuid.nullable().optional(),
    triggerVariantId: uuid.nullable().optional(),
    triggerCategoryId: uuid.nullable().optional(),
    triggerCartProductIds: z.array(uuid).max(30).default([]),
    triggerMinCartCents: cents.nullable().optional(),
    triggerMaxCartCents: cents.nullable().optional(),
    targetProductId: uuid,
    targetVariantId: uuid.nullable().optional(),
    actionMode: conversionActionModeSchema.default('add'),
    preserveModifiers: z.boolean().default(true),
    headline: z.string().trim().min(1).max(120).nullable().optional(),
    schedule: commercialScheduleSchema.optional(),
  })
  .strict();

function validateConversionRuleRefinements(
  value: z.infer<typeof conversionRuleBaseObject>,
  ctx: z.RefinementCtx,
) {
  if (value.kind === 'cross_sell' && value.actionMode !== 'add') {
    ctx.addIssue({
      code: 'custom',
      path: ['actionMode'],
      message: 'Regras de cross-sell só suportam adição ao carrinho.',
    });
  }
  if (value.triggerVariantId && !value.triggerProductId) {
    ctx.addIssue({
      code: 'custom',
      path: ['triggerVariantId'],
      message: 'Informe o produto gatilho ao selecionar uma variante específica.',
    });
  }
  if (
    value.triggerMinCartCents != null &&
    value.triggerMaxCartCents != null &&
    value.triggerMaxCartCents < value.triggerMinCartCents
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['triggerMaxCartCents'],
      message: 'O valor máximo do carrinho deve ser maior ou igual ao mínimo.',
    });
  }
  if (
    value.actionMode === 'replace' &&
    value.triggerProductId &&
    value.triggerProductId === value.targetProductId &&
    (value.triggerVariantId ?? null) === (value.targetVariantId ?? null)
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['targetProductId'],
      message: 'Substituição de upsell exige outro produto ou outra variante.',
    });
  }
  if (value.triggerCartProductIds && new Set(value.triggerCartProductIds).size !== value.triggerCartProductIds.length) {
    ctx.addIssue({
      code: 'custom',
      path: ['triggerCartProductIds'],
      message: 'Produtos duplicados no gatilho de carrinho.',
    });
  }
}

export const createConversionRuleInputSchema = conversionRuleBaseObject
  .extend({
    storeIds: z.array(uuid).max(100).optional(),
  })
  .strict()
  .superRefine(validateConversionRuleRefinements);
export type CreateConversionRuleInput = z.infer<typeof createConversionRuleInputSchema>;

export const updateConversionRuleInputSchema = conversionRuleBaseObject
  .extend({
    expectedRevision: z.number().int().min(1),
    storeIds: z.array(uuid).max(100).optional(),
  })
  .strict()
  .superRefine(validateConversionRuleRefinements);
export type UpdateConversionRuleInput = z.infer<typeof updateConversionRuleInputSchema>;

export const setConversionRuleStatusInputSchema = z
  .object({
    expectedRevision: z.number().int().min(1),
    status: z.enum(['active', 'paused', 'archived']),
  })
  .strict();

export const setConversionRuleStoresInputSchema = z
  .object({
    storeIds: z.array(uuid).max(100),
  })
  .strict()
  .refine((v) => new Set(v.storeIds).size === v.storeIds.length, { message: 'Lojas duplicadas' });

export const setStoreRuleApplicabilityInputSchema = z
  .object({
    applies: z.boolean(),
  })
  .strict();

export const publicRecommendationsCartItemSchema = z
  .object({
    productId: uuid,
    variantId: uuid.optional(),
    quantity: z.number().int().min(1).max(50).default(1),
    itemKind: z.enum(['simple', 'combo', 'pizza']).default('simple'),
  })
  .strict();

export const publicRecommendationsRequestSchema = z
  .object({
    placement: conversionPlacementSchema,
    productId: uuid.optional(),
    variantId: uuid.optional(),
    selectedModifierOptionIds: z.array(uuid).max(100).default([]),
    cartItems: z.array(publicRecommendationsCartItemSchema).max(30).default([]),
    cartSubtotalCents: cents.default(0),
    fulfillmentType: z.enum(['delivery', 'pickup']).optional(),
    deliveryZoneId: uuid.optional(),
    couponCode: z.string().trim().min(3).max(32).optional(),
    dismissedProductIds: z.array(uuid).max(30).default([]),
  })
  .strict();
export type PublicRecommendationsRequest = z.infer<typeof publicRecommendationsRequestSchema>;

// O evento autoritativo order_confirmed nunca é aceito diretamente pelo endpoint público.
export const PUBLIC_CONVERSION_EVENT_TYPES = [
  'session_start',
  'showcase_view',
  'product_view',
  'recommendation_impression',
  'recommendation_click',
  'recommendation_config_start',
  'recommendation_accept',
  'cart_add',
  'cart_remove',
  'checkout_start',
] as const;
export const publicConversionEventTypeSchema = z.enum(PUBLIC_CONVERSION_EVENT_TYPES);
export type PublicConversionEventType = z.infer<typeof publicConversionEventTypeSchema>;

export const publicConversionEventSchema = z
  .object({
    eventKey: z.string().trim().min(8).max(160),
    eventType: publicConversionEventTypeSchema,
    sessionHash: pseudonymousHexSchema,
    attributionToken: pseudonymousHexSchema.optional(),
    placement: z.enum(['menu', 'showcase', 'product_detail', 'post_add', 'cart', 'checkout']).optional(),
    sourceKind: z.enum(['manual_rule', 'co_purchase', 'showcase', 'direct']).optional(),
    ruleId: uuid.optional(),
    showcaseId: uuid.optional(),
    productId: uuid.optional(),
    variantId: uuid.optional(),
    itemKind: z.enum(['simple', 'combo', 'pizza']).optional(),
  })
  .strict();
export type PublicConversionEventInput = z.infer<typeof publicConversionEventSchema>;

export const publicConversionEventsBatchSchema = z
  .object({
    events: z.array(publicConversionEventSchema).min(1).max(25),
  })
  .strict();
export type PublicConversionEventsBatch = z.infer<typeof publicConversionEventsBatchSchema>;

export const conversionOverviewQuerySchema = z
  .object({
    days: z.coerce.number().int().min(1).max(90).optional(),
    from: z.string().datetime({ offset: true }).optional(),
    to: z.string().datetime({ offset: true }).optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if ((v.from && !v.to) || (!v.from && v.to)) {
      ctx.addIssue({ code: 'custom', message: 'Informe início e fim do período juntos.' });
      return;
    }
    if (v.from && v.to) {
      const fromMs = new Date(v.from).getTime();
      const toMs = new Date(v.to).getTime();
      if (toMs <= fromMs) {
        ctx.addIssue({ code: 'custom', message: 'Data final deve ser posterior à inicial.' });
      } else if (toMs - fromMs > 90 * 24 * 60 * 60 * 1000) {
        ctx.addIssue({ code: 'custom', message: 'Período máximo de consulta é 90 dias.' });
      }
    }
  });
export type ConversionOverviewQuery = z.infer<typeof conversionOverviewQuerySchema>;

export interface ModifierCompatibilityInfo {
  status: 'not_applicable' | 'preserved' | 'partial_loss' | 'requires_reconfig';
  preservedOptionIds: string[];
  droppedOptionIds: string[];
  requiresConfirmation: boolean;
}

export interface ConversionRecommendationItem {
  sourceKind: 'manual_rule' | 'co_purchase';
  ruleId: string | null;
  kind: 'upsell' | 'cross_sell';
  placement: ConversionPlacement;
  actionMode: 'add' | 'replace';
  headline: string | null;
  productId: string;
  productKind: 'simple' | 'combo' | 'pizza';
  name: string;
  description: string | null;
  categoryId: string;
  variantId: string;
  variantName: string;
  priceCents: number;
  originalPriceCents: number | null;
  savingsCents: number;
  requiresConfiguration: boolean;
  modifierCompatibility: ModifierCompatibilityInfo;
  coPurchaseOrdersCount: number | null;
  imageUrl: string | null;
  labels: Array<{ id: string; name: string; tone: string }>;
}

export interface CartConversionIncentive {
  kind: 'cashback_min_order' | 'coupon_min_order' | 'free_delivery_zone';
  title: string;
  description: string;
  thresholdCents: number | null;
  currentCents: number;
  missingCents: number;
  achieved: boolean;
}

export interface PublicRecommendationsResponse {
  placement: ConversionPlacement;
  items: ConversionRecommendationItem[];
  incentives: CartConversionIncentive[];
}

export interface ConversionRuleView {
  id: string;
  name: string;
  description: string | null;
  kind: ConversionRuleKind;
  placement: ConversionPlacement;
  status: ConversionRuleStatus;
  priority: number;
  triggerProductId: string | null;
  triggerProductName: string | null;
  triggerVariantId: string | null;
  triggerCategoryId: string | null;
  triggerCategoryName: string | null;
  triggerCartProductIds: string[];
  triggerMinCartCents: number | null;
  triggerMaxCartCents: number | null;
  targetProductId: string;
  targetProductName: string | null;
  targetProductKind: 'simple' | 'combo' | 'pizza' | null;
  targetVariantId: string | null;
  actionMode: ConversionActionMode;
  preserveModifiers: boolean;
  headline: string | null;
  schedule: {
    validFrom: string | null;
    validUntil: string | null;
    daysOfWeek: number[] | null;
    timeStart: string | null;
    timeEnd: string | null;
  };
  revision: number;
  appliesToStore: boolean;
  storeIds: string[];
  updatedAt: string;
}

export interface ConversionOverviewResponse {
  period: {
    from: string;
    to: string;
    inactivityWindowMinutes: number;
  };
  revenueAttributionNotice: string;
  sessions: {
    eligibleSessions: number;
    sessionsWithConfirmedOrder: number;
    sessionConfirmedOrders: number;
    closedCartSessions: number;
    abandonedCartSessions: number;
    openCartSessions: number;
    closedCheckoutSessions: number;
    abandonedCheckoutSessions: number;
    openCheckoutSessions: number;
    conversionRatePct: number;
    cartAbandonmentRatePct: number;
    checkoutAbandonmentRatePct: number;
    ordersPerSession: number;
  };
  orders: {
    storefrontValidOrders: number;
    storefrontNetRevenueCents: number;
    averageTicketCents: number;
  };
  combos: {
    unitsSold: number;
    grossRevenueCents: number;
    netRevenueCents: number;
  };
  funnel: {
    showcaseViews: number;
    productViews: number;
    recommendationImpressions: number;
    recommendationClicks: number;
    recommendationAccepts: number;
    cartAdds: number;
    cartRemoves: number;
    checkoutStarts: number;
    confirmedOrders: number;
  };
  attribution: {
    attributedOrders: number;
    attributedItems: number;
    attributedGrossCents: number;
    attributedNetCents: number;
    canceledOrRefundedItems: number;
    manualRuleNetCents: number;
    coPurchaseNetCents: number;
  };
  rulePerformance: Array<{
    ruleId: string;
    ruleName: string;
    kind: ConversionRuleKind;
    placement: ConversionPlacement;
    status: ConversionRuleStatus;
    impressions: number;
    clicks: number;
    accepts: number;
    clickThroughRatePct: number;
    acceptRatePct: number;
    attributedItems: number;
    attributedOrders: number;
    attributedGrossCents: number;
    attributedNetCents: number;
  }>;
}
