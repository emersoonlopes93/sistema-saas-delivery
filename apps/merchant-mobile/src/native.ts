import { Capacitor, registerPlugin } from "@capacitor/core";

export const Native = registerPlugin<{
  get(options: { key: string }): Promise<{ value: string | null }>;
  set(options: { key: string; value: string }): Promise<void>;
  remove(options: { key: string }): Promise<void>;
  clear(): Promise<void>;
  configureAlerts(options: {
    contextKey: string;
    enabled: boolean;
    foregroundEnabled?: boolean;
    revision: number;
  }): Promise<{ releasedEventIds?: string[] } | void>;
  playOperationalAlert(options: {contextKey:string; revision:number; sound:boolean; soundVolume:number; phrase:string; voiceVolume:number; eventType?:string; eventId?:string; preview?:boolean; paymentCondition?:string}): Promise<{ accepted?: boolean; status?: string } | void>;
  claimEvent(options: {
    contextKey: string;
    eventId: string;
  }): Promise<{ claimed: boolean }>;
  releaseEventClaim(options: {
    contextKey: string;
    eventId: string;
  }): Promise<void>;
  theme(options: { dark: boolean }): Promise<void>;
  pushEnable(): Promise<{ token: string }>;
  pushRefresh(): Promise<{ token: string }>;
  pushDisable(): Promise<void>;
  getNotificationStatus(): Promise<{
    supported: boolean;
    permission: "granted" | "prompt" | "denied" | "blocked" | "unsupported";
    osEnabled: boolean;
    fcmAvailable: boolean;
    bound?: boolean;
    boundInstallationId?: string;
    boundGeneration?: number;
    alertEnabled?: boolean;
    alertContextKey?: string;
  }>;
  openNotificationSettings(): Promise<void>;
  bind(options: {
    installationId: string;
    generation: number;
    enabled: boolean;
    revision: number;
  }): Promise<{
    bound?: boolean;
    installationId?: string;
    generation?: number;
    reason?: string;
  }>;
  addListener(
    event: "pushEvent",
    callback: (event: {
      eventId: string;
      generation: string;
      installationId: string;
      tapped?: boolean;
    }) => void,
  ): Promise<{ remove(): Promise<void> }>;
  addListener(
    event: "pushTokenRotated",
    callback: () => void,
  ): Promise<{ remove(): Promise<void> }>;
}>("PedeHubSecure");

export const BluetoothPrintNative = registerPlugin<{
  getInstallationId(): Promise<{ installationId: string }>;
  getCapabilities(): Promise<{
    bluetoothAvailable: boolean;
    bluetoothEnabled: boolean;
    connectPermissionGranted: boolean;
    scanPermissionGranted: boolean;
    androidSdk: number;
  }>;
  requestPermissions(): Promise<{
    bluetoothAvailable: boolean;
    bluetoothEnabled: boolean;
    connectPermissionGranted: boolean;
    scanPermissionGranted: boolean;
    androidSdk: number;
  }>;
  listPairedDevices(): Promise<{
    devices: Array<{ name: string; address: string; bonded: boolean }>;
  }>;
  discoverDevices(): Promise<{ started: boolean }>;
  stopDiscovery(): Promise<void>;
  pairDevice(options: { address: string }): Promise<{ initiated: boolean; bonded: boolean }>;
  exchangePairing(options: {
    apiBaseUrl: string;
    pairingCode: string;
    printerId?: string;
    printerName?: string;
    printerMac?: string;
  }): Promise<{ paired: boolean; agentId: string; tokenPrefix: string; contextKey: string }>;
  selectPrinter(options: {
    printerId: string;
    printerName: string;
    printerMac: string;
  }): Promise<void>;
  startService(options: { contextKey: string }): Promise<void>;
  stopService(): Promise<void>;
  invalidateContext(): Promise<void>;
  wakeWorker(): Promise<void>;
  getServiceStatus(): Promise<{
    running: boolean;
    workerState: string;
    apiState: string;
    bluetoothState: string;
    printerState: string;
    lastCommunicationAt: string | null;
    lastError: string | null;
    hasCredential: boolean;
    contextKey: string | null;
    agentId: string | null;
    selectedPrinterId: string | null;
    selectedPrinterName: string | null;
    selectedPrinterMac: string | null;
  }>;
  runDiagnostic(options?: { address?: string }): Promise<{
    ok: boolean;
    latencyMs?: number;
    message: string;
  }>;
  addListener(
    event: "btDeviceFound",
    callback: (device: { name: string; address: string; bonded: boolean }) => void,
  ): Promise<{ remove(): Promise<void> }>;
}>("PedeHubBluetoothPrint");

export const volatile = new Map<string, string>();
let sessionWritesAllowed = true;
export function permitSessionWrites(allowed: boolean) {
  sessionWritesAllowed = allowed;
}
export function sessionWritesPermitted() {
  return sessionWritesAllowed;
}
export const browserTest =
  import.meta.env.VITE_MOBILE_BROWSER_TEST === "true" &&
  !Capacitor.isNativePlatform();
export const secureStorage = {
  async getItem(key: string) {
    return browserTest
      ? (volatile.get(key) ?? null)
      : (await Native.get({ key })).value;
  },
  async setItem(key: string, value: string) {
    if (!sessionWritesAllowed && key.startsWith("pedehub-mobile-auth")) return;
    if (browserTest) volatile.set(key, value);
    else await Native.set({ key, value });
  },
  async removeItem(key: string) {
    if (browserTest) volatile.delete(key);
    else await Native.remove({ key });
  },
};
