import { z } from 'zod';

export const ifoodConnectionVersionSchema = z.number().int().min(0).max(2_147_483_646);
export const requestIFoodBindingSchema = z.object({
  merchantId: z.string().uuid(),
  expectedVersion: ifoodConnectionVersionSchema,
}).strict();
export const changeIFoodConnectionSchema = z.object({ expectedVersion: ifoodConnectionVersionSchema }).strict();
export type RequestIFoodBindingInput = z.infer<typeof requestIFoodBindingSchema>;
export type ChangeIFoodConnectionInput = z.infer<typeof changeIFoodConnectionSchema>;

/** No token, application credentials, raw provider response or ownership assertion. */
export const ifoodConnectionStateSchema = z.object({
  connectionId: z.string().uuid().nullable(), provider: z.literal('ifood'),
  status: z.enum(['not_configured', 'awaiting_authorization', 'error', 'disconnected']),
  version: z.number().int().min(0).max(2_147_483_647),
  merchantId: z.string().uuid().nullable(), merchantName: z.string().min(1).max(255).nullable(),
  accessVerifiedAt: z.string().datetime({ offset: true }).nullable(),
  verificationExpiresAt: z.string().datetime({ offset: true }).nullable(),
  revokedAt: z.string().datetime({ offset: true }).nullable(),
  enabled: z.literal(false), ownershipVerified: z.literal(false),
  remoteRevocationConfirmed: z.literal(false),
  activationBlockedReason: z.literal('IFOOD_OWNERSHIP_NOT_VERIFIED'),
});
export const ifoodConnectionOperationSchema = z.object({
  state: ifoodConnectionStateSchema, replayed: z.boolean(),
  appliedVersion: z.number().int().min(0).max(2_147_483_647).nullable(),
  outcome: z.enum(['none', 'pending_ownership', 'disconnected', 'revoked', 'expired', 'denied']),
});
export type IFoodConnectionState = z.infer<typeof ifoodConnectionStateSchema>;
export type IFoodConnectionOperation = z.infer<typeof ifoodConnectionOperationSchema>;
