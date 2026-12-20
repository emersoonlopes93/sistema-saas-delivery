/** Provider adapters must be version-pinned and homologated before injection.
 * A provider acceptance is not delivery to the recipient. Network failures
 * after dispatch are uncertain and must not be automatically retried.
 */
export type TransportResult =
  | { state: 'accepted'; providerMessageId: string }
  | { state: 'failed'; reason: 'invalid_recipient' | 'not_connected' | 'rejected' }
  | { state: 'uncertain' }
  | { state: 'suppressed' };

export interface TransactionalWhatsappTransport {
  sendText(input: { storeId: string; phone: string; text: string; beforeDispatch?: () => Promise<boolean> }): Promise<TransportResult>;
}

export interface ClaimedWhatsappMessage {
  id: string; lease: string; storeId: string; phone: string; text: string;
}
export interface WhatsappOutboxRepository {
  // Implementations must claim atomically, revalidate authorization and the
  // authoritative order status, and fence finalization by the lease.
  claim(): Promise<ClaimedWhatsappMessage | null>;
  maySend(id: string, lease: string): Promise<boolean>;
  finish(id: string, lease: string, result: TransportResult | { state: 'suppressed' }): Promise<void>;
}

/** One bounded iteration, not registered as a scheduled worker in this
 * foundation. The adapter/repository must be verified before enabling it. */
export async function processWhatsappMessage(repository: WhatsappOutboxRepository, transport: TransactionalWhatsappTransport): Promise<boolean> {
  const message = await repository.claim();
  if (!message) return false;
  if (!(await repository.maySend(message.id, message.lease))) {
    await repository.finish(message.id, message.lease, { state: 'suppressed' });
    return true;
  }
  let result: TransportResult;
  try {
    result = await transport.sendText({ storeId: message.storeId, phone: message.phone, text: message.text, beforeDispatch: () => repository.maySend(message.id, message.lease) });
  } catch {
    result = { state: 'uncertain' };
  }
  await repository.finish(message.id, message.lease, result);
  return true;
}
