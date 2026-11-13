import { z } from 'zod';

export const customerPeriodFilterSchema = z.enum(['all', '7d', '30d', '90d', '180d']);
export type CustomerPeriodFilter = z.infer<typeof customerPeriodFilterSchema>;

export const customerFrequencyFilterSchema = z.enum(['all', 'new', 'recurrent', 'inactive']);
export type CustomerFrequencyFilter = z.infer<typeof customerFrequencyFilterSchema>;

export const customersQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
  search: z.string().trim().max(160).optional(),
  period: customerPeriodFilterSchema.default('all'),
  frequency: customerFrequencyFilterSchema.default('all'),
});
export type CustomersQuery = z.infer<typeof customersQuerySchema>;

export interface CustomerSummary {
  id: string;
  name: string;
  phone: string;
  firstOrderAt: string | null;
  lastOrderAt: string | null;
  totalOrders: number;
  validOrders: number;
  canceledOrders: number;
  totalSpentCents: number;
  avgTicketCents: number;
}

export interface CustomerOrderSummary {
  id: string;
  displayId: string | number;
  operationalStatus: string;
  fulfillmentType: 'delivery' | 'pickup';
  totalCents: number;
  createdAt: string;
  itemsCount: number;
  deliveryZoneName?: string | null;
}

export interface CustomerDetail {
  customer: CustomerSummary;
  orders: CustomerOrderSummary[];
}

export interface CustomerOverviewMetrics {
  totalCustomers: number;
  newCustomers: number;
  recurrentCustomers: number;
  totalOrders: number;
  totalSpentCents: number;
  avgTicketCents: number;
}

export interface CustomersListResponse {
  data: CustomerSummary[];
  total: number;
  limit: number;
  offset: number;
  metrics: CustomerOverviewMetrics;
}

