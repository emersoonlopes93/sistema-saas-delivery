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

const MAX_SOUND_DURATION_MS = 5000;
const MAX_VOICE_DURATION_MS = 12000;

type MobileToneNote = {
  frequency: number;
  offsetSec: number;
  durationSec: number;
  type: OscillatorType;
  gainScale: number;
};

const MOBILE_EVENT_SPECIFIC_TONES: Record<string, readonly MobileToneNote[]> = {
  "courier.arrived_at_store": [
    { frequency: 587.33, offsetSec: 0, durationSec: 0.16, type: "sine", gainScale: 1 },
    { frequency: 880, offsetSec: 0.14, durationSec: 0.22, type: "sine", gainScale: 1.05 },
    { frequency: 587.33, offsetSec: 0.36, durationSec: 0.16, type: "sine", gainScale: 1 },
    { frequency: 880, offsetSec: 0.5, durationSec: 0.28, type: "sine", gainScale: 1.05 },
  ],
  "order.canceled": [
    { frequency: 659.25, offsetSec: 0, durationSec: 0.18, type: "triangle", gainScale: 0.9 },
    { frequency: 493.88, offsetSec: 0.16, durationSec: 0.18, type: "triangle", gainScale: 0.85 },
    { frequency: 392.0, offsetSec: 0.32, durationSec: 0.32, type: "triangle", gainScale: 0.8 },
  ],
  "order.ready": [
    { frequency: 783.99, offsetSec: 0, durationSec: 0.14, type: "sine", gainScale: 0.85 },
    { frequency: 1046.5, offsetSec: 0.12, durationSec: 0.24, type: "sine", gainScale: 0.9 },
  ],
  "delivery.assigned": [
    { frequency: 659.25, offsetSec: 0, durationSec: 0.14, type: "sine", gainScale: 0.85 },
    { frequency: 880.0, offsetSec: 0.12, durationSec: 0.22, type: "sine", gainScale: 0.9 },
  ],
  "delivery.unassigned": [
    { frequency: 523.25, offsetSec: 0, durationSec: 0.14, type: "triangle", gainScale: 0.8 },
  ],
  "integration.degraded": [
    { frequency: 440, offsetSec: 0, durationSec: 0.16, type: "square", gainScale: 0.4 },
    { frequency: 349.23, offsetSec: 0.18, durationSec: 0.22, type: "square", gainScale: 0.4 },
    { frequency: 440, offsetSec: 0.42, durationSec: 0.16, type: "square", gainScale: 0.4 },
  ],
  "integration.recovered": [
    { frequency: 523.25, offsetSec: 0, durationSec: 0.14, type: "sine", gainScale: 0.85 },
    { frequency: 659.25, offsetSec: 0.12, durationSec: 0.14, type: "sine", gainScale: 0.9 },
    { frequency: 783.99, offsetSec: 0.24, durationSec: 0.24, type: "sine", gainScale: 0.95 },
  ],
  "order.acceptance_delayed": [
    { frequency: 880, offsetSec: 0, durationSec: 0.16, type: "triangle", gainScale: 1 },
    { frequency: 987.77, offsetSec: 0.18, durationSec: 0.22, type: "triangle", gainScale: 1 },
  ],
  "order.preparation_delayed": [
    { frequency: 740, offsetSec: 0, durationSec: 0.16, type: "triangle", gainScale: 0.95 },
    { frequency: 880, offsetSec: 0.18, durationSec: 0.22, type: "triangle", gainScale: 0.95 },
  ],
  "courier.waiting_pickup_delayed": [
    { frequency: 659.25, offsetSec: 0, durationSec: 0.16, type: "sine", gainScale: 0.95 },
    { frequency: 880, offsetSec: 0.16, durationSec: 0.24, type: "sine", gainScale: 1 },
  ],
  "printing.job_failed": [
    { frequency: 392, offsetSec: 0, durationSec: 0.18, type: "square", gainScale: 0.45 },
    { frequency: 311.13, offsetSec: 0.2, durationSec: 0.24, type: "square", gainScale: 0.45 },
  ],
  "inventory.low_stock": [
    { frequency: 523.25, offsetSec: 0, durationSec: 0.16, type: "sine", gainScale: 0.8 },
  ],
  "inventory.out_of_stock": [
    { frequency: 440, offsetSec: 0, durationSec: 0.16, type: "triangle", gainScale: 0.9 },
    { frequency: 440, offsetSec: 0.2, durationSec: 0.2, type: "triangle", gainScale: 0.9 },
  ],
  "inventory.negative_stock": [
    { frequency: 349.23, offsetSec: 0, durationSec: 0.18, type: "square", gainScale: 0.45 },
    { frequency: 293.66, offsetSec: 0.2, durationSec: 0.24, type: "square", gainScale: 0.45 },
  ],
  "inventory.production_needed": [
    { frequency: 587.33, offsetSec: 0, durationSec: 0.18, type: "sine", gainScale: 0.85 },
  ],
  "pricing.margin_below_target": [
    { frequency: 523.25, offsetSec: 0, durationSec: 0.16, type: "sine", gainScale: 0.75 },
  ],
  "pricing.negative_contribution": [
    { frequency: 392, offsetSec: 0, durationSec: 0.18, type: "triangle", gainScale: 0.85 },
    { frequency: 329.63, offsetSec: 0.18, durationSec: 0.22, type: "triangle", gainScale: 0.85 },
  ],
};

function playAudioFile(url: string, volume: number, maxDurationMs = MAX_SOUND_DURATION_MS): Promise<boolean> {
  if (typeof Audio === "undefined") return Promise.resolve(false);
  return new Promise((resolve) => {
    let settled = false;
    let player: HTMLAudioElement | null = null;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (player) {
        try { player.pause(); player.src = ""; } catch { /* ignore */ }
      }
      resolve(ok);
    };
    const timer = setTimeout(() => finish(true), maxDurationMs);
    try {
      player = new Audio(url);
      player.volume = Math.max(0, Math.min(1, volume));
      player.onended = () => finish(true);
      player.onerror = () => finish(false);
      void player.play().catch(() => finish(false));
    } catch {
      finish(false);
    }
  });
}

function playShortOscillatorChime(volume: number, eventType = "order.created") {
  unlockSound();
  if (!audio) return;
  const notes = MOBILE_EVENT_SPECIFIC_TONES[eventType] ?? [
    { frequency: 783.99, offsetSec: 0, durationSec: 0.14, type: "sine", gainScale: 0.9 },
    { frequency: 1046.5, offsetSec: 0.12, durationSec: 0.24, type: "sine", gainScale: 0.95 },
  ];
  const baseGain = Math.max(0, Math.min(1, volume)) * 0.14;
  const startTime = audio.currentTime;
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.type = notes[0]?.type ?? "sine";
  osc.connect(gain);
  gain.connect(audio.destination);
  let maxEnd = 0;
  notes.forEach((note) => {
    const noteStart = startTime + note.offsetSec;
    const noteEnd = noteStart + note.durationSec;
    if (note.offsetSec + note.durationSec > maxEnd) maxEnd = note.offsetSec + note.durationSec;
    osc.frequency.setValueAtTime(note.frequency, noteStart);
    gain.gain.setValueAtTime(Math.max(0.001, baseGain * note.gainScale), noteStart);
    gain.gain.exponentialRampToValueAtTime(0.001, noteEnd);
  });
  osc.start(startTime);
  osc.stop(startTime + maxEnd + 0.02);
}

export function testAlertSound(volume = 0.8, eventType = "order.created") {
  if (!browserTest && eventType === "order.created" && typeof Audio !== "undefined") {
    void playAudioFile("/sounds/new_order.wav", volume, MAX_SOUND_DURATION_MS).then((ok) => {
      if (ok) return;
      playShortOscillatorChime(volume, eventType);
    });
    return;
  }
  playShortOscillatorChime(volume, eventType);
}
export function testAlertVoice(
  phrase = "Novo pedido recebido.",
  volume = 0.9,
  eventType = "order.created",
) {
  const voiceFile = MOBILE_VOICE_AUDIO_FILES[eventType];
  if (!browserTest && voiceFile && typeof Audio !== "undefined") {
    void playAudioFile(voiceFile, volume, MAX_VOICE_DURATION_MS).then((ok) => {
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
            if (sound) testAlertSound(serverPrefs.soundVolume, n.eventType);
            if (phrase) testAlertVoice(phrase, serverPrefs.voiceVolume, n.eventType);
          } else if (sound || phrase) {
            const playRes = await Native.playOperationalAlert({contextKey, revision: captured, sound,
              soundVolume: serverPrefs.soundVolume, phrase: phrase ?? "", voiceVolume: serverPrefs.voiceVolume, eventType: n.eventType, eventId: n.id}).catch(() => ({ accepted: false, status: "dropped" }));
            if (playRes && !playRes.accepted && (playRes.status === "full" || playRes.status === "dropped")) {
              windowState.untrack(n.id);
              continue;
            }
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
