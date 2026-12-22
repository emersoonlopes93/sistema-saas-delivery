const MERCHANT_PATHS = [
  '/dashboard', '/catalog', '/orders', '/pos', '/kds', '/deliveries',
  '/customers', '/payments', '/cash', '/inventory', '/finance', '/marketing',
  '/integrations', '/settings', '/support',
];

/** Installation guidance belongs to the authenticated merchant workspace only. */
export function isInstallEligiblePath(pathname: string | null): boolean {
  return Boolean(pathname && MERCHANT_PATHS.some(
    prefix => pathname === prefix || pathname.startsWith(prefix + '/'),
  ));
}
