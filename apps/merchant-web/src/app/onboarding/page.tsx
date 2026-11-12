'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import {
  Button,
  Input,
  Label,
  Card,
  CardContent,
  Badge,
} from '@saas/ui';
import { ThemeToggle } from '@/components/theme-provider';
import { Utensils, Building2, Store, ArrowRight, CheckCircle2, AlertCircle } from 'lucide-react';
import { slugify } from '@saas/utils';
import { apiClient } from '@/lib/api-client';
import { getSupabaseBrowserClient } from '@/lib/supabase';

export default function OnboardingPage() {
  const router = useRouter();
  const [step, setStep] = React.useState<1 | 2>(1);
  const [isLoading, setIsLoading] = React.useState(false);
  const [isHydrated, setIsHydrated] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  // Tenant state
  const [tenantName, setTenantName] = React.useState('');
  const [tenantSlug, setTenantSlug] = React.useState('');
  const [tenantDocument, setTenantDocument] = React.useState('');

  // Store state
  const [storeName, setStoreName] = React.useState('');
  const [storeSlug, setStoreSlug] = React.useState('');
  const [storePhone, setStorePhone] = React.useState('');
  const [storeCity, setStoreCity] = React.useState('');
  const [storeState, setStoreState] = React.useState('');

  React.useEffect(() => {
    setIsHydrated(true);
    const verifySession = async () => {
      const supabase = getSupabaseBrowserClient();
      if (!supabase || !(await supabase.auth.getUser()).data.user) router.replace('/login?next=/onboarding');
    };
    void verifySession();
  }, [router]);

  // Auto-generate slugs
  const handleTenantNameChange = (val: string) => {
    setTenantName(val);
    setTenantSlug(slugify(val));
  };

  const handleStoreNameChange = (val: string) => {
    setStoreName(val);
    setStoreSlug(slugify(val));
  };

  const handleNextStep = (e: React.FormEvent) => {
    e.preventDefault();
    if (!isHydrated || isLoading) return;
    if (!tenantName.trim() || !tenantSlug.trim()) {
      setError('Por favor preencha o nome e o identificador da empresa');
      return;
    }
    setError(null);
    if (!storeName) {
      setStoreName(tenantName);
      setStoreSlug(tenantSlug);
    }
    setStep(2);
  };

  const handleFinalSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isHydrated || isLoading) return;
    setIsLoading(true);
    setError(null);

    try {
      const payload = {
        tenant: {
          name: tenantName.trim(),
          slug: tenantSlug.trim(),
          document: tenantDocument.trim() || undefined,
        },
        store: {
          name: storeName.trim(),
          slug: storeSlug.trim(),
          phone: storePhone.trim(),
          address: {
            city: storeCity.trim(),
            state: storeState.trim().toUpperCase().slice(0, 2),
          },
        },
      };

      const response: any = await apiClient('/onboarding', {
        method: 'POST',
        body: JSON.stringify(payload),
      });

      // Salva contexto ativo resolvido
      localStorage.setItem('saas_tenant_id', response.tenant.id);
      localStorage.setItem('saas_tenant_name', response.tenant.name);
      localStorage.setItem('saas_tenant_slug', response.tenant.slug);
      localStorage.setItem('saas_store_id', response.store.id);
      localStorage.setItem('saas_store_name', response.store.name);
      localStorage.setItem('saas_store_slug', response.store.slug);

      router.push('/dashboard');
    } catch (err: any) {
      setError(err.message || 'Falha ao concluir onboarding');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col justify-center items-center p-4 bg-background">
      <div className="absolute top-4 right-4">
        <ThemeToggle />
      </div>

      <div className="w-full max-w-xl space-y-6">
        {/* Header */}
        <div className="flex flex-col items-center text-center">
          <div className="h-12 w-12 rounded-2xl bg-primary flex items-center justify-center text-primary-foreground shadow-lg shadow-primary/25 mb-3">
            <Utensils className="h-6 w-6" />
          </div>
          <h2 className="text-2xl font-bold tracking-tight text-foreground">
            Configuração Inicial do Estabelecimento
          </h2>
          <p className="text-sm text-muted-foreground mt-1">
            Passo {step} de 2 &bull; Preencha os dados reais para ativar sua plataforma
          </p>

          {/* Stepper Indicator */}
          <div className="flex items-center gap-3 mt-4">
            <Badge variant={step === 1 ? 'default' : 'success'} className="gap-1.5 px-3 py-1">
              {step > 1 ? <CheckCircle2 className="h-3.5 w-3.5" /> : null}
              1. Sua Empresa
            </Badge>
            <div className="h-0.5 w-8 bg-border" />
            <Badge variant={step === 2 ? 'default' : 'secondary'} className="px-3 py-1">
              2. Primeira Loja
            </Badge>
          </div>
        </div>

        {error && (
          <div className="p-3.5 rounded-xl bg-destructive/10 border border-destructive/20 text-destructive text-sm flex items-start gap-2.5">
            <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <Card className="border-border shadow-xl">
          <CardContent className="pt-6">
            {step === 1 ? (
              <form onSubmit={handleNextStep} data-hydrated={isHydrated ? 'true' : 'false'} className="space-y-4">
                <div className="flex items-center gap-2 pb-2 border-b border-border text-foreground font-semibold">
                  <Building2 className="h-5 w-5 text-primary" />
                  <span>Dados da Empresa (Tenant)</span>
                </div>

                <div>
                  <Label htmlFor="tenantName" required>
                    Nome da Empresa / Marca
                  </Label>
                  <Input
                    id="tenantName"
                    required
                    placeholder="Ex: Pizzaria Forno Nobre"
                    value={tenantName}
                    onChange={(e) => handleTenantNameChange(e.target.value)}
                  />
                </div>

                <div>
                  <Label htmlFor="tenantSlug" required>
                    Identificador Único (Slug)
                  </Label>
                  <Input
                    id="tenantSlug"
                    required
                    placeholder="pizzaria-forno-nobre"
                    value={tenantSlug}
                    onChange={(e) => setTenantSlug(slugify(e.target.value))}
                  />
                  <p className="text-xs text-muted-foreground mt-1">
                    Será utilizado no link do seu cardápio e identificação no sistema.
                  </p>
                </div>

                <div>
                  <Label htmlFor="tenantDoc">CNPJ ou CPF (Opcional)</Label>
                  <Input
                    id="tenantDoc"
                    placeholder="00.000.000/0001-00"
                    value={tenantDocument}
                    onChange={(e) => setTenantDocument(e.target.value)}
                  />
                </div>

                <Button type="submit" variant="primary" className="w-full mt-4 gap-2">
                  Próximo: Cadastrar Loja
                  <ArrowRight className="h-4 w-4" />
                </Button>
              </form>
            ) : (
              <form onSubmit={handleFinalSubmit} data-hydrated={isHydrated ? 'true' : 'false'} className="space-y-4">
                <div className="flex items-center gap-2 pb-2 border-b border-border text-foreground font-semibold">
                  <Store className="h-5 w-5 text-primary" />
                  <span>Unidade Operacional (Primeira Loja)</span>
                </div>

                <div>
                  <Label htmlFor="storeName" required>
                    Nome da Loja
                  </Label>
                  <Input
                    id="storeName"
                    required
                    placeholder="Ex: Unidade Matriz"
                    value={storeName}
                    onChange={(e) => handleStoreNameChange(e.target.value)}
                    disabled={isLoading}
                  />
                </div>

                <div>
                  <Label htmlFor="storePhone" required>
                    Telefone / WhatsApp da Loja
                  </Label>
                  <Input
                    id="storePhone"
                    required
                    placeholder="(11) 98765-4321"
                    value={storePhone}
                    onChange={(e) => setStorePhone(e.target.value)}
                    disabled={isLoading}
                  />
                </div>

                <div className="grid grid-cols-3 gap-3">
                  <div className="col-span-2">
                    <Label htmlFor="storeCity" required>
                      Cidade
                    </Label>
                    <Input
                      id="storeCity"
                      required
                      placeholder="São Paulo"
                      value={storeCity}
                      onChange={(e) => setStoreCity(e.target.value)}
                      disabled={isLoading}
                    />
                  </div>
                  <div>
                    <Label htmlFor="storeState" required>
                      UF
                    </Label>
                    <Input
                      id="storeState"
                      required
                      maxLength={2}
                      placeholder="SP"
                      value={storeState}
                      onChange={(e) => setStoreState(e.target.value)}
                      disabled={isLoading}
                    />
                  </div>
                </div>

                <div className="flex items-center gap-3 pt-4 border-t border-border">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setStep(1)}
                    disabled={isLoading}
                  >
                    Voltar
                  </Button>
                  <Button
                    type="submit"
                    variant="primary"
                    className="flex-1"
                    isLoading={isLoading}
                  >
                    Concluir e Acessar Painel
                  </Button>
                </div>
              </form>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
