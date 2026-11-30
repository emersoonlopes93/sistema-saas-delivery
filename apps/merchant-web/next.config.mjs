import { createSecurityHeaders } from './security-headers.mjs';

/** @type {import('next').NextConfig} */
const nextConfig = {
  poweredByHeader: false,
  transpilePackages: [
    '@saas/ui',
    '@saas/contracts',
    '@saas/permissions',
    '@saas/tenant',
    '@saas/auth',
    '@saas/utils',
  ],
  async headers() {
    return createSecurityHeaders({ app: 'merchant-web' });
  },
};

export default nextConfig;
