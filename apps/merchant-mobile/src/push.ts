import { Native, secureStorage, browserTest } from "./native";
import { api, epoch, type Scope } from "./client";
import {
  OPERATIONAL_NOTIFICATION_EVENT_TYPES,
  type NativeDeviceSummary,
} from "@saas/contracts";

interface Installation {
  installationId: string;
  installationSecret: string;
  expectedGeneration: number;
  consent: boolean;
  sound: boolean;
  vibration: boolean;
}
let serial = Promise.resolve();
const serialize = <T>(fn: () => Promise<T>) => {
  const next = serial.then(fn);
  serial = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
};
async function installation(): Promise<Installation> {
  const value = await secureStorage.getItem("installation");
  if (value) return JSON.parse(value);
  const i = {
    installationId: crypto.randomUUID(),
    installationSecret: Array.from(
      crypto.getRandomValues(new Uint8Array(32)),
      (b) => b.toString(16).padStart(2, "0"),
    ).join(""),
    expectedGeneration: 0,
    consent: false,
    sound: false,
    vibration: true,
  };
  await secureStorage.setItem("installation", JSON.stringify(i));
  return i;
}
export async function disableLocalPush() {
  if (!browserTest) {
    await Native.bind({ installationId: "", generation: 0, enabled: false });
    // Firebase deletion may wait for connectivity; local binding is already disabled.
    void Native.pushDisable().catch(() => undefined);
  }
}
export const revokePush = (logoutBearer?: string) =>
  serialize(async () => {
    await disableLocalPush();
    const i = await installation();
    i.consent = false;
    await secureStorage.setItem("installation", JSON.stringify(i));
    // On offline logout retain only the encrypted installation capability, never auth tokens or PII.
    // A later authenticated owner may revoke; the disabled native binding prevents old display meanwhile.
    if (i.expectedGeneration) {
      try {
        const body = {
          installationId: i.installationId,
          installationSecret: i.installationSecret,
          expectedGeneration: i.expectedGeneration,
        };
        let r: { generation: number | null };
        if (logoutBearer) {
          const response = await fetch(
            (import.meta.env.VITE_API_URL ||
              "https://api2.kigula.dpdns.org/api") +
              "/notifications/native/devices/revoke-current",
            {
              method: "POST",
              signal: AbortSignal.timeout(5000),
              credentials: "omit",
              cache: "no-store",
              redirect: "error",
              headers: {
                Authorization: `Bearer ${logoutBearer}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify(body),
            },
          );
          if (!response.ok) throw new Error("revocation_pending");
          r = await response.json();
        } else
          r = await api("/notifications/native/devices/revoke-current", {
            method: "POST",
            unscoped: true,
            body,
          });
        if (r.generation) i.expectedGeneration = r.generation;
        await secureStorage.setItem("installation", JSON.stringify(i));
      } catch {
        await secureStorage.setItem(
          "pending-revocation",
          JSON.stringify({
            installationId: i.installationId,
            expectedGeneration: i.expectedGeneration,
          }),
        );
      }
    }
  });
export const enablePush = (
  scope: Scope,
  sound: boolean,
  vibration: boolean,
  explicit = true,
) =>
  serialize(async () => {
    if (browserTest)
      throw new Error("Push exige Android com Google Play Services.");
    const captured = epoch.generation;
    const config = await api<{ enabled: boolean }>(
      "/notifications/native/config",
    );
    if (!config.enabled)
      throw new Error("Push nativo está desativado no servidor.");
    const i = await installation();
    // Reconcile an accepted registration whose HTTP response was lost, or an offline revocation.
    const existing = await api<{ generation: number }>(
      "/notifications/native/devices/reconcile",
      {
        method: "POST",
        body: {
          installationId: i.installationId,
          installationSecret: i.installationSecret,
          expectedGeneration: i.expectedGeneration,
        },
      },
    );
    i.expectedGeneration = Number(existing.generation);
    const { token } = await (explicit
      ? Native.pushEnable()
      : Native.pushRefresh());
    epoch.assert(captured);
    const r = await api<NativeDeviceSummary>("/notifications/native/devices", {
      method: "POST",
      body: {
        ...i,
        consent: true,
        sound,
        vibration,
        token,
        categories: OPERATIONAL_NOTIFICATION_EVENT_TYPES,
      },
    });
    epoch.assert(captured);
    Object.assign(i, {
      expectedGeneration: Number(r.generation),
      consent: true,
      sound,
      vibration,
    });
    await secureStorage.setItem("installation", JSON.stringify(i));
    epoch.assert(captured);
    await Native.bind({
      installationId: i.installationId,
      generation: i.expectedGeneration,
      enabled: true,
    });
    await secureStorage.removeItem("pending-revocation");
    return scope.storeName;
  });
export async function reconcilePush(scope: Scope) {
  const captured = epoch.generation;
  const i = await installation();
  epoch.assert(captured);
  if (i.consent) await enablePush(scope, i.sound, i.vibration, false);
}
