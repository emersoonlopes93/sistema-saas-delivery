import { z } from 'zod';
import { createTenantSchema, tenantResponseSchema } from './tenant.js';
import { createStoreSchema, storeResponseSchema } from './store.js';

const hhmmSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Horário inválido');

function hhmmToMinutes(hhmm: string): number {
  const [h = 0, m = 0] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

export const onboardingShiftSchema = z
  .object({
    opening: hhmmSchema,
    closing: hhmmSchema,
  })
  .strict()
  .refine((v) => v.opening !== v.closing, 'Abertura e fechamento devem ser diferentes.');

export type OnboardingShiftInput = z.infer<typeof onboardingShiftSchema>;

export const onboardingDistanceBandSchema = z
  .object({
    minDistanceMeters: z.number().int().min(0).max(99_999),
    maxDistanceMeters: z.number().int().min(1).max(100_000),
    feeCents: z.number().int().min(0).max(100_000_000),
  })
  .strict()
  .refine(
    (v) => v.minDistanceMeters < v.maxDistanceMeters,
    'A distância máxima deve ser maior que a mínima.',
  );

export type OnboardingDistanceBandInput = z.infer<typeof onboardingDistanceBandSchema>;

export const onboardingStoreCoordinatesSchema = z
  .object({
    latitude: z.number().finite().min(-90).max(90),
    longitude: z.number().finite().min(-180).max(180),
  })
  .strict();

export type OnboardingStoreCoordinates = z.infer<typeof onboardingStoreCoordinatesSchema>;

function hasOverlappingOnboardingShifts(
  days: number[],
  shifts: Array<{ opening: string; closing: string }>,
): boolean {
  const intervals: Array<[number, number]> = [];
  const uniqueDays = [...new Set(days)];
  for (const day of uniqueDays) {
    for (const shift of shifts) {
      const openMin = hhmmToMinutes(shift.opening);
      const closeMin = hhmmToMinutes(shift.closing);
      const spansNextDay = closeMin < openMin;
      const start = day * 1440 + openMin;
      const end = day * 1440 + (spansNextDay ? 1440 : 0) + closeMin;
      intervals.push([start, end]);
      if (end > 7 * 1440) {
        intervals.push([0, end - 7 * 1440]);
      }
    }
  }
  intervals.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < intervals.length; i += 1) {
    if (intervals[i]![0] < intervals[i - 1]![1]) return true;
  }
  return false;
}

function hasOverlappingDistanceBands(
  bands: Array<{ minDistanceMeters: number; maxDistanceMeters: number }>,
): boolean {
  const sorted = [...bands].sort((a, b) => a.minDistanceMeters - b.minDistanceMeters);
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i]!.minDistanceMeters < sorted[i - 1]!.maxDistanceMeters) return true;
  }
  return false;
}

export const onboardingSetupSchema = z
  .object({
    delivery: z.boolean(),
    pickup: z.boolean(),
    cash: z.boolean(),
    card: z.boolean(),
    pix: z.boolean(),
    days: z.array(z.number().int().min(0).max(6)).min(1).max(7),
    opening: hhmmSchema,
    closing: hhmmSchema,
    shifts: z.array(onboardingShiftSchema).min(1).max(4).optional(),
    deliveryMode: z.enum(['neighborhood', 'distance_band']).optional(),
    neighborhood: z.string().trim().max(100),
    feeCents: z.number().int().min(0).max(100_000_000),
    distanceBands: z.array(onboardingDistanceBandSchema).min(1).max(5).optional(),
    storeCoordinates: onboardingStoreCoordinatesSchema.optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (!(v.delivery || v.pickup)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Selecione ao menos uma forma de receber pedidos.' });
    }
    if (!(v.cash || v.card || v.pix)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Selecione ao menos uma forma de pagamento.' });
    }
    const effectiveShifts = v.shifts ?? [{ opening: v.opening, closing: v.closing }];
    if (effectiveShifts.some((s) => s.opening === s.closing)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['shifts'], message: 'Abertura e fechamento devem ser diferentes.' });
    } else if (hasOverlappingOnboardingShifts(v.days, effectiveShifts)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['shifts'], message: 'Os turnos informados não podem se sobrepor.' });
    }
    if (v.delivery) {
      const mode = v.deliveryMode ?? 'neighborhood';
      if (mode === 'distance_band') {
        if (!v.storeCoordinates) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['storeCoordinates'], message: 'Confirme a localização da loja no mapa para configurar faixas de distância.' });
        }
        if (!v.distanceBands || v.distanceBands.length === 0) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['distanceBands'], message: 'Informe ao menos uma faixa de distância.' });
        } else if (hasOverlappingDistanceBands(v.distanceBands)) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['distanceBands'], message: 'As faixas de distância não podem se sobrepor.' });
        }
      } else if (v.neighborhood.length < 2) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['neighborhood'], message: 'Informe o primeiro bairro atendido.' });
      }
    }
  });

export type OnboardingSetupInput = z.infer<typeof onboardingSetupSchema>;

export const onboardingDraftSchema = z
  .object({
    step: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    tenantName: z.string().max(120),
    tenantSlug: z.string().max(120),
    storeName: z.string().max(120),
    storeSlug: z.string().max(120),
    publicSlug: z.string().max(40).optional(),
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
