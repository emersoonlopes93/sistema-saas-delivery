import { useEffect, useState } from "react";
import { describeStoreOperatingState } from "@saas/contracts";
import { Permissions } from "@saas/permissions";
import {
  DataState,
  Field,
  Message,
  useApiMutation,
  useCan,
  useOnline,
  useResource,
} from "../ui/kit";
import {
  DAY_NAMES_PT,
  mergeServerDraft,
  sanitizeOperatingStatusInput,
  validateOperatingShift,
  type DraftSyncState,
  type OperatingDayDraft,
  type OperatingShiftDraft,
} from "./settings-logic";
import {
  NoPermission,
  OfflineBanner,
  Section,
  SettingsHeader,
  StaleDraftBanner,
} from "./SettingsShell";

interface OperatingExceptionDraft {
  date: string;
  isClosed: boolean;
  description: string;
  shifts: OperatingShiftDraft[];
}

interface OperatingConfigResponse {
  state: {
    status: "open" | "closed" | "paused";
    reason: string;
    localDateTime: string;
    version: number;
  };
  timezone: string;
  scheduleEnforced: boolean;
  deliveryOutsideHoursPolicy: "reject" | "accept";
  pickupOutsideHoursPolicy: "reject" | "accept";
  manualOverride: "none" | "open" | "closed";
  manualOverrideReason?: string | null;
  isPaused: boolean;
  pauseReason?: string | null;
  version: number;
  weekly: OperatingDayDraft[];
  exceptions: Array<{
    date: string;
    isClosed: boolean;
    description?: string;
    shifts: OperatingShiftDraft[];
  }>;
}

interface HoursDraft {
  timezone: string;
  scheduleEnforced: boolean;
  deliveryOutsideHoursPolicy: "reject" | "accept";
  pickupOutsideHoursPolicy: "reject" | "accept";
  manualOverride: "none" | "open" | "closed";
  manualOverrideReason: string;
  isPaused: boolean;
  pauseReason: string;
  weekly: OperatingDayDraft[];
  exceptions: OperatingExceptionDraft[];
}

const EMPTY_HOURS: HoursDraft = {
  timezone: "America/Sao_Paulo",
  scheduleEnforced: true,
  deliveryOutsideHoursPolicy: "reject",
  pickupOutsideHoursPolicy: "reject",
  manualOverride: "none",
  manualOverrideReason: "",
  isPaused: false,
  pauseReason: "",
  weekly: Array.from({ length: 7 }, (_, dayOfWeek) => ({ dayOfWeek, shifts: [] })),
  exceptions: [],
};

function toHoursDraft(c: OperatingConfigResponse): HoursDraft {
  return {
    timezone: c.timezone || "America/Sao_Paulo",
    scheduleEnforced: c.scheduleEnforced,
    deliveryOutsideHoursPolicy: c.deliveryOutsideHoursPolicy,
    pickupOutsideHoursPolicy: c.pickupOutsideHoursPolicy,
    manualOverride: c.manualOverride,
    manualOverrideReason: c.manualOverrideReason ?? "",
    isPaused: c.isPaused,
    pauseReason: c.pauseReason ?? "",
    weekly: c.weekly.map((d) => ({
      dayOfWeek: d.dayOfWeek,
      shifts: d.shifts.map((s) => ({
        openTime: s.openTime,
        closeTime: s.closeTime,
        spansNextDay: s.spansNextDay,
        breaks: s.breaks.map((b) => ({ ...b })),
      })),
    })),
    exceptions: (c.exceptions ?? []).map((ex) => ({
      date: ex.date,
      isClosed: ex.isClosed,
      description: ex.description ?? "",
      shifts: (ex.shifts ?? []).map((s) => ({
        openTime: s.openTime,
        closeTime: s.closeTime,
        spansNextDay: s.spansNextDay,
        breaks: (s.breaks ?? []).map((b) => ({ ...b })),
      })),
    })),
  };
}

export function HoursSettings() {
  const can = useCan();
  const online = useOnline();
  const canView = can(Permissions.STORE_VIEW);
  const canManage = can(Permissions.STORE_SETTINGS_MANAGE);

  const statusQuery = useResource<OperatingConfigResponse["state"]>(
    "operating-status",
    "/operating-hours/status",
    canView && !canManage,
  );
  const configQuery = useResource<OperatingConfigResponse>(
    "operating-hours",
    "/operating-hours",
    canManage,
  );

  const statusMutation = useApiMutation<Record<string, unknown>, unknown>(
    "/operating-hours/status",
    "PUT",
  );
  const scheduleMutation = useApiMutation<Record<string, unknown>, unknown>(
    "/operating-hours/schedule",
    "PUT",
  );

  const [sync, setSync] = useState<DraftSyncState<HoursDraft>>({
    draft: EMPTY_HOURS,
    dirty: false,
    loadedVersion: null,
    staleInBackground: false,
  });
  const [feedback, setFeedback] = useState<{ error?: string; ok?: string }>({});

  useEffect(() => {
    if (!configQuery.data) return;
    setSync((prev) =>
      mergeServerDraft(prev, toHoursDraft(configQuery.data!), configQuery.data!.version),
    );
  }, [configQuery.data]);

  if (!canView) return <NoPermission title="Horários de funcionamento" />;

  if (!canManage) {
    return (
      <div className="settings-page">
        <SettingsHeader title="Horários de funcionamento" subtitle="Estado operacional atual" />
        <OfflineBanner />
        <DataState query={statusQuery}>
          {statusQuery.data && (
            <Section title="Status atual da loja">
              <p style={{ margin: 0 }}>
                Estado:{" "}
                <strong>
                  {statusQuery.data.status === "open"
                    ? "Aberta"
                    : statusQuery.data.status === "paused"
                      ? "Pausada"
                      : "Fechada"}
                </strong>
              </p>
              <small style={{ color: "var(--muted)" }}>
                Somente leitura. Requer permissão de gerenciamento para editar horários.
              </small>
            </Section>
          )}
        </DataState>
      </div>
    );
  }

  const server = configQuery.data;

  function patchDraft(updater: (prev: HoursDraft) => HoursDraft) {
    setSync((p) => ({ ...p, dirty: true, draft: updater(p.draft) }));
  }

  async function saveStatus() {
    if (!server) return;
    setFeedback({});
    const body = sanitizeOperatingStatusInput({
      expectedVersion: server.version,
      manualOverride: sync.draft.manualOverride,
      manualOverrideReason: sync.draft.manualOverrideReason,
      isPaused: sync.draft.isPaused,
      pauseReason: sync.draft.pauseReason,
    });
    try {
      await statusMutation.mutateAsync(body);
      setSync((p) => ({ ...p, dirty: false }));
      await configQuery.refetch();
      setFeedback({ ok: "Status operacional atualizado." });
    } catch (err) {
      setFeedback({ error: err instanceof Error ? err.message : "Erro ao atualizar status." });
    }
  }

  async function saveSchedule(e: React.FormEvent) {
    e.preventDefault();
    if (!server) return;
    setFeedback({});
    for (const day of sync.draft.weekly) {
      for (const shift of day.shifts) {
        const err = validateOperatingShift(shift);
        if (err) {
          setFeedback({ error: `${DAY_NAMES_PT[day.dayOfWeek]}: ${err}` });
          return;
        }
      }
    }
    for (const ex of sync.draft.exceptions) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(ex.date)) {
        setFeedback({ error: "Data de exceção deve estar no formato AAAA-MM-DD." });
        return;
      }
      if (!ex.isClosed) {
        for (const shift of ex.shifts) {
          const err = validateOperatingShift(shift);
          if (err) {
            setFeedback({ error: `Exceção ${ex.date}: ${err}` });
            return;
          }
        }
      }
    }
    try {
      await scheduleMutation.mutateAsync({
        expectedVersion: server.version,
        timezone: sync.draft.timezone.trim() || "America/Sao_Paulo",
        scheduleEnforced: sync.draft.scheduleEnforced,
        deliveryOutsideHoursPolicy: sync.draft.deliveryOutsideHoursPolicy,
        pickupOutsideHoursPolicy: sync.draft.pickupOutsideHoursPolicy,
        weekly: sync.draft.weekly,
        exceptions: sync.draft.exceptions.map((ex) => ({
          date: ex.date,
          isClosed: ex.isClosed,
          ...(ex.description.trim() ? { description: ex.description.trim() } : {}),
          shifts: ex.isClosed ? [] : ex.shifts,
        })),
      });
      setSync((p) => ({ ...p, dirty: false }));
      await configQuery.refetch();
      setFeedback({ ok: "Grade de horários salva." });
    } catch (err) {
      setFeedback({ error: err instanceof Error ? err.message : "Erro ao salvar horários." });
    }
  }

  return (
    <div className="settings-page">
      <SettingsHeader title="Horários de funcionamento" subtitle="Turnos, madrugada e pausa" />
      <OfflineBanner />
      <StaleDraftBanner
        visible={sync.staleInBackground}
        onReload={() => {
          if (!server) return;
          setSync({
            draft: toHoursDraft(server),
            dirty: false,
            loadedVersion: server.version,
            staleInBackground: false,
          });
          setFeedback({});
        }}
      />

      <DataState query={configQuery}>
        {server && (
          <>
            <Section
              title="Abertura / fechamento manual"
              hint={`Estado atual: ${describeStoreOperatingState({
                ...server.state,
                deliveryOutsideHoursPolicy: server.deliveryOutsideHoursPolicy,
                pickupOutsideHoursPolicy: server.pickupOutsideHoursPolicy,
              }).panelLabel} · ${describeStoreOperatingState({
                ...server.state,
                deliveryOutsideHoursPolicy: server.deliveryOutsideHoursPolicy,
                pickupOutsideHoursPolicy: server.pickupOutsideHoursPolicy,
              }).reasonText} (v${server.version})`}
            >
              {server.state.reason === "schedule_not_configured" && (
                <Message>
                  Sua loja permanece fechada até cadastrar pelo menos um turno na grade semanal (ou abrir manualmente).
                </Message>
              )}
              <Field label="Controle manual">
                <select
                  value={sync.draft.manualOverride}
                  onChange={(e) =>
                    patchDraft((d) => ({
                      ...d,
                      manualOverride: e.target.value as HoursDraft["manualOverride"],
                    }))
                  }
                >
                  <option value="none">Seguir grade automática</option>
                  <option value="open">Forçar aberta</option>
                  <option value="closed">Forçar fechada</option>
                </select>
              </Field>
              {sync.draft.manualOverride !== "none" && (
                <Field label="Motivo do controle manual (opcional)">
                  <input
                    value={sync.draft.manualOverrideReason}
                    maxLength={300}
                    onChange={(e) =>
                      patchDraft((d) => ({ ...d, manualOverrideReason: e.target.value }))
                    }
                  />
                </Field>
              )}
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={sync.draft.isPaused}
                  onChange={(e) => patchDraft((d) => ({ ...d, isPaused: e.target.checked }))}
                />
                <span>Pausar recebimento temporariamente</span>
              </label>
              {sync.draft.isPaused && (
                <Field label="Motivo da pausa (opcional)">
                  <input
                    value={sync.draft.pauseReason}
                    maxLength={300}
                    onChange={(e) => patchDraft((d) => ({ ...d, pauseReason: e.target.value }))}
                  />
                </Field>
              )}
              <button
                type="button"
                className="primary-btn"
                disabled={!online || statusMutation.isPending}
                onClick={saveStatus}
              >
                {statusMutation.isPending ? "Aplicando..." : "Aplicar status manual"}
              </button>
            </Section>

            <form onSubmit={saveSchedule} className="settings-menu-grid">
              <Section title="Regras gerais">
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={sync.draft.scheduleEnforced}
                    onChange={(e) =>
                      patchDraft((d) => ({ ...d, scheduleEnforced: e.target.checked }))
                    }
                  />
                  <span>Aplicar horários automaticamente no cardápio</span>
                </label>
                <div className="two-col">
                  <Field label="Entrega fora do horário">
                    <select
                      value={sync.draft.deliveryOutsideHoursPolicy}
                      onChange={(e) =>
                        patchDraft((d) => ({
                          ...d,
                          deliveryOutsideHoursPolicy: e.target.value as "reject" | "accept",
                        }))
                      }
                    >
                      <option value="reject">Bloquear pedidos</option>
                      <option value="accept">Aceitar pedidos</option>
                    </select>
                  </Field>
                  <Field label="Retirada fora do horário">
                    <select
                      value={sync.draft.pickupOutsideHoursPolicy}
                      onChange={(e) =>
                        patchDraft((d) => ({
                          ...d,
                          pickupOutsideHoursPolicy: e.target.value as "reject" | "accept",
                        }))
                      }
                    >
                      <option value="reject">Bloquear pedidos</option>
                      <option value="accept">Aceitar pedidos</option>
                    </select>
                  </Field>
                </div>
                <Field label="Fuso horário">
                  <input
                    value={sync.draft.timezone}
                    onChange={(e) => patchDraft((d) => ({ ...d, timezone: e.target.value }))}
                  />
                </Field>
              </Section>

              <Section title="Grade semanal">
                {sync.draft.weekly.map((day, dayIdx) => (
                  <div key={day.dayOfWeek} className="shift-card">
                    <div className="toggle-row">
                      <strong>{DAY_NAMES_PT[day.dayOfWeek]}</strong>
                      <button
                        type="button"
                        className="ghost-btn"
                        style={{ minHeight: 38, padding: "0 0.7rem" }}
                        onClick={() =>
                          patchDraft((d) => {
                            const hadShifts = d.weekly.some((item) => item.shifts.length > 0);
                            return {
                              ...d,
                              scheduleEnforced: hadShifts ? d.scheduleEnforced : true,
                              weekly: d.weekly.map((item, idx) =>
                                idx === dayIdx
                                  ? {
                                      ...item,
                                      shifts: [
                                        ...item.shifts,
                                        {
                                          openTime: "18:00",
                                          closeTime: "23:00",
                                          spansNextDay: false,
                                          breaks: [],
                                        },
                                      ],
                                    }
                                  : item,
                              ),
                            };
                          })
                        }
                      >
                        + Turno
                      </button>
                    </div>
                    {day.shifts.length === 0 && (
                      <small style={{ color: "var(--muted)" }}>Fechado neste dia</small>
                    )}
                    {day.shifts.map((shift, sIdx) => (
                      <div key={sIdx} className="shift-card">
                        <div className="time-grid">
                          <Field label="Abre">
                            <input
                              type="time"
                              value={shift.openTime}
                              onChange={(e) =>
                                patchDraft((d) => ({
                                  ...d,
                                  weekly: d.weekly.map((item, i) =>
                                    i === dayIdx
                                      ? {
                                          ...item,
                                          shifts: item.shifts.map((s, j) =>
                                            j === sIdx ? { ...s, openTime: e.target.value } : s,
                                          ),
                                        }
                                      : item,
                                  ),
                                }))
                              }
                            />
                          </Field>
                          <Field label="Fecha">
                            <input
                              type="time"
                              value={shift.closeTime}
                              onChange={(e) =>
                                patchDraft((d) => ({
                                  ...d,
                                  weekly: d.weekly.map((item, i) =>
                                    i === dayIdx
                                      ? {
                                          ...item,
                                          shifts: item.shifts.map((s, j) =>
                                            j === sIdx ? { ...s, closeTime: e.target.value } : s,
                                          ),
                                        }
                                      : item,
                                  ),
                                }))
                              }
                            />
                          </Field>
                        </div>
                        <div className="toggle-row">
                          <label className="check-row">
                            <input
                              type="checkbox"
                              checked={shift.spansNextDay}
                              onChange={(e) =>
                                patchDraft((d) => ({
                                  ...d,
                                  weekly: d.weekly.map((item, i) =>
                                    i === dayIdx
                                      ? {
                                          ...item,
                                          shifts: item.shifts.map((s, j) =>
                                            j === sIdx
                                              ? { ...s, spansNextDay: e.target.checked }
                                              : s,
                                          ),
                                        }
                                      : item,
                                  ),
                                }))
                              }
                            />
                            <span>Vira madrugada</span>
                          </label>
                          <button
                            type="button"
                            className="ghost-btn"
                            style={{ minHeight: 38 }}
                            onClick={() =>
                              patchDraft((d) => ({
                                ...d,
                                weekly: d.weekly.map((item, i) =>
                                  i === dayIdx
                                    ? {
                                        ...item,
                                        shifts: item.shifts.filter((_, j) => j !== sIdx),
                                      }
                                    : item,
                                ),
                              }))
                            }
                          >
                            Remover
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                ))}
              </Section>

              <Section title="Exceções / feriados">
                {sync.draft.exceptions.map((ex, idx) => (
                  <div key={idx} className="shift-card">
                    <div className="two-col">
                      <Field label="Data">
                        <input
                          type="date"
                          value={ex.date}
                          onChange={(e) =>
                            patchDraft((d) => ({
                              ...d,
                              exceptions: d.exceptions.map((item, i) =>
                                i === idx ? { ...item, date: e.target.value } : item,
                              ),
                            }))
                          }
                        />
                      </Field>
                      <Field label="Descrição">
                        <input
                          value={ex.description}
                          placeholder="Ex.: Feriado"
                          onChange={(e) =>
                            patchDraft((d) => ({
                              ...d,
                              exceptions: d.exceptions.map((item, i) =>
                                i === idx ? { ...item, description: e.target.value } : item,
                              ),
                            }))
                          }
                        />
                      </Field>
                    </div>
                    <div className="toggle-row">
                      <label className="check-row">
                        <input
                          type="checkbox"
                          checked={ex.isClosed}
                          onChange={(e) =>
                            patchDraft((d) => ({
                              ...d,
                              exceptions: d.exceptions.map((item, i) =>
                                i === idx ? { ...item, isClosed: e.target.checked } : item,
                              ),
                            }))
                          }
                        />
                        <span>Fechado o dia todo</span>
                      </label>
                      <button
                        type="button"
                        className="ghost-btn"
                        style={{ minHeight: 38 }}
                        onClick={() =>
                          patchDraft((d) => ({
                            ...d,
                            exceptions: d.exceptions.filter((_, i) => i !== idx),
                          }))
                        }
                      >
                        Remover
                      </button>
                    </div>
                  </div>
                ))}
                <button
                  type="button"
                  className="ghost-btn"
                  onClick={() =>
                    patchDraft((d) => ({
                      ...d,
                      exceptions: [
                        ...d.exceptions,
                        {
                          date: new Date().toISOString().slice(0, 10),
                          isClosed: true,
                          description: "",
                          shifts: [],
                        },
                      ],
                    }))
                  }
                >
                  + Adicionar exceção
                </button>
              </Section>

              {feedback.error && <Message error>{feedback.error}</Message>}
              {feedback.ok && <Message>{feedback.ok}</Message>}

              <button
                type="submit"
                className="primary-btn"
                disabled={!online || scheduleMutation.isPending}
              >
                {scheduleMutation.isPending ? "Salvando grade..." : "Salvar grade de horários"}
              </button>
            </form>
          </>
        )}
      </DataState>
    </div>
  );
}
