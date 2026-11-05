'use client';

import { usePathname } from 'next/navigation';
import { MerchantAdminShell } from './merchant-admin-shell';

export function AdminLayoutBoundary({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const isAdmin = pathname === '/dashboard' || pathname.startsWith('/dashboard/') || pathname === '/catalog' || pathname.startsWith('/catalog/');
  return isAdmin ? <MerchantAdminShell>{children}</MerchantAdminShell> : children;
}
