/** @type {import('next').NextConfig} */
const nextConfig = {
  transpilePackages: [
    '@saas/ui',
    '@saas/contracts',
    '@saas/permissions',
    '@saas/utils',
  ],
};

export default nextConfig;
