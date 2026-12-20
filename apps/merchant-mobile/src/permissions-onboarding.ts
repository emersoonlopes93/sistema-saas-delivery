import { BluetoothPrintNative, browserTest, secureStorage } from "./native";
import { enablePush, getDevicePreferences, updateDevicePreferences } from "./push";
import type { Scope } from "./client";

const ONBOARDING_KEY_PREFIX = "merchant_permissions_onboarded_v1:";

/**
 * Executa automaticamente, no primeiro login do tenant no aparelho, a solicitação
 * das permissões necessárias para o funcionamento do PedeHub Gestor:
 * 1. Notificações (POST_NOTIFICATIONS + registro FCM + alertas/som ativados)
 * 2. Bluetooth (BLUETOOTH_CONNECT / BLUETOOTH_SCAN / localização legada <= API 30)
 */
export async function runFirstLoginPermissionsOnboarding(
  userId: string,
  scope: Scope,
): Promise<void> {
  if (browserTest || !userId) return;
  const key = `${ONBOARDING_KEY_PREFIX}${userId}`;
  const alreadyDone = await secureStorage.getItem(key).catch(() => null);
  if (alreadyDone === "1") return;

  // Marca imediatamente para evitar loops em caso de re-render ou troca de foco durante diálogos do SO
  await secureStorage.setItem(key, "1").catch(() => undefined);

  // 1. Notificações + ativação de alertas/som em foreground
  try {
    // Initialize ownership before changing installation preferences.
    await getDevicePreferences(userId);
    await updateDevicePreferences(userId, {
      alertsEnabled: true,
      sound: true,
      vibration: true,
    });
    await enablePush(scope, true, true, true, userId);
  } catch {
    // Se o usuário recusou notificações ou Firebase não está configurado neste build, prossegue normalmente
  }

  // 2. Bluetooth para impressora térmica
  try {
    await BluetoothPrintNative.requestPermissions();
  } catch {
    // Usuário pode conceder depois na Central de Impressão
  }
}
