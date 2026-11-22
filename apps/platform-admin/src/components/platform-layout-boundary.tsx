'use client';

import { usePathname } from 'next/navigation';
import { PlatformShell } from './platform-shell';

const PUBLIC_PATHS = ['/login', '/invite'];

export function PlatformLayoutBoundary({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const isPublic = PUBLIC_PATHS.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`),
  );
  return isPublic ? <>{children}</> : <PlatformShell>{children}</PlatformShell>;
}
