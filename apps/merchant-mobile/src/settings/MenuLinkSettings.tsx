import { useEffect, useMemo, useState } from "react";
import { CheckCircle2, Copy, Download, ExternalLink, Share2, XCircle } from "lucide-react";
import {
  buildStorefrontHostPrefix,
  sanitizeStorePublicSlugDraft,
  suggestStorePublicSlug,
  validateStorePublicSlug,
  type StorePublicLinkResponse,
  type StorePublicSlugAvailabilityResponse,
} from "@saas/contracts";
import { Permissions } from "@saas/permissions";
import { generateQrCodeSvg } from "@saas/utils";
import { api } from "../client";
import { useSession } from "../session";
import { DataState, Message, useCan, useResource } from "../ui/kit";
import { buildMenuUrl } from "./settings-logic";
import { NoPermission, Section, SettingsHeader } from "./SettingsShell";

interface BrandingIdentityResponse {
  store: {
    id: string;
    name: string;
    slug: string;
    publicSlug?: string | null;
    businessName: string;
    tenantSlug: string;
  };
  branding: {
    displayName: string;
  };
}

const DEFAULT_STOREFRONT_ORIGIN =
  import.meta.env.VITE_STOREFRONT_URL || "https://cardapio.pedehub.com";

export function MenuLinkSettings() {
  const { scope } = useSession();
  const can = useCan();
  const canView = can(Permissions.STORE_VIEW);
  const canManage = can(Permissions.STORE_SETTINGS_MANAGE);
  const storeId = scope?.storeId ?? "";

  const query = useResource<BrandingIdentityResponse>(
    "store-branding-link",
    `/stores/${storeId}/branding`,
    canView && Boolean(storeId),
  );

  const hostPrefix = useMemo(
    () => buildStorefrontHostPrefix(DEFAULT_STOREFRONT_ORIGIN),
    [],
  );

  const [savedSlug, setSavedSlug] = useState<string | null>(null);
  const [draftSlug, setDraftSlug] = useState("");
  const [availability, setAvailability] =
    useState<StorePublicSlugAvailabilityResponse | null>(null);
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmingChange, setConfirmingChange] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!query.data) return;
    const current = query.data.store.publicSlug ?? null;
    setSavedSlug(current);
    setDraftSlug(current || suggestStorePublicSlug(query.data.store.name));
    setAvailability(null);
    setError("");
    setConfirmingChange(false);
  }, [query.data]);

  const normalizedDraft = draftSlug.trim().toLowerCase().replace(/-+$/g, "");
  const isDirty = Boolean(query.data) && normalizedDraft !== (savedSlug ?? "");

  useEffect(() => {
    if (!canManage || !isDirty || !normalizedDraft || !storeId) {
      setChecking(false);
      setAvailability(null);
      return;
    }

    const local = validateStorePublicSlug(normalizedDraft);
    if (!local.valid) {
      setChecking(false);
      setAvailability({
        slug: normalizedDraft,
        available: false,
        reason: local.reason,
        message: local.message,
        suggestions: [],
      });
      return;
    }

    let cancelled = false;
    setChecking(true);
    const timer = setTimeout(async () => {
      try {
        const res = await api<StorePublicSlugAvailabilityResponse>(
          `/stores/public-link/availability?slug=${encodeURIComponent(normalizedDraft)}&storeId=${encodeURIComponent(storeId)}`,
        );
        if (!cancelled) {
          setAvailability(res);
          setChecking(false);
        }
      } catch {
        if (!cancelled) {
          setChecking(false);
          setAvailability(null);
        }
      }
    }, 350);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [canManage, isDirty, normalizedDraft, storeId]);

  const menuUrl = useMemo(() => {
    if (!query.data) return "";
    return buildMenuUrl(
      DEFAULT_STOREFRONT_ORIGIN,
      query.data.store.tenantSlug,
      query.data.store.slug,
      savedSlug,
    );
  }, [query.data, savedSlug]);

  const [qr, setQr] = useState<{ url: string; svg: string }>({ url: "", svg: "" });
  const qrSvg = qr.url === menuUrl ? qr.svg : "";
  useEffect(() => {
    let active = true;
    setQr({ url: "", svg: "" });
    if (menuUrl) {
      void generateQrCodeSvg(menuUrl)
        .then((svg) => {
          if (active) setQr({ url: menuUrl, svg });
        })
        .catch(() => {
          if (active) setQr({ url: menuUrl, svg: "" });
        });
    }
    return () => {
      active = false;
    };
  }, [menuUrl]);

  if (!canView) return <NoPermission title="Link do meu cardápio" />;

  const canSave =
    canManage &&
    isDirty &&
    !checking &&
    !saving &&
    validateStorePublicSlug(normalizedDraft).valid &&
    availability?.available !== false;

  async function savePublicLink() {
    if (!storeId || !canSave) return;
    setSaving(true);
    setError("");
    setNotice("");
    setConfirmingChange(false);
    try {
      const updated = await api<StorePublicLinkResponse>(
        `/stores/${encodeURIComponent(storeId)}/public-link`,
        {
          method: "PATCH",
          body: JSON.stringify({ publicSlug: normalizedDraft }),
        },
      );
      const next = updated.publicSlug ?? normalizedDraft;
      setSavedSlug(next);
      setDraftSlug(next);
      setAvailability(null);
      setNotice(
        "Link salvo! Links e QR Codes antigos continuam funcionando automaticamente.",
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Não foi possível salvar o novo endereço.",
      );
    } finally {
      setSaving(false);
    }
  }

  function handleSaveClick() {
    if (!canSave) return;
    if (savedSlug && savedSlug !== normalizedDraft) {
      setConfirmingChange(true);
      return;
    }
    void savePublicLink();
  }

  async function copyLink() {
    if (!menuUrl) return;
    try {
      await navigator.clipboard.writeText(menuUrl);
      setNotice("Link copiado para a área de transferência.");
    } catch {
      setNotice("Copie o endereço exibido acima manualmente.");
    }
  }

  async function shareLink() {
    if (!menuUrl || !query.data) return;
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({
          title: query.data.branding.displayName || query.data.store.name,
          text: "Confira nosso cardápio digital:",
          url: menuUrl,
        });
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
      }
    }
    await copyLink();
  }

  function downloadQr() {
    if (!qrSvg || !query.data) return;
    const blob = new Blob([qrSvg], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `qrcode-${savedSlug || query.data.store.slug}.svg`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div className="settings-page">
      <SettingsHeader
        title="Link do meu cardápio"
        subtitle="Endereço curto e QR Code"
      />
      <DataState query={query}>
        {query.data && (
          <div className="settings-menu-grid">
            <Section
              title="Endereço personalizado"
              hint="Escolha um endereço curto para compartilhar com seus clientes."
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  border: "1px solid var(--line)",
                  borderRadius: "0.7rem",
                  background: "var(--paper)",
                  overflow: "hidden",
                }}
              >
                <span
                  style={{
                    padding: "0.75rem 0.65rem",
                    fontSize: "0.78rem",
                    opacity: 0.75,
                    borderRight: "1px solid var(--line)",
                    whiteSpace: "nowrap",
                  }}
                >
                  {hostPrefix}
                </span>
                <input
                  value={draftSlug}
                  disabled={!canManage || saving}
                  onChange={(e) => {
                    setDraftSlug(sanitizeStorePublicSlugDraft(e.target.value));
                    setError("");
                    setNotice("");
                    setConfirmingChange(false);
                  }}
                  placeholder="xequemate"
                  autoCapitalize="none"
                  autoComplete="off"
                  spellCheck={false}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    minHeight: 46,
                    border: "none",
                    padding: "0.6rem 0.7rem",
                    background: "transparent",
                    color: "inherit",
                    fontSize: "0.9rem",
                  }}
                />
              </div>

              {checking && <Message>Verificando disponibilidade...</Message>}
              {!checking && isDirty && availability && (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                      fontSize: "0.82rem",
                      fontWeight: 600,
                      color: availability.available ? "#15803d" : "#dc2626",
                    }}
                  >
                    {availability.available ? (
                      <CheckCircle2 size={15} />
                    ) : (
                      <XCircle size={15} />
                    )}
                    {availability.message}
                  </span>
                  {!availability.available && availability.suggestions.length > 0 && (
                    <div className="btn-row" style={{ flexWrap: "wrap" }}>
                      {availability.suggestions.map((suggestion) => (
                        <button
                          key={suggestion}
                          type="button"
                          className="ghost-btn"
                          onClick={() => setDraftSlug(suggestion)}
                        >
                          {suggestion}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {confirmingChange ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <Message>
                    Alterar para <strong>{hostPrefix}{normalizedDraft}</strong>? Links e QR Codes anteriores continuarão abrindo sua loja.
                  </Message>
                  <div className="btn-row">
                    <button
                      type="button"
                      className="primary-btn"
                      onClick={() => void savePublicLink()}
                      disabled={saving}
                    >
                      Confirmar mudança
                    </button>
                    <button
                      type="button"
                      className="ghost-btn"
                      onClick={() => setConfirmingChange(false)}
                    >
                      Cancelar
                    </button>
                  </div>
                </div>
              ) : (
                canManage && (
                  <button
                    type="button"
                    className="primary-btn"
                    onClick={handleSaveClick}
                    disabled={!canSave}
                  >
                    {saving ? "Salvando..." : "Salvar link"}
                  </button>
                )
              )}

              {error && <Message error>{error}</Message>}
              {notice && <Message>{notice}</Message>}

              <div style={{ borderTop: "1px solid var(--line)", paddingTop: 12, marginTop: 4 }}>
                <input
                  readOnly
                  value={menuUrl}
                  onFocus={(e) => e.currentTarget.select()}
                  aria-label="Endereço ativo do cardápio"
                  style={{
                    minHeight: 44,
                    border: "1px solid var(--line)",
                    borderRadius: "0.7rem",
                    padding: "0.55rem 0.75rem",
                    background: "var(--paper)",
                    color: "inherit",
                    width: "100%",
                    fontSize: "0.84rem",
                    marginBottom: 10,
                  }}
                />
                <div className="btn-row">
                  <button type="button" className="primary-btn" onClick={shareLink}>
                    <Share2 size={18} /> Compartilhar
                  </button>
                  <button type="button" className="ghost-btn" onClick={copyLink}>
                    <Copy size={18} /> Copiar link
                  </button>
                  <a
                    href={menuUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="ghost-btn"
                    style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
                  >
                    <ExternalLink size={18} /> Abrir
                  </a>
                </div>
              </div>
            </Section>

            <Section
              title="QR Code para mesas e balcão"
              hint="Gerado localmente em SVG vetorial, pronto para imprimir."
            >
              {qrSvg ? (
                <>
                  <div
                    className="qr-frame"
                    dangerouslySetInnerHTML={{ __html: qrSvg }}
                  />
                  <button type="button" className="ghost-btn" onClick={downloadQr}>
                    <Download size={18} /> Baixar QR Code (SVG)
                  </button>
                </>
              ) : (
                <Message error>URL longa demais para gerar QR Code local.</Message>
              )}
            </Section>
          </div>
        )}
      </DataState>
    </div>
  );
}
