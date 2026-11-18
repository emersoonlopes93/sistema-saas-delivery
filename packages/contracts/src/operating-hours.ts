import { z } from 'zod';

const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Horário inválido');

export const operatingBreakSchema = z.object({
  startTime: timeSchema,
  endTime: timeSchema,
  spansNextDay: z.boolean().default(false),
}).superRefine((value, ctx) => {
  if ((!value.spansNextDay && value.startTime >= value.endTime)
    || (value.spansNextDay && value.endTime > value.startTime)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Intervalo inválido' });
  }
});

function toMinutes(hhmm: string): number {
  const [hours = 0, minutes = 0] = hhmm.split(':').map(Number);
  return hours * 60 + minutes;
}

export const operatingShiftSchema = z.object({
  openTime: timeSchema,
  closeTime: timeSchema,
  spansNextDay: z.boolean().default(false),
  breaks: z.array(operatingBreakSchema).max(8).default([]),
}).superRefine((value, ctx) => {
  if ((!value.spansNextDay && value.openTime >= value.closeTime)
    || (value.spansNextDay && value.closeTime > value.openTime)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Turno inválido' });
    return;
  }
  const shiftOpen = toMinutes(value.openTime);
  const shiftClose = toMinutes(value.closeTime) + (value.spansNextDay ? 1440 : 0);
  const ranges: Array<[number, number]> = [];
  for (const [index, br] of value.breaks.entries()) {
    const startRaw = toMinutes(br.startTime);
    const endRaw = toMinutes(br.endTime);
    let start = startRaw;
    let end = endRaw + (br.spansNextDay ? 1440 : 0);
    if (!br.spansNextDay && value.spansNextDay && startRaw < shiftOpen) {
      start += 1440;
      end += 1440;
    }
    if (end <= start || start <= shiftOpen || end >= shiftClose) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['breaks', index], message: 'Intervalo fora dos limites do turno' });
      continue;
    }
    if (ranges.some(([s, e]) => start < e && s < end)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['breaks', index], message: 'Intervalos sobrepostos no mesmo turno' });
      continue;
    }
    ranges.push([start, end]);
  }
});

export const operatingDaySchema = z.object({
  dayOfWeek: z.number().int().min(0).max(6),
  shifts: z.array(operatingShiftSchema).max(8),
});

export const operatingExceptionSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  isClosed: z.boolean(),
  description: z.string().trim().max(200).optional(),
  shifts: z.array(operatingShiftSchema).max(8),
}).superRefine((value, ctx) => {
  if (value.isClosed && value.shifts.length > 0) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Uma exceção fechada não pode conter turnos' });
  }
});

export const replaceOperatingScheduleSchema = z.object({
  expectedVersion: z.number().int().positive(),
  timezone: z.string().trim().min(1).max(100),
  scheduleEnforced: z.boolean(),
  deliveryOutsideHoursPolicy: z.enum(['reject', 'accept']),
  pickupOutsideHoursPolicy: z.enum(['reject', 'accept']),
  weekly: z.array(operatingDaySchema).max(7),
  exceptions: z.array(operatingExceptionSchema).max(100),
}).superRefine((value, ctx) => {
  const days = value.weekly.map((day) => day.dayOfWeek);
  if (new Set(days).size !== days.length) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['weekly'], message: 'Dia da semana duplicado' });
  }
  const dates = value.exceptions.map((item) => item.date);
  if (new Set(dates).size !== dates.length) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['exceptions'], message: 'Data de exceção duplicada' });
  }
});

export const setOperatingStatusSchema = z.object({
  expectedVersion: z.number().int().positive(),
  manualOverride: z.enum(['none', 'open', 'closed']),
  manualOverrideReason: z.string().trim().max(300).nullable().optional(),
  manualOverrideUntil: z.string().datetime({ offset: true }).nullable().optional(),
  isPaused: z.boolean(),
  pauseReason: z.string().trim().max(300).nullable().optional(),
  pauseUntil: z.string().datetime({ offset: true }).nullable().optional(),
}).superRefine((value, ctx) => {
  if (value.manualOverride === 'none' && (value.manualOverrideReason || value.manualOverrideUntil)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Override inativo não aceita motivo ou expiração' });
  }
  if (!value.isPaused && (value.pauseReason || value.pauseUntil)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Pausa inativa não aceita motivo ou expiração' });
  }
});

export type OperatingBreak = z.infer<typeof operatingBreakSchema>;
export type OperatingShift = z.infer<typeof operatingShiftSchema>;
export type OperatingDay = z.infer<typeof operatingDaySchema>;
export type OperatingException = z.infer<typeof operatingExceptionSchema>;
export type ReplaceOperatingScheduleInput = z.infer<typeof replaceOperatingScheduleSchema>;
export type SetOperatingStatusInput = z.infer<typeof setOperatingStatusSchema>;

export type StoreOperatingState = {
  status: 'open' | 'closed' | 'paused';
  reason: string;
  timezone: string;
  localDateTime: string;
  scheduleEnforced: boolean;
  deliveryOutsideHoursPolicy: 'reject' | 'accept';
  pickupOutsideHoursPolicy: 'reject' | 'accept';
  version: number;
  manualOverride: 'none' | 'open' | 'closed';
  isPaused: boolean;
};

export type StoreOperatingConfiguration = {
  state: StoreOperatingState;
  timezone: string;
  scheduleEnforced: boolean;
  deliveryOutsideHoursPolicy: 'reject' | 'accept';
  pickupOutsideHoursPolicy: 'reject' | 'accept';
  manualOverride: 'none' | 'open' | 'closed';
  manualOverrideReason: string | null;
  manualOverrideUntil: string | null;
  isPaused: boolean;
  pauseReason: string | null;
  pauseUntil: string | null;
  version: number;
  weekly: OperatingDay[];
  exceptions: OperatingException[];
  schedulingSupported: false;
};
