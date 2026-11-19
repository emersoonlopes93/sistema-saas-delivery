import test from 'node:test';
import assert from 'node:assert/strict';
import { Reflector } from '@nestjs/core';
import { Permissions } from '@saas/permissions';
import { PERMISSIONS_KEY } from './core/guards/permissions.guard.js';
import { OperatingHoursController } from './modules/operating-hours/operating-hours.controller.js';
import { OperatingHoursService } from './modules/operating-hours/operating-hours.service.js';

test('MVP-12.1 OperatingHoursController RBAC: status read-only uses STORE_VIEW while writes require STORE_SETTINGS_MANAGE', () => {
  const reflector = new Reflector();
  const statusPerms = reflector.get<string[]>(
    PERMISSIONS_KEY,
    OperatingHoursController.prototype.getStatus,
  );
  const configPerms = reflector.get<string[]>(
    PERMISSIONS_KEY,
    OperatingHoursController.prototype.get,
  );
  const schedulePerms = reflector.get<string[]>(
    PERMISSIONS_KEY,
    OperatingHoursController.prototype.replace,
  );
  const setStatusPerms = reflector.get<string[]>(
    PERMISSIONS_KEY,
    OperatingHoursController.prototype.status,
  );

  assert.deepEqual(statusPerms, [Permissions.STORE_VIEW]);
  assert.deepEqual(configPerms, [Permissions.STORE_SETTINGS_MANAGE]);
  assert.deepEqual(schedulePerms, [Permissions.STORE_SETTINGS_MANAGE]);
  assert.deepEqual(setStatusPerms, [Permissions.STORE_SETTINGS_MANAGE]);
});

test('MVP-12.1 OperatingHoursService.getStatus delegates to evaluate_store_operating_state RPC', async () => {
  let calledRpc = '';
  let calledParams: Record<string, unknown> | null = null;
  const fakeSupabase = {
    getAdminClient() {
      return {
        async rpc(fn: string, params: Record<string, unknown>) {
          calledRpc = fn;
          calledParams = params;
          return {
            data: {
              status: 'paused',
              reason: 'manual_pause',
              timezone: 'America/Sao_Paulo',
              localDateTime: '2026-11-19T03:00:00',
              scheduleEnforced: false,
              deliveryOutsideHoursPolicy: 'reject',
              pickupOutsideHoursPolicy: 'reject',
              version: 2,
              manualOverride: 'none',
              isPaused: true,
            },
            error: null,
          };
        },
      };
    },
  };

  const service = new OperatingHoursService(fakeSupabase as any);
  const result = await service.getStatus('tenant-1', 'store-1');
  assert.equal(calledRpc, 'evaluate_store_operating_state');
  assert.deepEqual(calledParams, { p_tenant_id: 'tenant-1', p_store_id: 'store-1' });
  assert.equal(result.status, 'paused');
  assert.equal(result.reason, 'manual_pause');
});
