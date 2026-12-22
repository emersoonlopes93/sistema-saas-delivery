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

const INITIAL_SETUP = { delivery: false, pickup: true, cash: true, card: true, pix: true, days: [1,2,3,4,5,6], opening: '18:00', closing: '23:00', neighborhood: '', feeCents: 0 };
type Setup = typeof INITIAL_SETUP;
type OnboardingDraft = {
  step: 1 | 2 | 3;
  setup?: Setup;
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
    if (d.step !== 1 && d.step !== 2 && d.step !== 3) return null;
    const str = (key: string, max = 120) =>
      typeof d[key] === 'string' ? (d[key] as string).slice(0, max) : '';
    return {
      step: d.step,
      setup: d.setup && typeof d.setup === 'object' ? { ...INITIAL_SETUP, ...d.setup } as Setup : undefined,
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
  const [step, setStep] = React.useState<1 | 2 | 3>(1);
  const [isLoading, setIsLoading] = React.useState(false);
  const [isHydrated, setIsHydrated] = React.useState(false);
  const [authState, setAuthState] = React.useState<'checking' | 'ready' | 'error' | 'redirecting' | 'unauthenticated'>('checking');
  const [draftUserId, setDraftUserId] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [saveNotice, setSaveNotice] = React.useState<string | null>(null);
  const [hasDraftConflict, setHasDraftConflict] = React.useState(false);
  const [savingDraft, setSavingDraft] = React.useState(false);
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
  const [street, setStreet] = React.useState('');
  const [number, setNumber] = React.useState('');
  const [zipCode, setZipCode] = React.useState('');
  const [cepNotice, setCepNotice] = React.useState<string | null>(null);
  const [storeNeighborhood, setStoreNeighborhood] = React.useState('');
  const [setup, setSetup] = React.useState<Setup>(INITIAL_SETUP);
  const [feeText, setFeeText] = React.useState('0,00');
  const lastCepLookedUpRef = React.useRef('');
  const savedSnapshot = React.useRef('');
  const draftRevision = React.useRef<string | null>(null);
  const draftConflict = React.useRef(false);
  const savingRef = React.useRef(false);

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
    setStreet(''); setNumber(''); setZipCode(''); setCepNotice(null); setStoreNeighborhood('');
    setSetup(INITIAL_SETUP); setFeeText('0,00'); lastCepLookedUpRef.current = ''; savedSnapshot.current = ''; savingRef.current = false; draftRevision.current = null; draftConflict.current = false;
    setHasDraftConflict(false);
    setSavingDraft(false); setSaveNotice(null);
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
        const nextSetup = draft.setup ?? INITIAL_SETUP;
        setStep(draft.step === 3 ? 2 : draft.step);
        setSetup(nextSetup);
        setFeeText((nextSetup.feeCents / 100).toFixed(2).replace('.', ','));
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

    // The server revision wins over a stale session; local data is a fallback only.
    try {
      {
        const remote = await apiClient<{ draft: unknown; updatedAt: string | null }>('/onboarding/draft');
        if (isCurrent()) draftRevision.current = remote.updatedAt;
        const draft = remote.draft ? parseOnboardingDraft(JSON.stringify(remote.draft)) : null;
        if (draft && isCurrent()) {
          const nextSetup = draft.setup ?? INITIAL_SETUP;
          setStep(draft.step === 3 ? 2 : draft.step);
          setSetup(nextSetup);
          setFeeText((nextSetup.feeCents / 100).toFixed(2).replace('.', ','));
          setTenantName(draft.tenantName);
          setTenantSlug(draft.tenantSlug);
          setStoreName(draft.storeName);
          setStoreSlug(draft.storeSlug);
          setStoreCity(draft.storeCity);
          setStoreState(draft.storeState);
          setSaveNotice('Sua configuração salva foi recuperada. Por segurança, preencha novamente telefone, endereço completo e documento (se desejar).');
        }
      }
    } catch {
      if (isCurrent()) setSaveNotice('Não foi possível recuperar uma configuração salva. Você pode continuar nesta sessão.');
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
          storeState, setup,
        }),
      );
    } catch {
      // Ignore storage quota errors
    }
  }, [isHydrated, draftUserId, authState, step, tenantName, tenantSlug, storeName, storeSlug, storeCity, storeState, setup]);

  const saveDraft = async () => {
    if (!draftUserId || savingRef.current || draftConflict.current || authState !== 'ready' || completedRef.current) return;
    const snapshot = JSON.stringify({step, tenantName, tenantSlug, storeName, storeSlug, storeCity, storeState,
      ...((setup.pickup || setup.delivery) && (setup.cash || setup.card || setup.pix) && setup.days.length && setup.opening && setup.closing && setup.opening !== setup.closing && (!setup.delivery || setup.neighborhood.trim().length >= 2) ? {setup} : {})});
    if (savedSnapshot.current === snapshot) return;
    savingRef.current = true;
    const epoch = sessionEpochRef.current;
    setSavingDraft(true);
    setSaveNotice(null);
    try {
      const session = await getSupabaseBrowserClient()?.auth.getSession();
      const identity = session?.data.session;
      if (identity?.user.id !== draftUserId || epoch !== sessionEpochRef.current) return;
      const response = await apiClient<{ updatedAt: string }>('/onboarding/draft', { method: 'PUT', body: JSON.stringify({...JSON.parse(snapshot), expectedUpdatedAt: draftRevision.current}), token: identity.access_token });
      if (epoch === sessionEpochRef.current) { savedSnapshot.current = snapshot; draftRevision.current = response.updatedAt; }
      if (epoch === sessionEpochRef.current) setSaveNotice('Configuração salva. Você pode continuar em outro dispositivo usando sua conta. Telefone, documento e endereço completo não são salvos no rascunho.');
    } catch (err) {
      if (epoch === sessionEpochRef.current) {
        if ((err as {status?:number}).status === 409) {
          draftConflict.current = true;
          setHasDraftConflict(true);
          setSaveNotice('Sua configuração mudou em outro dispositivo. Recarregue para recuperar a versão salva.');
        } else setSaveNotice('Não foi possível salvar agora. Tente novamente antes de sair desta página.');
      }
    } finally {
      if (epoch === sessionEpochRef.current) { setSavingDraft(false); savingRef.current = false; }
    }
  };

  React.useEffect(() => {
    if (authState !== 'ready' || !tenantName.trim() || isLoading) return;
    const timer = window.setTimeout(() => { void saveDraft(); }, 1200);
    return () => window.clearTimeout(timer);
  }, [authState, step, tenantName, tenantSlug, storeName, storeSlug, storeCity, storeState, setup, isLoading]);

  React.useEffect(() => {
    const cleanCep = zipCode.replace(/\D/g, '');
    if (cleanCep.length !== 8 || cleanCep === lastCepLookedUpRef.current || authState !== 'ready') return;
    lastCepLookedUpRef.current = cleanCep;
    const controller = new AbortController();
    setCepNotice('Buscando endereço pelo CEP…');
    apiClient<{ street?: string; neighborhood?: string; city?: string; state?: string }>(`/onboarding/cep/${cleanCep}`, {
      signal: controller.signal,
    })
      .then((res) => {
        if (controller.signal.aborted) return;
        if (res.street) setStreet(res.street);
        if (res.neighborhood) setStoreNeighborhood(res.neighborhood);
        if (res.city) setStoreCity(res.city);
        if (res.state) setStoreState(res.state);
        setCepNotice('Endereço preenchido pelo CEP. Confira os dados e informe o número.');
      })
      .catch(() => {
        if (!controller.signal.aborted) setCepNotice(null);
      });
    return () => controller.abort();
  }, [zipCode, authState]);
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
    if (draftConflict.current) { setError('Recarregue a configuração mais recente antes de criar a loja.'); return; }
    if (!(setup.delivery || setup.pickup) || !(setup.cash || setup.card || setup.pix) || !setup.days.length || !setup.opening || !setup.closing || setup.opening === setup.closing || (setup.delivery && setup.neighborhood.trim().length < 2)) {
      setError('Revise os dias, horários, formas de receber pedidos e pagamentos.'); return;
    }
    const submitEpoch = sessionEpochRef.current;
    setIsLoading(true);
    setError(null);

    try {
      const session = await getSupabaseBrowserClient()?.auth.getSession();
      const identity = session?.data.session;
      if (identity?.user.id !== draftUserId || submitEpoch !== sessionEpochRef.current) return;
      const payload = {
        setup,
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
            street: street.trim(), number: number.trim(), zipCode: zipCode.replace(/\D/g, ''), neighborhood: storeNeighborhood.trim(),
            city: storeCity.trim(),
            state: storeState.trim().toUpperCase().slice(0, 2),
          },
        },
      };

      const response: any = await apiClient('/onboarding', {
        method: 'POST', token: identity.access_token,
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
            Vamos configurar sua loja
          </h2>
          <p className="text-sm text-muted-foreground mt-1">
            Etapa {step} de 3 &bull; Você poderá alterar esses dados depois
          </p>

          <p className="mt-3 max-w-sm text-xs text-muted-foreground">Configure o essencial para começar. Você poderá ajustar os detalhes e cadastrar seu cardápio no painel.</p>

          {/* Stepper Indicator */}
          <div className="flex flex-wrap justify-center items-center gap-2 mt-4" aria-label={`Etapa ${step} de 3`}>
            <Badge variant={step === 1 ? 'default' : 'success'} className="gap-1.5 px-3 py-1">
              {step > 1 ? <CheckCircle2 className="h-3.5 w-3.5" /> : null}
              1. Seu negócio
            </Badge>
            <div className="h-0.5 w-8 bg-border" />
            <Badge variant={step === 2 ? 'default' : step > 2 ? 'success' : 'secondary'} className="gap-1.5 px-3 py-1">
              {step > 2 ? <CheckCircle2 className="h-3.5 w-3.5" /> : null}
              2. Sua loja
            </Badge>
            <div className="h-0.5 w-8 bg-border" />
            <Badge variant={step === 3 ? 'default' : 'secondary'} className="px-3 py-1">
              3. Operação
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

        {saveNotice && (
          <div role="status" className="rounded-lg border border-border bg-card p-3 text-sm flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <span>{saveNotice}</span>
            {hasDraftConflict && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  draftConflict.current = false;
                  setHasDraftConflict(false);
                  setError(null);
                  setSaveNotice(null);
                  setAuthState('checking');
                  void resolveAndVerifyIdentity(++sessionEpochRef.current);
                }}
              >
                Recarregar versão salva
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
                  <span>Conte sobre seu negócio</span>
                </div>

                <div>
                  <Label htmlFor="tenantName" required>
                    Nome do negócio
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
                    Endereço do seu negócio no link
                  </Label>
                  <Input
                    id="tenantSlug"
                    required
                    placeholder="pizzaria-forno-nobre"
                    value={tenantSlug}
                    onChange={(e) => setTenantSlug(slugify(e.target.value))}
                  />
                  <p className="text-xs text-muted-foreground mt-1">
                    Usaremos este nome no link do seu cardápio. Escolha algo simples e fácil de lembrar.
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

                <Button type="submit" variant="primary" className="w-full mt-4 gap-2" disabled={!isHydrated || authState !== 'ready' || isLoading || savingDraft}>
                  Continuar
                  <ArrowRight className="h-4 w-4" />
                </Button>
              </form>
            ) : step === 2 ? (
              <form onSubmit={(e) => { e.preventDefault(); setError(null); setStep(3); }} data-hydrated={isHydrated ? 'true' : 'false'} data-draft-ready={authState === 'ready' && draftUserId ? 'true' : 'false'} className="space-y-4">
                <div className="flex items-center gap-2 pb-2 border-b border-border text-foreground font-semibold">
                  <Store className="h-5 w-5 text-primary" />
                  <span>Dados da sua loja</span>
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

                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <Label htmlFor="cep" required>CEP</Label>
                    <Input id="cep" inputMode="numeric" required pattern="[0-9]{5}-?[0-9]{3}" value={zipCode} onChange={e=>setZipCode(e.target.value)} placeholder="00000-000" />
                    {cepNotice && <p className="mt-1 text-xs text-muted-foreground">{cepNotice}</p>}
                  </div>
                  <div><Label htmlFor="street" required>Rua</Label><Input id="street" required value={street} onChange={e=>setStreet(e.target.value)} /></div>
                  <div><Label htmlFor="number" required>Número</Label><Input id="number" required value={number} onChange={e=>setNumber(e.target.value)} /></div>
                  <div><Label htmlFor="neighborhood" required>Bairro</Label><Input id="neighborhood" required value={storeNeighborhood} onChange={e=>setStoreNeighborhood(e.target.value)} /></div>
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
                    disabled={!isHydrated || authState !== 'ready' || isLoading || savingDraft}
                  >
                    Continuar
                  </Button>
                </div>
              </form>
            ) : (
              <form onSubmit={handleFinalSubmit} data-hydrated={isHydrated ? 'true' : 'false'} data-draft-ready={authState === 'ready' && draftUserId ? 'true' : 'false'} className="space-y-5">
                <fieldset className="space-y-3"><legend className="font-semibold mb-2">Quando sua loja abre?</legend>
                  <div className="flex flex-wrap gap-2">{['Dom','Seg','Ter','Qua','Qui','Sex','Sáb'].map((day,i)=><label key={day} className="flex items-center gap-2 rounded-lg border border-border px-3 min-h-11 text-sm"><input type="checkbox" checked={setup.days.includes(i)} onChange={e=>setSetup(v=>({...v,days:e.target.checked?[...v.days,i]:v.days.filter(d=>d!==i)}))} />{day}</label>)}</div>
                  <div className="grid grid-cols-2 gap-3"><div><Label htmlFor="open">Abre às</Label><Input id="open" type="time" required value={setup.opening} onChange={e=>setSetup(v=>({...v,opening:e.target.value}))}/></div><div><Label htmlFor="close">Fecha às</Label><Input id="close" type="time" required value={setup.closing} onChange={e=>setSetup(v=>({...v,closing:e.target.value}))}/></div></div>
                  {setup.opening && setup.closing && setup.closing < setup.opening && (
                    <p className="text-xs font-medium text-primary">
                      Turno atravessa a meia-noite: abre às {setup.opening} e fecha às {setup.closing} do dia seguinte.
                    </p>
                  )}
                  <p className="text-xs text-muted-foreground">Você pode personalizar os horários de cada dia no painel.</p>
                </fieldset>
                <fieldset className="space-y-2 border-t border-border pt-3"><legend className="font-semibold">Como recebe pedidos?</legend>
                  {([['pickup','Retirada na loja'],['delivery','Entregas por bairro']] as const).map(([key,label])=><label key={key} className="flex items-center gap-2 min-h-11"><input type="checkbox" checked={setup[key]} onChange={e=>setSetup(v=>({...v,[key]:e.target.checked}))}/>{label}</label>)}
                  {setup.delivery && <div className="grid gap-3 sm:grid-cols-2"><div><Label htmlFor="deliveryNeighborhood" required>Primeiro bairro atendido</Label><Input id="deliveryNeighborhood" required maxLength={100} value={setup.neighborhood} onChange={e=>setSetup(v=>({...v,neighborhood:e.target.value}))}/></div><div><Label htmlFor="fee" required>Taxa de entrega (R$)</Label><Input id="fee" type="text" inputMode="decimal" required placeholder="0,00" value={feeText} onChange={e=>{const raw=e.target.value.replace(/[^\d.,]/g,'');setFeeText(raw);const parsed=Number(raw.replace(',','.'));setSetup(v=>({...v,feeCents:Number.isFinite(parsed)&&parsed>=0?Math.min(100000000,Math.round(parsed*100)):0}));}} onBlur={()=>setFeeText((setup.feeCents/100).toFixed(2).replace('.',','))}/></div><p className="text-xs text-muted-foreground sm:col-span-2">Adicione outros bairros ou configure entregas por distância no painel.</p></div>}
                </fieldset>
                <fieldset className="space-y-2 border-t border-border pt-3"><legend className="font-semibold">Como seus clientes pagam?</legend>
                  {([['cash','Dinheiro'],['card','Cartão na entrega ou retirada'],['pix','Pix no recebimento']] as const).map(([key,label])=><label key={key} className="flex items-center gap-2 min-h-11"><input type="checkbox" checked={setup[key]} onChange={e=>setSetup(v=>({...v,[key]:e.target.checked}))}/>{label}</label>)}
                  <p className="text-xs text-muted-foreground">Pagamentos online podem ser configurados posteriormente.</p>
                </fieldset>
                <div className="flex flex-col-reverse gap-2 sm:flex-row"><Button type="button" variant="outline" disabled={isLoading} onClick={()=>setStep(2)}>Voltar</Button><Button type="submit" variant="primary" className="flex-1 min-h-11" isLoading={isLoading} disabled={savingDraft || authState!=='ready' || isLoading}>Criar loja e acessar painel</Button></div>
              </form>
            )}
          </CardContent>
        </Card>
        <div className="text-center">
          <button type="button" onClick={() => void saveDraft()} disabled={savingDraft || isLoading || authState !== 'ready'} className="min-h-11 rounded-md px-3 text-sm font-semibold text-primary underline underline-offset-4 disabled:opacity-50">
            {savingDraft ? 'Salvando…' : 'Salvar para continuar depois'}
          </button>
        </div>
      </div>
    </div>
  );
}
