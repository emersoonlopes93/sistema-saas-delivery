import { z } from 'zod';
import { planVersionSchema } from './monetization.js';

/** Public projection only. Never serialize a raw control-plane row. */
export const publicCommercialPlanSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().nullable(),
  terms: planVersionSchema,
}).strict();
export const publicCommercialCatalogSchema = z.object({
  plans: z.array(publicCommercialPlanSchema),
}).strict();
export type PublicCommercialPlan = z.infer<typeof publicCommercialPlanSchema>;
export type PublicCommercialCatalog = z.infer<typeof publicCommercialCatalogSchema>;
