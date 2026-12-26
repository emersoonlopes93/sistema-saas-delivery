import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Camera,
  CheckCircle2,
  Download,
  Edit3,
  FileSpreadsheet,
  Trash2,
  Upload,
} from "lucide-react";
import {
  generateMenuImportCsvTemplate,
  MENU_IMPORT_MAX_FILE_BYTES,
  MENU_IMPORT_MAX_MEDIA_BYTES,
  MENU_IMPORT_MAX_XLSX_BYTES,
  parseMenuImportPriceToCents,
  type MenuImportCapabilitiesResponse,
  type MenuImportCommitResponse,
  type MenuImportCsvTemplateKind,
  type MenuImportDuplicatePolicy,
  type MenuImportPizzaPricingPolicy,
  type MenuImportPreviewCombo,
  type MenuImportPreviewModifierGroup,
  type MenuImportPreviewPizza,
  type MenuImportPreviewResponse,
  type MenuImportPreviewRow,
  type MenuImportPublishMode,
  type MenuImportRowIssue,
} from "@saas/contracts";
import { Permissions } from "@saas/permissions";
import { api, epoch, queries } from "../client";
import { randomId } from "../runtime";
import { useSession } from "../session";
import {
  EmptyState,
  Field,
  Message,
  Sheet,
  StatusBadge,
  TabBar,
  money,
  useCan,
  useOnline,
} from "../ui/kit";
import { CatalogHeader } from "./components";

type Step = "upload" | "review" | "result";
type SourceMode = "spreadsheet" | "media";

interface MobileRow extends MenuImportPreviewRow {
  duplicateResolution?: MenuImportDuplicatePolicy;
}

function centsToText(cents: number | null): string {
  if (typeof cents !== "number" || !Number.isFinite(cents)) return "";
  return (cents / 100).toFixed(2).replace(".", ",");
}

function revalidateRow(row: MobileRow): MobileRow {
  const errors: MenuImportRowIssue[] = [];
  const category = row.category.trim();
  const name = row.name.trim();
  const variantName = row.variantName?.trim() || null;
  if (category.length < 2) errors.push({ field: "category", message: "Informe a categoria." });
  if (name.length < 2) errors.push({ field: "name", message: "Informe o nome do produto." });
  const priceCents = parseMenuImportPriceToCents(row.priceRaw);
  if (!row.priceRaw.trim() || priceCents === null) {
    errors.push({ field: "price", message: "Preço inválido (ex.: 29,90)." });
  }
  const status = errors.length > 0 ? "error" : row.duplicate ? "duplicate" : "ready";
  return {
    ...row,
    category,
    name,
    variantName,
    priceCents,
    errors,
    uncertainFields: [],
    status,
  };
}

export function MenuImportScreen() {
  const navigate = useNavigate();
  const can = useCan();
  const online = useOnline();
  const { scope } = useSession();

  const canImport = can(Permissions.CATALOG_CREATE) && can(Permissions.CATALOG_UPDATE);

  const [step, setStep] = useState<Step>("upload");
  const [sourceMode, setSourceMode] = useState<SourceMode>("spreadsheet");
  const [capabilities, setCapabilities] = useState<MenuImportCapabilitiesResponse | null>(null);
  const [mediaConsent, setMediaConsent] = useState(false);

  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<MenuImportPreviewResponse | null>(null);
  const [selectedSheet, setSelectedSheet] = useState("");
  const [rows, setRows] = useState<MobileRow[]>([]);
  const [modifierGroups, setModifierGroups] = useState<MenuImportPreviewModifierGroup[]>([]);
  const [pizzas, setPizzas] = useState<MenuImportPreviewPizza[]>([]);
  const [combos, setCombos] = useState<MenuImportPreviewCombo[]>([]);
  const [editingRow, setEditingRow] = useState<MobileRow | null>(null);

  const [duplicatePolicy, setDuplicatePolicy] = useState<MenuImportDuplicatePolicy>("skip");
  const [publishMode, setPublishMode] = useState<MenuImportPublishMode>("draft");
  const [idempotencyKey, setIdempotencyKey] = useState(() => `imp-${randomId()}`);
  const [result, setResult] = useState<MenuImportCommitResponse | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const sheetInputRef = useRef<HTMLInputElement>(null);
  const mediaInputRef = useRef<HTMLInputElement>(null);
  const scopeKey = scope ? `${scope.tenantId}:${scope.storeId}` : "";

  useEffect(() => {
    setStep("upload");
    setFile(null);
    setPreview(null);
    setRows([]);
    setModifierGroups([]);
    setPizzas([]);
    setCombos([]);
    setResult(null);
    setError("");
    setNotice("");
    setEditingRow(null);
    setMediaConsent(false);
    setIdempotencyKey(`imp-${randomId()}`);
  }, [scopeKey]);

  useEffect(() => {
    if (!online || !can(Permissions.CATALOG_VIEW)) return;
    let cancelled = false;
    void api<MenuImportCapabilitiesResponse>("/catalog/import/capabilities")
      .then((res) => {
        if (!cancelled) setCapabilities(res);
      })
      .catch(() => {
        /* fallback seguro */
      });
    return () => {
      cancelled = true;
    };
  }, [online, can, scopeKey]);

  const canImportStructured = preview?.structuredAccess?.canImportPizzas !== false;

  const counts = useMemo(() => {
    const ready = rows.filter((r) => r.status === "ready").length;
    const duplicate = rows.filter((r) => r.status === "duplicate").length;
    const err = rows.filter((r) => r.status === "error").length;
    const willImportSimple = rows.filter((r) => {
      if (r.status === "error") return false;
      if (r.status === "ready") return true;
      return (r.duplicateResolution ?? duplicatePolicy) === "create_copy";
    }).length;
    const willImportPizzas = canImportStructured
      ? pizzas.filter(
          (p) =>
            p.status !== "error" &&
            (p.status === "ready" || (p.duplicateResolution ?? duplicatePolicy) === "create_copy"),
        ).length
      : 0;
    const willImportCombos = canImportStructured
      ? combos.filter(
          (c) =>
            c.status !== "error" &&
            (c.status === "ready" || (c.duplicateResolution ?? duplicatePolicy) === "create_copy"),
        ).length
      : 0;
    return {
      total: rows.length,
      ready,
      duplicate,
      err,
      willImport: willImportSimple + willImportPizzas + willImportCombos,
      willImportPizzas,
      willImportCombos,
    };
  }, [rows, pizzas, combos, duplicatePolicy, canImportStructured]);

  function downloadCsvTemplate(kind: MenuImportCsvTemplateKind = "products") {
    const csv = generateMenuImportCsvTemplate(kind);
    const filename =
      kind === "pizzas"
        ? "modelo-pizzas-pedehub.csv"
        : kind === "combos"
          ? "modelo-combos-pedehub.csv"
          : "modelo-cardapio-pedehub.csv";
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setNotice("Planilha modelo baixada. Preencha e selecione o arquivo abaixo.");
  }

  async function uploadSpreadsheet(chosen: File, sheetName?: string) {
    if (!online || busy) return;
    const lower = chosen.name.toLowerCase();
    const isXlsx = lower.endsWith(".xlsx");
    const isCsv = lower.endsWith(".csv") || lower.endsWith(".txt");
    if (!isXlsx && !isCsv) {
      setError("Escolha um arquivo Excel (.xlsx) ou CSV (.csv).");
      return;
    }
    const maxBytes = isXlsx ? MENU_IMPORT_MAX_XLSX_BYTES : MENU_IMPORT_MAX_FILE_BYTES;
    if (chosen.size === 0 || chosen.size > maxBytes) {
      setError(`Arquivo inválido ou maior que ${Math.round(maxBytes / (1024 * 1024))} MB.`);
      return;
    }

    const generation = epoch.generation;
    setBusy(true);
    setError("");
    setNotice("Lendo sua planilha...");
    try {
      const form = new FormData();
      form.append("file", chosen, chosen.name);
      if (sheetName) form.append("sheetName", sheetName);
      const res = await api<MenuImportPreviewResponse>("/catalog/import/preview", {
        method: "POST",
        body: form,
        timeoutMs: 60_000,
      });
      epoch.assert(generation);
      setFile(chosen);
      setPreview(res);
      setSelectedSheet(res.selectedSheet ?? "");
      setRows(res.rows.map((r) => ({ ...r })));
      setModifierGroups(res.modifierGroups ? [...res.modifierGroups] : []);
      setPizzas(res.pizzas ? [...res.pizzas] : []);
      setCombos(res.combos ? [...res.combos] : []);
      setIdempotencyKey(`imp-${randomId()}`);
      setStep("review");
      setNotice("");
    } catch (e) {
      setNotice("");
      setError(
        e instanceof Error
          ? e.message
          : "Não foi possível ler a planilha. Verifique o formato Excel (.xlsx) ou CSV UTF-8.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function uploadMedia(chosen: File) {
    if (!online || busy) return;
    if (!mediaConsent) {
      setError("Confirme o envio do arquivo para leitura antes de continuar.");
      return;
    }
    if (chosen.size === 0 || chosen.size > MENU_IMPORT_MAX_MEDIA_BYTES) {
      setError("Arquivo inválido ou maior que 10 MB.");
      return;
    }
    const generation = epoch.generation;
    setBusy(true);
    setError("");
    setNotice("Lendo seu cardápio... Aguarde alguns segundos.");
    try {
      const form = new FormData();
      form.append("file", chosen, chosen.name);
      form.append("externalProcessingConsent", "true");
      const res = await api<MenuImportPreviewResponse>("/catalog/import/preview-media", {
        method: "POST",
        body: form,
        timeoutMs: 60_000,
      });
      epoch.assert(generation);
      setPreview(res);
      setRows(res.rows.map((r) => ({ ...r })));
      setModifierGroups(res.modifierGroups ? [...res.modifierGroups] : []);
      setPizzas(res.pizzas ? [...res.pizzas] : []);
      setCombos(res.combos ? [...res.combos] : []);
      setIdempotencyKey(`imp-${randomId()}`);
      setStep("review");
      setNotice("Revise os itens e preços identificados antes de confirmar.");
    } catch (e) {
      setNotice("");
      setError(
        e instanceof Error
          ? e.message
          : "Não foi possível ler a foto ou PDF agora. Tente novamente ou use uma planilha.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function confirmImport() {
    if (!preview || !online || busy) return;
    const valid = rows.filter((r) => r.status !== "error" && r.priceCents !== null);
    const validPizzas = canImportStructured ? pizzas.filter((p) => p.status !== "error") : [];
    const validCombos = canImportStructured ? combos.filter((c) => c.status !== "error") : [];
    if (valid.length === 0 && validPizzas.length === 0 && validCombos.length === 0) {
      setError("Corrija os erros antes de confirmar a importação.");
      return;
    }
    const generation = epoch.generation;
    setBusy(true);
    setError("");
    setNotice("Salvando cardápio...");
    try {
      const res = await api<MenuImportCommitResponse>("/catalog/import/commit", {
        method: "POST",
        body: {
          idempotencyKey,
          sourceType: preview.sourceType,
          fileName: preview.fileName,
          fileHash: preview.fileHash,
          duplicatePolicy,
          publishMode,
          items: valid.map((r) => ({
            rowNumber: r.rowNumber,
            category: r.category,
            name: r.name,
            variantName: r.variantName ?? null,
            priceCents: r.priceCents!,
            description: r.description,
            available: r.available,
            internalCode: r.internalCode,
            ...(r.duplicateResolution ? { duplicateResolution: r.duplicateResolution } : {}),
          })),
          ...(modifierGroups.length > 0
            ? {
                modifierGroups: modifierGroups.map((g) => ({
                  name: g.name,
                  description: g.description ?? null,
                  required: g.required,
                  minQuantity: g.minQuantity,
                  maxQuantity: g.maxQuantity,
                  freeQuantity: g.freeQuantity,
                  maxPerOption: g.maxPerOption,
                  linkedProductNames: g.linkedProductNames,
                  options: g.options,
                })),
              }
            : {}),
          ...(validPizzas.length > 0
            ? {
                pizzas: validPizzas.map((p) => ({
                  id: p.id,
                  category: p.category,
                  name: p.name,
                  description: p.description ?? null,
                  available: p.available,
                  pricingPolicy: p.pricingPolicy,
                  sizes: p.sizes,
                  flavors: p.flavors,
                  ...(p.duplicateResolution ? { duplicateResolution: p.duplicateResolution } : {}),
                })),
              }
            : {}),
          ...(validCombos.length > 0
            ? {
                combos: validCombos.map((c) => ({
                  id: c.id,
                  category: c.category,
                  name: c.name,
                  description: c.description ?? null,
                  available: c.available,
                  pricingMode: c.pricingMode,
                  basePriceCents: c.basePriceCents,
                  discountValue: c.discountValue,
                  groups: c.groups,
                  ...(c.duplicateResolution ? { duplicateResolution: c.duplicateResolution } : {}),
                })),
              }
            : {}),
        },
        timeoutMs: 90_000,
      });
      epoch.assert(generation);
      setResult(res);
      setStep("result");
      setNotice("");
      void queries.invalidateQueries();
    } catch (e) {
      setNotice("");
      setError(
        e instanceof Error
          ? e.message
          : "Não foi possível concluir a importação agora. Tente novamente sem risco de duplicar.",
      );
    } finally {
      setBusy(false);
    }
  }

  function resetAll() {
    setStep("upload");
    setFile(null);
    setPreview(null);
    setSelectedSheet("");
    setRows([]);
    setModifierGroups([]);
    setPizzas([]);
    setCombos([]);
    setResult(null);
    setError("");
    setNotice("");
    setEditingRow(null);
    setIdempotencyKey(`imp-${randomId()}`);
    if (sheetInputRef.current) sheetInputRef.current.value = "";
    if (mediaInputRef.current) mediaInputRef.current.value = "";
  }

  if (!canImport) {
    return (
      <div className="page">
        <CatalogHeader title="Importar cardápio" />
        <EmptyState
          title="Sem permissão para importar"
          hint="Peça a um administrador ou proprietário da loja para realizar a importação do cardápio."
        />
      </div>
    );
  }

  const photoPdfEnabled = capabilities?.formats.photoPdf ?? false;

  return (
    <div className="page">
      <CatalogHeader
        title="Importar cardápio"
        primaryAction={
          <button
            type="button"
            className="compact-btn"
            onClick={() => navigate("/catalog/unified")}
          >
            Voltar
          </button>
        }
      />

      {!online && (
        <Message error>
          Você está offline. Conecte-se à internet para importar seu cardápio.
        </Message>
      )}
      {error && <Message error>{error}</Message>}
      {notice && <Message>{notice}</Message>}

      {step === "upload" && (
        <div className="stack">
          <TabBar
            ariaLabel="Origem da importação"
            activeId={sourceMode}
            onChange={(id) => {
              setSourceMode(id as SourceMode);
              setError("");
            }}
            items={[
              { id: "spreadsheet", label: "Excel ou CSV" },
              { id: "media", label: "Foto ou PDF" },
            ]}
          />

          {sourceMode === "spreadsheet" ? (
            <div className="card stack">
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <FileSpreadsheet size={18} />
                <strong>Enviar planilha Excel (.xlsx) ou CSV</strong>
              </div>
              <p className="muted" style={{ fontSize: 13 }}>
                Importa categorias, produtos, variações, complementos, pizzas com sabores e combos. Tudo entra como rascunho para conferência antes de salvar.
              </p>
              <input
                ref={sheetInputRef}
                type="file"
                accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                style={{ display: "none" }}
                onChange={(e) => {
                  const chosen = e.target.files?.[0];
                  if (chosen) void uploadSpreadsheet(chosen);
                }}
              />
              <button
                type="button"
                className="btn primary"
                disabled={!online || busy}
                onClick={() => sheetInputRef.current?.click()}
              >
                <Upload size={16} />
                <span>{busy ? "Lendo planilha..." : "Selecionar arquivo (.xlsx ou .csv)"}</span>
              </button>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() => downloadCsvTemplate("products")}
                >
                  <Download size={16} />
                  <span>Modelo CSV Produtos</span>
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => downloadCsvTemplate("pizzas")}
                >
                  <Download size={16} />
                  <span>Modelo CSV Pizzas</span>
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => downloadCsvTemplate("combos")}
                >
                  <Download size={16} />
                  <span>Modelo CSV Combos</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="card stack">
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <Camera size={18} />
                <strong>Foto ou PDF do cardápio físico</strong>
              </div>
              {!photoPdfEnabled ? (
                <>
                  <p className="muted" style={{ fontSize: 13 }}>
                    {capabilities?.mediaNotice ||
                      "A leitura automática por foto ou PDF ainda não está ativada neste ambiente. Use uma planilha Excel (.xlsx) ou CSV."}
                  </p>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setSourceMode("spreadsheet")}
                  >
                    Usar planilha Excel ou CSV
                  </button>
                </>
              ) : (
                <>
                  <label style={{ display: "flex", gap: 8, fontSize: 13, alignItems: "flex-start" }}>
                    <input
                      type="checkbox"
                      checked={mediaConsent}
                      onChange={(e) => setMediaConsent(e.target.checked)}
                    />
                    <span>
                      Concordo em enviar este arquivo para leitura segura dos itens. Nada é salvo sem minha confirmação.
                    </span>
                  </label>
                  <input
                    ref={mediaInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp,application/pdf"
                    style={{ display: "none" }}
                    onChange={(e) => {
                      const chosen = e.target.files?.[0];
                      if (chosen) void uploadMedia(chosen);
                    }}
                  />
                  <button
                    type="button"
                    className="btn primary"
                    disabled={!online || busy || !mediaConsent}
                    onClick={() => mediaInputRef.current?.click()}
                  >
                    <Camera size={16} />
                    <span>{busy ? "Lendo cardápio..." : "Escolher foto ou PDF"}</span>
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {step === "review" && preview && (
        <div className="stack">
          <div className="card stack">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong>{preview.fileName}</strong>
              <button type="button" className="compact-btn" onClick={resetAll}>
                Trocar
              </button>
            </div>
            <p className="muted" style={{ fontSize: 12.5 }}>
              {counts.total} produto(s) · {counts.ready} pronto(s) · {counts.duplicate} duplicado(s) · {counts.err} erro(s)
              {pizzas.length > 0 ? ` · ${pizzas.length} pizza(s)` : ""}
              {combos.length > 0 ? ` · ${combos.length} combo(s)` : ""}
              {modifierGroups.length > 0 ? ` · ${modifierGroups.length} grupo(s) de complementos` : ""}
            </p>
            {preview.structuredNotice && (
              <Message>{preview.structuredNotice}</Message>
            )}
            {(pizzas.length > 0 || combos.length > 0) &&
              preview.structuredAccess &&
              !preview.structuredAccess.canImportPizzas && (
                <Message error>{preview.structuredAccess.reason}</Message>
              )}
            {preview.sheets && preview.sheets.length > 1 && file && (
              <Field label="Aba da planilha">
                <select
                  value={selectedSheet}
                  disabled={busy}
                  onChange={(e) => void uploadSpreadsheet(file, e.target.value)}
                >
                  {preview.sheets.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </Field>
            )}
          </div>

          {rows.map((row) => (
            <div key={row.rowNumber} className="card stack" style={{ gap: 6 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <StatusBadge
                    tone={
                      row.status === "ready"
                        ? "success"
                        : row.status === "duplicate"
                          ? "warn"
                          : "danger"
                    }
                  >
                    {row.status === "ready"
                      ? "Pronto"
                      : row.status === "duplicate"
                        ? "Duplicado"
                        : "Corrigir"}
                  </StatusBadge>
                  <small className="muted">{row.category || "Sem categoria"}</small>
                  {row.variantName && <small className="muted">· {row.variantName}</small>}
                </div>
                <strong>
                  {row.priceCents !== null ? money(row.priceCents) : row.priceRaw || "Sem preço"}
                </strong>
              </div>
              <div>
                <strong>{row.name || "(Sem nome)"}</strong>
                {row.description && (
                  <p className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                    {row.description}
                  </p>
                )}
              </div>
              {row.errors.length > 0 && (
                <small style={{ color: "var(--danger-ink)" }}>
                  {row.errors.map((e) => e.message).join(" ")}
                </small>
              )}
              {row.duplicate && (
                <small style={{ color: "var(--warn-ink)" }}>{row.duplicate.message}</small>
              )}
              <div style={{ display: "flex", gap: 8 }}>
                <button
                  type="button"
                  className="compact-btn"
                  onClick={() => setEditingRow({ ...row })}
                >
                  <Edit3 size={14} /> Corrigir
                </button>
                <button
                  type="button"
                  className="compact-btn"
                  onClick={() => setRows((prev) => prev.filter((r) => r.rowNumber !== row.rowNumber))}
                >
                  <Trash2 size={14} /> Remover
                </button>
              </div>
            </div>
          ))}

          {pizzas.map((pizza) => (
            <div key={pizza.id} className="card stack" style={{ gap: 8 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <div>
                  <StatusBadge
                    tone={
                      pizza.status === "ready"
                        ? "success"
                        : pizza.status === "duplicate"
                          ? "warn"
                          : "danger"
                    }
                  >
                    Pizza · {pizza.status === "ready" ? "Pronta" : pizza.status === "duplicate" ? "Duplicada" : "Corrigir"}
                  </StatusBadge>
                  <strong style={{ display: "block", marginTop: 4 }}>{pizza.name}</strong>
                  <small className="muted">{pizza.category}</small>
                </div>
                <button
                  type="button"
                  className="compact-btn"
                  onClick={() => setPizzas((prev) => prev.filter((p) => p.id !== pizza.id))}
                >
                  <Trash2 size={14} /> Remover
                </button>
              </div>
              <Field label="Regra de cobrança">
                <select
                  value={pizza.pricingPolicy}
                  onChange={(e) =>
                    setPizzas((prev) =>
                      prev.map((p) =>
                        p.id === pizza.id
                          ? { ...p, pricingPolicy: e.target.value as MenuImportPizzaPricingPolicy }
                          : p,
                      ),
                    )
                  }
                >
                  <option value="highest">Cobrar o sabor mais caro</option>
                  <option value="proportional">Cobrar a média dos sabores</option>
                </select>
              </Field>
              <div className="stack" style={{ gap: 4 }}>
                {pizza.flavors.map((flv, fIdx) => (
                  <div key={`${pizza.id}-mflv-${fIdx}`} style={{ fontSize: 12.5 }}>
                    <strong>{flv.name}</strong>
                    {flv.willReuseFlavor && <small className="muted"> · Reutilizar existente</small>}
                    <div className="muted">
                      {pizza.sizes
                        .map((sz) => {
                          const price = flv.pricesBySize[sz.name];
                          return `${sz.name}: ${typeof price === "number" ? money(price) : "—"}`;
                        })
                        .join(" · ")}
                    </div>
                  </div>
                ))}
              </div>
              {pizza.errors.length > 0 && (
                <small style={{ color: "var(--danger-ink)" }}>
                  {pizza.errors.map((e) => e.message).join(" ")}
                </small>
              )}
            </div>
          ))}

          {combos.map((combo) => (
            <div key={combo.id} className="card stack" style={{ gap: 6 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <div>
                  <StatusBadge
                    tone={
                      combo.status === "ready"
                        ? "success"
                        : combo.status === "duplicate"
                          ? "warn"
                          : "danger"
                    }
                  >
                    Combo · {combo.status === "ready" ? "Pronto" : combo.status === "duplicate" ? "Duplicado" : "Ajustar"}
                  </StatusBadge>
                  <strong style={{ display: "block", marginTop: 4 }}>{combo.name}</strong>
                  <small className="muted">
                    {combo.category} · {money(combo.basePriceCents)}
                  </small>
                </div>
                <button
                  type="button"
                  className="compact-btn"
                  onClick={() => setCombos((prev) => prev.filter((c) => c.id !== combo.id))}
                >
                  <Trash2 size={14} /> Remover
                </button>
              </div>
              {combo.groups.map((grp, gIdx) => (
                <div key={`${combo.id}-mgrp-${gIdx}`} style={{ fontSize: 12 }}>
                  <strong>{grp.name}</strong> ({grp.kind === "fixed" ? "Fixo" : "Escolha"}):{" "}
                  {grp.items.map((it) => it.productName).join(", ")}
                </div>
              ))}
              {combo.errors.length > 0 && (
                <small style={{ color: "var(--danger-ink)" }}>
                  {combo.errors.map((e) => e.message).join(" ")}
                </small>
              )}
            </div>
          ))}

          <div className="card stack">
            <Field label="Possíveis duplicados">
              <select
                value={duplicatePolicy}
                onChange={(e) => setDuplicatePolicy(e.target.value as MenuImportDuplicatePolicy)}
              >
                <option value="skip">Ignorar duplicados (recomendado)</option>
                <option value="create_copy">Criar como novos produtos (não sobrescreve)</option>
              </select>
            </Field>
            <Field label="Publicação nesta unidade">
              <select
                value={publishMode}
                onChange={(e) => setPublishMode(e.target.value as MenuImportPublishMode)}
              >
                <option value="draft">Salvar como rascunho (recomendado)</option>
                <option value="publish_available">Publicar produtos disponíveis</option>
              </select>
            </Field>
            <button
              type="button"
              className="btn primary"
              disabled={!online || busy || counts.willImport === 0}
              onClick={() => void confirmImport()}
            >
              <CheckCircle2 size={16} />
              <span>
                {busy
                  ? "Importando..."
                  : `Confirmar e importar ${counts.willImport} item(ns)`}
              </span>
            </button>
          </div>
        </div>
      )}

      {step === "result" && result && (
        <div className="card stack">
          <strong>
            {result.status === "completed"
              ? "Importação concluída!"
              : result.status === "partial"
                ? "Importação concluída com avisos"
                : "Não foi possível importar"}
          </strong>
          <p className="muted" style={{ fontSize: 13 }}>
            {result.summary.createdProductsCount} produto(s)
            {(result.summary.createdPizzasCount ?? 0) > 0
              ? ` · ${result.summary.createdPizzasCount} pizza(s)`
              : ""}
            {(result.summary.createdCombosCount ?? 0) > 0
              ? ` · ${result.summary.createdCombosCount} combo(s)`
              : ""}
            {" · "}
            {result.summary.publishedProductsCount +
              (result.summary.publishedPizzasCount ?? 0) +
              (result.summary.publishedCombosCount ?? 0)}{" "}
            publicado(s) · {result.summary.skippedRowsCount + (result.summary.skippedStructuredCount ?? 0)}{" "}
            ignorado(s) · {result.summary.failedRowsCount + (result.summary.failedStructuredCount ?? 0)}{" "}
            com erro.
          </p>
          <button
            type="button"
            className="btn primary"
            onClick={() => navigate("/catalog/categories")}
          >
            Organizar cardápio
          </button>
          <button type="button" className="btn" onClick={()=>navigate("/catalog/unified")}>Revisar produtos</button>
          {(result.summary.createdCombosCount??0)>0&&<button type="button" className="btn" onClick={()=>navigate("/catalog/combos")}>Gerenciar combos</button>}
          <button type="button" className="btn" onClick={resetAll}>
            Importar outro arquivo
          </button>
        </div>
      )}

      <Sheet
        open={Boolean(editingRow)}
        title={editingRow ? `Corrigir linha ${editingRow.rowNumber}` : ""}
        onClose={() => setEditingRow(null)}
      >
        {editingRow && (
          <div className="stack">
            <Field label="Categoria">
              <input
                value={editingRow.category}
                onChange={(e) => setEditingRow({ ...editingRow, category: e.target.value })}
              />
            </Field>
            <Field label="Nome do produto">
              <input
                value={editingRow.name}
                onChange={(e) => setEditingRow({ ...editingRow, name: e.target.value })}
              />
            </Field>
            <Field label="Tamanho / Variação (opcional)">
              <input
                value={editingRow.variantName ?? ""}
                placeholder="Ex.: 300ml, M, G"
                onChange={(e) => setEditingRow({ ...editingRow, variantName: e.target.value })}
              />
            </Field>
            <Field label="Preço (R$)">
              <input
                value={editingRow.priceRaw}
                placeholder="29,90"
                onChange={(e) => setEditingRow({ ...editingRow, priceRaw: e.target.value })}
              />
            </Field>
            <button
              type="button"
              className="btn primary"
              onClick={() => {
                const updated = revalidateRow(editingRow);
                setRows((prev) =>
                  prev.map((r) => (r.rowNumber === updated.rowNumber ? updated : r)),
                );
                setEditingRow(null);
              }}
            >
              Salvar correção
            </button>
          </div>
        )}
      </Sheet>
    </div>
  );
}
