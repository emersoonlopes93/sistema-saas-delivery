import { useEffect, useMemo, useState } from "react";
import { Copy, Download, ExternalLink, Share2 } from "lucide-react";
import { Permissions } from "@saas/permissions";
import { useSession } from "../session";
import { DataState, Message, useCan, useResource } from "../ui/kit";
import { generateQrCodeSvg } from "@saas/utils";
import { buildMenuUrl } from "./settings-logic";
import { NoPermission, Section, SettingsHeader } from "./SettingsShell";

interface BrandingIdentityResponse {
  store: {
    id: string;
    name: string;
    slug: string;
    businessName: string;
    tenantSlug: string;
  };
  branding: {
    displayName: string;
  };
}

const DEFAULT_STOREFRONT_ORIGIN =
  import.meta.env.VITE_STOREFRONT_URL || "https://pedehub.vercel.app";

export function MenuLinkSettings() {
  const { scope } = useSession();
  const can = useCan();
  const canView = can(Permissions.STORE_VIEW);
  const storeId = scope?.storeId ?? "";

  const query = useResource<BrandingIdentityResponse>(
    "store-branding-link",
    `/stores/${storeId}/branding`,
    canView && Boolean(storeId),
  );
  const [notice, setNotice] = useState("");

  const menuUrl = useMemo(() => {
    if (!query.data) return "";
    return buildMenuUrl(
      DEFAULT_STOREFRONT_ORIGIN,
      query.data.store.tenantSlug,
      query.data.store.slug,
    );
  }, [query.data]);

  const [qr, setQr] = useState<{ url: string; svg: string }>({ url: "", svg: "" });
  const qrSvg = qr.url === menuUrl ? qr.svg : "";
  useEffect(() => {
    let active = true;
    setQr({ url: "", svg: "" });
    if (menuUrl) void generateQrCodeSvg(menuUrl).then((svg) => {
      if (active) setQr({ url: menuUrl, svg });
    }).catch(() => { if (active) setQr({ url: menuUrl, svg: "" }); });
    return () => { active = false; };
  }, [menuUrl]);

  if (!canView) return <NoPermission title="Link e QR Code do cardápio" />;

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
    a.download = `qrcode-${query.data.store.slug}.svg`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div className="settings-page">
      <SettingsHeader title="Link e QR Code do cardápio" subtitle="Compartilhamento direto" />
      <DataState query={query}>
        {query.data && (
          <div className="settings-menu-grid">
            <Section title="Endereço público do cardápio">
              <input
                readOnly
                value={menuUrl}
                onFocus={(e) => e.currentTarget.select()}
                style={{
                  minHeight: 48,
                  border: "1px solid var(--line)",
                  borderRadius: "0.7rem",
                  padding: "0.6rem 0.8rem",
                  background: "var(--paper)",
                  color: "inherit",
                  width: "100%",
                  fontSize: "0.88rem",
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
              {notice && <Message>{notice}</Message>}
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
