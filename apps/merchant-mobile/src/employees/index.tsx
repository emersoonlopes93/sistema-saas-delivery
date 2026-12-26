import { useState } from "react";
import { Route, Routes, useNavigate, useParams } from "react-router-dom";
import { Banknote, CalendarDays, Plus, UserCheck, Wallet } from "lucide-react";
import type {
  EmployeeAdvance,
  EmployeeEntry,
  EmployeeOverviewStats,
  EmployeeSettlement,
  EmployeeSummary,
} from "@saas/contracts";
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
  inactive: "Inativo",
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

function EmployeesHome() {
  const { scope } = useSession();
  const navigate = useNavigate();
  const can = useCan();
  const canView = can(Permissions.EMPLOYEES_VIEW);
  const canManage = can(Permissions.EMPLOYEES_MANAGE);
  const canViewComp = can(Permissions.EMPLOYEES_COMPENSATION_VIEW);
  const canEntries = can(Permissions.EMPLOYEES_ENTRIES_MANAGE);

  const [createOpen, setCreateOpen] = useState(false);
  const [fullName, setFullName] = useState("");
  const [roleTitle, setRoleTitle] = useState("");
  const [employmentType, setEmploymentType] = useState("daily");
  const [amountStr, setAmountStr] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");

  const overview = useResource<EmployeeOverviewStats>(
    "employees-overview",
    "/employees/overview",
    canView,
  );
  const list = useResource<{ items: EmployeeSummary[] }>(
    "employees-list",
    "/employees?status=active",
    canView,
  );

  const handleCreate = async () => {
    if (!scope || !fullName.trim() || !roleTitle.trim()) return;
    setBusy(true);
    setFeedback("");
    try {
      const amountCents = parseCents(amountStr);
      await api("/employees", {
        method: "POST",
        body: JSON.stringify({
          fullName: fullName.trim(),
          roleTitle: roleTitle.trim(),
          employmentType,
          hiredAt: todayISO(),
          storeIds: [scope.storeId],
          primaryStoreId: scope.storeId,
          ...(canViewComp && amountCents > 0
            ? {
                initialRule: {
                  ruleType: employmentType === "monthly" ? "monthly_salary" : "daily_rate",
                  amountCents,
                  validFrom: todayISO(),
                },
              }
            : {}),
        }),
      });
      setCreateOpen(false);
      setFullName("");
      setRoleTitle("");
      setAmountStr("");
      setFeedback("Funcionário cadastrado.");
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
              <CalendarDays size={15} /> Diária / Vale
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
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <div>
                  <div style={{ fontWeight: 600 }}>{emp.fullName}</div>
                  <div className="muted" style={{ fontSize: 12 }}>
                    {emp.roleTitle} · {TYPE_LABELS[emp.employmentType] ?? emp.employmentType}
                  </div>
                </div>
                <span className="chip">{STATUS_LABELS[emp.status] ?? emp.status}</span>
              </div>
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
            </select>
          </label>
          {canViewComp && (
            <label className="field">
              <span>Valor combinado (opcional)</span>
              <input value={amountStr} onChange={(e) => setAmountStr(e.target.value)} placeholder="Ex.: 100,00" inputMode="decimal" />
            </label>
          )}
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || !fullName.trim() || !roleTitle.trim()}
            onClick={() => void handleCreate()}
          >
            {busy ? "Salvando..." : "Salvar funcionário"}
          </button>
        </div>
      </Sheet>
    </div>
  );
}

function EmployeeDetailMobile() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const detail = useResource<{
    employee: EmployeeSummary;
    canViewCompensation: boolean;
    entries: EmployeeEntry[];
    advances: EmployeeAdvance[];
    settlements: EmployeeSettlement[];
  }>("employee-detail", `/employees/${id}`, Boolean(id));

  return (
    <div className="screen" style={{ paddingBottom: 92 }}>
      <PageHeader
        title={detail.data?.employee.fullName ?? "Funcionário"}
        subtitle={detail.data?.employee.roleTitle}
        onBack={() => navigate("/employees")}
        backLabel="Funcionários"
      />
      <DataState query={detail} empty={!detail.data}>
        {detail.data && !detail.data.canViewCompensation ? (
          <Message>Valores salariais e extrato são restritos a quem possui permissão financeira de funcionários.</Message>
        ) : detail.data ? (
          <div style={{ display: "grid", gap: 12 }}>
            <div className="card" style={{ padding: 14 }}>
              <div style={{ fontWeight: 600, marginBottom: 8 }}>Últimos lançamentos</div>
              {detail.data.entries.length === 0 ? (
                <div className="muted" style={{ fontSize: 13 }}>Sem lançamentos ainda.</div>
              ) : (
                detail.data.entries.slice(0, 10).map((e) => (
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
                detail.data.advances.slice(0, 10).map((a) => (
                  <div key={a.id} style={{ display: "flex", justifyContent: "space-between", padding: "6px 0", fontSize: 13 }}>
                    <span>{a.description}</span>
                    <strong>{money(a.amountCents)}</strong>
                  </div>
                ))
              )}
            </div>
          </div>
        ) : null}
      </DataState>
    </div>
  );
}

function QuickEntryMobile() {
  const navigate = useNavigate();
  const list = useResource<{ items: EmployeeSummary[] }>("employees-list-quick", "/employees?status=active");
  const [kind, setKind] = useState<"entry" | "advance">("entry");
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
        await api("/employees/entries", {
          method: "POST",
          body: JSON.stringify({
            employeeId: selectedId,
            entryType: "daily_work",
            competenceDate: todayISO(),
            quantity: 1,
            unitAmountCents: cents,
            description: description.trim() || "Diária",
            idempotencyKey: crypto.randomUUID(),
          }),
        });
        setMsg("Diária registrada!");
      } else {
        await api("/employees/advances", {
          method: "POST",
          body: JSON.stringify({
            employeeId: selectedId,
            advanceType: "advance",
            amountCents: cents,
            competenceDate: todayISO(),
            dueDate: todayISO(),
            description: description.trim() || "Vale",
            idempotencyKey: crypto.randomUUID(),
          }),
        });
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
        title={kind === "entry" ? "Lançar diária" : "Registrar vale"}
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
          <CalendarDays size={15} /> Diária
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
  const res = useResource<{ items: EmployeeSettlement[] }>("employees-settlements", "/employees/settlements?limit=30");
  return (
    <div className="screen" style={{ paddingBottom: 92 }}>
      <PageHeader
        title="Acertos"
        subtitle="Fechamentos e saldos a pagar"
        onBack={() => navigate("/employees")}
        backLabel="Funcionários"
      />
      <DataState
        query={res}
        empty={(res.data?.items?.length ?? 0) === 0}
        emptyText="Sem acertos ainda. Feche períodos pelo painel web para detalhamento completo."
      >
        <div style={{ display: "grid", gap: 10 }}>
          {(res.data?.items ?? []).map((s) => (
            <div key={s.id} className="card" style={{ padding: 14 }}>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <strong>{s.employeeName ?? "—"}</strong>
                <span style={{ fontWeight: 700, color: "var(--accent)" }}>{money(s.remainingCents)}</span>
              </div>
              <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
                Bruto {money(s.grossEarningsCents)} · Vales {money(s.appliedAdvancesCents)} · Líquido {money(s.netPayableCents)}
              </div>
            </div>
          ))}
        </div>
      </DataState>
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
