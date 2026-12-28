import { Capacitor } from "@capacitor/core";
import { BluetoothPrintNative, browserTest, Native, secureStorage } from "./native";
import { enablePush, getDevicePreferences, updateDevicePreferences } from "./push";
import type { Scope } from "./client";

const ONBOARDING_KEY_PREFIX = "merchant_permissions_onboarded_v2:";
const RETRY_COOLDOWN_MS = 5 * 60_000;

export type NotificationOnboardingStatus =
  | "granted"
  | "denied"
  | "blocked"
  | "temporary_error"
  | "unsupported";

interface OnboardingRecord {
  status: NotificationOnboardingStatus;
  updatedAt: number;
  btRequested: boolean;
}

const readRecord = async (userId: string): Promise<OnboardingRecord | null> => {
  try {
    const raw = await secureStorage.getItem(`${ONBOARDING_KEY_PREFIX}${userId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<OnboardingRecord>;
    if (!parsed || typeof parsed.status !== "string" || typeof parsed.updatedAt !== "number") {
      return null;
    }
    return {
      status: parsed.status as NotificationOnboardingStatus,
      updatedAt: parsed.updatedAt,
      btRequested: Boolean(parsed.btRequested),
    };
  } catch {
    return null;
  }
};

const writeRecord = async (userId: string, record: OnboardingRecord): Promise<void> => {
  await secureStorage
    .setItem(`${ONBOARDING_KEY_PREFIX}${userId}`, JSON.stringify(record))
    .catch(() => undefined);
};

function classifyPushError(err: unknown): NotificationOnboardingStatus {
  const msg = (err instanceof Error ? err.message : String(err ?? "")).toLowerCase();
  if (/indispon[ií]vel|desativado|apenas no aplicativo android|google play|ainda não estão disponíveis/.test(msg)) {
    return "unsupported";
  }
  if (/blocked|permanently|bloquead|configura[cç][õo]es/.test(msg)) {
    return "blocked";
  }
  if (/denied|negad|recusad|permission|permiss[aã]o/.test(msg)) {
    return "denied";
  }
  return "temporary_error";
}

/**
 * Executa após autenticação e seleção da loja:
 * - Solicita permissão de notificações e registra o aparelho somente após consentimento.
 * - NÃO marca como concluído antes do resultado real; diferencia granted/denied/blocked/temporary_error/unsupported.
 * - Preserva preferências já escolhidas pelo usuário.
 * - Reconcilia automaticamente notificações já autorizadas ao reabrir o app.
 */
export async function runFirstLoginPermissionsOnboarding(
  userId: string,
  scope: Scope,
): Promise<NotificationOnboardingStatus> {
  if (browserTest || !userId || !Capacitor.isNativePlatform()) return "unsupported";

  const previous = await readRecord(userId);
  const now = Date.now();

  if (previous?.status === "granted") {
    try {
      const prefs = await getDevicePreferences(userId);
      if (prefs.consent) {
        await enablePush(scope, prefs.sound, prefs.vibration, false, userId);
      }
    } catch {
      // Falha transitória silenciosa na reconciliação; não apaga estado granted.
    }
    return "granted";
  }

  // Não re-solicitar em loop se usuário negou/bloqueou explicitamente ou se erro temporário está em cooldown.
  if (previous?.status === "denied" || previous?.status === "blocked") {
    return previous.status;
  }
  if (previous?.status === "temporary_error" && now - previous.updatedAt < RETRY_COOLDOWN_MS) {
    return "temporary_error";
  }

  // Se o Android já possui permissão concedida anteriormente (ex.: v1 marcou antes do registro), tenta vincular silenciosamente sem bloquear.
  let status: NotificationOnboardingStatus = "temporary_error";
  try {
    const nativeStatus = await Native.getNotificationStatus().catch(() => null);
    if (nativeStatus && !nativeStatus.fcmAvailable) {
      status = "unsupported";
    } else if (nativeStatus?.permission === "blocked") {
      status = "blocked";
    } else {
      const existingPrefs = await getDevicePreferences(userId);
      const hasConfigured = existingPrefs.consent || existingPrefs.alertsEnabled;
      if (!hasConfigured) {
        await updateDevicePreferences(userId, {
          alertsEnabled: true,
          sound: true,
          vibration: true,
        });
      }
      await enablePush(
        scope,
        hasConfigured ? existingPrefs.sound : true,
        hasConfigured ? existingPrefs.vibration : true,
        true,
        userId,
      );
      status = "granted";
    }
  } catch (err) {
    status = classifyPushError(err);
  }

  let btRequested = previous?.btRequested ?? false;
  if (!btRequested) {
    btRequested = true;
    try {
      await BluetoothPrintNative.requestPermissions();
    } catch {
      // Usuário pode conceder depois na Central de Impressão.
    }
  }

  await writeRecord(userId, {
    status,
    updatedAt: Date.now(),
    btRequested,
  });

  return status;
}

export async function getNotificationOnboardingStatus(
  userId: string,
): Promise<NotificationOnboardingStatus | null> {
  if (!userId) return null;
  if (!Capacitor.isNativePlatform()) return "unsupported";
  const rec = await readRecord(userId);
  return rec?.status ?? null;
}

export async function retryNotificationOnboarding(
  userId: string,
  scope: Scope,
): Promise<NotificationOnboardingStatus> {
  if (browserTest || !userId || !Capacitor.isNativePlatform()) return "unsupported";
  let status: NotificationOnboardingStatus = "temporary_error";
  try {
    const prefs = await getDevicePreferences(userId);
    await enablePush(scope, prefs.sound, prefs.vibration, true, userId);
    status = "granted";
  } catch (err) {
    status = classifyPushError(err);
  }
  await writeRecord(userId, {
    status,
    updatedAt: Date.now(),
    btRequested: true,
  });
  return status;
}
