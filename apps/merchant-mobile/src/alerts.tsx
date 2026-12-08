import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Haptics } from "@capacitor/haptics";
import { App } from "@capacitor/app";
import {
  DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES,
  type OperationalNotificationsFeedResponse,
} from "@saas/contracts";
import { api, epoch } from "./client";
import { browserTest, Native } from "./native";
import { useSession } from "./session";
import { getDevicePreferences, type DevicePreferences } from "./push";
import { alertAllowed, AlertWindow } from "./alert-policy";

let audio: AudioContext | undefined;
function unlockSound() {
  audio ??= new AudioContext();
  void audio.resume().catch(() => undefined);
}
window.addEventListener("pointerdown", unlockSound, { passive: true });
window.addEventListener("keydown", unlockSound);
export function testAlertSound(volume = 0.8) {
  unlockSound();
  const oscillator = audio!.createOscillator(),
    gain = audio!.createGain();
  oscillator.frequency.value = 880;
  gain.gain.setValueAtTime(
    Math.max(0, Math.min(1, volume)) * 0.12,
    audio!.currentTime,
  );
  gain.gain.exponentialRampToValueAtTime(0.001, audio!.currentTime + 0.5);
  oscillator.connect(gain);
  gain.connect(audio!.destination);
  oscillator.start();
  oscillator.stop(audio!.currentTime + 0.5);
}
export function OperationalAlerts() {
  const { scope, session } = useSession();
  const contextKey = `${session!.user.id}:${scope!.tenantId}:${scope!.storeId}`;
  const windowState = useMemo(() => new AlertWindow(), [contextKey]);
  const [prefs, setPrefs] = useState<DevicePreferences>(),
    [notice, setNotice] = useState(""),
    [foreground, setForeground] = useState(true);
  useEffect(() => {
    let active = true;
    const captured = epoch.generation;
    const load = () =>
      void getDevicePreferences(session!.user.id)
        .then((p) => {
          if (active && captured === epoch.generation) setPrefs(p);
        })
        .catch(() => {
          if (active)
            setNotice(
              "Alertas indisponíveis: armazenamento seguro não pôde ser acessado.",
            );
        });
    load();
    window.addEventListener("device-preferences-changed", load);
    const lifecycle = browserTest
      ? null
      : App.addListener("appStateChange", ({ isActive }) =>
          setForeground(isActive),
        );
    return () => {
      active = false;
      window.removeEventListener("device-preferences-changed", load);
      void lifecycle?.then((l) => l.remove());
    };
  }, [contextKey]);
  const feed = useQuery({
    queryKey: [scope!.tenantId, scope!.storeId, "operational-alert-feed"],
    queryFn: ({ signal }) =>
      api<OperationalNotificationsFeedResponse>("/notifications?limit=100", {
        signal,
      }),
    enabled: foreground,
    refetchInterval: (q) =>
      Math.min(30000, 5000 * 2 ** q.state.fetchFailureCount),
    refetchIntervalInBackground: false,
  });
  useEffect(() => {
    if (!prefs) return;
    const captured = epoch.generation;
    const configure = browserTest
      ? Promise.resolve()
      : Native.configureAlerts({
          contextKey,
          enabled: prefs.alertsEnabled || prefs.consent,
          revision: captured,
        });
    void configure
      .then(async () => {
        if (captured !== epoch.generation || !foreground || !feed.data) return;
        const serverPrefs = {
          ...DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES,
          ...feed.data.preferences,
        };
        for (const n of [...feed.data.items].reverse()) {
          if (
            !windowState.take(n) ||
            !prefs.alertsEnabled ||
            !alertAllowed(n, serverPrefs)
          )
            continue;
          const claimed = browserTest
            ? true
            : (await Native.claimEvent({ contextKey, eventId: n.id })).claimed;
          if (!claimed || captured !== epoch.generation) continue;
          setNotice("Há uma atualização na operação. Confira os Alertas.");
          if (prefs.sound && serverPrefs.soundEnabled)
            testAlertSound(serverPrefs.soundVolume);
          if (prefs.vibration) {
            if (browserTest) navigator.vibrate?.(180);
            else void Haptics.vibrate({ duration: 180 });
          }
        }
      })
      .catch(() => {
        if (captured === epoch.generation)
          setNotice(
            "Alertas indisponíveis: armazenamento seguro não pôde ser acessado.",
          );
      });
  }, [feed.data, prefs, foreground, contextKey, windowState]);
  if (!notice) return null;
  return (
    <div className="message live-alert" role="status">
      {notice}
      <button onClick={() => setNotice("")}>Dispensar</button>
    </div>
  );
}
