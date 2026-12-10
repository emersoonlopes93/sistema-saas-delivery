import { useEffect, useState } from "react";
import { Permissions } from "@saas/permissions";
import { useSession } from "../session";
import { ImageUpload } from "../ui/image-upload";
import {
  DataState,
  Field,
  Message,
  useApiMutation,
  useCan,
  useOnline,
  useResource,
} from "../ui/kit";
import { mergeServerDraft, type DraftSyncState } from "./settings-logic";
import {
  NoPermission,
  OfflineBanner,
  Section,
  SettingsHeader,
  StaleDraftBanner,
} from "./SettingsShell";

interface BrandingResponse {
  store: {
    id: string;
    name: string;
    slug: string;
    businessName: string;
    tenantSlug: string;
  };
  branding: {
    displayName: string;
    description: string | null;
    primaryColor: string;
    accentColor: string;
    backgroundColor: string;
    surfaceColor: string;
    textColor: string;
    logoUrl: string | null;
    coverUrl: string | null;
    updatedAt: string | null;
  };
  updatedAt: string | null;
}

interface BrandingDraft {
  displayName: string;
  description: string;
  primaryColor: string;
  accentColor: string;
  backgroundColor: string;
  surfaceColor: string;
  textColor: string;
}

const EMPTY_BRANDING: BrandingDraft = {
  displayName: "",
  description: "",
  primaryColor: "#c84b31",
  accentColor: "#1f513f",
  backgroundColor: "#f7f4ef",
  surfaceColor: "#ffffff",
  textColor: "#171411",
};

function toBrandingDraft(res: BrandingResponse): BrandingDraft {
  const b = res.branding;
  return {
    displayName: b.displayName ?? res.store.name ?? "",
    description: b.description ?? "",
    primaryColor: b.primaryColor,
    accentColor: b.accentColor,
    backgroundColor: b.backgroundColor,
    surfaceColor: b.surfaceColor,
    textColor: b.textColor,
  };
}

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

function ColorField({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: string;
  disabled: boolean;
  onChange: (hex: string) => void;
}) {
  return (
    <Field label={label}>
      <div className="color-field-row">
        <input
          type="color"
          value={HEX_RE.test(value) ? value : "#000000"}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
        />
        <input
          type="text"
          value={value}
          maxLength={7}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
        />
      </div>
    </Field>
  );
}

export function BrandingSettings() {
  const { scope } = useSession();
  const can = useCan();
  const online = useOnline();
  const canView = can(Permissions.STORE_VIEW);
  const canManage = can(Permissions.STORE_SETTINGS_MANAGE);
  const storeId = scope?.storeId ?? "";

  const query = useResource<BrandingResponse>(
    "store-branding",
    `/stores/${storeId}/branding`,
    canView && Boolean(storeId),
  );
  const mutation = useApiMutation<Record<string, unknown>, BrandingResponse>(
    `/stores/${storeId}/branding`,
    "PATCH",
  );

  const [sync, setSync] = useState<DraftSyncState<BrandingDraft>>({
    draft: EMPTY_BRANDING,
    dirty: false,
    loadedVersion: null,
    staleInBackground: false,
  });
  const [feedback, setFeedback] = useState<{ error?: string; ok?: string }>({});

  useEffect(() => {
    if (!query.data) return;
    setSync((prev) =>
      mergeServerDraft(prev, toBrandingDraft(query.data!), query.data!.updatedAt ?? "uncreated"),
    );
  }, [query.data]);

  if (!canView) return <NoPermission title="Identidade visual" />;

  const server = query.data;

  function patch(updater: (prev: BrandingDraft) => BrandingDraft) {
    setSync((p) => ({ ...p, dirty: true, draft: updater(p.draft) }));
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!server) return;
    setFeedback({});

    const displayName = sync.draft.displayName.trim();
    if (displayName.length < 2 || displayName.length > 80) {
      return setFeedback({ error: "Nome comercial deve ter entre 2 e 80 caracteres." });
    }
    const colors = [
      sync.draft.primaryColor,
      sync.draft.accentColor,
      sync.draft.backgroundColor,
      sync.draft.surfaceColor,
      sync.draft.textColor,
    ];
    if (colors.some((c) => !HEX_RE.test(c.trim()))) {
      return setFeedback({ error: "Todas as cores devem estar no formato hexadecimal #RRGGBB." });
    }

    try {
      const updated = await mutation.mutateAsync({
        displayName,
        description: sync.draft.description.trim() || null,
        primaryColor: sync.draft.primaryColor.trim().toLowerCase(),
        accentColor: sync.draft.accentColor.trim().toLowerCase(),
        backgroundColor: sync.draft.backgroundColor.trim().toLowerCase(),
        surfaceColor: sync.draft.surfaceColor.trim().toLowerCase(),
        textColor: sync.draft.textColor.trim().toLowerCase(),
        expectedUpdatedAt: server.updatedAt,
      });
      setSync({
        draft: toBrandingDraft(updated),
        dirty: false,
        loadedVersion: updated.updatedAt ?? "uncreated",
        staleInBackground: false,
      });
      setFeedback({ ok: "Identidade visual atualizada." });
    } catch (err) {
      setFeedback({ error: err instanceof Error ? err.message : "Erro ao salvar branding." });
    }
  }

  return (
    <div className="settings-page">
      <SettingsHeader title="Identidade visual" subtitle="Aparência do cardápio público" />
      <OfflineBanner />
      <StaleDraftBanner
        visible={sync.staleInBackground}
        onReload={() => {
          if (!server) return;
          setSync({
            draft: toBrandingDraft(server),
            dirty: false,
            loadedVersion: server.updatedAt ?? "uncreated",
            staleInBackground: false,
          });
        }}
      />

      <DataState query={query}>
        {server && (
          <div className="settings-menu-grid">
            <div
              className="brand-preview-card"
              style={{
                background: sync.draft.backgroundColor,
                color: sync.draft.textColor,
              }}
            >
              <div
                className="brand-preview-banner"
                style={
                  server.branding.coverUrl
                    ? { backgroundImage: `url(${server.branding.coverUrl})` }
                    : { background: sync.draft.primaryColor }
                }
              />
              <div className="brand-preview-head">
                {server.branding.logoUrl && (
                  <img
                    src={server.branding.logoUrl}
                    alt="Logo"
                    className="brand-preview-logo"
                  />
                )}
                <div>
                  <strong style={{ display: "block" }}>
                    {sync.draft.displayName || server.store.name}
                  </strong>
                  <small style={{ opacity: 0.78 }}>
                    {sync.draft.description || "Prévia do cabeçalho no cardápio"}
                  </small>
                </div>
              </div>
              <div
                style={{
                  background: sync.draft.surfaceColor,
                  padding: "0.55rem 0.75rem",
                  borderRadius: "0.55rem",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <span>Item de exemplo</span>
                <span
                  style={{
                    background: sync.draft.primaryColor,
                    color: "#fff",
                    padding: "0.25rem 0.6rem",
                    borderRadius: "99px",
                    fontSize: "0.8rem",
                    fontWeight: 700,
                  }}
                >
                  Adicionar
                </span>
              </div>
            </div>

            <Section title="Logo da loja" hint="Recomendado: imagem quadrada (PNG/JPG/WebP até 5 MB)">
              <ImageUpload
                currentUrl={server.branding.logoUrl}
                uploadPath={`/stores/${storeId}/branding/assets/logo`}
                deletePath={`/stores/${storeId}/branding/assets/logo`}
                canEdit={canManage && online}
                onDone={() => void query.refetch()}
              />
            </Section>

            <Section title="Banner / capa do cardápio" hint="Imagem horizontal para o topo da vitrine">
              <ImageUpload
                currentUrl={server.branding.coverUrl}
                uploadPath={`/stores/${storeId}/branding/assets/cover`}
                deletePath={`/stores/${storeId}/branding/assets/cover`}
                canEdit={canManage && online}
                onDone={() => void query.refetch()}
              />
            </Section>

            <form onSubmit={save} className="settings-menu-grid">
              <Section title="Textos e cores">
                <Field label="Nome comercial no cardápio">
                  <input
                    value={sync.draft.displayName}
                    disabled={!canManage || mutation.isPending}
                    maxLength={80}
                    onChange={(e) => patch((d) => ({ ...d, displayName: e.target.value }))}
                  />
                </Field>
                <Field label="Descrição curta (opcional)">
                  <textarea
                    rows={2}
                    value={sync.draft.description}
                    disabled={!canManage || mutation.isPending}
                    maxLength={400}
                    onChange={(e) => patch((d) => ({ ...d, description: e.target.value }))}
                  />
                </Field>
                <div className="two-col">
                  <ColorField
                    label="Cor primária"
                    value={sync.draft.primaryColor}
                    disabled={!canManage || mutation.isPending}
                    onChange={(v) => patch((d) => ({ ...d, primaryColor: v }))}
                  />
                  <ColorField
                    label="Cor de destaque"
                    value={sync.draft.accentColor}
                    disabled={!canManage || mutation.isPending}
                    onChange={(v) => patch((d) => ({ ...d, accentColor: v }))}
                  />
                  <ColorField
                    label="Fundo da página"
                    value={sync.draft.backgroundColor}
                    disabled={!canManage || mutation.isPending}
                    onChange={(v) => patch((d) => ({ ...d, backgroundColor: v }))}
                  />
                  <ColorField
                    label="Fundo dos cards"
                    value={sync.draft.surfaceColor}
                    disabled={!canManage || mutation.isPending}
                    onChange={(v) => patch((d) => ({ ...d, surfaceColor: v }))}
                  />
                  <ColorField
                    label="Cor do texto"
                    value={sync.draft.textColor}
                    disabled={!canManage || mutation.isPending}
                    onChange={(v) => patch((d) => ({ ...d, textColor: v }))}
                  />
                </div>
              </Section>

              {feedback.error && <Message error>{feedback.error}</Message>}
              {feedback.ok && <Message>{feedback.ok}</Message>}

              {canManage && (
                <button
                  type="submit"
                  className="primary-btn"
                  disabled={!online || mutation.isPending}
                >
                  {mutation.isPending ? "Salvando..." : "Salvar identidade visual"}
                </button>
              )}
            </form>
          </div>
        )}
      </DataState>
    </div>
  );
}
