import { z } from 'zod';
import type { InventoryUnit } from './inventory.js';
const amount = () => z.number({ invalid_type_error: 'Informe uma quantidade numérica válida.' }).finite('Informe uma quantidade finita.').positive('A quantidade deve ser maior que zero.');

export const ProductionSchema = z.object({
  preparationId: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  batches: amount().max(1_000_000, 'Quantidade de receitas acima do limite.'),
  actualYield: amount().max(1_000_000_000, 'Rendimento acima do limite.'),
  consumption: z.array(z.object({ ingredientId: z.string().uuid(), quantityMilli: z.number().int().positive().max(1_000_000_000_000_000) }).strict()).min(1).max(1024).optional(),
  notes: z.string().trim().max(1000).optional(),
  justification: z.string().trim().max(500).optional(),
}).strict();
export const ConfirmProductionSchema = z.object({ idempotencyKey: z.string().uuid(), production: ProductionSchema }).strict();
export const ConfigurePreparationStockSchema = z.object({ preparationId: z.string().uuid(), mode: z.enum(['virtual', 'physical']) }).strict();
export const CorrectProductionSchema = z.object({ productionId: z.string().uuid(), reason: z.string().trim().min(5).max(500) }).strict();
export type ProductionInput = z.infer<typeof ProductionSchema>;
export interface ProductionQuote {
  preparationId: string; name: string; revision: number; yieldUnit: string; outputIngredientId: string;
  plannedYieldMilli: number; actualYieldMilli: number; totalCostCents: number; unitCostCents: number;
  available: boolean; completeCost: boolean;
  components: { ingredientId: string; name: string; unit: InventoryUnit; expectedMilli: number; quantityMilli: number; availableMilli: number; valueCents: number; version: number }[];
}
export interface ProductionRecord {
  id: string;
  created_at: string;
  actor_user_id: string | null;
  snapshot: ProductionQuote & { notes?: string; justification?: string };
  movements: { movementId: string; movementType: string }[];
}
export interface ProductionOverview {
  history: ProductionRecord[];
  modes: { preparation_id: string; mode: 'virtual' | 'physical' }[];
  links: { preparation_id: string; ingredient_id: string }[];
  corrections: { production_id: string; reason: string }[];
}
