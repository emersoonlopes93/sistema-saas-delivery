import { useCallback, useEffect, useState } from "react";
import { Capacitor } from "@capacitor/core";
import {
  AlertCircle,
  Bell,
  BellOff,
  BellRing,
  CheckCircle2,
  Clock,
  Loader2,
  RefreshCw,
  Settings,
  Volume2,
} from "lucide-react";
import {
  ALERT_DELIVERY_MODES,
  ALERT_DELIVERY_MODE_LABELS,
  ALERT_EVENT_GROUPS,
  DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES,
  getEffectiveEventAlertMode,
  type AlertDeliveryMode,
  type UserOperationalAlertPreferences,
} from "@saas/contracts";
import { Permissions } from "@saas/permissions";
import { api, epoch, queries } from "./client";
import { browserTest, Native } from "./native";
import { useSession } from "./session";
import {
  enablePush,
  getDevicePreferences,
  getPushDiagnostic,
  reconcilePush,
  updateDevicePreferences,
  type PushDiagnostic,
} from "./push";
import {
  getNotificationOnboardingStatus,
  retryNotificationOnboarding,
} from "./permissions-onboarding";
import { testAlertSound, testAlertVoice } from "./alerts";
import { Button, Message, useCan, useOnline, useResource } from "./ui/kit";

function friendlyAlertError(err: unknown): string {
  const raw = err instanceof Error ? err.message : "";
  if (/erro interno|internal server|500|não foi possível registrar o dispositivo/i.test(raw)) {
    return "Não foi possível concluir a ativação neste momento. Tente novamente em instantes.";
  }
  if (/sem conexão|offline|network|failed to fetch/i.test(raw)) {
    return "Sem conexão com a internet. Reconecte e tente novamente.";
  }
  if (/bloquead/i.test(raw)) {
    return "As notificações estão bloqueadas nas configurações do Android. Abra as configurações do aparelho para permitir.";
  }
  if (/negad|recusad/i.test(raw)) {
    return "A permissão de notificações não foi concedida. Você pode tentar novamente quando quiser.";
  }
  if (/indispon[ií]vel|ainda não estão disponíveis/i.test(raw)) {
    return "As notificações em segundo plano não estão disponíveis neste ambiente no momento.";
  }
  return raw || "Não foi possível atualizar as configurações agora. Tente novamente.";
}

function isCurrentlySnoozed(snoozedUntil?: string | null): boolean {
  if (!snoozedUntil) return false;
  const ms = Date.parse(snoozedUntil);
  return Number.isFinite(ms) && ms > Date.now();
}

function formatSnoozeTime(snoozedUntil: string): string {
  const d = new Date(snoozedUntil);
  if (!Number.isFinite(d.getTime())) return "";
  return d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

export function AlertsSettingsCard() {
  const { scope, session } = useSession();
  const can = useCan();
  const online = useOnline();
  const userId = session!.user.id;
  const storeScope = scope!;
  const contextKey = `${userId}:${storeScope.tenantId}:${storeScope.storeId}`;

  const [alertsEnabled, setAlertsEnabled] = useState(true);
  const [vibration, setVibration] = useState(true);
  const [sound, setSound] = useState(true);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean } | null>(null);
  const [diagnostic, setDiagnostic] = useState<PushDiagnostic | null>(null);
  const [checking, setChecking] = useState(true);
  const [showAdvancedEvents, setShowAdvancedEvents] = useState(false);

  const prefsQuery = useResource<UserOperationalAlertPreferences>(
    "preferences",
    "/notifications/preferences",
  );
  const prefs: UserOperationalAlertPreferences = {
    ...DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES,
    ...prefsQuery.data,
  };
  const snoozed = isCurrentlySnoozed(prefs.snoozedUntil);

  const refreshDiagnostic = useCallback(async () => {
    setChecking(true);
    try {
      const [diag, devicePrefs] = await Promise.all([
        getPushDiagnostic(userId),
        getDevicePreferences(userId),
      ]);
      setDiagnostic(diag);
      setAlertsEnabled(devicePrefs.alertsEnabled);
      setSound(devicePrefs.sound);
      setVibration(devicePrefs.vibration);
    } catch {
      setDiagnostic({
        status: "temporary_error",
        title: "Erro temporário de registro",
        description:
          "Não foi possível verificar o estado das notificações agora. Tente novamente em instantes.",
        canRequestPermission: false,
        canOpenSettings: false,
        canRetry: true,
        serverRegistered: false,
        consent: false,
      });
    } finally {
      setChecking(false);
    }
  }, [userId]);

  useEffect(() => {
    void refreshDiagnostic();
    const onPrefChanged = () => {
      void refreshDiagnostic();
    };
    window.addEventListener("device-preferences-changed", onPrefChanged);
    return () => window.removeEventListener("device-preferences-changed", onPrefChanged);
  }, [refreshDiagnostic]);

  // Se o onboarding anterior estava em erro temporário ou pendente, não exibe aviso falso de "ativo".
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    void getNotificationOnboardingStatus(userId).catch(() => null);
  }, [userId]);

  const saveServerPreference = async (body: Record<string, unknown>, okMessage?: string) => {
    setFeedback(null);
    try {
      await api("/notifications/preferences", { method: "PUT", body });
      await prefsQuery.refetch();
      await queries.invalidateQueries({
        queryKey: [storeScope.tenantId, storeScope.storeId, "operational-alert-feed"],
      });
      if (okMessage) setFeedback({ text: okMessage });
    } catch (e) {
      setFeedback({ text: friendlyAlertError(e), error: true });
    }
  };

  const handleEnableNotifications = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const hasSound = Object.values(prefs.eventModes ?? {}).some(
        (m) => m === "sound_and_voice" || m === "sound_only",
      );
      const effectiveSound = sound || hasSound || prefs.soundEnabled;
      await updateDevicePreferences(userId, {
        alertsEnabled: true,
        sound: effectiveSound,
        vibration,
      });
      const status = await retryNotificationOnboarding(userId, storeScope);
      if (status === "granted") {
        setFeedback({ text: "Notificações ativadas neste aparelho." });
      } else if (status === "blocked") {
        setFeedback({
          text: "As notificações estão bloqueadas nas configurações do Android. Abra as configurações para permitir.",
          error: true,
        });
      } else if (status === "denied") {
        setFeedback({
          text: "A permissão de notificações não foi concedida neste aparelho.",
          error: true,
        });
      } else if (status === "unsupported") {
        setFeedback({
          text: "As notificações em segundo plano não estão disponíveis neste ambiente no momento.",
          error: true,
        });
      } else {
        setFeedback({
          text: "Não foi possível concluir a ativação agora. Tente novamente em instantes.",
          error: true,
        });
      }
      await refreshDiagnostic();
    } catch (e) {
      setFeedback({ text: friendlyAlertError(e), error: true });
      await refreshDiagnostic();
    } finally {
      setBusy(false);
    }
  };

  const handleRetryRegistration = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      await enablePush(storeScope, sound || prefs.soundEnabled, vibration, true, userId);
      setFeedback({ text: "Vínculo do aparelho confirmado com sucesso." });
      await refreshDiagnostic();
    } catch (e) {
      setFeedback({ text: friendlyAlertError(e), error: true });
      await refreshDiagnostic();
    } finally {
      setBusy(false);
    }
  };

  const handleOpenSettings = async () => {
    try {
      await Native.openNotificationSettings();
    } catch (e) {
      setFeedback({ text: friendlyAlertError(e), error: true });
    }
  };

  const handleEventModeChange = async (
    events: readonly string[],
    mode: AlertDeliveryMode,
  ) => {
    const nextModes: Record<string, AlertDeliveryMode> = {
      ...(prefs.eventModes ?? {}),
    };
    for (const ev of events) {
      nextModes[ev] = mode;
    }
    const anySound =
      mode === "sound_and_voice" ||
      mode === "sound_only" ||
      Object.values(nextModes).some((m) => m === "sound_and_voice" || m === "sound_only");
    const anyVoice =
      mode === "sound_and_voice" ||
      mode === "voice_only" ||
      Object.values(nextModes).some((m) => m === "sound_and_voice" || m === "voice_only");

    setBusy(true);
    setFeedback(null);
    try {
      await api("/notifications/preferences", {
        method: "PUT",
        body: {
          eventModes: nextModes,
          soundEnabled: anySound ? true : prefs.soundEnabled,
          voiceEnabled: anyVoice ? true : prefs.voiceEnabled,
        },
      });
      if (anySound && !sound) {
        await updateDevicePreferences(userId, { sound: true });
        setSound(true);
      }
      await prefsQuery.refetch();
      await queries.invalidateQueries({
        queryKey: [storeScope.tenantId, storeScope.storeId, "operational-alert-feed"],
      });
      if (diagnostic?.serverRegistered) {
        await reconcilePush(storeScope).catch(() => undefined);
      }
      setFeedback({ text: "Preferência atualizada." });
    } catch (e) {
      setFeedback({ text: friendlyAlertError(e), error: true });
    } finally {
      setBusy(false);
    }
  };

  const handleDeviceToggle = async (
    field: "alertsEnabled" | "vibration",
    value: boolean,
  ) => {
    try {
      await updateDevicePreferences(userId, { [field]: value });
      if (field === "alertsEnabled") setAlertsEnabled(value);
      if (field === "vibration") {
        setVibration(value);
        if (diagnostic?.serverRegistered) {
          await reconcilePush(storeScope).catch(() => undefined);
        }
      }
    } catch (e) {
      setFeedback({ text: friendlyAlertError(e), error: true });
    }
  };

  const handleTestNotification = () => {
    setFeedback(null);
    const newOrderMode = getEffectiveEventAlertMode("order.created", prefs);
    const wantSound = newOrderMode !== "voice_only" && newOrderMode !== "silent" && newOrderMode !== "off";
    const wantVoice = newOrderMode === "sound_and_voice" || newOrderMode === "voice_only";

    if (browserTest) {
      if (wantSound || newOrderMode === "silent") testAlertSound(prefs.soundVolume);
      if (wantVoice) testAlertVoice("Novo pedido recebido.", prefs.voiceVolume, "order.created");
      setFeedback({ text: "Teste de alerta reproduzido." });
      return;
    }

    void Native.playOperationalAlert({
      contextKey,
      revision: epoch.generation,
      preview: true,
      sound: wantSound,
      soundVolume: prefs.soundVolume,
      phrase: wantVoice ? "Novo pedido recebido." : "",
      voiceVolume: prefs.voiceVolume,
      eventType: "order.created",
    })
      .then(() => setFeedback({ text: "Teste de alerta enviado neste aparelho." }))
      .catch(() =>
        setFeedback({
          text: "Não foi possível reproduzir o teste agora. Verifique o volume do aparelho.",
          error: true,
        }),
      );
  };

  const canIntegrations = can(Permissions.INTEGRATIONS_VIEW);
  const canInventory = can(Permissions.INVENTORY_VIEW);
  const canPrinting = can(Permissions.PRINTING_VIEW);
  const isDriver = storeScope.role === "driver";

  const visibleGroups = ALERT_EVENT_GROUPS.filter((group) => {
    if (group.moduleKey === "deliveries") return isDriver;
    if (isDriver) return group.id === "order_ready";
    if (group.moduleKey === "integrations") return canIntegrations;
    if (group.moduleKey === "inventory" || group.moduleKey === "pricing") return canInventory;
    if (group.moduleKey === "printing") return canPrinting;
    return true;
  });

  const primaryGroups = visibleGroups.filter((g) => g.moduleKey === "orders" || g.moduleKey === "deliveries");
  const extraGroups = visibleGroups.filter((g) => g.moduleKey !== "orders" && g.moduleKey !== "deliveries");

  const statusTone =
    diagnostic?.status === "active"
      ? "ok"
      : diagnostic?.status === "blocked" || diagnostic?.status === "denied"
        ? "danger"
        : diagnostic?.status === "temporary_error" || diagnostic?.status === "pending"
          ? "warn"
          : "neutral";

  const StatusIcon =
    diagnostic?.status === "active"
      ? CheckCircle2
      : diagnostic?.status === "blocked" || diagnostic?.status === "denied"
        ? BellOff
        : diagnostic?.status === "temporary_error" || diagnostic?.status === "pending"
          ? AlertCircle
          : Bell;

  return (
    <section className="section-card" aria-labelledby="alerts-settings-heading">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <h2 id="alerts-settings-heading" style={{ display: "flex", alignItems: "center", gap: 8, margin: 0 }}>
          <BellRing size={18} aria-hidden="true" />
          Alertas e notificações
        </h2>
        <button
          type="button"
          className="compact-btn ghost"
          onClick={() => void refreshDiagnostic()}
          disabled={checking || busy}
          aria-label="Atualizar status das notificações"
        >
          <RefreshCw size={14} className={checking ? "spin" : undefined} aria-hidden="true" />
        </button>
      </div>

      {/* Estado real das notificações */}
      <div
        role="status"
        style={{
          display: "grid",
          gap: 10,
          padding: 12,
          borderRadius: 12,
          border: "1px solid var(--border)",
          background:
            statusTone === "ok"
              ? "var(--success-bg)"
              : statusTone === "danger"
                ? "var(--danger-bg)"
                : statusTone === "warn"
                  ? "var(--warn-bg)"
                  : "var(--surface-subtle)",
          borderColor:
            statusTone === "ok"
              ? "var(--success-border)"
              : statusTone === "danger"
                ? "var(--danger-border)"
                : statusTone === "warn"
                  ? "var(--warn-border)"
                  : "var(--border)",
        }}
      >
        <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
          {checking ? (
            <Loader2 size={18} className="spin" aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
          ) : (
            <StatusIcon
              size={18}
              aria-hidden="true"
              style={{
                flexShrink: 0,
                marginTop: 2,
                color:
                  statusTone === "ok"
                    ? "var(--success-ink)"
                    : statusTone === "danger"
                      ? "var(--danger-ink)"
                      : statusTone === "warn"
                        ? "var(--warn-ink)"
                        : "var(--muted)",
              }}
            />
          )}
          <div style={{ minWidth: 0, display: "grid", gap: 3 }}>
            <strong style={{ fontSize: 14 }}>
              {checking
                ? "Verificando notificações..."
                : diagnostic?.title ?? "Status indisponível"}
            </strong>
            {!checking && diagnostic?.description && (
              <p className="muted" style={{ fontSize: 12.5, margin: 0, lineHeight: 1.4 }}>
                {diagnostic.description}
              </p>
            )}
          </div>
        </div>

        {!checking && diagnostic && (diagnostic.canRequestPermission || diagnostic.canOpenSettings || diagnostic.canRetry) && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            {diagnostic.canRequestPermission && diagnostic.status !== "active" && (
              <Button
                variant="primary"
                disabled={busy || !online}
                onClick={() => void handleEnableNotifications()}
              >
                <Bell size={15} aria-hidden="true" />
                Permitir notificações neste aparelho
              </Button>
            )}
            {diagnostic.canRetry && !diagnostic.canRequestPermission && diagnostic.status !== "active" && (
              <Button
                variant="primary"
                disabled={busy || !online}
                onClick={() => void handleRetryRegistration()}
              >
                <RefreshCw size={15} aria-hidden="true" />
                Tentar novamente
              </Button>
            )}
            {diagnostic.canOpenSettings && (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => void handleOpenSettings()}
              >
                <Settings size={15} aria-hidden="true" />
                {diagnostic.status === "active"
                  ? "Configurações do Android"
                  : "Abrir configurações do aparelho"}
              </Button>
            )}
          </div>
        )}
      </div>

      {/* Silenciamento temporário */}
      {snoozed && (
        <div
          role="status"
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            padding: 12,
            borderRadius: 12,
            background: "var(--warn-bg)",
            border: "1px solid var(--warn-border)",
          }}
        >
          <span style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, fontWeight: 600, color: "var(--warn-ink)" }}>
            <Clock size={16} aria-hidden="true" />
            Alertas silenciados até {formatSnoozeTime(prefs.snoozedUntil!)}
          </span>
          <Button
            variant="primary"
            disabled={!online || busy}
            onClick={() =>
              void saveServerPreference({ snoozedUntil: null }, "Alertas retomados.")
            }
          >
            Retomar alertas
          </Button>
        </div>
      )}

      {/* Ações rápidas */}
      <div className="actions" style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        <button
          type="button"
          className="compact-btn"
          onClick={handleTestNotification}
          disabled={busy}
        >
          <Volume2 size={15} aria-hidden="true" />
          Testar alerta
        </button>
        {!snoozed && (
          <button
            type="button"
            className="compact-btn"
            disabled={!online || busy}
            onClick={() =>
              void saveServerPreference(
                { snoozedUntil: new Date(Date.now() + 15 * 60_000).toISOString() },
                "Alertas silenciados por 15 minutos.",
              )
            }
          >
            <Clock size={15} aria-hidden="true" />
            Silenciar por 15 min
          </button>
        )}
      </div>

      {/* Preferências gerais deste aparelho */}
      <div className="adv-toggle-list">
        <label className="adv-toggle-row">
          <span>Alertas com o aplicativo aberto</span>
          <input
            type="checkbox"
            checked={alertsEnabled}
            onChange={(e) => void handleDeviceToggle("alertsEnabled", e.target.checked)}
          />
        </label>
        <label className="adv-toggle-row">
          <span>Vibração</span>
          <input
            type="checkbox"
            checked={vibration}
            onChange={(e) => void handleDeviceToggle("vibration", e.target.checked)}
          />
        </label>
      </div>

      {/* Volumes independentes */}
      <div style={{ display: "grid", gap: 10 }}>
        <label style={{ marginBottom: 0, display: "grid", gap: 4, fontSize: 13 }}>
          <span style={{ display: "flex", justifyContent: "space-between" }}>
            <span>Volume do som</span>
            <strong className="tabular">{Math.round((prefs.soundVolume ?? 0.8) * 100)}%</strong>
          </span>
          <input
            type="range"
            min="0"
            max="1"
            step="0.1"
            value={prefs.soundVolume ?? 0.8}
            disabled={!online}
            onChange={(e) =>
              void saveServerPreference({ soundVolume: Number(e.target.value) })
            }
          />
        </label>
        <label style={{ marginBottom: 0, display: "grid", gap: 4, fontSize: 13 }}>
          <span style={{ display: "flex", justifyContent: "space-between" }}>
            <span>Volume da voz</span>
            <strong className="tabular">{Math.round((prefs.voiceVolume ?? 0.9) * 100)}%</strong>
          </span>
          <input
            type="range"
            min="0"
            max="1"
            step="0.1"
            value={prefs.voiceVolume ?? 0.9}
            disabled={!online}
            onChange={(e) =>
              void saveServerPreference({ voiceVolume: Number(e.target.value) })
            }
          />
        </label>
      </div>

      {/* Personalização independente por evento */}
      <div style={{ display: "grid", gap: 8 }}>
        <div>
          <strong style={{ fontSize: 14 }}>Personalizar alertas por evento</strong>
          <p className="muted" style={{ fontSize: 12, margin: "2px 0 0" }}>
            Escolha som, voz, silenciosa ou desativado para cada tipo de aviso.
          </p>
        </div>

        {primaryGroups.map((group) => {
          const mode = getEffectiveEventAlertMode(group.events[0]!, prefs);
          return (
            <div
              key={group.id}
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                padding: "10px 12px",
                borderRadius: 12,
                border: "1px solid var(--border)",
                background: "var(--surface-subtle)",
              }}
            >
              <div style={{ minWidth: 0, flex: "1 1 150px" }}>
                <strong style={{ display: "block", fontSize: 13.5 }}>{group.label}</strong>
                <span className="muted" style={{ fontSize: 12 }}>{group.description}</span>
              </div>
              <select
                aria-label={`Modo de alerta para ${group.label}`}
                value={mode}
                disabled={!online || busy}
                onChange={(e) =>
                  void handleEventModeChange(group.events, e.target.value as AlertDeliveryMode)
                }
                style={{
                  minHeight: 40,
                  padding: "6px 10px",
                  borderRadius: 10,
                  border: "1px solid var(--border-strong)",
                  background: "var(--surface)",
                  color: "var(--ink)",
                  fontSize: 13,
                  fontWeight: 600,
                }}
              >
                {ALERT_DELIVERY_MODES.map((m) => (
                  <option key={m} value={m}>
                    {ALERT_DELIVERY_MODE_LABELS[m]}
                  </option>
                ))}
              </select>
            </div>
          );
        })}

        {extraGroups.length > 0 && (
          <>
            <button
              type="button"
              className="compact-btn ghost"
              onClick={() => setShowAdvancedEvents((v) => !v)}
              aria-expanded={showAdvancedEvents}
              style={{ justifySelf: "start" }}
            >
              {showAdvancedEvents ? "Ocultar outros alertas" : "Ver outros alertas operacionais"}
            </button>
            {showAdvancedEvents &&
              extraGroups.map((group) => {
                const mode = getEffectiveEventAlertMode(group.events[0]!, prefs);
                return (
                  <div
                    key={group.id}
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      padding: "10px 12px",
                      borderRadius: 12,
                      border: "1px solid var(--border)",
                      background: "var(--surface-subtle)",
                    }}
                  >
                    <div style={{ minWidth: 0, flex: "1 1 150px" }}>
                      <strong style={{ display: "block", fontSize: 13.5 }}>{group.label}</strong>
                      <span className="muted" style={{ fontSize: 12 }}>{group.description}</span>
                    </div>
                    <select
                      aria-label={`Modo de alerta para ${group.label}`}
                      value={mode}
                      disabled={!online || busy}
                      onChange={(e) =>
                        void handleEventModeChange(group.events, e.target.value as AlertDeliveryMode)
                      }
                      style={{
                        minHeight: 40,
                        padding: "6px 10px",
                        borderRadius: 10,
                        border: "1px solid var(--border-strong)",
                        background: "var(--surface)",
                        color: "var(--ink)",
                        fontSize: 13,
                        fontWeight: 600,
                      }}
                    >
                      {ALERT_DELIVERY_MODES.map((m) => (
                        <option key={m} value={m}>
                          {ALERT_DELIVERY_MODE_LABELS[m]}
                        </option>
                      ))}
                    </select>
                  </div>
                );
              })}
          </>
        )}
      </div>

      <p className="muted" style={{ fontSize: 11.5, margin: 0, lineHeight: 1.4 }}>
        Em segundo plano, avisos por voz dependem do modo de economia de bateria do Android. Se o aplicativo for encerrado com &quot;Forçar parada&quot; nas configurações do sistema, os alertas ficam pausados até reabri-lo.
      </p>

      {feedback && <Message error={feedback.error}>{feedback.text}</Message>}
    </section>
  );
}
