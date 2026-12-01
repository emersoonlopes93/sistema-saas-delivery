import type { Metadata, Viewport } from 'next';
import './style.css';
import { PwaStorefrontBanner } from '@/components/pwa-storefront-banner';

export const metadata: Metadata = {
  title: 'Cardápio digital — PedeHub',
  description: 'Escolha seus produtos e monte seu carrinho.',
  manifest: '/manifest.webmanifest',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: 'Cardápio',
  },
  icons: {
    icon: [
      { url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: [{ url: '/icons/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
  },
};

export const viewport: Viewport = {
  themeColor: '#e11d48',
  viewportFit: 'cover',
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt-BR">
      <body>
        {children}
        <PwaStorefrontBanner />
      </body>
    </html>
  );
}
