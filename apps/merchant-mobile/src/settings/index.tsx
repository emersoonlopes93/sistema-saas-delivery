import { Link, Route, Routes } from "react-router-dom";
import {
  Building2,
  ChevronRight,
  Clock,
  MapPin,
  Palette,
  QrCode,
  Store,
  Truck,
} from "lucide-react";
import { Permissions, type PermissionCode } from "@saas/permissions";
import { useSession } from "../session";
import { EmptyState, useCan } from "../ui/kit";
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
      <header className="settings-header">
        <div>
          <h1>Configurações da loja</h1>
          <p>
            {scope?.tenantName} · {scope?.storeName}
          </p>
        </div>
      </header>

      {visible.length === 0 ? (
        <EmptyState
          title="Sem permissões de configuração"
          hint="Peça ao administrador para liberar acesso às configurações da unidade."
        />
      ) : (
        <nav className="settings-menu-grid" aria-label="Configurações da loja">
          {visible.map((item) => {
            const Icon = item.icon;
            return (
              <Link key={item.to} to={item.to} className="settings-menu-item">
                <span className="settings-menu-icon" aria-hidden="true">
                  <Icon size={20} />
                </span>
                <span className="settings-menu-text">
                  <strong>{item.title}</strong>
                  <span>{item.desc}</span>
                </span>
                <ChevronRight size={18} color="var(--muted)" aria-hidden="true" />
              </Link>
            );
          })}
        </nav>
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
