import type { ModuleKey, OperationalNotificationEventType, RoleCode } from '@saas/contracts';
import { hasPermission, Permissions } from '@saas/permissions';

export const ALL_NOTIFICATION_EVENTS: readonly OperationalNotificationEventType[] = [
  'order.created',
  'order.canceled',
  'order.ready',
  'order.acceptance_delayed',
  'order.preparation_delayed',
  'courier.arrived_at_store',
  'courier.waiting_pickup_delayed',
  'integration.degraded',
  'integration.recovered',
  'inventory.low_stock',
  'inventory.out_of_stock',
  'inventory.negative_stock',
  'inventory.production_needed',
  'printing.job_failed',
  'pricing.margin_below_target',
  'pricing.negative_contribution',
  'delivery.assigned',
  'delivery.unassigned',
];

export const OPERATOR_ORDER_EVENTS: readonly OperationalNotificationEventType[] = [
  'order.created',
  'order.canceled',
  'order.ready',
  'order.acceptance_delayed',
  'order.preparation_delayed',
  'courier.arrived_at_store',
  'courier.waiting_pickup_delayed',
];

export const KITCHEN_ORDER_EVENTS: readonly OperationalNotificationEventType[] = [
  'order.created',
  'order.canceled',
  'order.ready',
  'order.preparation_delayed',
];

export const INTEGRATION_EVENTS: readonly OperationalNotificationEventType[] = [
  'integration.degraded',
  'integration.recovered',
];

export const INVENTORY_EVENTS: readonly OperationalNotificationEventType[] = [
  'inventory.low_stock',
  'inventory.out_of_stock',
  'inventory.negative_stock',
  'inventory.production_needed',
];

export const PRINTING_EVENTS: readonly OperationalNotificationEventType[] = [
  'printing.job_failed',
];

export const PRICING_EVENTS: readonly OperationalNotificationEventType[] = [
  'pricing.margin_below_target',
  'pricing.negative_contribution',
];

export const DRIVER_EVENTS: readonly OperationalNotificationEventType[] = [
  'order.ready',
  'delivery.assigned',
  'delivery.unassigned',
];

export const DRIVER_ONLY_EVENTS: ReadonlySet<OperationalNotificationEventType> = new Set([
  'delivery.assigned',
  'delivery.unassigned',
]);

export const ALLOWED_PUSH_EVENTS = new Set<OperationalNotificationEventType>(ALL_NOTIFICATION_EVENTS);

/** Explicit allowlist of internal operational routes for Web Push navigation (no query strings or tokens). */
export const ALLOWED_OPERATIONAL_TARGET_PATHS: ReadonlySet<string> = new Set([
  '/orders',
  '/deliveries',
  '/kds',
  '/integrations',
  '/integrations/99food',
  '/inventory',
  '/inventory/pricing',
  '/settings/printing',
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
  if (eventType?.startsWith('inventory.')) {
    return '/inventory';
  }
  if (eventType?.startsWith('pricing.')) {
    return '/inventory/pricing';
  }
  if (eventType === 'printing.job_failed') {
    return '/settings/printing';
  }
  if (eventType?.startsWith('delivery.')) {
    return '/deliveries';
  }
  return '/orders';
}

export function getRequiredModulesForNotificationEvent(
  eventType: OperationalNotificationEventType,
): readonly ModuleKey[] {
  if (eventType === 'integration.degraded' || eventType === 'integration.recovered') {
    return ['catalog', 'integrations'];
  }
  if (eventType.startsWith('inventory.') || eventType.startsWith('pricing.')) {
    return ['catalog', 'inventory'];
  }
  if (eventType.startsWith('delivery.')) {
    return ['catalog', 'orders', 'delivery_fleet'];
  }
  return ['catalog', 'orders'];
}

export function getAllowedEventTypesForRole(
  role: RoleCode | null | undefined,
  activeModules?: ReadonlySet<string> | null,
): OperationalNotificationEventType[] {
  if (!role) return [];
  if (role === 'driver') {
    return [...DRIVER_EVENTS];
  }
  const allowed = new Set<OperationalNotificationEventType>();
  if (role === 'kitchen') {
    for (const ev of KITCHEN_ORDER_EVENTS) allowed.add(ev);
  } else if (hasPermission(role, Permissions.ORDERS_VIEW)) {
    for (const ev of OPERATOR_ORDER_EVENTS) allowed.add(ev);
  }
  if (
    hasPermission(role, Permissions.INTEGRATIONS_VIEW) &&
    (!activeModules || activeModules.has('integrations'))
  ) {
    for (const ev of INTEGRATION_EVENTS) allowed.add(ev);
  }
  if (
    hasPermission(role, Permissions.INVENTORY_VIEW) &&
    (!activeModules || activeModules.has('inventory'))
  ) {
    for (const ev of INVENTORY_EVENTS) allowed.add(ev);
    for (const ev of PRICING_EVENTS) allowed.add(ev);
  }
  if (hasPermission(role, Permissions.PRINTING_VIEW)) {
    for (const ev of PRINTING_EVENTS) allowed.add(ev);
  }
  return ALL_NOTIFICATION_EVENTS.filter((ev) => allowed.has(ev));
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
