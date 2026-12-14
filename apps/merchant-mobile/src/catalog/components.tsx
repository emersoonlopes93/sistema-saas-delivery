import { useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Copy, ExternalLink, Share2 } from "lucide-react";
import type { EntitlementStatus } from "@saas/contracts";
import { Permissions } from "@saas/permissions";
import { useSession } from "../session";
import { DataState, Message, Sheet, useCan, useResource } from "../ui/kit";
import { buildStorefrontMenuUrl } from "./logic";
import type { StoreSummary } from "./types";

const NAV_ITEMS: Array<{ label: string; path: string; match: string }> = [
  { label: "Catálogo", path: "/catalog/unified", match: "/catalog/unified" },
  { label: "Categorias", path: "/catalog/categories", match: "/catalog/categories" },
  { label: "Complementos", path: "/catalog/modifiers", match: "/catalog/modifiers" },
  { label: "Combos", path: "/catalog/combos", match: "/catalog/combos" },
  { label: "Pizzas", path: "/catalog/pizzas", match: "/catalog/pizzas" },
  { label: "Etiquetas", path: "/catalog/labels", match: "/catalog/labels" },
  { label: "Vitrines", path: "/catalog/showcases", match: "/catalog/showcases" },
  { label: "Conversão", path: "/catalog/conversion", match: "/catalog/conversion" },
];

export function EntitlementGate({ children }: { children: ReactNode }) {
  const can = useCan();
  const entitlements = useResource<EntitlementStatus>("entitlements", "/entitlements");

  if (!can(Permissions.CATALOG_VIEW)) {
    return (
      <Message error>
        Seu perfil não possui permissão para visualizar o catálogo.
      </Message>
    );
  }

  return (
    <DataState query={entitlements} rows={3}>
      {entitlements.data &&
      !entitlements.data.activeModules.includes("catalog") ? (
        <Message error>
          O módulo de Catálogo não está ativo no plano atual ({entitlements.data.planName || entitlements.data.planCode}).
        </Message>
      ) : (
        children
      )}
    </DataState>
  );
}

export function CatalogHeader({ title }: { title: string }) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [shareOpen, setShareOpen] = useState(false);

  return (
    <div style={{ display: "grid", gap: ".6rem", marginBottom: ".8rem" }}>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: ".6rem",
        }}
      >
        <h1 style={{ margin: 0, fontSize: "1.25rem" }}>{title}</h1>
        <button
          type="button"
          className="ghost-btn"
          style={{ minHeight: "40px", padding: "0 .8rem", fontSize: ".85rem" }}
          onClick={() => setShareOpen(true)}
        >
          <Share2 size={16} /> Cardápio
        </button>
      </div>

      <nav className="chip-row" aria-label="Seções do catálogo">
        {NAV_ITEMS.map((item) => {
          const active =
            pathname === item.match ||
            (item.path === "/catalog/unified" && pathname === "/catalog");
          return (
            <button
              key={item.path}
              type="button"
              aria-pressed={active}
              onClick={() => navigate(item.path)}
            >
              {item.label}
            </button>
          );
        })}
      </nav>

      <StorefrontShareSheet open={shareOpen} onClose={() => setShareOpen(false)} />
    </div>
  );
}

function StorefrontShareSheet({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { scope } = useSession();
  const canStore = useCan()(Permissions.STORE_VIEW);
  const stores = useResource<StoreSummary[]>("stores", "/stores", open && canStore);
  const [copied, setCopied] = useState(false);
  const [shareError, setShareError] = useState("");

  const activeStore = stores.data?.find((s) => s.id === scope?.storeId);
  const url = activeStore?.slug ? buildStorefrontMenuUrl(activeStore.slug) : "";

  async function copyUrl() {
    if (!url) return;
    setShareError("");
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setShareError("Não foi possível copiar automaticamente. Selecione o link acima.");
    }
  }

  async function shareNative() {
    if (!url) return;
    setShareError("");
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({
          title: activeStore?.name || "Cardápio",
          text: `Confira nosso cardápio: ${activeStore?.name || ""}`.trim(),
          url,
        });
        return;
      } catch (e) {
        if (e instanceof Error && e.name === "AbortError") return;
      }
    }
    await copyUrl();
  }

  return (
    <Sheet open={open} title="Link do cardápio público" onClose={onClose}>
      {!canStore ? (
        <Message error>Sem permissão para consultar o slug da loja.</Message>
      ) : (
        <DataState query={stores} rows={2}>
          {activeStore ? (
            <div style={{ display: "grid", gap: ".8rem" }}>
              <div className="section-card">
                <strong>{activeStore.name}</strong>
                <small style={{ color: "var(--muted)" }}>
                  Slug: <code>{activeStore.slug}</code>
                </small>
                <input
                  readOnly
                  value={url}
                  aria-label="URL pública do cardápio"
                  onFocus={(e) => e.currentTarget.select()}
                  style={{
                    minHeight: "44px",
                    border: "1px solid var(--line)",
                    borderRadius: ".6rem",
                    padding: "0 .7rem",
                    width: "100%",
                  }}
                />
              </div>
              <div className="btn-row">
                <button type="button" className="primary-btn" onClick={() => void shareNative()}>
                  <Share2 size={18} /> Compartilhar
                </button>
                <button type="button" className="ghost-btn" onClick={() => void copyUrl()}>
                  <Copy size={18} /> {copied ? "Copiado!" : "Copiar link"}
                </button>
                <a
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ghost-btn"
                  style={{ textDecoration: "none" }}
                >
                  <ExternalLink size={18} /> Abrir
                </a>
              </div>
              {shareError && <Message error>{shareError}</Message>}
            </div>
          ) : (
            <Message>Nenhuma loja ativa encontrada para gerar o link.</Message>
          )}
        </DataState>
      )}
    </Sheet>
  );
}
