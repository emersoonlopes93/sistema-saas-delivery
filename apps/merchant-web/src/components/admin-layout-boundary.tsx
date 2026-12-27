'use client';

import { usePathname } from 'next/navigation';
import { MerchantAdminShell } from './merchant-admin-shell';

export function AdminLayoutBoundary({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const isAdmin = pathname === '/dashboard' || pathname.startsWith('/dashboard/') || pathname === '/catalog' || pathname.startsWith('/catalog/') || pathname === '/orders' || pathname.startsWith('/orders/') || pathname === '/pos' || pathname.startsWith('/pos/') || pathname === '/kds' || pathname.startsWith('/kds/') || pathname === '/deliveries' || pathname.startsWith('/deliveries/') || pathname === '/customers' || pathname.startsWith('/customers/') || pathname === '/payments' || pathname.startsWith('/payments/') || pathname === '/cash' || pathname.startsWith('/cash/') || pathname === '/inventory' || pathname.startsWith('/inventory/') || pathname === '/finance' || pathname.startsWith('/finance/') || pathname === '/employees' || pathname.startsWith('/employees/') || pathname === '/marketing' || pathname.startsWith('/marketing/') || pathname === '/integrations' || pathname.startsWith('/integrations/') || pathname === '/settings' || pathname.startsWith('/settings/') || pathname === '/support' || pathname.startsWith('/support/');
  return isAdmin ? <MerchantAdminShell>{children}</MerchantAdminShell> : children;
}
