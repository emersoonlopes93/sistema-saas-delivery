import type {
  CreateAndroidAgentBootstrapInput,
  EnqueueOrderPrintInput,
  ReprintJobInput,
  ResolveIndeterminateJobInput,
  UpsertStorePrinterInput,
} from "@saas/contracts";
import { api } from "./client";

export {
  buildBluetoothOrderPrintPayload,
  filterBluetoothOnlyJobs,
  isBluetoothPrinter,
  resolveTargetBluetoothPrinter,
  type BluetoothQueueStatusFilter,
} from "./printing-logic";

/** Gateway exclusively for Android Bluetooth thermal printing operations. */
export interface BluetoothPrintingGateway {
  enqueueOrder(orderId: string, input: EnqueueOrderPrintInput): Promise<unknown>;
  retry(jobId: string): Promise<unknown>;
  reprint(jobId: string, input: ReprintJobInput): Promise<unknown>;
  resolveIndeterminate(
    jobId: string,
    input: ResolveIndeterminateJobInput,
  ): Promise<unknown>;
  testPrinter(printerId: string): Promise<unknown>;
  createPrinter(input: UpsertStorePrinterInput): Promise<unknown>;
  updatePrinter(
    printerId: string,
    input: UpsertStorePrinterInput,
  ): Promise<unknown>;
  deletePrinter(printerId: string): Promise<unknown>;
  bootstrapAndroidBluetoothDevice(
    input: CreateAndroidAgentBootstrapInput,
  ): Promise<{ pairingCode: string; expiresAt: string }>;
  bindDeviceBluetoothPrinter(
    deviceAgentId: string,
    printerId: string,
  ): Promise<unknown>;
}

export const bluetoothPrintGateway: BluetoothPrintingGateway = {
  enqueueOrder: (id, body) =>
    api(`/printing/orders/${id}/enqueue`, { method: "POST", body }),
  retry: (id) => api(`/printing/jobs/${id}/retry`, { method: "POST", body: {} }),
  reprint: (id, body) =>
    api(`/printing/jobs/${id}/reprint`, { method: "POST", body }),
  resolveIndeterminate: (id, body) =>
    api(`/printing/jobs/${id}/resolve-indeterminate`, { method: "POST", body }),
  testPrinter: (printerId) =>
    api(`/printing/printers/${printerId}/test`, { method: "POST", body: {} }),
  createPrinter: (body) =>
    api("/printing/printers", { method: "POST", body }),
  updatePrinter: (printerId, body) =>
    api(`/printing/printers/${printerId}`, { method: "PUT", body }),
  deletePrinter: (printerId) =>
    api(`/printing/printers/${printerId}`, { method: "DELETE" }),
  bootstrapAndroidBluetoothDevice: (body) =>
    api("/printing/agents/android-bootstrap", { method: "POST", body }),
  bindDeviceBluetoothPrinter: (deviceAgentId, printerId) =>
    api(`/printing/agents/${deviceAgentId}/printers`, {
      method: "PUT",
      body: { printerIds: [printerId] },
    }),
};
