import type { Metadata } from 'next';
import './globals.css';
import { ThemeProvider } from '@/components/theme-provider';
import { AdminLayoutBoundary } from '@/components/admin-layout-boundary';

export const metadata: Metadata = {
  title: 'Gestão Delivery SaaS — Painel do Restaurante',
  description: 'Plataforma SaaS Multi-Tenant de Gestão para Food Service e Delivery',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="pt-BR" suppressHydrationWarning>
      <body className="antialiased min-h-screen bg-background text-foreground">
        <ThemeProvider
          attribute="class"
          defaultTheme="system"
          enableSystem
          disableTransitionOnChange
        >
          <AdminLayoutBoundary>{children}</AdminLayoutBoundary>
        </ThemeProvider>
      </body>
    </html>
  );
}
