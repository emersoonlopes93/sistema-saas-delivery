import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { canonicalDomainsEnabled, isCommercialHost, merchantAuthLink } from '@/lib/domain-routing';

import Link from 'next/link';
import { Button, Card, CardHeader, CardTitle, CardDescription } from '@saas/ui';
import { ThemeToggle } from '@/components/theme-provider';
import { Utensils, ShieldCheck, Zap, Layers, ArrowRight } from 'lucide-react';

const domainConfig = () => ({ enabled: process.env.PEDEHUB_CANONICAL_DOMAINS_ENABLED === 'true', environment: process.env.VERCEL_ENV });

export async function generateMetadata(): Promise<Metadata> {
  const host = (await headers()).get('host');
  if (canonicalDomainsEnabled(domainConfig()) && isCommercialHost(host)) {
    return { title: 'PedeHub — Gestão de delivery e restaurantes', description: 'Centralize pedidos, cardápio, atendimento e entregas em um só lugar.', manifest: null };
  }
  return {};
}

export default async function HomePage() {
  const host = (await headers()).get('host');
  const login = merchantAuthLink('/login', host, domainConfig());
  const signup = merchantAuthLink('/signup', host, domainConfig());
  return (
    <div className="min-h-screen flex flex-col bg-background">
      {/* Top Navigation */}
      <header className="border-b border-border bg-card/60 backdrop-blur sticky top-0 z-40">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-primary flex items-center justify-center text-primary-foreground shadow-md shadow-primary/25">
              <Utensils className="h-5 w-5" />
            </div>
            <div>
              <span className="text-lg font-bold tracking-tight">PedeHub</span>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <ThemeToggle />
            <Link href={login}>
              <Button variant="ghost" size="sm">
                Entrar
              </Button>
            </Link>
            <Link href={signup}>
              <Button variant="primary" size="sm">
                Criar Conta
              </Button>
            </Link>
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <main className="flex-1 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-16 flex flex-col items-center text-center">
        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full border border-primary/20 bg-primary/5 text-primary text-xs font-semibold mb-6">
          <Zap className="h-3.5 w-3.5" />
          Fundação Arquitetural Sólida &bull; Fase 00
        </div>

        <h1 className="text-4xl sm:text-6xl font-extrabold tracking-tight text-foreground max-w-3xl mb-6">
          Simplifique a gestão de <span className="text-primary">delivery e restaurantes</span>
        </h1>

        <p className="text-lg sm:text-xl text-muted-foreground max-w-2xl mb-10">
          Organize seus pedidos, publique seu cardápio digital e acompanhe suas entregas em um só lugar.
        </p>

        <div className="flex flex-col sm:flex-row gap-4 mb-16">
          <Link href={signup}>
            <Button size="lg" className="w-full sm:w-auto gap-2">
              Começar Agora
              <ArrowRight className="h-4 w-4" />
            </Button>
          </Link>
          <Link href={login}>
            <Button variant="outline" size="lg" className="w-full sm:w-auto">
              Acessar Painel do Restaurante
            </Button>
          </Link>
        </div>

        {/* Feature Grid */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 w-full text-left">
          <Card>
            <CardHeader>
              <div className="h-10 w-10 rounded-lg bg-primary/10 text-primary flex items-center justify-center mb-2">
                <ShieldCheck className="h-5 w-5" />
              </div>
              <CardTitle>Gestão de pedidos</CardTitle>
              <CardDescription>
                Acompanhe os pedidos do recebimento à entrega, com mais clareza para toda a equipe.
              </CardDescription>
            </CardHeader>
          </Card>

          <Card>
            <CardHeader>
              <div className="h-10 w-10 rounded-lg bg-primary/10 text-primary flex items-center justify-center mb-2">
                <Layers className="h-5 w-5" />
              </div>
              <CardTitle>Cardápio digital</CardTitle>
              <CardDescription>
                Apresente seus produtos, organize o catálogo e receba pedidos diretamente dos seus clientes.
              </CardDescription>
            </CardHeader>
          </Card>

          <Card>
            <CardHeader>
              <div className="h-10 w-10 rounded-lg bg-primary/10 text-primary flex items-center justify-center mb-2">
                <Zap className="h-5 w-5" />
              </div>
              <CardTitle>Entregas organizadas</CardTitle>
              <CardDescription>
                Distribua as entregas e acompanhe a operação da sua frota.
              </CardDescription>
            </CardHeader>
          </Card>
        </div>
      </main>

      <footer className="border-t border-border py-8 text-center text-xs text-muted-foreground">
        PedeHub &bull; {new Date().getFullYear()}
      </footer>
    </div>
  );
}
