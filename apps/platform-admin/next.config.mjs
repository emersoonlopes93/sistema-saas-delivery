import { createSecurityHeaders } from './security-headers.mjs';

/** @type {import('next').NextConfig} */
const nextConfig = {
  poweredByHeader: false,
  transpilePackages: [
    '@saas/ui',
    '@saas/contracts',
    '@saas/permissions',
    '@saas/utils',
  ],
  async headers() {
    return createSecurityHeaders({ app: 'platform-admin' });
  },
};

export default nextConfig;
