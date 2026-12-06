import { AsyncLocalStorage } from 'node:async_hooks';
// This context is never populated from an HTTP header or request body. Only the
// private offline replay runner may enter it after authenticating a stored receipt.
const capture = new AsyncLocalStorage<number>();
export function webhookVerificationTime(): number { return capture.getStore() ?? Math.floor(Date.now() / 1000); }
export function withCapturedWebhookTime<T>(seconds: number, operation: () => T): T {
  if (!Number.isSafeInteger(seconds) || seconds <= 0 || seconds > Math.floor(Date.now() / 1000)) throw new Error('Invalid receipt time');
  return capture.run(seconds, operation);
}
