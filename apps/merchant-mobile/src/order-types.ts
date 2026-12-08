import type {
  OrderOperationalStatus,
  OrderFulfillmentType,
  DeliveryOwnership,
} from "@saas/contracts";
export interface Order {
  id: string;
  order_number: number;
  customer_name: string;
  customer_phone?: string;
  source?: "storefront" | "pos" | "99food" | "ifood";
  external_provider?: string;
  operational_status: OrderOperationalStatus;
  fulfillment_type: OrderFulfillmentType;
  delivery_ownership?: DeliveryOwnership;
  total_cents: number;
  subtotal_cents?: number;
  discount_cents?: number;
  delivery_fee_cents?: number;
  payment_method?: string;
  payment_status: string;
  notes?: string;
  customer_paid_cents?: number;
  amount_to_collect_cents?: number;
  external_payment_status?: string;
  created_at: string;
  assigned_driver_id?: string;
  assignment_version?: number;
  assigned_driver?: { full_name?: string };
  delivery_address?: Record<string, string | boolean | null>;
  order_items?: {
    id: string;
    product_name: string;
    variant_name?: string;
    quantity: number;
    total_cents?: number;
    notes?: string;
    item_kind?: string;
    composition_snapshot?: unknown;
    order_item_modifiers?: {
      id: string;
      quantity: number;
      option_name?: string;
      modifier_name?: string;
    }[];
  }[];
  order_status_history?: {
    id: string;
    new_status: OrderOperationalStatus;
    created_at: string;
    reason?: string;
  }[];
}
