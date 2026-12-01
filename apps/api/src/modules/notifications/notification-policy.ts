import type { ModuleKey, OperationalNotificationEventType, RoleCode } from '@saas/contracts';
import { hasPermission, Permissions } from '@saas/permissions';

export const ALL_NOTIFICATION_EVENTS: readonly OperationalNotificationEventType[] = [
  'order.created',
  'order.canceled',
  'order.ready',
  'courier.arrived_at_store',
  'integration.degraded',
  'integration.recovered',
];

export const OPERATOR_ORDER_EVENTS: readonly OperationalNotificationEventType[] = [
  'order.created',
  'order.canceled',
  'order.ready',
  'courier.arrived_at_store',
];

export const KITCHEN_ORDER_EVENTS: readonly OperationalNotificationEventType[] = [
  'order.created',
  'order.canceled',
  'order.ready',
];

export const DRIVER_EVENTS: readonly OperationalNotificationEventType[] = ['order.ready'];

export const ALLOWED_PUSH_EVENTS = new Set<OperationalNotificationEventType>(ALL_NOTIFICATION_EVENTS);

/** Explicit allowlist of internal operational routes for Web Push navigation (no query strings or tokens). */
export const ALLOWED_OPERATIONAL_TARGET_PATHS: ReadonlySet<string> = new Set([
  '/orders',
  '/kds',
  '/integrations',
  '/integrations/99food',
]);

export function resolveSafeOperationalTargetPath(
  rawPath: string | null | undefined,
  eventType?: OperationalNotificationEventType,
): string {
  if (typeof rawPath === 'string') {
    const trimmed = rawPath.trim();
    if (trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.includes('\\')) {
      const pathname = trimmed.split(/[?#]/, 1)[0] || '';
      if (ALLOWED_OPERATIONAL_TARGET_PATHS.has(pathname)) {
        return pathname;
      }
    }
  }
  if (eventType === 'integration.degraded' || eventType === 'integration.recovered') {
    return '/integrations';
  }
  return '/orders';
}

export function getRequiredModulesForNotificationEvent(
  eventType: OperationalNotificationEventType,
): readonly ModuleKey[] {
  if (eventType === 'integration.degraded' || eventType === 'integration.recovered') {
    return ['catalog', 'integrations'];
  }
  return ['catalog', 'orders'];
}

export function getAllowedEventTypesForRole(role: RoleCode | null | undefined): OperationalNotificationEventType[] {
  if (!role) return [];
  if (role === 'driver') {
    return [...DRIVER_EVENTS];
  }
  if (role === 'kitchen') {
    return [...KITCHEN_ORDER_EVENTS];
  }
  if (hasPermission(role, Permissions.INTEGRATIONS_VIEW)) {
    return [...ALL_NOTIFICATION_EVENTS];
  }
  if (hasPermission(role, Permissions.ORDERS_VIEW)) {
    return [...OPERATOR_ORDER_EVENTS];
  }
  return [];
}

export function isRowVisibleForActor(
  row: Record<string, any>,
  userId: string,
  role: RoleCode,
  allowedEvents: Set<OperationalNotificationEventType>,
): boolean {
  const evType = row.event_type as OperationalNotificationEventType;
  if (!allowedEvents.has(evType)) return false;
  if (role === 'driver') {
    const assignedDriverId = row.metadata_sanitized?.assignedDriverId;
    return typeof assignedDriverId === 'string' && assignedDriverId === userId;
  }
  return true;
}
