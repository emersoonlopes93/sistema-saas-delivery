import { useState } from "react";
import { Route, Routes, useNavigate, useParams } from "react-router-dom";
import {
  Banknote,
  CalendarDays,
  CheckCircle2,
  Edit3,
  KeyRound,
  Plus,
  ShieldOff,
  UserCheck,
  UserMinus,
  Wallet,
} from "lucide-react";
import type {
  EmployeeAccessOptions,
  EmployeeAccessResult,
  EmployeeAdvance,
  EmployeeEntry,
  EmployeeOverviewStats,
  EmployeeSettlement,
  EmployeeSettlementPeriodType,
  EmployeeSummary,
  RoleCode,
} from "@saas/contracts";
import { isTenantWideRole, TEAM_ROLE_LABELS } from "@saas/contracts";
import { Permissions } from "@saas/permissions";
import { api } from "../client";
import { useSession } from "../session";
import {
  DataState,
  EmptyState,
  Message,
  PageHeader,
  Sheet,
  money,
  useCan,
  useResource,
} from "../ui/kit";

const STATUS_LABELS: Record<string, string> = {
  active: "Ativo",
  on_leave: "Afastado",
  inactive: "Desligado",
};

const ACCESS_LABELS: Record<string, string> = {
  none: "Sem acesso",
  invite_pending: "Convite pendente",
  active: "Acesso ativo",
  blocked: "Acesso bloqueado",
};

const TYPE_LABELS: Record<string, string> = {
  monthly: "Mensalista",
  daily: "Diarista",
  hourly: "Horista",
  commission: "Comissionado",
  mixed: "Fixo + variável",
};

function parseCents(raw: string): number {
  const cleaned = raw.replace(/[^\d.,]/g, "").replace(/\./g, "").replace(",", ".");
  const n = Number.parseFloat(cleaned);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : 0;
}

function todayISO(): string {
  return new Date().toISOString().slice(0, 10);
}

function getIntentKey(scope: string, payload: unknown): string {
  const sig = `${scope}:${JSON.stringify(payload)}`;
  try {
    const storageKey = `pedehub_mob_idemp_${scope}`;
    const raw = window.sessionStorage.getItem(storageKey);
    if (raw) {
      const parsed = JSON.parse(raw) as { sig: string; key: string };
      if (parsed.sig === sig && parsed.key) return parsed.key;
    }
    const key = crypto.randomUUID();
    window.sessionStorage.setItem(storageKey, JSON.stringify({ sig, key }));
    return key;
  } catch {
    return crypto.randomUUID();
  }
}

function clearIntentKey(scope: string): void {
  try {
    window.sessionStorage.removeItem(`pedehub_mob_idemp_${scope}`);
  } catch {
    // ignore
  }
}

function EmployeesHome() {
  const { scope } = useSession();
  const navigate = useNavigate();
  const can = useCan();
  const canView = can(Permissions.EMPLOYEES_VIEW);
  const canManage = can(Permissions.EMPLOYEES_MANAGE);
  const canManageAccess = can(Permissions.TENANT_MEMBERS_MANAGE);
  const canViewComp = can(Permissions.EMPLOYEES_COMPENSATION_VIEW);
  const canEntries = can(Permissions.EMPLOYEES_ENTRIES_MANAGE);

  const [createOpen, setCreateOpen] = useState(false);
  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [roleTitle, setRoleTitle] = useState("");
  const [employmentType, setEmploymentType] = useState("daily");
  const [amountStr, setAmountStr] = useState("");
  const [allowAccess, setAllowAccess] = useState(false);
  const [accessMode, setAccessMode] = useState<"invite" | "link_user">("invite");
  const [accessEmail, setAccessEmail] = useState("");
  const [accessRole, setAccessRole] = useState<RoleCode>("attendant");
  const [selectedUserId, setSelectedUserId] = useState("");
  const [accessOpts, setAccessOpts] = useState<EmployeeAccessOptions | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");

  const overview = useResource<EmployeeOverviewStats>(
    "employees-overview",
    "/employees/overview",
    canView,
  );
  const list = useResource<{ items: EmployeeSummary[] }>(
    "employees-list",
    "/employees?status=all",
    canView,
  );

  const toggleAllowAccess = async (checked: boolean) => {
    setAllowAccess(checked);
    if (checked && !accessEmail && email.trim()) {
      setAccessEmail(email.trim());
    }
    if (checked && canManageAccess && !accessOpts) {
      try {
        const qs = email.trim() ? `?email=${encodeURIComponent(email.trim())}` : "";
        const opts = await api<EmployeeAccessOptions>(`/employees/access-options${qs}`);
        setAccessOpts(opts);
      } catch {
        setAccessOpts(null);
      }
    }
  };

  const handleCreate = async () => {
    if (!scope || !fullName.trim() || !roleTitle.trim()) return;
    setBusy(true);
    setFeedback("");
    try {
      const amountCents = parseCents(amountStr);
      let accessPayload: Record<string, unknown> | undefined;
      if (allowAccess && canManageAccess) {
        if (accessMode === "invite") {
          const targetEmail = (accessEmail || email).trim().toLowerCase();
          if (!targetEmail || !targetEmail.includes("@")) {
            setFeedback("Informe um e-mail válido para enviar o convite.");
            setBusy(false);
            return;
          }
          accessPayload = {
            mode: "invite",
            email: targetEmail,
            roleCode: accessRole,
            storeIds: isTenantWideRole(accessRole) ? [] : [scope.storeId],
          };
        } else if (selectedUserId) {
          accessPayload = { mode: "link_user", userId: selectedUserId };
        } else {
          setFeedback("Selecione um integrante da equipe para vincular.");
          setBusy(false);
          return;
        }
      }

      const created = await api<EmployeeSummary & { accessResult?: EmployeeAccessResult }>("/employees", {
        method: "POST",
        body: JSON.stringify({
          fullName: fullName.trim(),
          roleTitle: roleTitle.trim(),
          employmentType,
          phone: phone.trim() || undefined,
          email: email.trim() || undefined,
          hiredAt: todayISO(),
          storeIds: [scope.storeId],
          primaryStoreId: scope.storeId,
          ...(canViewComp && amountCents > 0
            ? {
                initialRule: {
                  ruleType:
                    employmentType === "monthly"
                      ? "monthly_salary"
                      : employmentType === "hourly"
                        ? "hourly_rate"
                        : "daily_rate",
                  amountCents,
                  validFrom: todayISO(),
                },
              }
            : {}),
          ...(accessPayload ? { access: accessPayload } : {}),
        }),
      });
      setCreateOpen(false);
      setFullName("");
      setPhone("");
      setEmail("");
      setRoleTitle("");
      setAmountStr("");
      setAllowAccess(false);
      setAccessEmail("");
      setSelectedUserId("");

      const ar = created?.accessResult;
      if (ar?.status === "invite_failed" || ar?.status === "link_failed") {
        setFeedback(ar.message ?? "Funcionário cadastrado, mas o acesso não pôde ser concluído agora.");
      } else if (ar?.status === "invite_sent") {
        setFeedback(ar.message ?? "Funcionário cadastrado e convite enviado.");
      } else if (ar?.status === "linked") {
        setFeedback("Funcionário cadastrado e vinculado à conta de acesso.");
      } else {
        setFeedback("Funcionário cadastrado (sem acesso ao sistema).");
      }
      await Promise.all([overview.refetch(), list.refetch()]);
    } catch (err: any) {
      setFeedback(err?.message ?? "Não foi possível cadastrar.");
    } finally {
      setBusy(false);
    }
  };

  if (!canView) {
    return (
      <div className="screen">
        <PageHeader title="Funcionários" />
        <EmptyState
          icon={<UserCheck size={28} />}
          title="Acesso restrito"
          hint="Você não tem permissão para ver funcionários."
        />
      </div>
    );
  }

  const items = list.data?.items ?? [];

  return (
    <div className="screen" style={{ paddingBottom: 92 }}>
      <PageHeader
        title="Funcionários"
        subtitle="Equipe, diárias, vales e acertos"
        actions={
          canManage ? (
            <button type="button" className="btn btn-primary" onClick={() => setCreateOpen(true)}>
              <Plus size={16} /> Novo
            </button>
          ) : undefined
        }
      />

      {feedback && <Message>{feedback}</Message>}

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 14 }}>
        <div className="card" style={{ padding: 12 }}>
          <div className="muted" style={{ fontSize: 12 }}>Ativos</div>
          <div style={{ fontSize: 22, fontWeight: 700 }}>{overview.data?.activeEmployeesCount ?? 0}</div>
        </div>
        <div className="card" style={{ padding: 12 }}>
          <div className="muted" style={{ fontSize: 12 }}>Diárias no mês</div>
          <div style={{ fontSize: 22, fontWeight: 700 }}>{overview.data?.dailyEntriesThisMonthCount ?? 0}</div>
        </div>
        {canViewComp && (
          <>
            <div className="card" style={{ padding: 12 }}>
              <div className="muted" style={{ fontSize: 12 }}>Vales em aberto</div>
              <div style={{ fontSize: 18, fontWeight: 700 }}>{money(overview.data?.openAdvancesCents ?? 0)}</div>
            </div>
            <div className="card" style={{ padding: 12 }}>
              <div className="muted" style={{ fontSize: 12 }}>A pagar</div>
              <div style={{ fontSize: 18, fontWeight: 700, color: "var(--accent)" }}>
                {money(overview.data?.upcomingPayablesCents ?? 0)}
              </div>
            </div>
          </>
        )}
      </div>

      {canViewComp && (
        <div style={{ display: "flex", gap: 8, marginBottom: 14 }}>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ flex: 1 }}
            onClick={() => navigate("/employees/settlements")}
          >
            <Wallet size={15} /> Acertos
          </button>
          {canEntries && (
            <button
              type="button"
              className="btn btn-secondary"
              style={{ flex: 1 }}
              onClick={() => navigate("/employees/entries/new")}
            >
              <CalendarDays size={15} /> Lançar / Vale
            </button>
          )}
        </div>
      )}

      <DataState
        query={list}
        empty={items.length === 0}
        emptyText="Nenhum funcionário cadastrado. Cadastre sua equipe sem precisar de conta de login."
      >
        <div style={{ display: "grid", gap: 10 }}>
          {items.map((emp) => (
            <button
              key={emp.id}
              type="button"
              className="card"
              onClick={() => navigate(`/employees/${emp.id}`)}
              style={{ textAlign: "left", padding: 14, width: "100%" }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <div>
                  <div style={{ fontWeight: 600 }}>{emp.fullName}</div>
                  <div className="muted" style={{ fontSize: 12 }}>
                    {emp.roleTitle} · {TYPE_LABELS[emp.employmentType] ?? emp.employmentType}
                  </div>
                </div>
                <span className="chip">{STATUS_LABELS[emp.status] ?? emp.status}</span>
              </div>
              <div style={{ marginTop: 8, display: "flex", flexWrap: "wrap", gap: 6 }}>
                <span className="chip" style={{ fontSize: 11, display: "inline-flex", alignItems: "center", gap: 4 }}>
                  <KeyRound size={11} />
                  {ACCESS_LABELS[emp.access?.status ?? "none"] ?? "Sem acesso"}
                </span>
              </div>
              {emp.status === "inactive" && emp.access?.status === "active" && (
                <div style={{ marginTop: 6, fontSize: 11, fontWeight: 600, color: "var(--danger, #dc2626)" }}>
                  Atenção: desligado com acesso ativo
                </div>
              )}
              {canViewComp && (emp.pendingAmountCents ?? 0) > 0 && (
                <div style={{ marginTop: 8, fontSize: 12, fontWeight: 600, color: "var(--accent)" }}>
                  Pendente para acerto: {money(emp.pendingAmountCents ?? 0)}
                </div>
              )}
            </button>
          ))}
        </div>
      </DataState>

      <Sheet open={createOpen} onClose={() => setCreateOpen(false)} title="Novo funcionário">
        <div style={{ display: "grid", gap: 12 }}>
          <label className="field">
            <span>Nome completo</span>
            <input value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="Ex.: Maria Oliveira" />
          </label>
          <label className="field">
            <span>Cargo / função</span>
            <input value={roleTitle} onChange={(e) => setRoleTitle(e.target.value)} placeholder="Ex.: Cozinheira" />
          </label>
          <label className="field">
            <span>Formato</span>
            <select value={employmentType} onChange={(e) => setEmploymentType(e.target.value)}>
              <option value="daily">Diarista</option>
              <option value="monthly">Mensalista</option>
              <option value="hourly">Horista</option>
              <option value="commission">Comissionado</option>
              <option value="mixed">Fixo + variável</option>
            </select>
          </label>
          <label className="field">
            <span>Telefone (opcional)</span>
            <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="(11) 99999-9999" inputMode="tel" />
          </label>
          <label className="field">
            <span>E-mail de contato (opcional)</span>
            <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="nome@exemplo.com" inputMode="email" />
          </label>
          {canViewComp && (
            <label className="field">
              <span>Valor combinado (opcional)</span>
              <input value={amountStr} onChange={(e) => setAmountStr(e.target.value)} placeholder="Ex.: 100,00" inputMode="decimal" />
            </label>
          )}
          {canManageAccess && (
            <div className="card" style={{ padding: 12, display: "grid", gap: 10 }}>
              <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, fontWeight: 600 }}>
                <input
                  type="checkbox"
                  checked={allowAccess}
                  onChange={(e) => void toggleAllowAccess(e.target.checked)}
                />
                Permitir acesso ao sistema
              </label>
              {!allowAccess ? (
                <div className="muted" style={{ fontSize: 12 }}>
                  Sem acesso ao sistema. Não exige e-mail nem senha.
                </div>
              ) : (
                <div style={{ display: "grid", gap: 10 }}>
                  <div style={{ display: "flex", gap: 8 }}>
                    <button
                      type="button"
                      className={`btn ${accessMode === "invite" ? "btn-primary" : "btn-secondary"}`}
                      style={{ flex: 1, fontSize: 12 }}
                      onClick={() => setAccessMode("invite")}
                    >
                      Enviar convite
                    </button>
                    <button
                      type="button"
                      className={`btn ${accessMode === "link_user" ? "btn-primary" : "btn-secondary"}`}
                      style={{ flex: 1, fontSize: 12 }}
                      onClick={() => setAccessMode("link_user")}
                    >
                      Vincular conta
                    </button>
                  </div>
                  {accessMode === "invite" ? (
                    <>
                      <label className="field">
                        <span>E-mail de acesso</span>
                        <input
                          value={accessEmail}
                          onChange={(e) => setAccessEmail(e.target.value)}
                          placeholder="colaborador@empresa.com"
                          inputMode="email"
                        />
                      </label>
                      <label className="field">
                        <span>Perfil</span>
                        <select value={accessRole} onChange={(e) => setAccessRole(e.target.value as RoleCode)}>
                          {(accessOpts?.roles ?? [
                            { code: "attendant" as RoleCode, name: TEAM_ROLE_LABELS.attendant },
                            { code: "cashier" as RoleCode, name: TEAM_ROLE_LABELS.cashier },
                            { code: "kitchen" as RoleCode, name: TEAM_ROLE_LABELS.kitchen },
                            { code: "manager" as RoleCode, name: TEAM_ROLE_LABELS.manager },
                            { code: "admin" as RoleCode, name: TEAM_ROLE_LABELS.admin },
                            { code: "driver" as RoleCode, name: TEAM_ROLE_LABELS.driver },
                          ]).map((r) => (
                            <option key={r.code} value={r.code}>{r.name}</option>
                          ))}
                        </select>
                      </label>
                    </>
                  ) : (
                    <label className="field">
                      <span>Integrante da equipe</span>
                      <select value={selectedUserId} onChange={(e) => setSelectedUserId(e.target.value)}>
                        <option value="">Selecione...</option>
                        {(accessOpts?.members ?? []).map((m) => (
                          <option key={m.userId} value={m.userId}>
                            {m.emailMatch ? "★ " : ""}{m.fullName} — {m.email}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
              )}
            </div>
          )}
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || !fullName.trim() || !roleTitle.trim()}
            onClick={() => void handleCreate()}
          >
            {busy ? "Salvando..." : allowAccess && accessMode === "invite" ? "Cadastrar e convidar" : "Salvar funcionário"}
          </button>
        </div>
      </Sheet>
    </div>
  );
}

function EmployeeDetailMobile() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const can = useCan();
  const canManage = can(Permissions.EMPLOYEES_MANAGE);
  const canManageAccess = can(Permissions.TENANT_MEMBERS_MANAGE);
  const canEntries = can(Permissions.EMPLOYEES_ENTRIES_MANAGE);

  const detail = useResource<{
    employee: EmployeeSummary;
    canViewCompensation: boolean;
    entries: EmployeeEntry[];
    advances: EmployeeAdvance[];
    settlements: EmployeeSettlement[];
  }>("employee-detail", `/employees/${id}`, Boolean(id));

  const [editOpen, setEditOpen] = useState(false);
  const [editName, setEditName] = useState("");
  const [editRole, setEditRole] = useState("");
  const [editStatus, setEditStatus] = useState("active");
  const [offboardOpen, setOffboardOpen] = useState(false);
  const [revokeAccessOnOffboard, setRevokeAccessOnOffboard] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  const openEdit = () => {
    if (!detail.data?.employee) return;
    setEditName(detail.data.employee.fullName);
    setEditRole(detail.data.employee.roleTitle);
    setEditStatus(detail.data.employee.status);
    setEditOpen(true);
  };

  const handleSaveEdit = async () => {
    if (!id) return;
    setBusy(true);
    setMsg("");
    try {
      await api(`/employees/${id}`, {
        method: "PATCH",
        body: JSON.stringify({
          fullName: editName.trim(),
          roleTitle: editRole.trim(),
          status: editStatus,
        }),
      });
      setEditOpen(false);
      setMsg("Cadastro atualizado.");
      await detail.refetch();
    } catch (err: any) {
      setMsg(err?.message ?? "Erro ao atualizar.");
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeAccess = async () => {
    if (!id) return;
    setBusy(true);
    setMsg("");
    try {
      await api(`/employees/${id}/access/revoke`, { method: "POST" });
      setMsg("Acesso ao sistema revogado. Histórico preservado.");
      await detail.refetch();
    } catch (err: any) {
      setMsg(err?.message ?? "Não foi possível revogar o acesso.");
    } finally {
      setBusy(false);
    }
  };

  const handleOffboard = async () => {
    if (!id) return;
    setBusy(true);
    setMsg("");
    try {
      const res = await api<{ accessRevoked?: boolean; invitationCanceled?: boolean }>(
        `/employees/${id}/offboard`,
        {
          method: "POST",
          body: JSON.stringify({
            terminatedAt: todayISO(),
            revokeAccess: Boolean(canManageAccess && revokeAccessOnOffboard),
          }),
        },
      );
      setOffboardOpen(false);
      setMsg(
        res?.accessRevoked
          ? "Funcionário desligado e acesso revogado."
          : res?.invitationCanceled
            ? "Funcionário desligado e convite cancelado."
            : "Funcionário desligado. Histórico preservado.",
      );
      await detail.refetch();
    } catch (err: any) {
      setMsg(err?.message ?? "Não foi possível desligar o funcionário.");
    } finally {
      setBusy(false);
    }
  };

  const handleCancelAdvance = async (advId: string) => {
    setBusy(true);
    setMsg("");
    try {
      await api(`/employees/advances/${advId}/cancel`, {
        method: "POST",
        body: JSON.stringify({ reason: "Cancelado pelo gestor no aplicativo" }),
      });
      setMsg("Vale cancelado.");
      await detail.refetch();
    } catch (err: any) {
      setMsg(err?.message ?? "Erro ao cancelar vale.");
    } finally {
      setBusy(false);
    }
  };

  const empAccess = detail.data?.employee.access;
  const empAccessStatus = empAccess?.status ?? "none";

  return (
    <div className="screen" style={{ paddingBottom: 92 }}>
      <PageHeader
        title={detail.data?.employee.fullName ?? "Funcionário"}
        subtitle={detail.data?.employee.roleTitle}
        onBack={() => navigate("/employees")}
        backLabel="Funcionários"
        actions={
          canManage ? (
            <button type="button" className="btn btn-secondary" onClick={openEdit}>
              <Edit3 size={14} /> Editar
            </button>
          ) : undefined
        }
      />
      {msg && <Message>{msg}</Message>}
      <DataState query={detail} empty={!detail.data}>
        {detail.data && (
          <div style={{ display: "grid", gap: 12 }}>
            <div className="card" style={{ padding: 14, display: "grid", gap: 8 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 600 }}>
                  <KeyRound size={15} /> Acesso ao sistema
                </div>
                <span className="chip">{ACCESS_LABELS[empAccessStatus] ?? "Sem acesso"}</span>
              </div>
              {empAccessStatus === "none" && (
                <div className="muted" style={{ fontSize: 12 }}>
                  Sem conta de login vinculada. Para convidar ou vincular uma conta existente, acesse pelo painel ou no cadastro.
                </div>
              )}
              {empAccessStatus === "invite_pending" && (
                <div className="muted" style={{ fontSize: 12 }}>
                  Convite pendente para <strong>{empAccess?.email}</strong> ({empAccess?.roleName}).
                </div>
              )}
              {(empAccessStatus === "active" || empAccessStatus === "blocked") && (
                <div className="muted" style={{ fontSize: 12 }}>
                  <strong>{empAccess?.email}</strong> · {empAccess?.roleName}
                </div>
              )}
              {empAccess?.hasLinkConflict && (
                <div style={{ fontSize: 12, color: "var(--warning, #b45309)" }}>
                  {empAccess.linkConflictMessage ?? "Conflito no vínculo automático após aceite do convite. Revise em Equipe e acessos."}
                </div>
              )}
              {canManageAccess && empAccessStatus === "active" && !empAccess?.isOwner && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={busy}
                  onClick={() => void handleRevokeAccess()}
                >
                  <ShieldOff size={14} /> Revogar acesso
                </button>
              )}
              {canManage && detail.data.employee.status !== "inactive" && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={busy}
                  onClick={() => setOffboardOpen(true)}
                >
                  <UserMinus size={14} /> Desligar funcionário
                </button>
              )}
            </div>

            {!detail.data.canViewCompensation ? (
              <Message>Valores salariais e extrato são restritos a quem possui permissão financeira de funcionários.</Message>
            ) : (
              <>
                <div className="card" style={{ padding: 14 }}>
                  <div style={{ fontWeight: 600, marginBottom: 8 }}>Últimos lançamentos</div>
                  {detail.data.entries.length === 0 ? (
                    <div className="muted" style={{ fontSize: 13 }}>Sem lançamentos ainda.</div>
                  ) : (
                    detail.data.entries.slice(0, 15).map((e) => (
                      <div key={e.id} style={{ display: "flex", justifyContent: "space-between", padding: "6px 0", fontSize: 13 }}>
                        <span>{e.description}</span>
                        <strong>{e.direction === "debit" ? "-" : ""}{money(e.totalAmountCents)}</strong>
                      </div>
                    ))
                  )}
                </div>
                <div className="card" style={{ padding: 14 }}>
                  <div style={{ fontWeight: 600, marginBottom: 8 }}>Vales</div>
                  {detail.data.advances.length === 0 ? (
                    <div className="muted" style={{ fontSize: 13 }}>Nenhum vale registrado.</div>
                  ) : (
                    detail.data.advances.slice(0, 15).map((a) => (
                      <div key={a.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "6px 0", fontSize: 13 }}>
                        <div>
                          <div>{a.description}</div>
                          <div className="muted" style={{ fontSize: 11 }}>{a.status}</div>
                        </div>
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <strong>{money(a.amountCents)}</strong>
                          {canEntries && a.status === "pending_payment" && (
                            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void handleCancelAdvance(a.id)} style={{ fontSize: 11, padding: "4px 8px" }}>
                              Cancelar
                            </button>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </>
            )}
          </div>
        )}
      </DataState>

      <Sheet open={editOpen} onClose={() => setEditOpen(false)} title="Editar funcionário">
        <div style={{ display: "grid", gap: 12 }}>
          <label className="field">
            <span>Nome completo</span>
            <input value={editName} onChange={(e) => setEditName(e.target.value)} />
          </label>
          <label className="field">
            <span>Cargo / função</span>
            <input value={editRole} onChange={(e) => setEditRole(e.target.value)} />
          </label>
          <label className="field">
            <span>Situação</span>
            <select value={editStatus} onChange={(e) => setEditStatus(e.target.value)}>
              <option value="active">Ativo</option>
              <option value="on_leave">Afastado</option>
              <option value="inactive">Desligado</option>
            </select>
          </label>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void handleSaveEdit()}>
            {busy ? "Salvando..." : "Salvar"}
          </button>
        </div>
      </Sheet>

      <Sheet open={offboardOpen} onClose={() => setOffboardOpen(false)} title="Desligar funcionário">
        <div style={{ display: "grid", gap: 12 }}>
          <div style={{ fontSize: 13 }}>
            O cadastro administrativo e todo o histórico financeiro serão preservados.
          </div>
          {canManageAccess && (empAccessStatus === "active" || empAccessStatus === "invite_pending") && (
            <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
              <input
                type="checkbox"
                checked={revokeAccessOnOffboard}
                onChange={(e) => setRevokeAccessOnOffboard(e.target.checked)}
              />
              {empAccessStatus === "invite_pending" ? "Cancelar convite pendente" : "Revogar acesso ao sistema agora"}
            </label>
          )}
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void handleOffboard()}>
            {busy ? "Processando..." : "Confirmar desligamento"}
          </button>
        </div>
      </Sheet>
    </div>
  );
}

function QuickEntryMobile() {
  const navigate = useNavigate();
  const list = useResource<{ items: EmployeeSummary[] }>("employees-list-quick", "/employees?status=active");
  const [kind, setKind] = useState<"entry" | "advance">("entry");
  const [entryType, setEntryType] = useState("daily_work");
  const [deductible, setDeductible] = useState(true);
  const [employeeId, setEmployeeId] = useState("");
  const [amountStr, setAmountStr] = useState("100,00");
  const [description, setDescription] = useState("Diária trabalhada");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  const selectedId = employeeId || list.data?.items?.[0]?.id || "";

  const handleSave = async () => {
    const cents = parseCents(amountStr);
    if (!selectedId || cents <= 0) return;
    setBusy(true);
    setMsg("");
    try {
      if (kind === "entry") {
        const entryPayload = {
          employeeId: selectedId,
          entryType,
          competenceDate: todayISO(),
          quantity: 1,
          unitAmountCents: cents,
          description: description.trim() || "Lançamento",
        };
        await api("/employees/entries", {
          method: "POST",
          body: JSON.stringify({
            ...entryPayload,
            idempotencyKey: getIntentKey("mob_entry", entryPayload),
          }),
        });
        clearIntentKey("mob_entry");
        setMsg("Lançamento registrado!");
      } else {
        const advPayload = {
          employeeId: selectedId,
          advanceType: deductible ? "advance" : "reimbursement_advance",
          deductible,
          amountCents: cents,
          competenceDate: todayISO(),
          dueDate: todayISO(),
          description: description.trim() || "Vale",
        };
        await api("/employees/advances", {
          method: "POST",
          body: JSON.stringify({
            ...advPayload,
            idempotencyKey: getIntentKey("mob_advance", advPayload),
          }),
        });
        clearIntentKey("mob_advance");
        setMsg("Vale registrado em Contas a pagar!");
      }
    } catch (err: any) {
      setMsg(err?.message ?? "Erro ao registrar.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="screen" style={{ paddingBottom: 92 }}>
      <PageHeader
        title={kind === "entry" ? "Lançar valor" : "Registrar vale"}
        onBack={() => navigate("/employees")}
        backLabel="Funcionários"
      />
      <div style={{ display: "flex", gap: 8, marginBottom: 14 }}>
        <button
          type="button"
          className={`btn ${kind === "entry" ? "btn-primary" : "btn-secondary"}`}
          style={{ flex: 1 }}
          onClick={() => {
            setKind("entry");
            setDescription("Diária trabalhada");
          }}
        >
          <CalendarDays size={15} /> Lançamento
        </button>
        <button
          type="button"
          className={`btn ${kind === "advance" ? "btn-primary" : "btn-secondary"}`}
          style={{ flex: 1 }}
          onClick={() => {
            setKind("advance");
            setDescription("Adiantamento");
          }}
        >
          <Banknote size={15} /> Vale
        </button>
      </div>
      {msg && <Message>{msg}</Message>}
      <div className="card" style={{ padding: 14, display: "grid", gap: 12 }}>
        <label className="field">
          <span>Funcionário</span>
          <select value={selectedId} onChange={(e) => setEmployeeId(e.target.value)}>
            {(list.data?.items ?? []).map((emp) => (
              <option key={emp.id} value={emp.id}>{emp.fullName}</option>
            ))}
          </select>
        </label>
        {kind === "entry" ? (
          <label className="field">
            <span>Tipo</span>
            <select value={entryType} onChange={(e) => setEntryType(e.target.value)}>
              <option value="daily_work">Diária</option>
              <option value="hourly_work">Horas trabalhadas</option>
              <option value="monthly_salary">Salário mensal</option>
              <option value="bonus">Bonificação</option>
              <option value="commission">Comissão</option>
              <option value="reimbursement">Reembolso</option>
              <option value="deduction">Desconto</option>
            </select>
          </label>
        ) : (
          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
            <input type="checkbox" checked={deductible} onChange={(e) => setDeductible(e.target.checked)} />
            Descontar no próximo acerto
          </label>
        )}
        <label className="field">
          <span>Valor (R$)</span>
          <input value={amountStr} onChange={(e) => setAmountStr(e.target.value)} inputMode="decimal" />
        </label>
        <label className="field">
          <span>Descrição</span>
          <input value={description} onChange={(e) => setDescription(e.target.value)} />
        </label>
        <button type="button" className="btn btn-primary" disabled={busy || !selectedId} onClick={() => void handleSave()}>
          {busy ? "Salvando..." : "Salvar"}
        </button>
      </div>
    </div>
  );
}

function SettlementsMobile() {
  const navigate = useNavigate();
  const can = useCan();
  const canApprove = can(Permissions.EMPLOYEES_SETTLEMENTS_APPROVE);
  const canPay = can(Permissions.EMPLOYEES_PAYMENTS_MANAGE);

  const employees = useResource<{ items: EmployeeSummary[] }>("employees-set-emps", "/employees?status=active");
  const res = useResource<{ items: EmployeeSettlement[] }>("employees-settlements", "/employees/settlements?limit=30");

  const [newOpen, setNewOpen] = useState(false);
  const [empId, setEmpId] = useState("");
  const [periodType, setPeriodType] = useState<EmployeeSettlementPeriodType>("weekly");
  const [periodStart, setPeriodStart] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() - 7);
    return d.toISOString().slice(0, 10);
  });
  const [periodEnd, setPeriodEnd] = useState(todayISO());
  const [preview, setPreview] = useState<{
    entries: EmployeeEntry[];
    eligibleAdvances: EmployeeAdvance[];
    totals: { grossEarningsCents: number; deductionsCents: number; availableAdvancesCents: number; suggestedNetCents: number };
  } | null>(null);
  const [payTarget, setPayTarget] = useState<EmployeeSettlement | null>(null);
  const [payAmount, setPayAmount] = useState("");
  const [payMethod, setPayMethod] = useState("pix");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  const activeEmpId = empId || employees.data?.items?.[0]?.id || "";

  const handlePreview = async () => {
    if (!activeEmpId) return;
    setBusy(true);
    setMsg("");
    try {
      const p = await api<any>("/employees/settlements/preview", {
        method: "POST",
        body: JSON.stringify({ employeeId: activeEmpId, periodType, periodStart, periodEnd }),
      });
      setPreview(p);
    } catch (err: any) {
      setMsg(err?.message ?? "Erro ao calcular prévia.");
    } finally {
      setBusy(false);
    }
  };

  const handleApprove = async () => {
    if (!preview || preview.entries.length === 0) return;
    setBusy(true);
    setMsg("");
    try {
      const approvePayload = {
        employeeId: activeEmpId,
        periodType,
        periodStart,
        periodEnd,
        competenceDate: periodEnd,
        dueDate: periodEnd,
        entryIds: preview.entries.map((e) => e.id).sort(),
        advanceOffsets: preview.eligibleAdvances
          .map((a) => ({ advanceId: a.id, amountCents: a.availableAmountCents }))
          .sort((a, b) => a.advanceId.localeCompare(b.advanceId)),
      };
      await api("/employees/settlements", {
        method: "POST",
        body: JSON.stringify({
          employeeId: activeEmpId,
          periodType,
          periodStart,
          periodEnd,
          competenceDate: periodEnd,
          dueDate: periodEnd,
          entryIds: preview.entries.map((e) => e.id),
          advanceOffsets: preview.eligibleAdvances.map((a) => ({
            advanceId: a.id,
            amountCents: a.availableAmountCents,
          })),
          idempotencyKey: getIntentKey("mob_approve_settlement", approvePayload),
        }),
      });
      clearIntentKey("mob_approve_settlement");
      setPreview(null);
      setNewOpen(false);
      setMsg("Acerto aprovado!");
      await res.refetch();
    } catch (err: any) {
      setMsg(err?.message ?? "Erro ao aprovar acerto.");
    } finally {
      setBusy(false);
    }
  };

  const handlePay = async () => {
    if (!payTarget) return;
    const cents = parseCents(payAmount);
    if (cents <= 0 || cents > payTarget.remainingCents) {
      setMsg("Informe um valor válido dentro do saldo restante.");
      return;
    }
    setBusy(true);
    setMsg("");
    try {
      const payPayload = {
        settlementId: payTarget.id,
        amountCents: cents,
        paymentMethod: payMethod,
      };
      await api(`/employees/settlements/${payTarget.id}/pay`, {
        method: "POST",
        body: JSON.stringify({
          amountCents: cents,
          paymentMethod: payMethod,
          idempotencyKey: getIntentKey("mob_pay_settlement", payPayload),
        }),
      });
      clearIntentKey("mob_pay_settlement");
      setPayTarget(null);
      setMsg("Pagamento registrado!");
      await res.refetch();
    } catch (err: any) {
      setMsg(err?.message ?? "Erro ao registrar pagamento.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="screen" style={{ paddingBottom: 92 }}>
      <PageHeader
        title="Acertos"
        subtitle="Fechamentos e saldos a pagar"
        onBack={() => navigate("/employees")}
        backLabel="Funcionários"
        actions={
          canApprove ? (
            <button type="button" className="btn btn-primary" onClick={() => setNewOpen(true)}>
              <Plus size={15} /> Fechar
            </button>
          ) : undefined
        }
      />
      {msg && <Message>{msg}</Message>}
      <DataState
        query={res}
        empty={(res.data?.items?.length ?? 0) === 0}
        emptyText="Nenhum acerto fechado ainda."
      >
        <div style={{ display: "grid", gap: 10 }}>
          {(res.data?.items ?? []).map((s) => (
            <div key={s.id} className="card" style={{ padding: 14 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <strong>{s.employeeName ?? "—"}</strong>
                <span style={{ fontWeight: 700, color: "var(--accent)" }}>{money(s.remainingCents)}</span>
              </div>
              <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
                Bruto {money(s.grossEarningsCents)} · Vales {money(s.appliedAdvancesCents)} · Líquido {money(s.netPayableCents)}
              </div>
              {canPay && (s.status === "approved" || s.status === "partially_paid") && s.remainingCents > 0 && (
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ marginTop: 10, width: "100%" }}
                  onClick={() => {
                    setPayTarget(s);
                    setPayAmount((s.remainingCents / 100).toFixed(2).replace(".", ","));
                  }}
                >
                  Registrar pagamento
                </button>
              )}
            </div>
          ))}
        </div>
      </DataState>

      <Sheet open={newOpen} onClose={() => { setNewOpen(false); setPreview(null); }} title="Novo fechamento">
        <div style={{ display: "grid", gap: 12 }}>
          <label className="field">
            <span>Funcionário</span>
            <select value={activeEmpId} onChange={(e) => { setEmpId(e.target.value); setPreview(null); }}>
              {(employees.data?.items ?? []).map((e) => (
                <option key={e.id} value={e.id}>{e.fullName}</option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Período</span>
            <select value={periodType} onChange={(e) => setPeriodType(e.target.value as EmployeeSettlementPeriodType)}>
              <option value="daily">Diário</option>
              <option value="weekly">Semanal</option>
              <option value="biweekly">Quinzenal</option>
              <option value="monthly">Mensal</option>
            </select>
          </label>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
            <label className="field">
              <span>Início</span>
              <input type="date" value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} />
            </label>
            <label className="field">
              <span>Fim</span>
              <input type="date" value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} />
            </label>
          </div>
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void handlePreview()}>
            {busy ? "Calculando..." : "Calcular prévia"}
          </button>
          {preview && (
            <div className="card" style={{ padding: 12, display: "grid", gap: 6, fontSize: 13 }}>
              <div>Lançamentos: <strong>{preview.entries.length}</strong></div>
              <div>Bruto: <strong>{money(preview.totals.grossEarningsCents)}</strong></div>
              <div>Vales disponíveis: <strong>-{money(preview.totals.availableAdvancesCents)}</strong></div>
              <div>Líquido estimado: <strong>{money(Math.max(0, preview.totals.suggestedNetCents - preview.totals.availableAdvancesCents))}</strong></div>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || preview.entries.length === 0}
                onClick={() => void handleApprove()}
              >
                <CheckCircle2 size={15} /> Aprovar fechamento
              </button>
            </div>
          )}
        </div>
      </Sheet>

      <Sheet open={Boolean(payTarget)} onClose={() => setPayTarget(null)} title="Pagar acerto">
        {payTarget && (
          <div style={{ display: "grid", gap: 12 }}>
            <div style={{ fontSize: 13 }}>
              Saldo restante de <strong>{payTarget.employeeName}</strong>: <strong>{money(payTarget.remainingCents)}</strong>
            </div>
            <label className="field">
              <span>Valor a pagar (R$)</span>
              <input value={payAmount} onChange={(e) => setPayAmount(e.target.value)} inputMode="decimal" />
            </label>
            <label className="field">
              <span>Forma de pagamento</span>
              <select value={payMethod} onChange={(e) => setPayMethod(e.target.value)}>
                <option value="pix">Pix</option>
                <option value="cash">Dinheiro</option>
                <option value="bank_transfer">Transferência</option>
                <option value="other">Outro</option>
              </select>
            </label>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void handlePay()}>
              {busy ? "Confirmando..." : "Confirmar pagamento"}
            </button>
          </div>
        )}
      </Sheet>
    </div>
  );
}

export function EmployeesRoutes() {
  return (
    <Routes>
      <Route index element={<EmployeesHome />} />
      <Route path="entries/new" element={<QuickEntryMobile />} />
      <Route path="settlements" element={<SettlementsMobile />} />
      <Route path=":id" element={<EmployeeDetailMobile />} />
    </Routes>
  );
}
