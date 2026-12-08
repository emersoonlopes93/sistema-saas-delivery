import type { EnqueueOrderPrintInput, ReprintJobInput } from '@saas/contracts';
import { api } from './client';

/** Extension point for future transports. MVP-21A provides only the existing server queue. */
export interface PrintingGateway {
  enqueueOrder(orderId: string, input: EnqueueOrderPrintInput): Promise<unknown>;
  retry(jobId: string): Promise<unknown>;
  reprint(jobId: string, input: ReprintJobInput): Promise<unknown>;
}
export const printAgentGateway: PrintingGateway = {
  enqueueOrder: (id, body) => api(`/printing/orders/${id}/enqueue`, { method: 'POST', body }),
  retry: id => api(`/printing/jobs/${id}/retry`, { method: 'POST', body: {} }),
  reprint: (id, body) => api(`/printing/jobs/${id}/reprint`, { method: 'POST', body }),
};
