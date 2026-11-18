import { z } from 'zod';
import type {
  DeliveryOwnership,
  DeliveryOwnershipSource,
  ExternalCollectionResponsibility,
  ExternalPaymentStatus,
  OrderFulfillmentType,
  OrderOperationalStatus,
} from './orders.js';

export const DELIVERY_ASSIGNABLE_ORDER_STATUSES = [
  'accepted',
  'preparing',
  'ready',
  'dispatched',
] as const;

export type DeliveryAssignableOrderStatus = (typeof DELIVERY_ASSIGNABLE_ORDER_STATUSES)[number];

export const DELIVERY_DRIVER_AVAILABILITY_STATUSES = ['available', 'on_delivery'] as const;
export type DeliveryDriverAvailabilityStatus =
  (typeof DELIVERY_DRIVER_AVAILABILITY_STATUSES)[number];

export const DELIVERY_AVAILABILITY_LABELS: Record<DeliveryDriverAvailabilityStatus, string> = {
  available: 'Disponível',
  on_delivery: 'Em rota',
};

export const assignOrderDriverSchema = z
  .object({
    driverId: z.string().uuid('Selecione um entregador válido.'),
    expectedAssignmentVersion: z
      .number()
      .int('Versão de atribuição inválida.')
      .min(0, 'Versão de atribuição inválida.')
      .max(1_000_000),
    reason: z.string().trim().max(500, 'A justificativa deve ter no máximo 500 caracteres.').optional(),
  })
  .strict();

export type AssignOrderDriverInput = z.infer<typeof assignOrderDriverSchema>;

export const deliveryStatusTransitionSchema = z
  .object({
    expectedStatus: z.enum(['ready', 'dispatched']),
    nextStatus: z.enum(['dispatched', 'delivered']),
    reason: z.string().trim().max(500).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const valid =
      (value.expectedStatus === 'ready' && value.nextStatus === 'dispatched') ||
      (value.expectedStatus === 'dispatched' && value.nextStatus === 'delivered');
    if (!valid) {
      ctx.addIssue({
        code: 'custom',
        path: ['nextStatus'],
        message: 'Transição de entrega inválida. Use ready -> dispatched ou dispatched -> delivered.',
      });
    }
  });

export type DeliveryStatusTransitionInput = z.infer<typeof deliveryStatusTransitionSchema>;

const LEGACY_MARKETPLACE_PARTNER_ZONES = ['Logística 99Food', 'Entrega parceira'] as const;

export type OrderDeliveryOwnershipContext = {
  fulfillment_type?: OrderFulfillmentType | string | null;
  source?: string | null;
  external_provider?: string | null;
  delivery_ownership?: DeliveryOwnership | 'platform' | string | null;
  delivery_zone_name?: string | null;
};

/**
 * Resolve a responsabilidade da entrega por pedido de forma estrita (nunca presume
 * logística da plataforma apenas por `source === '99food'` ou `'ifood'`).
 */
export function resolveOrderDeliveryOwnership(
  order: OrderDeliveryOwnershipContext,
): DeliveryOwnership | null {
  if (order.fulfillment_type && order.fulfillment_type !== 'delivery') {
    return null;
  }

  const explicit = typeof order.delivery_ownership === 'string'
    ? order.delivery_ownership.trim().toLowerCase()
    : '';
  if (explicit === 'merchant') return 'merchant';
  if (explicit === 'marketplace' || explicit === 'platform') return 'marketplace';
  if (explicit === 'unknown') return 'unknown';

  const origin = order.source ?? order.external_provider ?? null;
  if (!origin || origin === 'storefront' || origin === 'pos') {
    return 'merchant';
  }

  // Compatibilidade estrita para registros históricos gravados antes da coluna `delivery_ownership`:
  // apenas rótulos legados inequívocos são interpretados; `'Entrega 99Food'` genérico ou vazio => `'unknown'`.
  const zone = typeof order.delivery_zone_name === 'string' ? order.delivery_zone_name.trim() : '';
  if (zone === 'Entrega própria 99Food' || zone.startsWith('Entrega própria')) {
    return 'merchant';
  }
  if (LEGACY_MARKETPLACE_PARTNER_ZONES.some((prefix) => zone.startsWith(prefix))) {
    return 'marketplace';
  }

  return 'unknown';
}

export function isMarketplacePlatformDelivery(order: OrderDeliveryOwnershipContext): boolean {
  if (order.fulfillment_type !== 'delivery') return false;
  return resolveOrderDeliveryOwnership(order) === 'marketplace';
}

export function isDeliveryOwnershipUnknown(order: OrderDeliveryOwnershipContext): boolean {
  if (order.fulfillment_type !== 'delivery') return false;
  return resolveOrderDeliveryOwnership(order) === 'unknown';
}

export function canAssignDriverToOrder(
  order: OrderDeliveryOwnershipContext & {
    fulfillment_type: OrderFulfillmentType;
    operational_status: OrderOperationalStatus | string;
  },
): boolean {
  if (order.fulfillment_type !== 'delivery') return false;
  if (resolveOrderDeliveryOwnership(order) !== 'merchant') return false;
  return (DELIVERY_ASSIGNABLE_ORDER_STATUSES as readonly string[]).includes(order.operational_status);
}

export function getNextDeliveryAction(
  status: OrderOperationalStatus | string,
  hasAssignedDriver: boolean,
): { nextStatus: 'dispatched' | 'delivered'; label: string } | null {
  if (!hasAssignedDriver) return null;
  if (status === 'ready') return { nextStatus: 'dispatched', label: 'Saiu para entrega' };
  if (status === 'dispatched') return { nextStatus: 'delivered', label: 'Confirmar entrega' };
  return null;
}

export interface DeliveryDriverRef {
  userId: string;
  fullName: string;
  email: string;
}

export interface DeliveryDriverSummary extends DeliveryDriverRef {
  availability: DeliveryDriverAvailabilityStatus;
  activeAssignedCount: number;
  readyCount: number;
  dispatchedCount: number;
  completedCount: number;
}

export interface DeliveryOrderItem {
  id: string;
  orderNumber: number;
  customerName: string;
  customerPhone: string;
  fulfillmentType: OrderFulfillmentType;
  source?: string | null;
  externalProvider?: string | null;
  deliveryOwnership?: DeliveryOwnership | null;
  deliveryOwnershipSource?: DeliveryOwnershipSource | null;
  deliveryZoneName: string | null;
  deliveryAddress: Record<string, unknown> | null;
  deliveryFeeCents: number;
  totalCents: number;
  amountToCollectCents?: number | null;
  collectionResponsibility?: ExternalCollectionResponsibility | null;
  externalPaymentStatus?: ExternalPaymentStatus | null;
  paymentMethod: string;
  paymentStatus: string;
  operationalStatus: OrderOperationalStatus;
  notes: string | null;
  assignedDriverId: string | null;
  assignedAt: string | null;
  assignmentVersion: number;
  assignedDriver: DeliveryDriverRef | null;
  createdAt: string;
  updatedAt: string;
  itemsSummary: Array<{
    quantity: number;
    productName: string;
    variantName: string;
  }>;
}

export interface DeliveryAssignmentHistoryItem {
  id: string;
  orderId: string;
  orderNumber: number | null;
  driverId: string;
  driverName: string;
  driverEmail: string;
  previousDriverId: string | null;
  previousDriverName: string | null;
  assignedByUserId: string;
  assignedByName: string;
  orderStatus: string;
  assignmentVersion: number;
  reason: string | null;
  createdAt: string;
}

export interface DeliveriesOverviewResponse {
  scope: 'dispatcher' | 'driver';
  drivers: DeliveryDriverSummary[];
  awaitingAssignment: DeliveryOrderItem[];
  unknownOwnershipDeliveries?: DeliveryOrderItem[];
  activeDeliveries: DeliveryOrderItem[];
  completedDeliveries: DeliveryOrderItem[];
  assignmentHistory: DeliveryAssignmentHistoryItem[];
}

export interface DriverMyOrdersResponse {
  driverId: string;
  active: DeliveryOrderItem[];
  completed: DeliveryOrderItem[];
}

