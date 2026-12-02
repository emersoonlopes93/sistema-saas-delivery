import { createSecurityHeaders } from './security-headers.mjs';

/** @type {import('next').NextConfig} */
const nextConfig = {
  poweredByHeader: false,
  transpilePackages: ['@saas/contracts', '@saas/utils'],
  async headers() {
    return createSecurityHeaders({ app: 'storefront' });
  },
};

export default nextConfig;
