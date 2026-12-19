"use client";
import * as React from "react";
import Link from "next/link";
import { Button, Card, CardContent, Input, Label, ModalForm } from "@saas/ui";
import { Permissions } from "@saas/permissions";
import { useMerchantAdmin } from "@/components/merchant-admin-shell";
import { apiClient } from "@/lib/api-client";
import { PageHeader } from "@/components/page-header";
const money = (n: number) =>
  new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(
    n / 100,
  );
type Settings = {
  delivery_enabled: boolean;
  pickup_enabled: boolean;
  cash_enabled: boolean;
  card_enabled: boolean;
  pix_enabled: boolean;
};
type Zone = {
  id: string;
  name: string;
  fee_cents: number;
  active: boolean;
  position: number;
};
export default function OrderSettings() {
  const { storeId, can } = useMerchantAdmin();
  const [settings, setSettings] = React.useState<Settings | null>(null),
    [zones, setZones] = React.useState<Zone[]>([]),
    [error, setError] = React.useState(""),
    [saving, setSaving] = React.useState(false),
    [zone, setZone] = React.useState<Zone | null>(null),
    [open, setOpen] = React.useState(false);
  const load = React.useCallback(async () => {
    if (!storeId || !can(Permissions.STORE_SETTINGS_MANAGE)) return;
    try {
      const [s, z] = await Promise.all([
        apiClient<Settings>("/orders/settings"),
        apiClient<{ items: Zone[] }>("/orders/delivery-zones"),
      ]);
      setSettings(s);
      setZones(z.items);
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Não foi possível carregar as configurações.",
      );
    }
  }, [storeId, can]);
  React.useEffect(() => {
    void load();
  }, [load]);
  async function saveSettings(next: Settings) {
    if (!next.delivery_enabled && !next.pickup_enabled) {
      setError("Habilite entrega ou retirada.");
      return;
    }
    if (!next.cash_enabled && !next.card_enabled && !next.pix_enabled) {
      setError("Habilite ao menos uma forma de pagamento.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const value = await apiClient<Settings>("/orders/settings", {
        method: "PUT",
        body: JSON.stringify({
          deliveryEnabled: next.delivery_enabled,
          pickupEnabled: next.pickup_enabled,
          cashEnabled: next.cash_enabled,
          cardEnabled: next.card_enabled,
          pixEnabled: next.pix_enabled,
        }),
      });
      setSettings(value);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível salvar.");
    } finally {
      setSaving(false);
    }
  }
  async function saveZone(event: React.FormEvent<Element>) {
    event.preventDefault();
    if (!zone) return;
    setSaving(true);
    setError("");
    try {
      const fee = Math.round(
        Number(
          String(
            ((event.currentTarget as HTMLFormElement).elements.namedItem("fee") as HTMLInputElement)
              .value,
          ).replace(",", "."),
        ) * 100,
      );
      const previous = zones.find(item => item.id === zone.id);
      const count = zones.filter(item => item.active).length;
      const transition = (zone.active && !previous?.active && count === 0) || (!zone.active && previous?.active === true && count === 1);
      if (transition && !window.confirm('Ativar o primeiro bairro ou desativar o último pode mudar a forma de cálculo da entrega. Confirma esta alteração?')) return;
      const payload = {
        confirmDeliveryMethodChange: transition,
        name: zone.name,
        feeCents: fee,
        active: zone.active,
        position: zone.position,
      };
      await apiClient(
        zone.id
          ? `/orders/delivery-zones/${zone.id}`
          : "/orders/delivery-zones",
        { method: zone.id ? "PUT" : "POST", body: JSON.stringify(payload) },
      );
      setOpen(false);
      setZone(null);
      await load();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Não foi possível salvar a zona.",
      );
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="space-y-6">
      <PageHeader eyebrow="Configurações da loja" title="Atendimento e entrega" description="Defina como esta unidade recebe pedidos e quais regiões atende." />
      <Link href="/settings/delivery-areas" className="inline-block text-sm text-primary underline">Escolher forma de entrega e configurar distância ou mapa</Link>
      {error && (
        <p
          role="alert"
          className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive"
        >
          {error}
        </p>
      )}
      {!settings ? (
        <p className="text-sm text-muted-foreground">
          Carregando configurações...
        </p>
      ) : (
        <>
          <Card>
            <CardContent className="space-y-5 p-6">
              <div>
                <h2 className="font-semibold">Modalidades de atendimento</h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  Pelo menos uma modalidade deve permanecer ativa.
                </p>
              </div>
              {[
                ["delivery_enabled", "Entrega"],
                ["pickup_enabled", "Retirada"],
                ["cash_enabled", "Dinheiro no recebimento"],
                ["card_enabled", "Cartão no recebimento"],
                ["pix_enabled", "Pix no recebimento"],
              ].map(([key, label]) => (
                <label
                  key={key}
                  className="flex items-center justify-between rounded-lg border border-border p-4"
                >
                  <span>{label}</span>
                  <input
                    type="checkbox"
                    checked={settings[key as keyof Settings]}
                    onChange={(e) =>
                      setSettings({ ...settings, [key as keyof Settings]: e.target.checked })
                    }
                  />
                </label>
              ))}
              <Button
                disabled={saving}
                onClick={() => void saveSettings(settings)}
              >
                Salvar configurações
              </Button>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="space-y-4 p-6">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h2 className="font-semibold">Zonas de entrega</h2>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Bairros ativos têm prioridade no checkout. Se pretende calcular por distância ou mapa, mantenha os bairros inativos.
                  </p>
                </div>
                <Button
                  onClick={() => {
                    setZone({
                      id: "",
                      name: "",
                      fee_cents: 0,
                      active: true,
                      position: zones.length,
                    });
                    setOpen(true);
                  }}
                >
                  Adicionar zona
                </Button>
              </div>
              {!zones.length ? (
                <p className="py-5 text-sm text-muted-foreground">
                  Nenhuma zona cadastrada.
                </p>
              ) : (
                zones.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-4 rounded-lg border border-border p-4"
                  >
                    <div>
                      <b>{item.name}</b>
                      <p className="mt-1 text-sm text-muted-foreground">
                        {money(item.fee_cents)} ·{" "}
                        {item.active
                          ? "Disponível para entrega"
                          : "Indisponível"}
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setZone(item);
                        setOpen(true);
                      }}
                    >
                      Editar
                    </Button>
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </>
      )}
      <ModalForm
        open={open}
        onOpenChange={(v) => {
          setOpen(v);
          if (!v) setZone(null);
        }}
        title={zone?.id ? "Editar zona" : "Adicionar bairro ou região"}
        description="Defina uma taxa clara para a entrega nesta região."
        submitLabel="Salvar zona"
        isLoading={saving}
        onSubmit={saveZone}
      >
        {zone && (
          <>
            <div>
              <Label htmlFor="zoneName" required>
                Nome da região
              </Label>
              <Input
                id="zoneName"
                value={zone.name}
                onChange={(e) => setZone({ ...zone, name: e.target.value })}
                required
                minLength={2}
              />
            </div>
            <div>
              <Label htmlFor="fee" required>
                Taxa de entrega (R$)
              </Label>
              <Input
                id="fee"
                name="fee"
                defaultValue={(zone.fee_cents / 100)
                  .toFixed(2)
                  .replace(".", ",")}
                required
                inputMode="decimal"
              />
            </div>
            <label className="flex gap-2">
              <input
                type="checkbox"
                checked={zone.active}
                onChange={(e) => setZone({ ...zone, active: e.target.checked })}
              />{" "}
              Disponível para entrega
            </label>
          </>
        )}
      </ModalForm>
    </div>
  );
}
