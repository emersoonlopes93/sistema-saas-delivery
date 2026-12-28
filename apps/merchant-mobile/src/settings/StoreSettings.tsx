import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Permissions } from "@saas/permissions";
import { api } from "../client";
import { useSession } from "../session";
import {
  DataState,
  Field,
  Message,
  Sheet,
  useApiMutation,
  useCan,
  useOnline,
  useResource,
} from "../ui/kit";
import {
  BR_UFS,
  buildStorePatch,
  formatCep,
  mergeServerDraft,
  normalizeBrPhone,
  normalizeCep,
  onlyDigits,
  type DraftSyncState,
  type StoreDraft,
} from "./settings-logic";
import {
  NoPermission,
  OfflineBanner,
  Section,
  SettingsHeader,
  StaleDraftBanner,
} from "./SettingsShell";

interface StoreRow {
  id: string;
  name: string;
  slug: string;
  phone?: string | null;
  document?: string | null;
  address?: Partial<StoreDraft["address"]> | null;
  status: string;
  updated_at?: string;
  updatedAt?: string;
  settings?: { minOrderAmount?: number; defaultPrepTimeMinutes?: number } | null;
}

const EMPTY_STORE_DRAFT: StoreDraft = {
  name: "",
  phone: "",
  document: "",
  minOrderAmount: 0,
  defaultPrepTimeMinutes: 30,
  address: {
    street: "",
    number: "",
    complement: "",
    neighborhood: "",
    city: "",
    state: "",
    zipCode: "",
  },
};

function toStoreDraft(row: StoreRow): StoreDraft {
  return {
    name: row.name ?? "",
    phone: row.phone ?? "",
    document: row.document ?? "",
    minOrderAmount: row.settings?.minOrderAmount ?? 0,
    defaultPrepTimeMinutes: row.settings?.defaultPrepTimeMinutes ?? 30,
    address: {
      street: row.address?.street ?? "",
      number: row.address?.number ?? "",
      complement: row.address?.complement ?? "",
      neighborhood: row.address?.neighborhood ?? "",
      city: row.address?.city ?? "",
      state: row.address?.state ?? "",
      zipCode: row.address?.zipCode ?? "",
    },
  };
}

export function StoreSettings() {
  const { scope, reload: reloadSession } = useSession();
  const can = useCan();
  const online = useOnline();
  const canView = can(Permissions.STORE_VIEW);
  const canEdit = can(Permissions.STORE_UPDATE);
  const canCreate = can(Permissions.STORE_CREATE);

  const storeId = scope?.storeId ?? "";
  const storeQuery = useResource<StoreRow>(
    "store-detail",
    `/stores/${storeId}`,
    canView && Boolean(storeId),
  );
  const storesListQuery = useResource<StoreRow[]>("stores-list", "/stores", canView);
  const updateMutation = useApiMutation<Record<string, unknown>, StoreRow>(
    `/stores/${storeId}`,
    "PATCH",
  );
  const createMutation = useApiMutation<Record<string, unknown>, StoreRow>("/stores", "POST");

  const [sync, setSync] = useState<DraftSyncState<StoreDraft>>({
    draft: EMPTY_STORE_DRAFT,
    dirty: false,
    loadedVersion: null,
    staleInBackground: false,
  });
  const [feedback, setFeedback] = useState<{ error?: string; ok?: string }>({});
  const [cepState, setCepState] = useState<{ loading: boolean; error?: string; info?: string }>({
    loading: false,
  });
  const cepRequestRef = useRef(0);
  const cepAbortRef = useRef<AbortController | null>(null);
  const lastLookedUpCepRef = useRef<string>("");
  const manuallyEditedDuringLookupRef = useRef<Set<keyof StoreDraft["address"]>>(new Set());

  const [createOpen, setCreateOpen] = useState(false);
  const [newStore, setNewStore] = useState({
    name: "",
    slug: "",
    phone: "",
    city: "",
    state: "SP",
    zipCode: "",
  });
  const [createError, setCreateError] = useState("");

  useEffect(() => {
    // Cancela consultas pendentes e limpa marcações ao trocar de unidade.
    cepAbortRef.current?.abort();
    cepRequestRef.current++;
    lastLookedUpCepRef.current = "";
    manuallyEditedDuringLookupRef.current.clear();
    setCepState({ loading: false });
    return () => {
      cepAbortRef.current?.abort();
    };
  }, [storeId]);

  useEffect(() => {
    if (!storeQuery.data) return;
    const version = storeQuery.data.updated_at ?? storeQuery.data.updatedAt ?? "";
    setSync((prev) => mergeServerDraft(prev, toStoreDraft(storeQuery.data!), version));
    const existingCep = onlyDigits(storeQuery.data.address?.zipCode ?? "");
    if (existingCep.length === 8 && !lastLookedUpCepRef.current) {
      lastLookedUpCepRef.current = existingCep;
    }
  }, [storeQuery.data]);

  async function lookupCepAddress(rawValue: string) {
    const digits = onlyDigits(rawValue);
    if (digits.length !== 8) {
      cepAbortRef.current?.abort();
      setCepState({ loading: false });
      return;
    }
    if (!online) {
      setCepState({
        loading: false,
        error: "Sem conexão para consultar o CEP. Preencha o endereço manualmente.",
      });
      return;
    }
    cepAbortRef.current?.abort();
    const controller = new AbortController();
    cepAbortRef.current = controller;
    const reqId = ++cepRequestRef.current;
    lastLookedUpCepRef.current = digits;
    manuallyEditedDuringLookupRef.current.clear();
    setCepState({ loading: true });
    try {
      const data = await api<{
        cep: string;
        street?: string;
        neighborhood?: string;
        city?: string;
        state?: string;
      }>(`/onboarding/cep/${digits}`, {
        signal: controller.signal,
        unscoped: true,
      });
      // Protege contra respostas antigas sobrescrevendo edições mais recentes ou manuais.
      if (controller.signal.aborted || reqId !== cepRequestRef.current) return;
      const edited = manuallyEditedDuringLookupRef.current;
      setSync((prev) => {
        if (onlyDigits(prev.draft.address.zipCode) !== digits) return prev;
        return {
          ...prev,
          dirty: true,
          draft: {
            ...prev.draft,
            address: {
              ...prev.draft.address,
              zipCode: formatCep(digits),
              street:
                !edited.has("street") && data.street?.trim()
                  ? data.street.trim()
                  : prev.draft.address.street,
              neighborhood:
                !edited.has("neighborhood") && data.neighborhood?.trim()
                  ? data.neighborhood.trim()
                  : prev.draft.address.neighborhood,
              city:
                !edited.has("city") && data.city?.trim()
                  ? data.city.trim()
                  : prev.draft.address.city,
              state:
                !edited.has("state") && data.state?.trim()
                  ? data.state.trim().toUpperCase().slice(0, 2)
                  : prev.draft.address.state,
            },
          },
        };
      });
      setCepState({
        loading: false,
        info: "Endereço preenchido. Confira o número e salve a unidade.",
      });
    } catch (err) {
      if (controller.signal.aborted || reqId !== cepRequestRef.current) return;
      setCepState({
        loading: false,
        error:
          err instanceof Error && /não encontrado|inválido/i.test(err.message)
            ? "CEP não encontrado. Preencha o endereço manualmente."
            : "Não foi possível consultar o CEP agora. Preencha o endereço manualmente.",
      });
    }
  }

  if (!canView) return <NoPermission title="Dados da unidade" />;

  const serverData = storeQuery.data;
  const serverVersion = serverData?.updated_at ?? serverData?.updatedAt ?? "";
  const initialDraft = serverData ? toStoreDraft(serverData) : EMPTY_STORE_DRAFT;

  function updateField<K extends keyof StoreDraft>(key: K, value: StoreDraft[K]) {
    setSync((p) => ({ ...p, dirty: true, draft: { ...p.draft, [key]: value } }));
  }

  function updateAddr<K extends keyof StoreDraft["address"]>(key: K, value: string) {
    if (key !== "zipCode") {
      manuallyEditedDuringLookupRef.current.add(key);
    }
    setSync((p) => ({
      ...p,
      dirty: true,
      draft: { ...p.draft, address: { ...p.draft.address, [key]: value } },
    }));
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setFeedback({});
    const built = buildStorePatch(sync.draft, initialDraft, serverVersion);
    if (!built.ok) {
      setFeedback({ error: built.error });
      return;
    }
    try {
      const updated = await updateMutation.mutateAsync(built.payload);
      const nextVer = updated.updated_at ?? updated.updatedAt ?? serverVersion;
      setSync({
        draft: toStoreDraft(updated),
        dirty: false,
        loadedVersion: nextVer,
        staleInBackground: false,
      });
      setFeedback({ ok: "Dados da unidade atualizados." });
    } catch (err) {
      setFeedback({ error: err instanceof Error ? err.message : "Erro ao salvar unidade." });
    }
  }

  async function handleCreateStore(e: React.FormEvent) {
    e.preventDefault();
    setCreateError("");
    const name = newStore.name.trim();
    const slug = newStore.slug.trim().toLowerCase();
    const phone = normalizeBrPhone(newStore.phone);
    if (name.length < 2) return setCreateError("Nome deve ter pelo menos 2 caracteres.");
    if (!/^[a-z0-9-]{2,}$/.test(slug)) {
      return setCreateError("Slug deve conter apenas letras minúsculas, números e traços.");
    }
    if (!phone) return setCreateError("Telefone com DDD obrigatório (10 ou 11 dígitos).");

    const city = newStore.city.trim();
    const state = newStore.state.trim().toUpperCase();
    const zip = newStore.zipCode.trim() ? normalizeCep(newStore.zipCode) : null;
    if (newStore.zipCode.trim() && !zip) return setCreateError("CEP deve conter 8 dígitos.");

    const payload: Record<string, unknown> = { name, slug, phone };
    if (city && state.length === 2) {
      payload.address = { city, state, ...(zip ? { zipCode: zip } : {}) };
    }
    try {
      await createMutation.mutateAsync(payload);
      await reloadSession();
      setCreateOpen(false);
      setNewStore({ name: "", slug: "", phone: "", city: "", state: "SP", zipCode: "" });
      setFeedback({ ok: "Nova unidade criada. Você pode alternar para ela no seletor de unidade." });
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "Erro ao criar unidade.");
    }
  }

  return (
    <div className="settings-page">
      <SettingsHeader title="Dados da unidade" subtitle={scope?.storeName} />
      <OfflineBanner />
      <StaleDraftBanner
        visible={sync.staleInBackground}
        onReload={() => {
          if (!serverData) return;
          setSync({
            draft: toStoreDraft(serverData),
            dirty: false,
            loadedVersion: serverVersion,
            staleInBackground: false,
          });
          setFeedback({});
        }}
      />

      <DataState query={storeQuery}>
        {serverData && (
          <form onSubmit={save} className="settings-menu-grid">
            <Section title="Identificação da unidade">
              <Field label="Slug da unidade">
                <input value={serverData.slug} disabled readOnly />
              </Field>
              <Field label="Nome da unidade">
                <input
                  value={sync.draft.name}
                  disabled={!canEdit || updateMutation.isPending}
                  maxLength={120}
                  onChange={(e) => updateField("name", e.target.value)}
                />
              </Field>
              <Field label="Pedido mínimo em reais (zero desativa)">
                <input type="number" min="0" max="1000000" step="0.01" value={sync.draft.minOrderAmount ?? 0} disabled={!canEdit || updateMutation.isPending} onChange={(e) => updateField("minOrderAmount", e.target.value === "" ? NaN : Number(e.target.value))} />
              </Field>
              <Field label="Tempo padrão de preparo (minutos)">
                <input type="number" min="1" max="1440" step="1" value={sync.draft.defaultPrepTimeMinutes ?? 30} disabled={!canEdit || updateMutation.isPending} onChange={(e) => updateField("defaultPrepTimeMinutes", e.target.value === "" ? NaN : Number(e.target.value))} />
              </Field>
              <Field label="Telefone de contato (com DDD)">
                <input
                  value={sync.draft.phone}
                  disabled={!canEdit || updateMutation.isPending}
                  inputMode="tel"
                  placeholder="11999998888"
                  onChange={(e) => updateField("phone", onlyDigits(e.target.value).slice(0, 11))}
                />
              </Field>
              <Field label="CNPJ / CPF da unidade (opcional)">
                <input
                  value={sync.draft.document}
                  disabled={!canEdit || updateMutation.isPending}
                  inputMode="numeric"
                  maxLength={18}
                  onChange={(e) => updateField("document", e.target.value)}
                />
              </Field>
            </Section>

            <Section title="Endereço e localização">
              <div className="two-col">
                <Field
                  label="CEP"
                  hint={cepState.loading ? "Buscando endereço..." : "Digite 8 dígitos para preencher automaticamente"}
                >
                  <input
                    value={formatCep(sync.draft.address.zipCode)}
                    disabled={!canEdit || updateMutation.isPending}
                    inputMode="numeric"
                    placeholder="00000-000"
                    maxLength={9}
                    onChange={(e) => {
                      const masked = formatCep(e.target.value);
                      const digits = onlyDigits(masked);
                      updateAddr("zipCode", masked);
                      if (digits.length === 8 && digits !== lastLookedUpCepRef.current) {
                        void lookupCepAddress(digits);
                      } else if (digits.length < 8) {
                        cepAbortRef.current?.abort();
                        lastLookedUpCepRef.current = "";
                        setCepState({ loading: false });
                      }
                    }}
                  />
                </Field>
                <Field label="UF">
                  <select
                    value={sync.draft.address.state.toUpperCase()}
                    disabled={!canEdit || updateMutation.isPending}
                    onChange={(e) => updateAddr("state", e.target.value)}
                  >
                    <option value="">Selecione</option>
                    {BR_UFS.map((uf) => (
                      <option key={uf} value={uf}>
                        {uf}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
              {cepState.error && <Message error>{cepState.error}</Message>}
              {cepState.info && <Message>{cepState.info}</Message>}
              <Field label="Cidade">
                <input
                  value={sync.draft.address.city}
                  disabled={!canEdit || updateMutation.isPending}
                  maxLength={120}
                  onChange={(e) => updateAddr("city", e.target.value)}
                />
              </Field>
              <Field label="Bairro">
                <input
                  value={sync.draft.address.neighborhood}
                  disabled={!canEdit || updateMutation.isPending}
                  maxLength={120}
                  onChange={(e) => updateAddr("neighborhood", e.target.value)}
                />
              </Field>
              <div className="two-col">
                <Field label="Logradouro">
                  <input
                    value={sync.draft.address.street}
                    disabled={!canEdit || updateMutation.isPending}
                    maxLength={160}
                    onChange={(e) => updateAddr("street", e.target.value)}
                  />
                </Field>
                <Field label="Número">
                  <input
                    value={sync.draft.address.number}
                    disabled={!canEdit || updateMutation.isPending}
                    maxLength={20}
                    onChange={(e) => updateAddr("number", e.target.value)}
                  />
                </Field>
              </div>
              <Field label="Complemento">
                <input
                  value={sync.draft.address.complement}
                  disabled={!canEdit || updateMutation.isPending}
                  maxLength={120}
                  onChange={(e) => updateAddr("complement", e.target.value)}
                />
              </Field>
              <div style={{ display: "grid", gap: 6, paddingTop: 4 }}>
                <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>
                  Confirme o pino geográfico da loja para usar esta origem no radar e nas áreas de entrega.
                </p>
                <Link to="/settings/delivery-areas" className="compact-btn ghost" style={{ justifySelf: "start" }}>
                  Confirmar localização no mapa
                </Link>
              </div>
            </Section>

            {feedback.error && <Message error>{feedback.error}</Message>}
            {feedback.ok && <Message>{feedback.ok}</Message>}

            {canEdit && (
              <button
                type="submit"
                className="primary-btn"
                disabled={!online || updateMutation.isPending}
              >
                {updateMutation.isPending ? "Salvando..." : "Salvar unidade"}
              </button>
            )}
          </form>
        )}
      </DataState>

      <Section title="Unidades da empresa">
        <DataState query={storesListQuery}>
          <div className="settings-menu-grid">
            {(storesListQuery.data ?? []).map((st) => (
              <div key={st.id} className="list-card">
                <div>
                  <strong>{st.name}</strong>
                  <p style={{ color: "var(--muted)", fontSize: "0.84rem" }}>
                    /{st.slug} · {st.status === "active" ? "Ativa" : "Inativa"}
                  </p>
                </div>
                {st.id === scope?.storeId && <span className="badge ok">Atual</span>}
              </div>
            ))}
            {canCreate && (
              <button
                type="button"
                className="ghost-btn"
                disabled={!online}
                onClick={() => setCreateOpen(true)}
              >
                + Nova unidade
              </button>
            )}
          </div>
        </DataState>
      </Section>

      <Sheet open={createOpen} title="Nova unidade" onClose={() => setCreateOpen(false)}>
        <form onSubmit={handleCreateStore} className="settings-menu-grid">
          <Field label="Nome da unidade">
            <input
              value={newStore.name}
              onChange={(e) => setNewStore((p) => ({ ...p, name: e.target.value }))}
              required
            />
          </Field>
          <Field label="Slug (URL)" hint="Apenas letras minúsculas, números e traços">
            <input
              value={newStore.slug}
              onChange={(e) => setNewStore((p) => ({ ...p, slug: e.target.value }))}
              required
            />
          </Field>
          <Field label="Telefone com DDD">
            <input
              inputMode="tel"
              value={newStore.phone}
              onChange={(e) =>
                setNewStore((p) => ({ ...p, phone: onlyDigits(e.target.value).slice(0, 11) }))
              }
              required
            />
          </Field>
          <div className="two-col">
            <Field label="Cidade (opcional)">
              <input
                value={newStore.city}
                onChange={(e) => setNewStore((p) => ({ ...p, city: e.target.value }))}
              />
            </Field>
            <Field label="UF">
              <select
                value={newStore.state}
                onChange={(e) => setNewStore((p) => ({ ...p, state: e.target.value }))}
              >
                {BR_UFS.map((uf) => (
                  <option key={uf} value={uf}>
                    {uf}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          {createError && <Message error>{createError}</Message>}
          <button
            type="submit"
            className="primary-btn"
            disabled={!online || createMutation.isPending}
          >
            {createMutation.isPending ? "Criando..." : "Criar unidade"}
          </button>
        </form>
      </Sheet>
    </div>
  );
}
