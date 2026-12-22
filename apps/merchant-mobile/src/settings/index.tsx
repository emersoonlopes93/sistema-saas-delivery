import { Route, Routes } from "react-router-dom";
import {
  Building2,
  Clock,
  MapPin,
  Palette,
  QrCode,
  Store,
  Truck,
} from "lucide-react";
import { Permissions, type PermissionCode } from "@saas/permissions";
import { useSession } from "../session";
import { SettingsGroup, SettingsItem } from "../ui/domain";
import { EmptyState, PageHeader, useCan } from "../ui/kit";
import { BrandingSettings } from "./BrandingSettings";
import { CompanySettings } from "./CompanySettings";
import { DeliveryAreasSettings } from "./DeliveryAreasSettings";
import { HoursSettings } from "./HoursSettings";
import { MenuLinkSettings } from "./MenuLinkSettings";
import { OrdersSettings } from "./OrdersSettings";
import { StoreSettings } from "./StoreSettings";
import "./settings.css";

interface MenuItem {
  to: string;
  title: string;
  desc: string;
  permission: PermissionCode;
  icon: typeof Store;
}

const MENU_ITEMS: MenuItem[] = [
  {
    to: "company",
    title: "Dados da empresa",
    desc: "Nome comercial e CPF/CNPJ",
    permission: Permissions.TENANT_VIEW,
    icon: Building2,
  },
  {
    to: "store",
    title: "Dados da unidade",
    desc: "Endereço, telefone e unidades",
    permission: Permissions.STORE_VIEW,
    icon: Store,
  },
  {
    to: "hours",
    title: "Horários de funcionamento",
    desc: "Turnos, madrugada, pausa e feriados",
    permission: Permissions.STORE_VIEW,
    icon: Clock,
  },
  {
    to: "orders",
    title: "Entrega, retirada e pagamentos",
    desc: "Modalidades, Pix manual e zonas nominais",
    permission: Permissions.STORE_SETTINGS_MANAGE,
    icon: Truck,
  },
  {
    to: "branding",
    title: "Identidade visual",
    desc: "Logo, banner, cores e descrição",
    permission: Permissions.STORE_VIEW,
    icon: Palette,
  },
  {
    to: "menu-link",
    title: "Link e QR Code do cardápio",
    desc: "Compartilhar endereço público e SVG",
    permission: Permissions.STORE_VIEW,
    icon: QrCode,
  },
  {
    to: "delivery-areas",
    title: "Áreas de entrega geográficas",
    desc: "Raios, polígonos, exclusões e teste de ponto",
    permission: Permissions.STORE_SETTINGS_MANAGE,
    icon: MapPin,
  },
];

function SettingsHome() {
  const { scope } = useSession();
  const can = useCan();
  const visible = MENU_ITEMS.filter((item) => can(item.permission));

  return (
    <div className="settings-page">
      <PageHeader
        title="Configurações da loja"
        subtitle={`${scope?.tenantName ?? ""} · ${scope?.storeName ?? ""}`}
      />

      {visible.length === 0 ? (
        <EmptyState
          title="Sem permissões de configuração"
          hint="Peça ao administrador para liberar acesso às configurações da unidade."
        />
      ) : (
        <SettingsGroup>
          {visible.map((item) => {
            const Icon = item.icon;
            return (
              <SettingsItem
                key={item.to}
                to={item.to}
                icon={<Icon size={18} />}
                label={item.title}
                hint={item.desc}
              />
            );
          })}
        </SettingsGroup>
      )}
    </div>
  );
}

export function SettingsRoutes() {
  return (
    <Routes>
      <Route index element={<SettingsHome />} />
      <Route path="company" element={<CompanySettings />} />
      <Route path="store" element={<StoreSettings />} />
      <Route path="hours" element={<HoursSettings />} />
      <Route path="orders" element={<OrdersSettings />} />
      <Route path="branding" element={<BrandingSettings />} />
      <Route path="delivery-areas" element={<DeliveryAreasSettings />} />
      <Route path="menu-link" element={<MenuLinkSettings />} />
    </Routes>
  );
}
