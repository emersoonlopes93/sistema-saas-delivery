import { z } from 'zod';

export const cashMovementTypeSchema = z.enum(['supply', 'bleed']);
export type CashMovementType = z.infer<typeof cashMovementTypeSchema>;

export const cashSessionStatusSchema = z.enum(['open', 'closed']);
export type CashSessionStatus = z.infer<typeof cashSessionStatusSchema>;

export const openCashSessionInputSchema = z.object({
  openingBalanceCents: z.number().int().min(0, 'O saldo inicial não pode ser negativo').max(100000000),
  notes: z.string().trim().max(500).optional(),
  idempotencyKey: z.string().uuid().optional(),
});
export type OpenCashSessionInput = z.infer<typeof openCashSessionInputSchema>;

export const addCashMovementInputSchema = z.object({
  type: cashMovementTypeSchema,
  amountCents: z.number().int().min(1, 'O valor da movimentação deve ser maior que zero').max(100000000),
  reason: z.string().trim().min(3, 'O motivo deve conter ao menos 3 caracteres').max(500),
  idempotencyKey: z.string().uuid().optional(),
});
export type AddCashMovementInput = z.infer<typeof addCashMovementInputSchema>;

export const closeCashSessionInputSchema = z.object({
  closingBalanceCents: z.number().int().min(0, 'O valor contado não pode ser negativo').max(100000000),
  differenceReason: z.string().trim().max(500).optional(),
  notes: z.string().trim().max(500).optional(),
});
export type CloseCashSessionInput = z.infer<typeof closeCashSessionInputSchema>;

export const cashSessionsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
  status: z.enum(['all', 'open', 'closed']).default('all'),
  period: z.enum(['all', 'today', '7d', '30d']).default('all'),
});
export type CashSessionsQuery = z.infer<typeof cashSessionsQuerySchema>;

export interface CashMovementItem {
  id: string;
  cashSessionId: string;
  type: CashMovementType;
  amountCents: number;
  reason: string;
  performedByUserId: string;
  performedByName?: string | null;
  createdAt: string;
}

export interface CashSessionSummary {
  id: string;
  status: CashSessionStatus;
  openedAt: string;
  closedAt: string | null;
  openedByUserId: string;
  openedByName?: string | null;
  closedByUserId: string | null;
  closedByName?: string | null;
  openingBalanceCents: number;
  closingBalanceCents: number | null;
  expectedBalanceCents: number | null;
  differenceCents: number | null;
  differenceReason?: string | null;
  notes?: string | null;
  cashSalesCents: number;
  cashRefundsCents: number;
  suppliesCents: number;
  bleedsCents: number;
  pixSalesCents: number;
  cardSalesCents: number;
  currentBalanceCents: number;
}

export interface CashSessionDetail extends CashSessionSummary {
  movements: CashMovementItem[];
}

export interface CashSessionsListResponse {
  data: CashSessionSummary[];
  total: number;
  limit: number;
  offset: number;
}

export interface CashCurrentResponse {
  session: CashSessionDetail | null;
}

