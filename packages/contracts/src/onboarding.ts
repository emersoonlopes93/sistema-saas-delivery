import { z } from 'zod';
import { createTenantSchema, tenantResponseSchema } from './tenant.js';
import { createStoreSchema, storeResponseSchema } from './store.js';

export const onboardingSetupSchema = z
  .object({
    delivery: z.boolean(),
    pickup: z.boolean(),
    cash: z.boolean(),
    card: z.boolean(),
    pix: z.boolean(),
    days: z.array(z.number().int().min(0).max(6)).min(1).max(7),
    opening: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    closing: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    neighborhood: z.string().trim().max(100),
    feeCents: z.number().int().min(0).max(100000000),
  })
  .strict()
  .refine(
    (v) =>
      (v.delivery || v.pickup) &&
      (v.cash || v.card || v.pix) &&
      v.opening !== v.closing &&
      (!v.delivery || v.neighborhood.length >= 2),
    'Revise horários, modalidades, região e pagamentos.',
  );

export type OnboardingSetupInput = z.infer<typeof onboardingSetupSchema>;

export const onboardingDraftSchema = z
  .object({
    step: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    tenantName: z.string().max(120),
    tenantSlug: z.string().max(120),
    storeName: z.string().max(120),
    storeSlug: z.string().max(120),
    storeCity: z.string().max(80),
    storeState: z.string().max(2),
    setup: onboardingSetupSchema.optional(),
    expectedUpdatedAt: z.string().datetime({ offset: true }).nullable().optional(),
  })
  .strict();

export type OnboardingDraftInput = z.infer<typeof onboardingDraftSchema>;

export const onboardingInputSchema = z.object({
  tenant: createTenantSchema,
  store: createStoreSchema,
});

export type OnboardingInput = z.infer<typeof onboardingInputSchema>;

export const onboardingCompleteInputSchema = onboardingInputSchema.extend({
  setup: onboardingSetupSchema.optional(),
});

export type OnboardingCompleteInput = z.infer<typeof onboardingCompleteInputSchema>;

export const onboardingResponseSchema = z.object({
  tenant: tenantResponseSchema,
  store: storeResponseSchema,
  role: z.string(),
});

export type OnboardingResponse = z.infer<typeof onboardingResponseSchema>;
