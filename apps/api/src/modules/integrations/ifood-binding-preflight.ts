import { assertIFoodUuid, type IFoodCentralizedAuthClient } from './ifood-auth.client.js';

export interface IFoodBindingContext {
  tenantId: string;
  storeId: string;
  actorUserId: string;
}

export class IFoodBindingError extends Error {
  constructor(readonly code: 'merchant_already_bound' | 'store_already_bound') {
    super(`IFOOD_${code.toUpperCase()}`);
    this.name = 'IFoodBindingError';
  }
}

/**
 * Read-only foundation, not a connect endpoint or a durable authorization proof.
 * The host must supply real RBAC/entitlement/store AND merchant ownership checks.
 * A centralized token covers other stores; API access alone is not ownership.
 * The eventual bind
 * must repeat checks and enforce both unique claims atomically in PostgreSQL.
 */
export async function preflightIFoodMerchantBinding(input: IFoodBindingContext & { selectedMerchantId: string }, dependencies: {
  client: Pick<IFoodCentralizedAuthClient, 'getMerchantAccess'>;
  authorize: (context: IFoodBindingContext, selectedMerchantId: string) => Promise<void>;
  findMerchantOwner: (merchantId: string) => Promise<{ tenantId: string; storeId: string } | null>;
  findStoreMerchant: (context: IFoodBindingContext) => Promise<string | null>;
}) {
  // Copy before awaiting: caller mutation cannot switch the checked tenant/store.
  const context = Object.freeze({ tenantId: input.tenantId, storeId: input.storeId, actorUserId: input.actorUserId });
  for (const id of Object.values(context)) assertIFoodUuid(id);
  assertIFoodUuid(input.selectedMerchantId);
  const merchantId = input.selectedMerchantId.toLowerCase();
  await dependencies.authorize(context, merchantId);
  const [owner, existing] = await Promise.all([
    dependencies.findMerchantOwner(merchantId), dependencies.findStoreMerchant(context),
  ]);
  if (owner && (owner.tenantId !== context.tenantId || owner.storeId !== context.storeId)) {
    throw new IFoodBindingError('merchant_already_bound');
  }
  if (existing && existing.toLowerCase() !== merchantId) throw new IFoodBindingError('store_already_bound');
  const merchant = await dependencies.client.getMerchantAccess(merchantId);
  // Whitelisted response: never mark a connection active from this preflight.
  return { ...context, provider: 'ifood' as const, merchantId: merchant.merchantId, merchantName: merchant.name, status: 'access_verified_not_bound' as const };
}
