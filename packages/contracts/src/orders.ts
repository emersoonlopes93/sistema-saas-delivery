import { z } from 'zod';

const uuid = z.string().uuid();
const cents = z.number().int().min(0).max(100_000_000);
const phone = z.string().trim().min(8).max(30).regex(/^[0-9+()\-\s]+$/);

export const checkoutInputSchema = z.object({
  idempotencyKey: uuid,
  expectedSubtotalCents: cents,
  customer: z.object({ name: z.string().trim().min(2).max(160), phone }).strict(),
  fulfillmentType: z.enum(['delivery', 'pickup']),
  deliveryZoneId: uuid.optional(),
  deliveryAddress: z.object({
    zipCode: z.string().trim().min(3).max(20), street: z.string().trim().min(2).max(160),
    number: z.string().trim().min(1).max(30), complement: z.string().trim().max(100).optional(),
    neighborhood: z.string().trim().min(2).max(100), city: z.string().trim().min(2).max(100), reference: z.string().trim().max(250).optional(),
  }).strict().optional(),
  paymentMethod: z.enum(['cash', 'card', 'pix']),
  changeForCents: cents.optional(),
  notes: z.string().trim().max(1000).optional(),
  items: z.array(z.object({ productId: uuid, variantId: uuid, quantity: z.number().int().min(1).max(50), selections: z.array(z.object({ optionId: uuid, quantity: z.number().int().min(1).max(100) }).strict()).max(100) }).strict()).min(1).max(30),
}).strict().superRefine((value, ctx) => {
  if (value.fulfillmentType === 'delivery' && (!value.deliveryZoneId || !value.deliveryAddress)) ctx.addIssue({ code: 'custom', message: 'Entrega exige zona e endereço' });
  if (value.fulfillmentType === 'pickup' && (value.deliveryZoneId || value.deliveryAddress)) ctx.addIssue({ code: 'custom', message: 'Retirada não usa endereço' });
  if (value.paymentMethod !== 'cash' && value.changeForCents !== undefined) ctx.addIssue({ code: 'custom', message: 'Troco é exclusivo para dinheiro' });
});
export type CheckoutInput = z.infer<typeof checkoutInputSchema>;

export const orderOperationalStatusSchema = z.enum(['pending', 'accepted', 'preparing', 'ready', 'dispatched', 'delivered', 'canceled']);
export type OrderOperationalStatus = z.infer<typeof orderOperationalStatusSchema>;
export const orderStatusTransitionSchema = z.object({
  expectedStatus: orderOperationalStatusSchema,
  nextStatus: orderOperationalStatusSchema,
  reason: z.string().trim().min(3).max(500).optional(),
}).strict().superRefine((value, ctx) => {
  if (value.nextStatus === 'canceled' && !value.reason) ctx.addIssue({ code: 'custom', message: 'Cancelamento exige justificativa' });
});
export type OrderStatusTransition = z.infer<typeof orderStatusTransitionSchema>;
