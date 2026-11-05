'use client';

import Link from 'next/link';
import { Button, Card, CardHeader, CardTitle, CardDescription } from '@saas/ui';
import { ThemeToggle } from '@/components/theme-provider';
import { Utensils, ShieldCheck, Zap, Layers, ArrowRight } from 'lucide-react';

export default function HomePage() {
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
              <span className="text-lg font-bold tracking-tight">Delivery SaaS</span>
              <span className="hidden sm:inline-block ml-2 text-xs font-semibold px-2 py-0.5 rounded-full bg-primary/10 text-primary">
                Multi-Tenant
              </span>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <ThemeToggle />
            <Link href="/login">
              <Button variant="ghost" size="sm">
                Entrar
              </Button>
            </Link>
            <Link href="/signup">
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
          A plataforma SaaS definitiva para gestão de <span className="text-primary">delivery e restaurantes</span>
        </h1>

        <p className="text-lg sm:text-xl text-muted-foreground max-w-2xl mb-10">
          Isolamento multi-tenant real, alta performance, design responsivo com Light/Dark Mode e modais como padrão de produtividade.
        </p>

        <div className="flex flex-col sm:flex-row gap-4 mb-16">
          <Link href="/signup">
            <Button size="lg" className="w-full sm:w-auto gap-2">
              Começar Agora
              <ArrowRight className="h-4 w-4" />
            </Button>
          </Link>
          <Link href="/login">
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
              <CardTitle>Isolamento Multi-Tenant</CardTitle>
              <CardDescription>
                Segurança em camadas com PostgreSQL Row Level Security (RLS) e resolução segura de contexto por tenant e loja.
              </CardDescription>
            </CardHeader>
          </Card>

          <Card>
            <CardHeader>
              <div className="h-10 w-10 rounded-lg bg-primary/10 text-primary flex items-center justify-center mb-2">
                <Layers className="h-5 w-5" />
              </div>
              <CardTitle>Monólito Modular</CardTitle>
              <CardDescription>
                Arquitetura desacoplada e coesa em NestJS + Next.js App Router, garantindo expansão contínua sem retrabalho.
              </CardDescription>
            </CardHeader>
          </Card>

          <Card>
            <CardHeader>
              <div className="h-10 w-10 rounded-lg bg-primary/10 text-primary flex items-center justify-center mb-2">
                <Zap className="h-5 w-5" />
              </div>
              <CardTitle>Padrão Estrito de Modais</CardTitle>
              <CardDescription>
                Cadastros rápidos e edições sem recarregamento ou navegação desnecessária, acelerando a operação do restaurante.
              </CardDescription>
            </CardHeader>
          </Card>
        </div>
      </main>

      <footer className="border-t border-border py-8 text-center text-xs text-muted-foreground">
        Plataforma SaaS Multi-Tenant para Delivery gastronômico &bull; {new Date().getFullYear()}
      </footer>
    </div>
  );
}
