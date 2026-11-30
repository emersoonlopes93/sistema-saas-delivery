import { resolveSplitStrategy, type PaymentActivation, type ProviderCapabilities, type SplitStrategy } from '@saas/contracts';

/** DEV/H5 opt-in, independent of the provider's verified capability. Never enables ledger receivables. */
export function resolvePixHomologationSplit(
  activation: PaymentActivation, capabilities: ProviderCapabilities, flag: string | undefined,
): { strategy: SplitStrategy; experimental: boolean } {
  const normal = resolveSplitStrategy({ activation, capabilities });
  if (flag !== 'true' || normal === 'native_split') return { strategy: normal, experimental: false };
  // Retain the normal availability checks even if a store has not enabled commercial split.
  const available = resolveSplitStrategy({ activation: { ...activation, splitEnabled: false }, capabilities });
  if (available === 'disabled') return { strategy: normal, experimental: false };
  if (capabilities.nativeSplit === 'unsupported') return { strategy: 'disabled', experimental: false };
  return { strategy: 'native_split', experimental: true };
}
