'use client';

import * as React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Coins, MapPin, Truck, Users } from 'lucide-react';
import { Permissions } from '@saas/permissions';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';

export function LogisticsNav() {
  const pathname = usePathname();
  const { role, can } = useMerchantAdmin();
  if (role === 'driver') return null;

  const tabs = [
    {
      href: '/deliveries',
      label: 'Central de entregas',
      icon: Truck,
      show: can(Permissions.DELIVERIES_VIEW),
    },
    {
      href: '/deliveries/drivers',
      label: 'Entregadores',
      icon: Users,
      show: can(Permissions.DELIVERIES_DRIVERS_MANAGE),
    },
    {
      href: '/deliveries/remuneration',
      label: 'Remuneração e turnos',
      icon: Coins,
      show: can(Permissions.DELIVERIES_PAY_MANAGE),
    },
    {
      href: '/settings/delivery-areas',
      label: 'Áreas de entrega',
      icon: MapPin,
      show: can(Permissions.STORE_SETTINGS_MANAGE) || can(Permissions.STORE_UPDATE),
    },
  ].filter((t) => t.show);

  if (tabs.length <= 1) return null;

  return (
    <nav
      aria-label="Subnavegação de logística"
      className="flex flex-wrap gap-2 border-b border-border pb-3"
    >
      {tabs.map((tab) => {
        const active = pathname === tab.href;
        const Icon = tab.icon;
        return (
          <Link
            key={tab.href}
            href={tab.href}
            aria-current={active ? 'page' : undefined}
            className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-semibold transition-colors ${
              active
                ? 'bg-primary text-primary-foreground shadow-sm'
                : 'border border-border bg-card text-foreground hover:bg-muted'
            }`}
          >
            <Icon className="h-4 w-4" />
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
