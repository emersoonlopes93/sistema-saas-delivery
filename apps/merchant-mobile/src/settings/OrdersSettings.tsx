import { useEffect, useState } from "react";
import { Permissions } from "@saas/permissions";
import {
  CentsInput,
  DataState,
  Field,
  Message,
  Sheet,
  money,
  useApiMutation,
  useCan,
  useOnline,
  useResource,
} from "../ui/kit";
import {
  mergeServerDraft,
  validateDeliveryZoneInput,
  validateOrderSettings,
  type DraftSyncState,
  type OrderSettingsState,
} from "./settings-logic";
import {
  NoPermission,
  OfflineBanner,
  Section,
  SettingsHeader,
  StaleDraftBanner,
} from "./SettingsShell";

interface OrderSettingsApiRow {
  delivery_enabled: boolean;
  pickup_enabled: boolean;
  cash_enabled: boolean;
  card_enabled: boolean;
  pix_enabled: boolean;
}

interface DeliveryZoneRow {
  id: string;
  name: string;
  fee_cents: number;
  active: boolean;
  position: number;
}

const EMPTY_SETTINGS: OrderSettingsState = {
  deliveryEnabled: true,
  pickupEnabled: true,
  cashEnabled: true,
  cardEnabled: true,
  pixEnabled: true,
};

function toDraft(r: OrderSettingsApiRow): OrderSettingsState {
  return {
    deliveryEnabled: r.delivery_enabled,
    pickupEnabled: r.pickup_enabled,
    cashEnabled: r.cash_enabled,
    cardEnabled: r.card_enabled,
    pixEnabled: r.pix_enabled,
  };
}

export function OrdersSettings() {
  const can = useCan();
  const online = useOnline();
  const canManage = can(Permissions.STORE_SETTINGS_MANAGE);

  const settingsQuery = useResource<OrderSettingsApiRow>(
    "orders-settings",
    "/orders/settings",
    canManage,
  );
  const zonesQuery = useResource<{ items: DeliveryZoneRow[] }>(
    "orders-delivery-zones",
    "/orders/delivery-zones",
    canManage,
  );

  const saveSettingsMutation = useApiMutation<OrderSettingsState, OrderSettingsApiRow>(
    "/orders/settings",
    "PUT",
  );
  const createZoneMutation = useApiMutation<Record<string, unknown>, DeliveryZoneRow>(
    "/orders/delivery-zones",
    "POST",
  );
  const updateZoneMutation = useApiMutation<
    { id: string; name: string; feeCents: number; active: boolean; position: number; confirmDeliveryMethodChange: boolean },
    DeliveryZoneRow
  >((b) => `/orders/delivery-zones/${b.id}`, "PUT", { payload: (b) => ({ name: b.name, feeCents: b.feeCents, active: b.active, position: b.position, confirmDeliveryMethodChange: b.confirmDeliveryMethodChange }) });

  const [sync, setSync] = useState<DraftSyncState<OrderSettingsState>>({
    draft: EMPTY_SETTINGS,
    dirty: false,
    loadedVersion: null,
    staleInBackground: false,
  });
  const [feedback, setFeedback] = useState<{ error?: string; ok?: string }>({});

  const [zoneSheet, setZoneSheet] = useState<{
    open: boolean;
    id?: string;
    name: string;
    feeCents: number;
    active: boolean;
    position: number;
  }>({ open: false, name: "", feeCents: 0, active: true, position: 0 });
  const [zoneError, setZoneError] = useState("");

  useEffect(() => {
    if (!settingsQuery.data) return;
    const d = toDraft(settingsQuery.data);
    const sig = JSON.stringify(d);
    setSync((prev) => mergeServerDraft(prev, d, sig));
  }, [settingsQuery.data]);

  if (!canManage) return <NoPermission title="Entrega, retirada e pagamentos" />;

  function toggle<K extends keyof OrderSettingsState>(key: K, val: boolean) {
    setSync((p) => ({ ...p, dirty: true, draft: { ...p.draft, [key]: val } }));
  }

  async function saveSettings(e: React.FormEvent) {
    e.preventDefault();
    setFeedback({});
    const err = validateOrderSettings(sync.draft);
    if (err) {
      setFeedback({ error: err });
      return;
    }
    try {
      const updated = await saveSettingsMutation.mutateAsync(sync.draft);
      const next = toDraft(updated);
      setSync({
        draft: next,
        dirty: false,
        loadedVersion: JSON.stringify(next),
        staleInBackground: false,
      });
      setFeedback({ ok: "Configurações de pedidos salvas." });
    } catch (e2) {
      setFeedback({ error: e2 instanceof Error ? e2.message : "Erro ao salvar configurações." });
    }
  }

  function openNewZone() {
    const nextPos = (zonesQuery.data?.items?.length ?? 0) * 10;
    setZoneError("");
    setZoneSheet({ open: true, name: "", feeCents: 500, active: true, position: nextPos });
  }

  function openEditZone(z: DeliveryZoneRow) {
    setZoneError("");
    setZoneSheet({
      open: true,
      id: z.id,
      name: z.name,
      feeCents: z.fee_cents,
      active: z.active,
      position: z.position,
    });
  }

  async function saveZone(e: React.FormEvent) {
    e.preventDefault();
    setZoneError("");
    const err = validateDeliveryZoneInput(zoneSheet.name, zoneSheet.feeCents);
    if (err) return setZoneError(err);

    const prior = zonesQuery.data?.items.find(z => z.id === zoneSheet.id);
    const count = zonesQuery.data?.items.filter(z => z.active).length ?? 0;
    const transition = (zoneSheet.active && !prior?.active && count === 0) || (!zoneSheet.active && prior?.active === true && count === 1);
    if (transition && !window.confirm('Alterar o primeiro ou último bairro ativo pode mudar a cobrança de entrega. Confirma?')) return;
    try {
      if (zoneSheet.id) {
        await updateZoneMutation.mutateAsync({
          id: zoneSheet.id,
          name: zoneSheet.name.trim(),
          feeCents: zoneSheet.feeCents,
          active: zoneSheet.active,
          position: zoneSheet.position,
          confirmDeliveryMethodChange: transition,
        });
      } else {
        await createZoneMutation.mutateAsync({
          name: zoneSheet.name.trim(),
          feeCents: zoneSheet.feeCents,
          active: zoneSheet.active,
          position: zoneSheet.position,
          confirmDeliveryMethodChange: transition,
        });
      }
      setZoneSheet((p) => ({ ...p, open: false }));
      await zonesQuery.refetch();
    } catch (err2) {
      setZoneError(err2 instanceof Error ? err2.message : "Erro ao salvar zona.");
    }
  }

  const zones = zonesQuery.data?.items ?? [];

  return (
    <div className="settings-page">
      <SettingsHeader
        title="Entrega, retirada e pagamentos"
        subtitle="Modalidades, taxas nominais e pagamento na entrega"
      />
      <OfflineBanner />
      <StaleDraftBanner
        visible={sync.staleInBackground}
        onReload={() => {
          if (!settingsQuery.data) return;
          const d = toDraft(settingsQuery.data);
          setSync({
            draft: d,
            dirty: false,
            loadedVersion: JSON.stringify(d),
            staleInBackground: false,
          });
        }}
      />

      <DataState query={settingsQuery}>
        {settingsQuery.data && (
          <form onSubmit={saveSettings} className="settings-menu-grid">
            <Section title="Modalidades de atendimento">
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={sync.draft.deliveryEnabled}
                  onChange={(e) => toggle("deliveryEnabled", e.target.checked)}
                />
                <span>Entrega (delivery)</span>
              </label>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={sync.draft.pickupEnabled}
                  onChange={(e) => toggle("pickupEnabled", e.target.checked)}
                />
                <span>Retirada no balcão</span>
              </label>
            </Section>

            <Section
              title="Formas de pagamento aceitas"
              hint="Somente pagamento presencial / manual. Pix online e split não são configurados aqui."
            >
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={sync.draft.cashEnabled}
                  onChange={(e) => toggle("cashEnabled", e.target.checked)}
                />
                <span>Dinheiro</span>
              </label>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={sync.draft.cardEnabled}
                  onChange={(e) => toggle("cardEnabled", e.target.checked)}
                />
                <span>Cartão (maquininha)</span>
              </label>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={sync.draft.pixEnabled}
                  onChange={(e) => toggle("pixEnabled", e.target.checked)}
                />
                <span>Pix manual (chave/comprovante na entrega ou balcão)</span>
              </label>
            </Section>

            {feedback.error && <Message error>{feedback.error}</Message>}
            {feedback.ok && <Message>{feedback.ok}</Message>}

            <button
              type="submit"
              className="primary-btn"
              disabled={!online || saveSettingsMutation.isPending}
            >
              {saveSettingsMutation.isPending ? "Salvando..." : "Salvar modalidades e pagamentos"}
            </button>
          </form>
        )}
      </DataState>

      <Section
        title="Zonas nominais de entrega"
        hint="Bairros ou regiões usadas atualmente no checkout do cardápio."
      >
        <DataState query={zonesQuery} empty={zones.length === 0} emptyText="Nenhuma zona cadastrada.">
          <div className="settings-menu-grid">
            {zones.map((z) => (
              <button
                key={z.id}
                type="button"
                className="list-card"
                style={{ textAlign: "left", width: "100%" }}
                onClick={() => openEditZone(z)}
              >
                <div>
                  <strong>{z.name}</strong>
                  <p style={{ color: "var(--muted)", fontSize: "0.85rem" }}>
                    Taxa: {money(z.fee_cents)} · Ordem {z.position}
                  </p>
                </div>
                <span className={`badge ${z.active ? "ok" : "off"}`}>
                  {z.active ? "Ativa" : "Inativa"}
                </span>
              </button>
            ))}
          </div>
        </DataState>
        <button type="button" className="ghost-btn" disabled={!online} onClick={openNewZone}>
          + Nova zona nominal
        </button>
      </Section>

      <Sheet
        open={zoneSheet.open}
        title={zoneSheet.id ? "Editar zona de entrega" : "Nova zona de entrega"}
        onClose={() => setZoneSheet((p) => ({ ...p, open: false }))}
      >
        <form onSubmit={saveZone} className="settings-menu-grid">
          <Field label="Nome do bairro ou região">
            <input
              value={zoneSheet.name}
              maxLength={100}
              onChange={(e) => setZoneSheet((p) => ({ ...p, name: e.target.value }))}
              required
            />
          </Field>
          <CentsInput
            label="Taxa de entrega (R$)"
            value={zoneSheet.feeCents}
            onChange={(feeCents) => setZoneSheet((p) => ({ ...p, feeCents }))}
          />
          <Field label="Posição na lista">
            <input
              type="number"
              min={0}
              value={zoneSheet.position}
              onChange={(e) =>
                setZoneSheet((p) => ({ ...p, position: Math.max(0, Number(e.target.value) || 0) }))
              }
            />
          </Field>
          {zoneSheet.id && (
            <label className="check-row">
              <input
                type="checkbox"
                checked={zoneSheet.active}
                onChange={(e) => setZoneSheet((p) => ({ ...p, active: e.target.checked }))}
              />
              <span>Zona ativa no checkout</span>
            </label>
          )}
          {zoneError && <Message error>{zoneError}</Message>}
          <button
            type="submit"
            className="primary-btn"
            disabled={!online || createZoneMutation.isPending || updateZoneMutation.isPending}
          >
            {createZoneMutation.isPending || updateZoneMutation.isPending
              ? "Salvando..."
              : "Salvar zona"}
          </button>
        </form>
      </Sheet>
    </div>
  );
}
