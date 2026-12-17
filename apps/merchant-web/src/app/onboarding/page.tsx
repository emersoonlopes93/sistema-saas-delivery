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

const ONBOARDING_DRAFT_PREFIX = 'pedehub_onboarding_draft_v1';

type OnboardingDraft = {
  step: 1 | 2;
  tenantName: string;
  tenantSlug: string;
  storeName: string;
  storeSlug: string;
  storeCity: string;
  storeState: string;
};

function parseOnboardingDraft(raw: string): OnboardingDraft | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const d = parsed as Record<string, unknown>;
    if (d.step !== 1 && d.step !== 2) return null;
    const str = (key: string, max = 120) =>
      typeof d[key] === 'string' ? (d[key] as string).slice(0, max) : '';
    return {
      step: d.step,
      tenantName: str('tenantName'),
      tenantSlug: str('tenantSlug'),
      storeName: str('storeName'),
      storeSlug: str('storeSlug'),
      storeCity: str('storeCity', 80),
      storeState: str('storeState', 2),
    };
  } catch {
    return null;
  }
}

function clearForeignOnboardingDrafts(activeUserId: string | null) {
  try {
    const keepKey = activeUserId ? `${ONBOARDING_DRAFT_PREFIX}:${activeUserId}` : null;
    for (let i = sessionStorage.length - 1; i >= 0; i -= 1) {
      const k = sessionStorage.key(i);
      if (k && k.startsWith(ONBOARDING_DRAFT_PREFIX) && k !== keepKey) {
        sessionStorage.removeItem(k);
      }
    }
  } catch {
    // Ignore storage access errors
  }
}

export default function OnboardingPage() {
  const router = useRouter();
  const [step, setStep] = React.useState<1 | 2>(1);
  const [isLoading, setIsLoading] = React.useState(false);
  const [isHydrated, setIsHydrated] = React.useState(false);
  const [authState, setAuthState] = React.useState<'checking' | 'ready' | 'error' | 'redirecting' | 'unauthenticated'>('checking');
  const [draftUserId, setDraftUserId] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const sessionEpochRef = React.useRef(0);
  const activeUserRef = React.useRef<string | null>(null);
  const latestSignedInUserRef = React.useRef<string | null>(null);
  const completedRef = React.useRef(false);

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

  const resetInMemoryFields = React.useCallback(() => {
    setIsLoading(false);
    completedRef.current = false;
    setStep(1);
    setTenantName('');
    setTenantSlug('');
    setTenantDocument('');
    setStoreName('');
    setStoreSlug('');
    setStorePhone('');
    setStoreCity('');
    setStoreState('');
    setError(null);
  }, []);

  const resolveAndVerifyIdentity = React.useCallback(async (expectedEpoch: number) => {
    const supabase = getSupabaseBrowserClient();
    const isCurrent = () => expectedEpoch === sessionEpochRef.current && !completedRef.current;
    if (!supabase) {
      if (isCurrent()) {
        setAuthState('unauthenticated');
        router.replace('/login?next=/onboarding');
      }
      return;
    }
    const userRes = await supabase.auth.getUser().catch(() => null);
    const userId = userRes?.data?.user?.id ?? null;
    if (!isCurrent()) return;

    if (userId && latestSignedInUserRef.current && latestSignedInUserRef.current !== userId) {
      const nextEpoch = ++sessionEpochRef.current;
      setAuthState('checking');
      resetInMemoryFields();
      clearForeignOnboardingDrafts(latestSignedInUserRef.current);
      void resolveAndVerifyIdentity(nextEpoch);
      return;
    }

    if (!userId) {
      activeUserRef.current = null;
      latestSignedInUserRef.current = null;
      setDraftUserId(null);
      setAuthState('unauthenticated');
      clearForeignOnboardingDrafts(null);
      resetInMemoryFields();
      router.replace('/login?next=/onboarding');
      return;
    }

    if (activeUserRef.current !== null && activeUserRef.current !== userId) {
      resetInMemoryFields();
    }
    activeUserRef.current = userId;
    clearForeignOnboardingDrafts(userId);
    setDraftUserId(userId);

    try {
      const raw = sessionStorage.getItem(`${ONBOARDING_DRAFT_PREFIX}:${userId}`);
      const draft = raw ? parseOnboardingDraft(raw) : null;
      if (draft && isCurrent()) {
        setStep(draft.step);
        setTenantName(draft.tenantName);
        setTenantSlug(draft.tenantSlug);
        setStoreName(draft.storeName);
        setStoreSlug(draft.storeSlug);
        setStoreCity(draft.storeCity);
        setStoreState(draft.storeState);
      }
    } catch {
      // Ignore storage access errors
    }

    try {
      const tenants = await apiClient<Array<{ tenantId: string; tenantStatus: string }>>('/onboarding/user-tenants');
      if (!isCurrent()) return;
      if (Array.isArray(tenants) && tenants.some((t) => t.tenantStatus === 'active')) {
        completedRef.current = true;
        setAuthState('redirecting');
        clearForeignOnboardingDrafts(null);
        router.replace('/dashboard');
        return;
      }
    } catch {
      if (isCurrent()) {
        setAuthState('error');
        setError('Não foi possível verificar suas empresas no momento. Tente novamente antes de continuar.');
      }
      return;
    }

    if (isCurrent()) {
      setAuthState('ready');
    }
  }, [resetInMemoryFields, router]);

  React.useEffect(() => {
    setIsHydrated(true);
    const initialEpoch = ++sessionEpochRef.current;
    const supabase = getSupabaseBrowserClient();
    const authSub = supabase?.auth.onAuthStateChange((event, session) => {
      const nextUserId = session?.user?.id ?? null;
      if (event === 'SIGNED_OUT') {
        sessionEpochRef.current += 1;
        activeUserRef.current = null;
        latestSignedInUserRef.current = null;
        setDraftUserId(null);
        setAuthState('unauthenticated');
        clearForeignOnboardingDrafts(null);
        resetInMemoryFields();
        router.replace('/login?next=/onboarding');
        return;
      }
      if (
        (event === 'SIGNED_IN' || event === 'USER_UPDATED' || event === 'TOKEN_REFRESHED') &&
        nextUserId
      ) {
        const knownUserId = activeUserRef.current ?? latestSignedInUserRef.current;
        latestSignedInUserRef.current = nextUserId;
        if (knownUserId !== null && nextUserId !== knownUserId) {
          const nextEpoch = ++sessionEpochRef.current;
          setAuthState('checking');
          resetInMemoryFields();
          clearForeignOnboardingDrafts(nextUserId);
          void resolveAndVerifyIdentity(nextEpoch);
        }
      }
    });

    const recheckIdentityOnFocus = async () => {
      if (document.hidden || !supabase || completedRef.current) return;
      const userRes = await supabase.auth.getUser().catch(() => null);
      const nextUserId = userRes?.data?.user?.id ?? null;
      const knownUserId = activeUserRef.current ?? latestSignedInUserRef.current;
      if (!nextUserId) {
        if (knownUserId !== null) {
          sessionEpochRef.current += 1;
          activeUserRef.current = null;
          latestSignedInUserRef.current = null;
          setDraftUserId(null);
          setAuthState('unauthenticated');
          clearForeignOnboardingDrafts(null);
          resetInMemoryFields();
          router.replace('/login?next=/onboarding');
        }
        return;
      }
      if (knownUserId !== null && nextUserId !== knownUserId) {
        latestSignedInUserRef.current = nextUserId;
        const nextEpoch = ++sessionEpochRef.current;
        setAuthState('checking');
        resetInMemoryFields();
        clearForeignOnboardingDrafts(nextUserId);
        void resolveAndVerifyIdentity(nextEpoch);
      } else if (knownUserId === null) {
        latestSignedInUserRef.current = nextUserId;
      }
    };
    const onFocusOrVisible = () => {
      void recheckIdentityOnFocus();
    };
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);

    void resolveAndVerifyIdentity(initialEpoch);
    return () => {
      sessionEpochRef.current += 1;
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
      authSub?.data.subscription.unsubscribe();
    };
  }, [resetInMemoryFields, resolveAndVerifyIdentity, router]);

  React.useEffect(() => {
    if (!isHydrated || !draftUserId || authState !== 'ready' || completedRef.current) return;
    try {
      sessionStorage.setItem(
        `${ONBOARDING_DRAFT_PREFIX}:${draftUserId}`,
        JSON.stringify({
          step,
          tenantName,
          tenantSlug,
          storeName,
          storeSlug,
          storeCity,
          storeState,
        }),
      );
    } catch {
      // Ignore storage quota errors
    }
  }, [isHydrated, draftUserId, authState, step, tenantName, tenantSlug, storeName, storeSlug, storeCity, storeState]);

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
    if (!isHydrated || isLoading || authState !== 'ready' || !draftUserId) return;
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
    if (!isHydrated || isLoading || authState !== 'ready' || !draftUserId) return;
    const submitEpoch = sessionEpochRef.current;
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
      if (submitEpoch !== sessionEpochRef.current) return;

      // Salva contexto ativo resolvido
      completedRef.current = true;
      localStorage.setItem('saas_tenant_id', response.tenant.id);
      localStorage.setItem('saas_tenant_name', response.tenant.name);
      localStorage.setItem('saas_tenant_slug', response.tenant.slug);
      localStorage.setItem('saas_store_id', response.store.id);
      localStorage.setItem('saas_store_name', response.store.name);
      localStorage.setItem('saas_store_slug', response.store.slug);
      clearForeignOnboardingDrafts(null);

      router.push('/dashboard');
    } catch (err: any) {
      if (submitEpoch === sessionEpochRef.current) {
        setError(err.message || 'Falha ao concluir onboarding');
      }
    } finally {
      if (submitEpoch === sessionEpochRef.current) {
        setIsLoading(false);
      }
    }
  };

  return (
    <div className="min-h-dvh flex flex-col justify-center items-center p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] bg-background">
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
          <div role="alert" className="p-3.5 rounded-xl bg-destructive/10 border border-destructive/20 text-destructive text-sm flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-2.5">
              <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
            {authState === 'error' && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setError(null);
                  setAuthState('checking');
                  void resolveAndVerifyIdentity(++sessionEpochRef.current);
                }}
              >
                Tentar novamente
              </Button>
            )}
          </div>
        )}

        <Card className="border-border shadow-xl">
          <CardContent className="pt-6">
            {step === 1 ? (
              <form onSubmit={handleNextStep} data-hydrated={isHydrated ? 'true' : 'false'} data-draft-ready={authState === 'ready' && draftUserId ? 'true' : 'false'} className="space-y-4">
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

                <Button type="submit" variant="primary" className="w-full mt-4 gap-2" disabled={!isHydrated || authState !== 'ready' || isLoading}>
                  Próximo: Cadastrar Loja
                  <ArrowRight className="h-4 w-4" />
                </Button>
              </form>
            ) : (
              <form onSubmit={handleFinalSubmit} data-hydrated={isHydrated ? 'true' : 'false'} data-draft-ready={authState === 'ready' && draftUserId ? 'true' : 'false'} className="space-y-4">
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

                <div className="flex flex-col-reverse gap-2.5 pt-4 border-t border-border sm:flex-row sm:items-center sm:gap-3">
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11 sm:min-h-10"
                    onClick={() => setStep(1)}
                    disabled={isLoading}
                  >
                    Voltar
                  </Button>
                  <Button
                    type="submit"
                    variant="primary"
                    className="min-h-11 flex-1 sm:min-h-10"
                    isLoading={isLoading}
                    disabled={!isHydrated || authState !== 'ready' || isLoading}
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
