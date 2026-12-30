'use client';

export type DeviceProfile = {
  name: string;
  phone: string;
  address: Record<string, string | undefined> | null;
  orders: { publicToken: string; orderNumber: number }[];
};

function path(tenant: string, store: string) {
  return `/api/consumer/device/${encodeURIComponent(tenant)}/${encodeURIComponent(store)}`;
}

export async function readDeviceProfile(tenant: string, store: string): Promise<DeviceProfile | null> {
  const res = await fetch(path(tenant, store), { cache: 'no-store', credentials: 'same-origin' });
  if (!res.ok) throw new Error('Não foi possível consultar seu perfil neste dispositivo.');
  return (await res.json()).profile ?? null;
}

function notify(tenant: string, store: string) {
  window.dispatchEvent(new Event('pedehub:device-profile-changed'));
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      const channel = new BroadcastChannel('pedehub_device_profile_v1');
      channel.postMessage({ tenant, store });
      channel.close();
    } catch { /* Optional cross-tab sync. */ }
  }
}

export async function saveDeviceProfile(tenant: string, store: string, ticket: string): Promise<DeviceProfile | null> {
  const res = await fetch(path(tenant, store), {
    method: 'POST', credentials: 'same-origin', cache: 'no-store',
    headers: { 'Content-Type': 'application/json', 'x-device-profile': '1' },
    body: JSON.stringify({ ticket }),
  });
  if (!res.ok) return null;
  const data = await res.json();
  if (data.profile) notify(tenant, store);
  return data.profile ?? null;
}

export async function forgetDeviceProfile(tenant: string, store: string): Promise<void> {
  const res = await fetch(path(tenant, store), {
    method: 'DELETE', credentials: 'same-origin', cache: 'no-store',
    headers: { 'x-device-profile': '1' },
  });
  if (!res.ok) throw new Error('Não foi possível sair deste dispositivo. Tente novamente.');
  try {
    sessionStorage.removeItem(`pedehub_last_guest_claim_${tenant}_${store}`);
  } catch { /* Storage may be unavailable. */ }
  notify(tenant, store);
}
