import type {
  CreateAndroidAgentBootstrapInput,
  EnqueueOrderPrintInput,
  ReprintJobInput,
  ResolveIndeterminateJobInput,
  UpsertStorePrinterInput,
} from '@saas/contracts';
import { api } from './client';

/** Extension point for printing operations on the central server queue. */
export interface PrintingGateway {
  enqueueOrder(orderId: string, input: EnqueueOrderPrintInput): Promise<unknown>;
  retry(jobId: string): Promise<unknown>;
  reprint(jobId: string, input: ReprintJobInput): Promise<unknown>;
  resolveIndeterminate(jobId: string, input: ResolveIndeterminateJobInput): Promise<unknown>;
  testPrinter(printerId: string): Promise<unknown>;
  createPrinter(input: UpsertStorePrinterInput): Promise<unknown>;
  updatePrinter(printerId: string, input: UpsertStorePrinterInput): Promise<unknown>;
  deletePrinter(printerId: string): Promise<unknown>;
  bootstrapAndroidAgent(
    input: CreateAndroidAgentBootstrapInput,
  ): Promise<{ pairingCode: string; expiresAt: string }>;
  setAgentPrinters(agentId: string, printerIds: string[]): Promise<unknown>;
}

export const printAgentGateway: PrintingGateway = {
  enqueueOrder: (id, body) => api(`/printing/orders/${id}/enqueue`, { method: 'POST', body }),
  retry: (id) => api(`/printing/jobs/${id}/retry`, { method: 'POST', body: {} }),
  reprint: (id, body) => api(`/printing/jobs/${id}/reprint`, { method: 'POST', body }),
  resolveIndeterminate: (id, body) =>
    api(`/printing/jobs/${id}/resolve-indeterminate`, { method: 'POST', body }),
  testPrinter: (printerId) => api(`/printing/printers/${printerId}/test`, { method: 'POST', body: {} }),
  createPrinter: (body) => api('/printing/printers', { method: 'POST', body }),
  updatePrinter: (printerId, body) => api(`/printing/printers/${printerId}`, { method: 'PUT', body }),
  deletePrinter: (printerId) => api(`/printing/printers/${printerId}`, { method: 'DELETE' }),
  bootstrapAndroidAgent: (body) =>
    api('/printing/agents/android-bootstrap', { method: 'POST', body }),
  setAgentPrinters: (agentId, printerIds) =>
    api(`/printing/agents/${agentId}/printers`, { method: 'PUT', body: { printerIds } }),
};
