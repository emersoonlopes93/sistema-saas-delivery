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

export type PublicStoreOperatingState = Omit<StoreOperatingState, 'localDateTime'>;

const HARD_BLOCK_REASONS = new Set([
  'manual_closed',
  'manual_pause',
  'exception_closed',
  'scheduled_break',
  'schedule_not_configured',
]);

export function describeStoreOperatingState(
  operating: Pick<
    StoreOperatingState,
    'status' | 'reason' | 'deliveryOutsideHoursPolicy' | 'pickupOutsideHoursPolicy'
  >,
): {
  badgeLabel: 'Aberta' | 'Fechada' | 'Em pausa';
  panelLabel: 'Aberta' | 'Fechada' | 'Pausada';
  reasonText: string;
} {
  const badgeLabel =
    operating.status === 'open'
      ? 'Aberta'
      : operating.status === 'paused'
        ? 'Em pausa'
        : 'Fechada';
  const panelLabel =
    operating.status === 'open'
      ? 'Aberta'
      : operating.status === 'paused'
        ? 'Pausada'
        : 'Fechada';

  const reasonMap: Record<string, string> = {
    manual_closed: 'A loja foi fechada manualmente no momento.',
    manual_pause: 'A loja está em pausa temporária no momento.',
    exception_closed: 'A loja está fechada hoje por horário especial ou feriado.',
    scheduled_break: 'A loja está em intervalo programado no momento.',
    schedule_not_configured: 'Horário de funcionamento não configurado.',
    manual_open: 'Loja aberta manualmente pelo painel.',
    schedule_not_enforced: 'Atendendo normalmente.',
    exception: 'Aberta em horário especial.',
    weekly: 'Dentro do horário de funcionamento.',
    schedule: 'Dentro do horário de funcionamento.',
  };

  let reasonText = reasonMap[operating.reason];
  if (!reasonText) {
    if (operating.status === 'open') {
      reasonText = 'Atendendo normalmente.';
    } else if (operating.status === 'paused') {
      reasonText = 'A loja está em pausa temporária no momento.';
    } else {
      const acceptsDelivery = operating.deliveryOutsideHoursPolicy === 'accept';
      const acceptsPickup = operating.pickupOutsideHoursPolicy === 'accept';
      if (acceptsDelivery && acceptsPickup) {
        reasonText = 'Fora do horário regular, mas aceitando pedidos para entrega e retirada.';
      } else if (acceptsDelivery) {
        reasonText = 'Fora do horário regular (entrega continua disponível).';
      } else if (acceptsPickup) {
        reasonText = 'Fora do horário regular (retirada na loja continua disponível).';
      } else {
        reasonText = 'Fora do horário de funcionamento no momento.';
      }
    }
  }

  return { badgeLabel, panelLabel, reasonText };
}

export function evaluateStorefrontCheckoutAvailability(
  operating: PublicStoreOperatingState | null | undefined,
  fulfillmentType: 'delivery' | 'pickup',
): {
  state: 'unknown' | 'open' | 'blocked' | 'outside_hours_accepted';
  canConfirm: boolean;
  badgeLabel: 'Aberta' | 'Fechada' | 'Em pausa' | 'Indisponível';
  reasonText: string;
} {
  if (!operating) {
    return {
      state: 'unknown',
      canConfirm: false,
      badgeLabel: 'Indisponível',
      reasonText: 'Não foi possível confirmar a disponibilidade da loja no momento.',
    };
  }

  const described = describeStoreOperatingState(operating);
  if (operating.status === 'open') {
    return {
      state: 'open',
      canConfirm: true,
      badgeLabel: described.badgeLabel,
      reasonText: described.reasonText,
    };
  }

  if (HARD_BLOCK_REASONS.has(operating.reason)) {
    return {
      state: 'blocked',
      canConfirm: false,
      badgeLabel: described.badgeLabel,
      reasonText: described.reasonText,
    };
  }

  const policy =
    fulfillmentType === 'delivery'
      ? operating.deliveryOutsideHoursPolicy
      : operating.pickupOutsideHoursPolicy;

  if (policy === 'accept') {
    return {
      state: 'outside_hours_accepted',
      canConfirm: true,
      badgeLabel: described.badgeLabel,
      reasonText:
        fulfillmentType === 'delivery'
          ? 'Fora do horário regular, mas a loja aceita pedidos para entrega no momento.'
          : 'Fora do horário regular, mas a loja aceita pedidos para retirada no momento.',
    };
  }

  return {
    state: 'blocked',
    canConfirm: false,
    badgeLabel: described.badgeLabel,
    reasonText:
      operating.reason === 'outside_hours' ||
      operating.reason === 'outside_schedule' ||
      !described.reasonText
        ? 'A loja está fora do horário de funcionamento para esta modalidade.'
        : described.reasonText,
  };
}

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
