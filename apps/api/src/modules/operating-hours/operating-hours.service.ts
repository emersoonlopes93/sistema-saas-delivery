import { ConflictException, Injectable, InternalServerErrorException } from '@nestjs/common';
import type {
  OperatingBreak,
  OperatingDay,
  OperatingException,
  OperatingShift,
  ReplaceOperatingScheduleInput,
  SetOperatingStatusInput,
  StoreOperatingConfiguration,
  StoreOperatingState,
} from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';

@Injectable()
export class OperatingHoursService {
  constructor(private readonly supabase: SupabaseService) {}
  private get db() { return this.supabase.getAdminClient(); }

  async getStatus(tenantId: string, storeId: string): Promise<StoreOperatingState> {
    const { data, error } = await this.db.rpc('evaluate_store_operating_state', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
    });
    if (error || !data) {
      throw new InternalServerErrorException('Não foi possível consultar o estado operacional da loja');
    }
    return data as StoreOperatingState;
  }

  async getConfiguration(tenantId: string, storeId: string): Promise<StoreOperatingConfiguration> {
    const [status, store, hours, breaks, exceptionDays, exceptionHours, exceptionBreaks, state] = await Promise.all([
      this.db.from('store_operating_status').select('*').eq('tenant_id', tenantId).eq('store_id', storeId).single(),
      this.db.from('stores').select('settings').eq('tenant_id', tenantId).eq('id', storeId).single(),
      this.db.from('store_operating_hours').select('id,day_of_week,open_time,close_time,spans_next_day').eq('tenant_id', tenantId).eq('store_id', storeId).order('day_of_week').order('open_time'),
      this.db.from('store_operating_breaks').select('operating_hour_id,break_start_time,break_end_time,spans_next_day').eq('tenant_id', tenantId).eq('store_id', storeId).order('break_start_time'),
      this.db.from('store_operating_exception_days').select('id,exception_date,is_closed,description').eq('tenant_id', tenantId).eq('store_id', storeId).order('exception_date'),
      this.db.from('store_operating_exception_hours').select('id,exception_day_id,open_time,close_time,spans_next_day').eq('tenant_id', tenantId).eq('store_id', storeId).order('open_time'),
      this.db.from('store_operating_exception_breaks').select('exception_hour_id,break_start_time,break_end_time,spans_next_day').eq('tenant_id', tenantId).eq('store_id', storeId).order('break_start_time'),
      this.db.rpc('evaluate_store_operating_state', { p_tenant_id: tenantId, p_store_id: storeId }),
    ]);
    const failed = [status, store, hours, breaks, exceptionDays, exceptionHours, exceptionBreaks, state].find((result) => result.error);
    if (failed?.error || !status.data || !store.data || !state.data) {
      throw new InternalServerErrorException('Não foi possível carregar os horários da loja');
    }

    const weeklyBreaks = new Map<string, OperatingBreak[]>();
    for (const row of breaks.data ?? []) {
      const list = weeklyBreaks.get(row.operating_hour_id) ?? [];
      list.push({ startTime: row.break_start_time.slice(0, 5), endTime: row.break_end_time.slice(0, 5), spansNextDay: row.spans_next_day });
      weeklyBreaks.set(row.operating_hour_id, list);
    }
    const weekly: OperatingDay[] = Array.from({ length: 7 }, (_, dayOfWeek) => ({ dayOfWeek, shifts: [] }));
    for (const row of hours.data ?? []) {
      weekly[row.day_of_week].shifts.push({
        openTime: row.open_time.slice(0, 5),
        closeTime: row.close_time.slice(0, 5),
        spansNextDay: row.spans_next_day,
        breaks: weeklyBreaks.get(row.id) ?? [],
      });
    }

    const specialBreaks = new Map<string, OperatingBreak[]>();
    for (const row of exceptionBreaks.data ?? []) {
      const list = specialBreaks.get(row.exception_hour_id) ?? [];
      list.push({ startTime: row.break_start_time.slice(0, 5), endTime: row.break_end_time.slice(0, 5), spansNextDay: row.spans_next_day });
      specialBreaks.set(row.exception_hour_id, list);
    }
    const shiftsByException = new Map<string, OperatingShift[]>();
    for (const row of exceptionHours.data ?? []) {
      const list = shiftsByException.get(row.exception_day_id) ?? [];
      list.push({
        openTime: row.open_time.slice(0, 5),
        closeTime: row.close_time.slice(0, 5),
        spansNextDay: row.spans_next_day,
        breaks: specialBreaks.get(row.id) ?? [],
      });
      shiftsByException.set(row.exception_day_id, list);
    }
    const exceptions: OperatingException[] = (exceptionDays.data ?? []).map((row) => ({
      date: row.exception_date,
      isClosed: row.is_closed,
      ...(row.description ? { description: row.description } : {}),
      shifts: shiftsByException.get(row.id) ?? [],
    }));
    const rawSettings = store.data.settings && typeof store.data.settings === 'object'
      ? store.data.settings as Record<string, unknown>
      : {};

    return {
      state: state.data as StoreOperatingState,
      timezone: typeof rawSettings.timezone === 'string' ? rawSettings.timezone : 'America/Sao_Paulo',
      scheduleEnforced: status.data.schedule_enforced,
      deliveryOutsideHoursPolicy: status.data.delivery_outside_hours_policy,
      pickupOutsideHoursPolicy: status.data.pickup_outside_hours_policy,
      manualOverride: status.data.manual_override,
      manualOverrideReason: status.data.manual_override_reason,
      manualOverrideUntil: status.data.manual_override_until,
      isPaused: status.data.is_paused,
      pauseReason: status.data.pause_reason,
      pauseUntil: status.data.pause_until,
      version: Number(status.data.version),
      weekly,
      exceptions,
      schedulingSupported: false,
    };
  }

  async replaceSchedule(tenantId: string, storeId: string, actorId: string, input: ReplaceOperatingScheduleInput) {
    const { expectedVersion, ...config } = input;
    const result = await this.db.rpc('replace_store_operating_schedule', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_actor_id: actorId,
      p_expected_version: expectedVersion,
      p_config: config,
    });
    if (result.error?.code === '40001' || result.error?.message?.includes('operating_schedule_stale')) {
      throw new ConflictException('Os horários foram alterados em outra sessão. Recarregue antes de salvar.');
    }
    if (result.error) throw new InternalServerErrorException('Não foi possível salvar os horários da loja');
    return this.getConfiguration(tenantId, storeId);
  }

  async setStatus(tenantId: string, storeId: string, actorId: string, input: SetOperatingStatusInput) {
    const result = await this.db.rpc('set_store_operating_status', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_actor_id: actorId,
      p_expected_version: input.expectedVersion,
      p_manual_override: input.manualOverride,
      p_manual_override_reason: input.manualOverrideReason ?? null,
      p_manual_override_until: input.manualOverrideUntil ?? null,
      p_is_paused: input.isPaused,
      p_pause_reason: input.pauseReason ?? null,
      p_pause_until: input.pauseUntil ?? null,
    });
    if (result.error?.code === '40001' || result.error?.message?.includes('operating_schedule_stale')) {
      throw new ConflictException('O estado da loja foi alterado em outra sessão. Recarregue antes de salvar.');
    }
    if (result.error) throw new InternalServerErrorException('Não foi possível alterar o estado da loja');
    return this.getConfiguration(tenantId, storeId);
  }
}
