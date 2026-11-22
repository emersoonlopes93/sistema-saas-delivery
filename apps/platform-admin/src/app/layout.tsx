import type { Metadata } from 'next';
import './globals.css';
import { ThemeProvider } from '@/components/theme-provider';
import { PlatformLayoutBoundary } from '@/components/platform-layout-boundary';

export const metadata: Metadata = {
  title: 'PedeHub — Super Admin SaaS (Control Plane)',
  description: 'Control Plane comercial, financeiro, suporte e auditoria da plataforma PedeHub',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt-BR" suppressHydrationWarning>
      <body className="min-h-screen bg-background text-foreground antialiased">
        <ThemeProvider
          attribute="class"
          defaultTheme="system"
          enableSystem
          disableTransitionOnChange
        >
          <PlatformLayoutBoundary>{children}</PlatformLayoutBoundary>
        </ThemeProvider>
      </body>
    </html>
  );
}
