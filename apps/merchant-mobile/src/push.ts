import { Capacitor } from "@capacitor/core";
import { Native, secureStorage, browserTest } from "./native";
import { api, epoch, type Scope } from "./client";
import {
  MERCHANT_NATIVE_PUSH_CATEGORIES,
  type NativeDeviceSummary,
} from "@saas/contracts";
import { randomId, requestSignal, SerialQueue } from "./runtime";

import {
  evaluatePushDiagnostic,
  executeBindingWithConsentPreserved,
  shouldReconcileRegistration,
  type PushDiagnostic,
  type PushDiagnosticInput,
  type PushDiagnosticStatus,
} from "./push-diagnostic";
export {
  evaluatePushDiagnostic,
  type PushDiagnostic,
  type PushDiagnosticInput,
  type PushDiagnosticStatus,
};

export interface DevicePreferences {
  ownerId: string;
  consent: boolean;
  alertsEnabled: boolean;
  sound: boolean;
  vibration: boolean;
}
export type PushBindState = "pending" | "bound";
interface Installation extends DevicePreferences {
  installationId: string;
  installationSecret: string;
  expectedGeneration: number;
  bindState?: PushBindState;
}
interface Capability {
  installationId: string;
  installationSecret: string;
  expectedGeneration: number;
}
const queue = new SerialQueue();
async function installation(): Promise<Installation> {
  const raw = await secureStorage.getItem("installation");
  if (raw) return JSON.parse(raw);
  const value: Installation = {
    installationId: randomId(),
    installationSecret: Array.from(
      crypto.getRandomValues(new Uint8Array(32)),
      (b) => b.toString(16).padStart(2, "0"),
    ).join(""),
    expectedGeneration: 0,
    ownerId: "",
    consent: false,
    alertsEnabled: false,
    sound: false,
    vibration: true,
  };
  await save(value);
  return value;
}
const save = (i: Installation) =>
  secureStorage.setItem("installation", JSON.stringify(i));
const capability = (i: Installation): Capability => ({
  installationId: i.installationId,
  installationSecret: i.installationSecret,
  expectedGeneration: i.expectedGeneration,
});
async function pending(): Promise<Capability[]> {
  return JSON.parse(
    (await secureStorage.getItem("pending-revocations")) || "[]",
  );
}
async function remember(i: Installation) {
  if (!i.expectedGeneration) return;
  const list = await pending();
  const c = capability(i);
  if (
    !list.some(
      (x) =>
        x.installationId === c.installationId &&
        x.expectedGeneration === c.expectedGeneration,
    )
  )
    list.push(c);
  await secureStorage.setItem("pending-revocations", JSON.stringify(list));
}
async function retryPending() {
  if (!navigator.onLine) return;
  const remaining: Capability[] = [];
  for (const c of await pending()) {
    const deadline = requestSignal([], 5000);
    try {
      const r = await fetch(
        (import.meta.env.VITE_API_URL || "https://api2.kigula.dpdns.org/api") +
          "/notifications/native/devices/revoke-capability",
        {
          method: "POST",
          signal: deadline.signal,
          credentials: "omit",
          cache: "no-store",
          redirect: "error",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(c),
        },
      );
      if (!r.ok || (await r.json()).revoked !== true) remaining.push(c);
    } catch {
      remaining.push(c);
    } finally {
      deadline.dispose();
    }
  }
  await secureStorage.setItem("pending-revocations", JSON.stringify(remaining));
}
export const recoverPendingRevocations = () => queue.run(retryPending);
export async function disableLocalPush() {
  if (!browserTest) {
    const revision = epoch.generation;
    await Native.configureAlerts({ contextKey: "", enabled: false, revision });
    await Native.bind({
      installationId: "",
      generation: 0,
      enabled: false,
      revision,
    });
    // Never delete an FCM token asynchronously: deletion could race a new account's registration.
  }
}
export const getDevicePreferences = (ownerId: string) => {
  const captured = epoch.generation;
  return queue.run(async () => {
    epoch.assert(captured);
    const i = await installation();
    if (i.ownerId !== ownerId) {
      await remember(i);
      Object.assign(i, {
        ownerId,
        consent: false,
        alertsEnabled: false,
        sound: false,
        vibration: true,
        bindState: "pending" as PushBindState,
      });
      await save(i);
    }
    return {
      ownerId: i.ownerId,
      consent: i.consent,
      alertsEnabled: i.alertsEnabled,
      sound: i.sound,
      vibration: i.vibration,
    };
  });
};
export const updateDevicePreferences = (
  ownerId: string,
  changes: Partial<
    Pick<DevicePreferences, "alertsEnabled" | "sound" | "vibration">
  >,
) => {
  const captured = epoch.generation;
  return queue.run(async () => {
    epoch.assert(captured);
    const i = await installation();
    epoch.assert(captured);
    if (i.ownerId !== ownerId) throw new Error("Conta alterada.");
    Object.assign(i, changes);
    await save(i);
    epoch.assert(captured);
    window.dispatchEvent(new Event("device-preferences-changed"));
  });
};
export const revokePush = (clearConsent = true, ownerId?: string) =>
  queue.run(async () => {
    const i = await installation();
    if (ownerId && i.ownerId !== ownerId) return;
    const attempt = await secureStorage.getItem("registration-attempt");
    if (attempt) {
      const attempted = JSON.parse(attempt) as Capability;
      const list = await pending();
      for (const expectedGeneration of [
        attempted.expectedGeneration,
        attempted.expectedGeneration + 1,
      ]) {
        if (
          expectedGeneration > 0 &&
          !list.some(
            (c) =>
              c.installationId === attempted.installationId &&
              c.expectedGeneration === expectedGeneration,
          )
        )
          list.push({ ...attempted, expectedGeneration });
      }
      await secureStorage.setItem("pending-revocations", JSON.stringify(list));
      await secureStorage.removeItem("registration-attempt");
    }
    await remember(i);
    if (clearConsent) i.consent = false;
    i.bindState = "pending";
    await save(i);
    await retryPending();
  });
export const enablePush = (
  scope: Scope,
  sound: boolean,
  vibration: boolean,
  explicit = true,
  ownerId?: string,
) => {
  const captured = epoch.generation;
  return queue.run(async () => {
    epoch.assert(captured);
    if (browserTest || !Capacitor.isNativePlatform())
      throw new Error("Alertas em segundo plano funcionam no aplicativo Android instalado.");
    await retryPending();
    epoch.assert(captured);
    const i = await installation();
    epoch.assert(captured);
    if ((ownerId && i.ownerId !== ownerId) || (!explicit && !i.consent)) return;
    const config = await api<{ enabled: boolean; workerEnabled?: boolean }>(
      "/notifications/native/config",
    );
    if (!config.enabled || config.workerEnabled !== true)
      throw new Error("Notificações em segundo plano ainda não estão disponíveis neste ambiente.");
    const existing = await api<{ generation: number }>(
      "/notifications/native/devices/reconcile",
      { method: "POST", body: capability(i) },
    );
    epoch.assert(captured);
    i.expectedGeneration = Number(existing.generation);
    const { token } = await (explicit
      ? Native.pushEnable()
      : Native.pushRefresh());
    epoch.assert(captured);
    await secureStorage.setItem(
      "registration-attempt",
      JSON.stringify(capability(i)),
    );
    epoch.assert(captured);
    const r = await api<NativeDeviceSummary>("/notifications/native/devices", {
      method: "POST",
      body: {
        ...capability(i),
        token,
        consent: true,
        sound,
        vibration,
        categories: [...MERCHANT_NATIVE_PUSH_CATEGORIES],
      },
    });
    i.expectedGeneration = Number(r.generation);
    if (captured !== epoch.generation) {
      await remember(i);
      await retryPending();
      return;
    }
    await secureStorage.removeItem("registration-attempt");
    // A successful, authorized replacement supersedes older revocations; never replay them against its future counters.
    await secureStorage.setItem(
      "pending-revocations",
      JSON.stringify(
        (await pending()).filter((c) => c.installationId !== i.installationId),
      ),
    );
    // Preserva consentimento autorizado e mantém bindState="pending" até o Native.bind confirmar sucesso.
    // Se Native.bind falhar, resume/reconcile/rotação recuperam automaticamente sem clique manual.
    // Se o epoch rotacionar durante o bind, não marca como "bound" e dispara revogação.
    const result = await executeBindingWithConsentPreserved({
      capturedEpoch: captured,
      currentEpoch: () => epoch.generation,
      expectedInstallationId: i.installationId,
      expectedGeneration: i.expectedGeneration,
      saveState: (state) => save({ ...i, ...state, sound, vibration }),
      nativeBind: () =>
        Native.bind({
          installationId: i.installationId,
          generation: i.expectedGeneration,
          enabled: true,
          revision: captured,
        }),
      verifyNativeBound: () => Native.getNotificationStatus(),
      onStaleBind: async () => {
        await remember(i);
        await retryPending();
      },
    });
    if (result === "stale") return;
    if (result === "pending") {
      window.dispatchEvent(new Event("device-preferences-changed"));
      throw new Error("O vínculo local deste aparelho ainda está pendente. Tente novamente em instantes.");
    }
    Object.assign(i, { consent: true, bindState: "bound", sound, vibration });
    window.dispatchEvent(new Event("device-preferences-changed"));
    return scope.storeName;
  });
};

export async function getPushDiagnostic(
  ownerId: string,
  scope?: Scope,
): Promise<PushDiagnostic> {
  if (browserTest || !Capacitor.isNativePlatform()) {
    return evaluatePushDiagnostic({
      isNative: false,
      fcmAvailable: false,
      supported: false,
      permission: "unsupported",
      osEnabled: false,
      online: navigator.onLine,
      configEnabled: false,
      workerEnabled: false,
      consent: false,
      installationId: "",
      expectedGeneration: 0,
      serverActiveGeneration: null,
      nativeBound: false,
      nativeBoundInstallationId: "",
      nativeBoundGeneration: 0,
      alertEnabled: false,
      alertContextKey: "",
      expectedContextKey: "",
    });
  }
  try {
    const nativeStatus = await Native.getNotificationStatus();
    const i = await installation();
    const sameOwner = i.ownerId === ownerId;
    const consent = sameOwner && i.consent;
    const expectedContextKey = scope ? `${ownerId}:${scope.tenantId}:${scope.storeId}` : "";

    if (
      !nativeStatus.fcmAvailable ||
      !nativeStatus.supported ||
      nativeStatus.permission !== "granted" ||
      !navigator.onLine
    ) {
      return evaluatePushDiagnostic({
        isNative: true,
        fcmAvailable: nativeStatus.fcmAvailable,
        supported: nativeStatus.supported,
        permission: nativeStatus.permission,
        osEnabled: nativeStatus.osEnabled,
        online: navigator.onLine,
        configEnabled: false,
        workerEnabled: false,
        consent,
        installationId: i.installationId,
        expectedGeneration: i.expectedGeneration,
        serverActiveGeneration: null,
        nativeBound: Boolean(nativeStatus.bound),
        nativeBoundInstallationId: nativeStatus.boundInstallationId ?? "",
        nativeBoundGeneration: Number(nativeStatus.boundGeneration ?? 0),
        alertEnabled: Boolean(nativeStatus.alertEnabled),
        alertContextKey: nativeStatus.alertContextKey ?? "",
        expectedContextKey,
      });
    }

    const config = await api<{ enabled: boolean; workerEnabled?: boolean }>(
      "/notifications/native/config",
    );
    const devices =
      config.enabled && config.workerEnabled === true
        ? await api<NativeDeviceSummary[]>("/notifications/native/devices")
        : [];
    const matching = devices.find(
      (d) => d.installation_id === i.installationId && d.active,
    );

    return evaluatePushDiagnostic({
      isNative: true,
      fcmAvailable: nativeStatus.fcmAvailable,
      supported: nativeStatus.supported,
      permission: nativeStatus.permission,
      osEnabled: nativeStatus.osEnabled,
      online: true,
      configEnabled: Boolean(config.enabled),
      workerEnabled: config.workerEnabled === true,
      consent,
      installationId: i.installationId,
      expectedGeneration: i.expectedGeneration,
      serverActiveGeneration: matching ? Number(matching.generation) : null,
      nativeBound: Boolean(nativeStatus.bound),
      nativeBoundInstallationId: nativeStatus.boundInstallationId ?? "",
      nativeBoundGeneration: Number(nativeStatus.boundGeneration ?? 0),
      alertEnabled: Boolean(nativeStatus.alertEnabled),
      alertContextKey: nativeStatus.alertContextKey ?? "",
      expectedContextKey,
    });
  } catch {
    return {
      status: "temporary_error",
      title: "Erro temporário de registro",
      description:
        "Não foi possível confirmar o vínculo deste aparelho agora. Tente novamente em instantes.",
      canRequestPermission: false,
      canOpenSettings: false,
      canRetry: true,
      serverRegistered: false,
      consent: false,
    };
  }
}
export async function reconcilePush(scope: Scope) {
  const captured = epoch.generation;
  const raw = await secureStorage.getItem("installation");
  epoch.assert(captured);
  if (raw) {
    const i: Installation = JSON.parse(raw);
    if (shouldReconcileRegistration({ consent: i.consent, bindState: i.bindState ?? "pending" }))
      await enablePush(scope, i.sound, i.vibration, false, i.ownerId);
  }
}
