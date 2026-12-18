import { apiFetch } from './client';
import {
  ensureNativePushPermission,
  getNativeFcmToken,
  isNativeAndroid,
  nativeSecureGet,
  nativeSecureSet,
} from './native';

const INSTALL_ID_KEY = 'driver_push_install_id';
const INSTALL_SECRET_KEY = 'driver_push_install_secret';
const INSTALL_GEN_KEY = 'driver_push_generation';

function randomHex(bytes: number): string {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function getOrCreateInstallation(): Promise<{
  installationId: string;
  installationSecret: string;
  expectedGeneration: number;
}> {
  let installationId = await nativeSecureGet(INSTALL_ID_KEY);
  let installationSecret = await nativeSecureGet(INSTALL_SECRET_KEY);
  const rawGen = await nativeSecureGet(INSTALL_GEN_KEY);

  if (!installationId) {
    installationId = crypto.randomUUID();
    await nativeSecureSet(INSTALL_ID_KEY, installationId);
  }
  if (!installationSecret || !/^[a-f0-9]{64}$/.test(installationSecret)) {
    installationSecret = randomHex(32);
    await nativeSecureSet(INSTALL_SECRET_KEY, installationSecret);
  }
  const expectedGeneration = rawGen && /^\d+$/.test(rawGen) ? Number(rawGen) : 0;
  return { installationId, installationSecret, expectedGeneration };
}

export async function getDriverInstallationId(): Promise<string> {
  if (!isNativeAndroid()) {
    const key = 'pedehub_driver_web_install_id';
    let id = sessionStorage.getItem(key);
    if (!id) {
      id = crypto.randomUUID();
      sessionStorage.setItem(key, id);
    }
    return id;
  }
  const { installationId } = await getOrCreateInstallation();
  return installationId;
}

export async function registerDriverPush(params: {
  token: string;
  tenantId: string;
  storeId: string;
}): Promise<{ ok: boolean; reason?: string }> {
  if (!isNativeAndroid()) return { ok: false, reason: 'not_android' };
  const fcmToken = await getNativeFcmToken();
  if (!fcmToken) return { ok: false, reason: 'firebase_unconfigured' };

  await ensureNativePushPermission();
  const inst = await getOrCreateInstallation();

  const sendRegister = async (expectedGeneration: number) => {
    const res = await apiFetch<{ generation: number }>('/notifications/native/devices', {
      method: 'POST',
      token: params.token,
      tenantId: params.tenantId,
      storeId: params.storeId,
      body: JSON.stringify({
        installationId: inst.installationId,
        installationSecret: inst.installationSecret,
        expectedGeneration,
        token: fcmToken,
        consent: true,
        sound: true,
        vibration: true,
        categories: ['delivery.assigned', 'delivery.unassigned', 'order.ready'],
        appKind: 'driver_mobile',
      }),
    });
    await nativeSecureSet(INSTALL_GEN_KEY, String(res.generation));
  };

  try {
    await sendRegister(inst.expectedGeneration);
    return { ok: true };
  } catch (err: any) {
    if (err?.status === 409) {
      const rec = await apiFetch<{ generation: number }>('/notifications/native/devices/reconcile', {
        method: 'POST',
        token: params.token,
        tenantId: params.tenantId,
        storeId: params.storeId,
        body: JSON.stringify({
          installationId: inst.installationId,
          installationSecret: inst.installationSecret,
          expectedGeneration: inst.expectedGeneration,
        }),
      });
      await nativeSecureSet(INSTALL_GEN_KEY, String(rec.generation));
      await sendRegister(rec.generation);
      return { ok: true };
    }
    return { ok: false, reason: err?.message || 'push_register_failed' };
  }
}

export async function revokeDriverPush(token?: string): Promise<void> {
  if (!isNativeAndroid()) return;
  const installationId = await nativeSecureGet(INSTALL_ID_KEY);
  const installationSecret = await nativeSecureGet(INSTALL_SECRET_KEY);
  const rawGen = await nativeSecureGet(INSTALL_GEN_KEY);
  const expectedGeneration = rawGen && /^\d+$/.test(rawGen) ? Number(rawGen) : 0;
  if (!installationId || !installationSecret || expectedGeneration < 1) return;

  try {
    if (token) {
      const res = await apiFetch<{ generation: number | null }>('/notifications/native/devices/revoke-current', {
        method: 'POST',
        token,
        body: JSON.stringify({ installationId, installationSecret, expectedGeneration }),
      });
      if (typeof res.generation === 'number') {
        await nativeSecureSet(INSTALL_GEN_KEY, String(res.generation));
        return;
      }
    }
    await fetch(`${(import.meta.env.VITE_API_URL as string | undefined) || 'https://api2.kigula.dpdns.org/api'}/notifications/native/devices/revoke-capability`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ installationId, installationSecret, expectedGeneration }),
    });
    await nativeSecureSet(INSTALL_GEN_KEY, String(expectedGeneration + 1));
  } catch {
    // best-effort; backend also enforces session/TTL
  }
}
