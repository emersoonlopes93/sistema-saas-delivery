import { useEffect, useState } from "react";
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
  buildTenantPatch,
  mergeServerDraft,
  type DraftSyncState,
  type TenantDraft,
} from "./settings-logic";
import {
  NoPermission,
  OfflineBanner,
  Section,
  SettingsHeader,
  StaleDraftBanner,
} from "./SettingsShell";

interface TenantRow {
  id: string;
  name: string;
  slug: string;
  document?: string | null;
  status: string;
  updated_at?: string;
  updatedAt?: string;
}

const EMPTY_DRAFT: TenantDraft = { name: "", document: "" };

export function CompanySettings() {
  const can = useCan();
  const online = useOnline();
  const canView = can(Permissions.TENANT_VIEW);
  const canEdit = can(Permissions.TENANT_UPDATE);

  const query = useResource<TenantRow>("tenant-current", "/tenants/current", canView);
  const mutation = useApiMutation<Record<string, unknown>, TenantRow>(
    "/tenants/current",
    "PATCH",
  );

  const [sync, setSync] = useState<DraftSyncState<TenantDraft>>({
    draft: EMPTY_DRAFT,
    dirty: false,
    loadedVersion: null,
    staleInBackground: false,
  });
  const [feedback, setFeedback] = useState<{ error?: string; ok?: string }>({});

  useEffect(() => {
    if (!query.data) return;
    const version = query.data.updated_at ?? query.data.updatedAt ?? "";
    const serverDraft: TenantDraft = {
      name: query.data.name ?? "",
      document: query.data.document ?? "",
    };
    setSync((prev) => mergeServerDraft(prev, serverDraft, version));
  }, [query.data]);

  if (!canView) return <NoPermission title="Dados da empresa" />;

  const serverData = query.data;
  const serverVersion = serverData?.updated_at ?? serverData?.updatedAt ?? "";
  const initialDraft: TenantDraft = {
    name: serverData?.name ?? "",
    document: serverData?.document ?? "",
  };

  function reloadFromServer() {
    if (!serverData) return;
    setSync({
      draft: initialDraft,
      dirty: false,
      loadedVersion: serverVersion,
      staleInBackground: false,
    });
    setFeedback({});
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setFeedback({});
    const built = buildTenantPatch(sync.draft, initialDraft, serverVersion);
    if (!built.ok) {
      setFeedback({ error: built.error });
      return;
    }
    try {
      const updated = await mutation.mutateAsync(built.payload);
      const nextVersion = updated.updated_at ?? updated.updatedAt ?? serverVersion;
      setSync({
        draft: { name: updated.name ?? sync.draft.name, document: updated.document ?? "" },
        dirty: false,
        loadedVersion: nextVersion,
        staleInBackground: false,
      });
      setFeedback({ ok: "Dados da empresa atualizados." });
    } catch (err) {
      setFeedback({ error: err instanceof Error ? err.message : "Erro ao salvar empresa." });
    }
  }

  return (
    <div className="settings-page">
      <SettingsHeader title="Dados da empresa" subtitle="Identificação fiscal e nome comercial" />
      <OfflineBanner />
      <StaleDraftBanner visible={sync.staleInBackground} onReload={reloadFromServer} />
      <DataState query={query}>
        {serverData && (
          <form onSubmit={save} className="settings-menu-grid">
            <Section title="Cadastro principal">
              <Field label="Identificador (slug)" hint="Definido na criação da conta">
                <input value={serverData.slug} disabled readOnly />
              </Field>
              <Field label="Nome da empresa">
                <input
                  value={sync.draft.name}
                  disabled={!canEdit || mutation.isPending}
                  maxLength={120}
                  onChange={(e) =>
                    setSync((p) => ({
                      ...p,
                      dirty: true,
                      draft: { ...p.draft, name: e.target.value },
                    }))
                  }
                />
              </Field>
              <Field label="CPF ou CNPJ" hint="Deixe em branco para remover o documento">
                <input
                  value={sync.draft.document}
                  disabled={!canEdit || mutation.isPending}
                  inputMode="numeric"
                  placeholder="00.000.000/0001-00"
                  maxLength={18}
                  onChange={(e) =>
                    setSync((p) => ({
                      ...p,
                      dirty: true,
                      draft: { ...p.draft, document: e.target.value },
                    }))
                  }
                />
              </Field>
            </Section>

            {feedback.error && <Message error>{feedback.error}</Message>}
            {feedback.ok && <Message>{feedback.ok}</Message>}

            {canEdit && (
              <button
                type="submit"
                className="primary-btn"
                disabled={!online || mutation.isPending}
              >
                {mutation.isPending ? "Salvando..." : "Salvar empresa"}
              </button>
            )}
          </form>
        )}
      </DataState>
    </div>
  );
}
