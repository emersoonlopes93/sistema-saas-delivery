import type { FinancePeriodPreset } from '@saas/contracts';

export const DEFAULT_STORE_TIMEZONE = 'America/Sao_Paulo';

export function resolveStoreTimezone(raw: unknown): {
  timezone: string;
  timezoneSource: 'store_settings' | 'default';
} {
  if (typeof raw === 'string' && raw.trim().length > 0) {
    const candidate = raw.trim();
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: candidate });
      return { timezone: candidate, timezoneSource: 'store_settings' };
    } catch {
      // Invalid IANA timezone falls back to default
    }
  }
  return { timezone: DEFAULT_STORE_TIMEZONE, timezoneSource: 'default' };
}

export function formatDateInTimezone(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

export function shiftDateStr(dateStr: string, deltaDays: number): string {
  const [y = 1970, m = 1, d = 1] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays, 12, 0, 0));
  return dt.toISOString().slice(0, 10);
}

function timezoneOffsetMs(utcInstant: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(utcInstant);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value ?? 0);
  const hour = get('hour') === 24 ? 0 : get('hour');
  const tzAsUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    hour,
    get('minute'),
    get('second'),
  );
  return tzAsUtc - utcInstant.getTime();
}

export function localMidnightToUtc(dateStr: string, timeZone: string): Date {
  const [y = 1970, m = 1, d = 1] = dateStr.split('-').map(Number);
  const utcGuess = Date.UTC(y, m - 1, d, 0, 0, 0);
  const firstOffset = timezoneOffsetMs(new Date(utcGuess), timeZone);
  const firstPass = new Date(utcGuess - firstOffset);
  const secondOffset = timezoneOffsetMs(firstPass, timeZone);
  return new Date(utcGuess - secondOffset);
}

function lastDayOfMonth(year: number, month: number): string {
  const dt = new Date(Date.UTC(year, month, 0, 12, 0, 0));
  return dt.toISOString().slice(0, 10);
}

export interface ResolvedDateRange {
  todayStr: string;
  startDateStr: string;
  endDateStr: string;
  rangeStartUtc: Date;
  rangeEndExclusiveUtc: Date;
  days: string[];
}

export function resolveFinanceDateRange(
  period: FinancePeriodPreset,
  timeZone: string,
  customStartDate?: string,
  customEndDate?: string,
  now = new Date(),
): ResolvedDateRange {
  const todayStr = formatDateInTimezone(now, timeZone);
  const [year = 1970, month = 1] = todayStr.split('-').map(Number);

  let startDateStr: string;
  let endDateStr: string;

  switch (period) {
    case 'today':
      startDateStr = todayStr;
      endDateStr = todayStr;
      break;
    case '7d':
      startDateStr = shiftDateStr(todayStr, -6);
      endDateStr = todayStr;
      break;
    case '30d':
      startDateStr = shiftDateStr(todayStr, -29);
      endDateStr = todayStr;
      break;
    case 'current_month': {
      const mm = String(month).padStart(2, '0');
      startDateStr = `${year}-${mm}-01`;
      endDateStr = lastDayOfMonth(year, month);
      break;
    }
    case 'previous_month': {
      const prevMonth = month === 1 ? 12 : month - 1;
      const prevYear = month === 1 ? year - 1 : year;
      const mm = String(prevMonth).padStart(2, '0');
      startDateStr = `${prevYear}-${mm}-01`;
      endDateStr = lastDayOfMonth(prevYear, prevMonth);
      break;
    }
    case 'custom': {
      startDateStr = customStartDate ?? todayStr;
      endDateStr = customEndDate ?? todayStr;
      break;
    }
  }

  const rangeStartUtc = localMidnightToUtc(startDateStr, timeZone);
  const rangeEndExclusiveUtc = localMidnightToUtc(shiftDateStr(endDateStr, 1), timeZone);

  const days: string[] = [];
  let cursor = startDateStr;
  let guard = 0;
  while (cursor <= endDateStr && guard < 400) {
    days.push(cursor);
    cursor = shiftDateStr(cursor, 1);
    guard += 1;
  }

  return {
    todayStr,
    startDateStr,
    endDateStr,
    rangeStartUtc,
    rangeEndExclusiveUtc,
    days,
  };
}

