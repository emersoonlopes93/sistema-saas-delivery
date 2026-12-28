import { Capacitor } from "@capacitor/core";
import { Native, secureStorage, browserTest } from "./native";
import { api, epoch, type Scope } from "./client";
import {
  MERCHANT_NATIVE_PUSH_CATEGORIES,
  type NativeDeviceSummary,
} from "@saas/contracts";
import { randomId, requestSignal, SerialQueue } from "./runtime";

export type PushDiagnosticStatus =
  | "active"
  | "prompt"
  | "denied"
  | "blocked"
  | "pending"
  | "temporary_error"
  | "unavailable";

export interface PushDiagnostic {
  status: PushDiagnosticStatus;
  title: string;
  description: string;
  canRequestPermission: boolean;
  canOpenSettings: boolean;
  canRetry: boolean;
  serverRegistered: boolean;
  consent: boolean;
}

export interface DevicePreferences {
  ownerId: string;
  consent: boolean;
  alertsEnabled: boolean;
  sound: boolean;
  vibration: boolean;
}
interface Installation extends DevicePreferences {
  installationId: string;
  installationSecret: string;
  expectedGeneration: number;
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
    if (!config.enabled)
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
    Object.assign(i, { consent: true, sound, vibration });
    await save(i);
    epoch.assert(captured);
    await Native.bind({
      installationId: i.installationId,
      generation: i.expectedGeneration,
      enabled: true,
      revision: captured,
    });
    window.dispatchEvent(new Event("device-preferences-changed"));
    return scope.storeName;
  });
};

export async function getPushDiagnostic(
  ownerId: string,
): Promise<PushDiagnostic> {
  if (browserTest || !Capacitor.isNativePlatform()) {
    return {
      status: "unavailable",
      title: "Indisponível no navegador",
      description:
        "Alertas em segundo plano funcionam no aplicativo Android instalado. No navegador, mantenha esta tela aberta.",
      canRequestPermission: false,
      canOpenSettings: false,
      canRetry: false,
      serverRegistered: false,
      consent: false,
    };
  }
  try {
    const nativeStatus = await Native.getNotificationStatus();
    if (!nativeStatus.fcmAvailable || !nativeStatus.supported) {
      return {
        status: "unavailable",
        title: "Funcionalidade indisponível",
        description:
          "Esta versão do aplicativo ainda não possui suporte completo a notificações em segundo plano.",
        canRequestPermission: false,
        canOpenSettings: false,
        canRetry: false,
        serverRegistered: false,
        consent: false,
      };
    }

    const i = await installation();
    const sameOwner = i.ownerId === ownerId;
    const consent = sameOwner && i.consent;

    if (nativeStatus.permission === "blocked") {
      return {
        status: "blocked",
        title: "Permissão bloqueada pelo Android",
        description:
          "Ative as notificações nas configurações do aparelho para receber pedidos com a tela bloqueada.",
        canRequestPermission: false,
        canOpenSettings: true,
        canRetry: false,
        serverRegistered: false,
        consent,
      };
    }
    if (nativeStatus.permission === "denied") {
      return {
        status: "denied",
        title: "Permissão negada",
        description:
          "Sem permissão do Android, novos pedidos só avisam quando o aplicativo está aberto.",
        canRequestPermission: true,
        canOpenSettings: true,
        canRetry: false,
        serverRegistered: false,
        consent,
      };
    }
    if (nativeStatus.permission === "prompt") {
      return {
        status: "prompt",
        title: "Permissão ainda não concedida",
        description:
          "Permita notificações para ser avisado de novos pedidos mesmo com o app minimizado ou a tela bloqueada.",
        canRequestPermission: true,
        canOpenSettings: false,
        canRetry: false,
        serverRegistered: false,
        consent,
      };
    }

    // Permissão Android concedida — agora confirma configuração do servidor e registro real do aparelho.
    if (!navigator.onLine) {
      return {
        status: "temporary_error",
        title: "Sem conexão para confirmar o registro",
        description:
          "A permissão do Android está ativa, mas não foi possível confirmar o vínculo agora. Verifique sua internet.",
        canRequestPermission: false,
        canOpenSettings: false,
        canRetry: true,
        serverRegistered: false,
        consent,
      };
    }

    const config = await api<{ enabled: boolean; workerEnabled?: boolean }>(
      "/notifications/native/config",
    );
    if (!config.enabled) {
      return {
        status: "unavailable",
        title: "Funcionalidade indisponível",
        description:
          "As notificações em segundo plano estão temporariamente desativadas neste ambiente.",
        canRequestPermission: false,
        canOpenSettings: false,
        canRetry: false,
        serverRegistered: false,
        consent,
      };
    }

    const devices = await api<NativeDeviceSummary[]>(
      "/notifications/native/devices",
    );
    const matching = devices.find(
      (d) => d.installation_id === i.installationId && d.active,
    );
    if (consent && matching && Number(matching.generation) === i.expectedGeneration) {
      return {
        status: "active",
        title: "Notificações ativas",
        description:
          "Este aparelho está pronto para receber alertas mesmo com o aplicativo minimizado ou a tela bloqueada.",
        canRequestPermission: false,
        canOpenSettings: true,
        canRetry: false,
        serverRegistered: true,
        consent: true,
      };
    }
    if (consent && !matching) {
      return {
        status: "pending",
        title: "Registro pendente",
        description:
          "A permissão foi concedida, mas o vínculo deste aparelho com a loja ainda precisa ser concluído.",
        canRequestPermission: false,
        canOpenSettings: false,
        canRetry: true,
        serverRegistered: false,
        consent: true,
      };
    }
    return {
      status: "pending",
      title: "Registro pendente",
      description:
        "Finalize a ativação para vincular este aparelho aos alertas desta unidade.",
      canRequestPermission: true,
      canOpenSettings: false,
      canRetry: true,
      serverRegistered: Boolean(matching),
      consent,
    };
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
    if (i.consent)
      await enablePush(scope, i.sound, i.vibration, false, i.ownerId);
  }
}
