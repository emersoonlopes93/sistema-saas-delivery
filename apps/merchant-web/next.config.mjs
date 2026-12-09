import { createSecurityHeaders } from './security-headers.mjs';
import { createHash } from 'node:crypto';

const recoveryScriptHash = createHash('sha256')
  .update("history.replaceState(null,'','/mobile/auth/callback');")
  .digest('base64');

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
    return [
      ...createSecurityHeaders({ app: 'merchant-web' }),
      {
        source: '/mobile/auth/callback',
        headers: [
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'Cache-Control', value: 'private, no-store, max-age=0' },
          { key: 'Content-Security-Policy', value: `default-src 'none'; script-src 'sha256-${recoveryScriptHash}'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'none'` },
        ],
      },
    ];
  },
};

export default nextConfig;
