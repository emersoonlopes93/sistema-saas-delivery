'use client';

import { Input, Label } from '@saas/ui';

export interface ScheduleDraft {
  validFrom: string;
  validUntil: string;
  daysOfWeek: number[];
  timeStart: string;
  timeEnd: string;
}

const WEEK_DAYS = [
  { value: 1, label: 'Seg' },
  { value: 2, label: 'Ter' },
  { value: 3, label: 'Qua' },
  { value: 4, label: 'Qui' },
  { value: 5, label: 'Sex' },
  { value: 6, label: 'Sáb' },
  { value: 7, label: 'Dom' },
] as const;

export function toLocalDateTimeInput(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fromApiSchedule(schedule?: {
  validFrom?: string | null;
  validUntil?: string | null;
  daysOfWeek?: number[] | null;
  timeStart?: string | null;
  timeEnd?: string | null;
} | null): ScheduleDraft {
  return {
    validFrom: toLocalDateTimeInput(schedule?.validFrom),
    validUntil: toLocalDateTimeInput(schedule?.validUntil),
    daysOfWeek: Array.isArray(schedule?.daysOfWeek) ? [...schedule.daysOfWeek] : [],
    timeStart: schedule?.timeStart ? schedule.timeStart.slice(0, 5) : '',
    timeEnd: schedule?.timeEnd ? schedule.timeEnd.slice(0, 5) : '',
  };
}

export function toApiSchedule(draft: ScheduleDraft) {
  const validFrom = draft.validFrom.trim() ? new Date(draft.validFrom).toISOString() : null;
  const validUntil = draft.validUntil.trim() ? new Date(draft.validUntil).toISOString() : null;
  const timeStart = draft.timeStart.trim() ? draft.timeStart.trim() : null;
  const timeEnd = draft.timeEnd.trim() ? draft.timeEnd.trim() : null;
  if ((timeStart === null) !== (timeEnd === null)) {
    throw new Error('Informe horário inicial e final juntos no agendamento.');
  }
  if (timeStart && timeStart === timeEnd) {
    throw new Error('Horário inicial e final devem ser diferentes.');
  }
  if (validFrom && validUntil && new Date(validUntil) <= new Date(validFrom)) {
    throw new Error('A data final de vigência deve ser posterior à data inicial.');
  }
  return {
    validFrom,
    validUntil,
    daysOfWeek: draft.daysOfWeek.length ? [...draft.daysOfWeek].sort((a, b) => a - b) : null,
    timeStart,
    timeEnd,
  };
}

export function CommercialScheduleFields({
  idPrefix,
  value,
  onChange,
  disabled = false,
}: {
  idPrefix: string;
  value: ScheduleDraft;
  onChange: (next: ScheduleDraft) => void;
  disabled?: boolean;
}) {
  function toggleDay(day: number) {
    if (disabled) return;
    const exists = value.daysOfWeek.includes(day);
    onChange({
      ...value,
      daysOfWeek: exists
        ? value.daysOfWeek.filter((d) => d !== day)
        : [...value.daysOfWeek, day].sort((a, b) => a - b),
    });
  }

  return (
    <div className="space-y-3 rounded-xl border border-border bg-muted/20 p-4">
      <div>
        <p className="text-sm font-semibold text-foreground">Agendamento comercial (fuso da unidade)</p>
        <p className="text-xs text-muted-foreground">Deixe em branco para exibir todos os dias e horários.</p>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <Label htmlFor={`${idPrefix}-valid-from`}>Início da vigência</Label>
          <Input
            id={`${idPrefix}-valid-from`}
            type="datetime-local"
            value={value.validFrom}
            disabled={disabled}
            onChange={(e) => onChange({ ...value, validFrom: e.target.value })}
          />
        </div>
        <div>
          <Label htmlFor={`${idPrefix}-valid-until`}>Fim da vigência</Label>
          <Input
            id={`${idPrefix}-valid-until`}
            type="datetime-local"
            value={value.validUntil}
            disabled={disabled}
            onChange={(e) => onChange({ ...value, validUntil: e.target.value })}
          />
        </div>
      </div>

      <div>
        <span className="mb-1.5 block text-xs font-medium text-foreground">Dias da semana ativos</span>
        <div className="flex flex-wrap gap-1.5">
          {WEEK_DAYS.map((day) => {
            const active = value.daysOfWeek.includes(day.value);
            return (
              <button
                key={day.value}
                type="button"
                disabled={disabled}
                onClick={() => toggleDay(day.value)}
                className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
                  active
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground'
                }`}
              >
                {day.label}
              </button>
            );
          })}
          {value.daysOfWeek.length > 0 && !disabled && (
            <button
              type="button"
              onClick={() => onChange({ ...value, daysOfWeek: [] })}
              className="rounded-lg px-2 py-1 text-xs text-muted-foreground underline hover:text-foreground"
            >
              Todos os dias
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label htmlFor={`${idPrefix}-time-start`}>Horário inicial</Label>
          <Input
            id={`${idPrefix}-time-start`}
            type="time"
            value={value.timeStart}
            disabled={disabled}
            onChange={(e) => onChange({ ...value, timeStart: e.target.value })}
          />
        </div>
        <div>
          <Label htmlFor={`${idPrefix}-time-end`}>Horário final</Label>
          <Input
            id={`${idPrefix}-time-end`}
            type="time"
            value={value.timeEnd}
            disabled={disabled}
            onChange={(e) => onChange({ ...value, timeEnd: e.target.value })}
          />
        </div>
      </div>
    </div>
  );
}
