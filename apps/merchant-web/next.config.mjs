/** @type {import('next').NextConfig} */
const nextConfig = {
  transpilePackages: [
    '@saas/ui',
    '@saas/contracts',
    '@saas/permissions',
    '@saas/tenant',
    '@saas/auth',
    '@saas/utils',
  ],
};

export default nextConfig;
