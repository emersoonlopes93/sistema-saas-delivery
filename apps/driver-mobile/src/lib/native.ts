import { Capacitor, registerPlugin } from '@capacitor/core';

interface SecurePlugin {
  acquireAuthLock(options: { timeoutMs: number }): Promise<{ owner: string | null }>;
  releaseAuthLock(options: { owner: string }): Promise<void>;
  getItem(options: { key: string }): Promise<{ value: string | null }>;
  setItem(options: { key: string; value: string }): Promise<void>;
  removeItem(options: { key: string }): Promise<void>;
  getFcmToken(): Promise<{ token: string | null }>;
  ensurePushPermission(): Promise<{ granted: boolean }>;
  consumePendingRoute(): Promise<{ route: string | null }>;
}

export interface DriverLocationPlugin {
  getPermissionState(): Promise<{ fine: boolean; coarse: boolean; background: boolean; notifications: boolean }>;
  requestLocationPermission(): Promise<{ fine: boolean; coarse: boolean; background: boolean; notifications: boolean }>;
  requestBackgroundLocationPermission(): Promise<{ fine: boolean; coarse: boolean; background: boolean; notifications: boolean }>;
  startTracking(options: {
    apiUrl: string;
    accessToken: string;
    authBase: string;
    authStorageKey: string;
    authPublishableKey: string;
    tenantId: string;
    storeId: string;
    sessionId: string;
    generation: number;
    orderId?: string | null;
    assignmentVersion?: number | null;
    intervalSeconds: number;
  }): Promise<{ started: boolean }>;
  stopTracking(options?: { revokeConsent?: boolean }): Promise<{ stopped: boolean }>;
  openAppLocationSettings():Promise<void>;
  allowTrackingAgain(options:{sessionId:string;generation:number}):Promise<void>;
  getTrackingStatus(): Promise<{ running: boolean; lastError: string | null; lastSentAt: string | null; notificationRevokedSession?: string | null }>;
}

const SecurePluginNative = registerPlugin<SecurePlugin>('PedeHubDriverSecure');
const LocationPluginNative = registerPlugin<DriverLocationPlugin>('PedeHubDriverLocation');

export function isNativeAndroid(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

export async function nativeSecureGet(key: string): Promise<string | null> {
  if (!isNativeAndroid()) return null;
  try {
    const res = await SecurePluginNative.getItem({ key });
    return res.value ?? null;
  } catch {
    return null;
  }
}

export async function nativeSecureSet(key: string, value: string): Promise<void> {
  if (!isNativeAndroid()) return;
  await SecurePluginNative.setItem({ key, value });
}

export async function nativeSecureRemove(key: string): Promise<void> {
  if (!isNativeAndroid()) return;
  await SecurePluginNative.removeItem({ key }).catch(() => undefined);
}

export async function getNativeFcmToken(): Promise<string | null> {
  if (!isNativeAndroid()) return null;
  try {
    const res = await SecurePluginNative.getFcmToken();
    return res.token ?? null;
  } catch {
    return null;
  }
}

export async function ensureNativePushPermission(): Promise<boolean> {
  if (!isNativeAndroid()) return false;
  try {
    const res = await SecurePluginNative.ensurePushPermission();
    return Boolean(res.granted);
  } catch {
    return false;
  }
}

export async function consumePendingPushRoute(): Promise<string | null> {
  if (!isNativeAndroid()) return null;
  try {
    const res = await SecurePluginNative.consumePendingRoute();
    return res.route ?? null;
  } catch {
    return null;
  }
}

export function getDriverLocationPlugin(): DriverLocationPlugin | null {
  return isNativeAndroid() ? LocationPluginNative : null;
}

export async function nativeAuthLock<R>(_name: string, acquireTimeout: number, fn:()=>Promise<R>): Promise<R> {
  const {owner}=await SecurePluginNative.acquireAuthLock({timeoutMs:acquireTimeout});
  if(!owner) throw Object.assign(new Error('Sessão ocupada'),{isAcquireTimeout:true});
  try{return await fn()}finally{await SecurePluginNative.releaseAuthLock({owner})}
}
