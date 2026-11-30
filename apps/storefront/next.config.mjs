import { createSecurityHeaders } from './security-headers.mjs';

/** @type {import('next').NextConfig} */
const nextConfig = {
  poweredByHeader: false,
  async headers() {
    return createSecurityHeaders({ app: 'storefront' });
  },
};

export default nextConfig;
