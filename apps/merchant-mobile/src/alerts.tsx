import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Haptics } from "@capacitor/haptics";
import { App } from "@capacitor/app";
import {
  DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES,
  getOperationalVoiceAnnouncement,
  resolveEventAlertBehavior,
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
const MOBILE_VOICE_AUDIO_FILES: Record<string, string> = {
  "order.created": "/sounds/merchant_audio_new_order.mp3",
  "order.acceptance_delayed": "/sounds/merchant_audio_new_order_need_confirm.mp3",
  "courier.arrived_at_store": "/sounds/merchant_audio_courier_arrived_online_payment.mp3",
};

function playAudioFile(url: string, volume: number): Promise<boolean> {
  if (typeof Audio === "undefined") return Promise.resolve(false);
  return new Promise((resolve) => {
    try {
      const player = new Audio(url);
      player.volume = Math.max(0, Math.min(1, volume));
      player.onended = () => resolve(true);
      player.onerror = () => resolve(false);
      void player.play().catch(() => resolve(false));
    } catch {
      resolve(false);
    }
  });
}

export function testAlertSound(volume = 0.8) {
  if (!browserTest && typeof Audio !== "undefined") {
    void playAudioFile("/sounds/new_order.wav", volume).then((ok) => {
      if (ok) return;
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
    });
    return;
  }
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
export function testAlertVoice(
  phrase = "Novo pedido recebido.",
  volume = 0.9,
  eventType = "order.created",
) {
  const voiceFile = MOBILE_VOICE_AUDIO_FILES[eventType];
  if (!browserTest && voiceFile && typeof Audio !== "undefined") {
    void playAudioFile(voiceFile, volume).then((ok) => {
      if (ok) return;
      if (!("speechSynthesis" in window) || typeof SpeechSynthesisUtterance === "undefined") return;
      const utterance = new SpeechSynthesisUtterance(phrase);
      utterance.lang = "pt-BR";
      utterance.volume = Math.max(0, Math.min(1, volume));
      window.speechSynthesis.speak(utterance);
    });
    return;
  }
  if (!("speechSynthesis" in window) || typeof SpeechSynthesisUtterance === "undefined") return;
  const utterance = new SpeechSynthesisUtterance(phrase);
  utterance.lang = "pt-BR";
  utterance.volume = Math.max(0, Math.min(1, volume));
  window.speechSynthesis.speak(utterance);
}
export function OperationalAlerts() {
  const { scope, session } = useSession();
  const contextKey = `${session!.user.id}:${scope!.tenantId}:${scope!.storeId}`;
  const windowState = useMemo(() => new AlertWindow(), [contextKey]);
  const [prefs, setPrefs] = useState<DevicePreferences>(),
    [foreground, setForeground] = useState(true);
  useEffect(() => {
    let active = true;
    const captured = epoch.generation;
    const load = () =>
      void getDevicePreferences(session!.user.id)
        .then((p) => {
          if (active && captured === epoch.generation) setPrefs(p);
        })
        .catch(() => { if (active) setPrefs(undefined); });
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
          foregroundEnabled: prefs.alertsEnabled,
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
          const behavior = resolveEventAlertBehavior(n.eventType, serverPrefs);
          const hasExplicitEventMode = Boolean(serverPrefs.eventModes?.[n.eventType]);
          // Explicit per-event modes decouple sound and voice completely (voice_only never blocked by sound=false).
          const sound = hasExplicitEventMode
            ? behavior.sound
            : prefs.sound && behavior.sound;
          const phrase = behavior.voice
            ? getOperationalVoiceAnnouncement(n.eventType, n.origin)
            : null;
          if (browserTest) {
            if (sound) testAlertSound(serverPrefs.soundVolume);
            if (phrase) testAlertVoice(phrase, serverPrefs.voiceVolume, n.eventType);
          } else if (sound || phrase) {
            await Native.playOperationalAlert({contextKey, revision: captured, sound,
              soundVolume: serverPrefs.soundVolume, phrase: phrase ?? "", voiceVolume: serverPrefs.voiceVolume, eventType: n.eventType}).catch(() => undefined);
            // The native chime is ~450ms; avoid replacing it when several orders arrive together.
            if (sound) await new Promise(resolve => setTimeout(resolve, 550));
          }
          if (prefs.vibration) {
            if (browserTest) navigator.vibrate?.(180);
            else void Haptics.vibrate({ duration: 180 });
          }
        }
      })
      .catch(() => undefined);
  }, [feed.data, prefs, foreground, contextKey, windowState]);
  return null;
}
