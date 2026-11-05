import { z } from 'zod';
import { createTenantSchema, tenantResponseSchema } from './tenant.js';
import { createStoreSchema, storeResponseSchema } from './store.js';

export const onboardingInputSchema = z.object({
  tenant: createTenantSchema,
  store: createStoreSchema,
});

export type OnboardingInput = z.infer<typeof onboardingInputSchema>;

export const onboardingResponseSchema = z.object({
  tenant: tenantResponseSchema,
  store: storeResponseSchema,
  role: z.string(),
});

export type OnboardingResponse = z.infer<typeof onboardingResponseSchema>;
