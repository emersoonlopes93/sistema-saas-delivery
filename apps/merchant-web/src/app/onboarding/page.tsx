'use client';

import * as React from 'react';
import dynamic from 'next/dynamic';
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
import { Utensils, Building2, Store, ArrowRight, CheckCircle2, AlertCircle, Plus, Trash2, Search, MapPin, Loader2, XCircle } from 'lucide-react';
import { slugify } from '@saas/utils';
import {
  buildStorefrontHostPrefix,
  sanitizeStorePublicSlugDraft,
  suggestStorePublicSlug,
  validateStorePublicSlug,
  type DeliveryAddressSuggestion,
  type StorePublicSlugAvailabilityResponse,
} from '@saas/contracts';
import { apiClient } from '@/lib/api-client';
import { getSupabaseBrowserClient } from '@/lib/supabase';
import type { StoreCoordinates } from './store-pin-map';

const StorePinMap = dynamic(
  () => import('./store-pin-map').then((m) => m.StorePinMap),
  { ssr: false, loading: () => <div className="h-56 rounded-xl border border-border bg-muted/30 animate-pulse" /> },
);

const ONBOARDING_DRAFT_PREFIX = 'pedehub_onboarding_draft_v1';

type ShiftDraft = { opening: string; closing: string };
type DistanceBandDraft = { minKmText: string; maxKmText: string; feeText: string; minDistanceMeters: number; maxDistanceMeters: number; feeCents: number };
type DeliveryMode = 'neighborhood' | 'distance_band';

type Setup = {
  delivery: boolean;
  pickup: boolean;
  cash: boolean;
  card: boolean;
  pix: boolean;
  days: number[];
  opening: string;
  closing: string;
  shifts: ShiftDraft[];
  deliveryMode: DeliveryMode;
  neighborhood: string;
  feeCents: number;
  distanceBands: Array<{ minDistanceMeters: number; maxDistanceMeters: number; feeCents: number }>;
};

const INITIAL_BANDS: DistanceBandDraft[] = [
  { minKmText: '0', maxKmText: '3', feeText: '5,00', minDistanceMeters: 0, maxDistanceMeters: 3000, feeCents: 500 },
];

const INITIAL_SETUP: Setup = {
  delivery: false,
  pickup: true,
  cash: true,
  card: true,
  pix: true,
  days: [1, 2, 3, 4, 5, 6],
  opening: '18:00',
  closing: '23:00',
  shifts: [{ opening: '18:00', closing: '23:00' }],
  deliveryMode: 'neighborhood',
  neighborhood: '',
  feeCents: 0,
  distanceBands: INITIAL_BANDS.map(({ minDistanceMeters, maxDistanceMeters, feeCents }) => ({ minDistanceMeters, maxDistanceMeters, feeCents })),
};

type OnboardingDraft = {
  step: 1 | 2 | 3;
  setup?: Setup;
  tenantName: string;
  tenantSlug: string;
  storeName: string;
  storeSlug: string;
  publicSlug?: string;
  storeCity: string;
  storeState: string;
};

function kmToText(meters: number): string {
  return String(Number((meters / 1000).toFixed(2))).replace('.', ',');
}

function centsToText(cents: number): string {
  return (cents / 100).toFixed(2).replace('.', ',');
}

function parseKmToMeters(raw: string): number {
  const n = Number(raw.replace(',', '.'));
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(100_000, Math.round(n * 1000));
}

function parseBrlToCents(raw: string): number {
  const n = Number(raw.replace(',', '.'));
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(100_000_000, Math.round(n * 100));
}

function toBandDrafts(bands?: Array<{ minDistanceMeters: number; maxDistanceMeters: number; feeCents: number }>): DistanceBandDraft[] {
  if (!Array.isArray(bands) || bands.length === 0) return INITIAL_BANDS.map((b) => ({ ...b }));
  return bands.slice(0, 5).map((b) => ({
    minKmText: kmToText(b.minDistanceMeters),
    maxKmText: kmToText(b.maxDistanceMeters),
    feeText: centsToText(b.feeCents),
    minDistanceMeters: b.minDistanceMeters,
    maxDistanceMeters: b.maxDistanceMeters,
    feeCents: b.feeCents,
  }));
}

function hasShiftOverlap(days: number[], shifts: ShiftDraft[]): boolean {
  const toMin = (hhmm: string) => {
    const [h = 0, m = 0] = hhmm.split(':').map(Number);
    return h * 60 + m;
  };
  const intervals: Array<[number, number]> = [];
  for (const day of [...new Set(days)]) {
    for (const s of shifts) {
      const o = toMin(s.opening);
      const c = toMin(s.closing);
      const start = day * 1440 + o;
      const end = day * 1440 + (c < o ? 1440 : 0) + c;
      intervals.push([start, end]);
      if (end > 7 * 1440) intervals.push([0, end - 7 * 1440]);
    }
  }
  intervals.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < intervals.length; i += 1) {
    if (intervals[i]![0] < intervals[i - 1]![1]) return true;
  }
  return false;
}

function hasBandOverlap(bands: Array<{ minDistanceMeters: number; maxDistanceMeters: number }>): boolean {
  const sorted = [...bands].sort((a, b) => a.minDistanceMeters - b.minDistanceMeters);
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i]!.minDistanceMeters < sorted[i - 1]!.maxDistanceMeters) return true;
  }
  return false;
}

function parseOnboardingDraft(raw: string): OnboardingDraft | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const d = parsed as Record<string, unknown>;
    if (d.step !== 1 && d.step !== 2 && d.step !== 3) return null;
    const str = (key: string, max = 120) =>
      typeof d[key] === 'string' ? (d[key] as string).slice(0, max) : '';
    let parsedSetup: Setup | undefined;
    if (d.setup && typeof d.setup === 'object' && !Array.isArray(d.setup)) {
      const rawSetup = d.setup as Partial<Setup>;
      const opening = typeof rawSetup.opening === 'string' ? rawSetup.opening : INITIAL_SETUP.opening;
      const closing = typeof rawSetup.closing === 'string' ? rawSetup.closing : INITIAL_SETUP.closing;
      const shifts = Array.isArray(rawSetup.shifts) && rawSetup.shifts.length > 0
        ? rawSetup.shifts.slice(0, 4)
        : [{ opening, closing }];
      parsedSetup = {
        ...INITIAL_SETUP,
        ...rawSetup,
        opening: shifts[0]?.opening ?? opening,
        closing: shifts[0]?.closing ?? closing,
        shifts,
        deliveryMode: rawSetup.deliveryMode === 'distance_band' ? 'distance_band' : 'neighborhood',
        distanceBands: Array.isArray(rawSetup.distanceBands) && rawSetup.distanceBands.length > 0
          ? rawSetup.distanceBands.slice(0, 5)
          : INITIAL_SETUP.distanceBands,
      };
    }
    return {
      step: d.step,
      setup: parsedSetup,
      tenantName: str('tenantName'),
      tenantSlug: str('tenantSlug'),
      storeName: str('storeName'),
      storeSlug: str('storeSlug'),
      publicSlug: typeof d.publicSlug === 'string' ? str('publicSlug', 40) : undefined,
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

  // Store public short link state (optional inside Step 1)
  const [publicSlug, setPublicSlug] = React.useState('');
  const [publicSlugEdited, setPublicSlugEdited] = React.useState(false);
  const [publicSlugAvailability, setPublicSlugAvailability] =
    React.useState<StorePublicSlugAvailabilityResponse | null>(null);
  const [checkingPublicSlug, setCheckingPublicSlug] = React.useState(false);
  const storefrontHostPrefix = React.useMemo(
    () =>
      buildStorefrontHostPrefix(
        process.env.NEXT_PUBLIC_STOREFRONT_URL || 'https://cardapio.pedehub.com',
      ),
    [],
  );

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
  const [storeCoordinates, setStoreCoordinates] = React.useState<StoreCoordinates | null>(null);
  const [geocodingMap, setGeocodingMap] = React.useState(false);
  const userDraggedPinRef = React.useRef(false);
  const lastGeocodedKeyRef = React.useRef('');
  const geocodeAbortRef = React.useRef<AbortController | null>(null);

  // Address autocomplete state
  const [addressQuery, setAddressQuery] = React.useState('');
  const [suggestions, setSuggestions] = React.useState<DeliveryAddressSuggestion[]>([]);
  const [searchingAddress, setSearchingAddress] = React.useState(false);
  const [autocompleteOpen, setAutocompleteOpen] = React.useState(false);

  // Operational setup state
  const [setup, setSetup] = React.useState<Setup>(INITIAL_SETUP);
  const [feeText, setFeeText] = React.useState('0,00');
  const [bandDrafts, setBandDrafts] = React.useState<DistanceBandDraft[]>(() => INITIAL_BANDS.map((b) => ({ ...b })));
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
    setPublicSlug('');
    setPublicSlugEdited(false);
    setPublicSlugAvailability(null);
    setCheckingPublicSlug(false);
    setStoreName('');
    setStoreSlug('');
    setStorePhone('');
    setStoreCity('');
    setStoreState('');
    setStreet(''); setNumber(''); setZipCode(''); setCepNotice(null); setStoreNeighborhood('');
    setStoreCoordinates(null); setGeocodingMap(false);
    userDraggedPinRef.current = false; lastGeocodedKeyRef.current = '';
    geocodeAbortRef.current?.abort(); geocodeAbortRef.current = null;
    setAddressQuery(''); setSuggestions([]); setAutocompleteOpen(false);
    setSetup(INITIAL_SETUP); setFeeText('0,00'); setBandDrafts(INITIAL_BANDS.map((b) => ({ ...b })));
    lastCepLookedUpRef.current = ''; savedSnapshot.current = ''; savingRef.current = false; draftRevision.current = null; draftConflict.current = false;
    setHasDraftConflict(false);
    setSavingDraft(false); setSaveNotice(null);
    setError(null);
  }, []);

  const triggerGeocode = React.useCallback(async (addr: {
    street?: string;
    number?: string;
    neighborhood?: string;
    city?: string;
    state?: string;
    zipCode?: string;
  }) => {
    geocodeAbortRef.current?.abort();
    const controller = new AbortController();
    geocodeAbortRef.current = controller;
    setGeocodingMap(true);
    try {
      const res = await apiClient<{ status: string; coordinates?: StoreCoordinates | null }>('/onboarding/address-geocode', {
        method: 'POST',
        body: JSON.stringify(addr),
        signal: controller.signal,
      });
      if (!controller.signal.aborted && res.status === 'resolved' && res.coordinates) {
        setStoreCoordinates(res.coordinates);
      }
    } catch {
      // Non-fatal: user can still click/drag on map or proceed with neighborhood delivery
    } finally {
      if (!controller.signal.aborted) setGeocodingMap(false);
    }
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

    const applyDraft = (draft: OnboardingDraft) => {
      const nextSetup = draft.setup ?? INITIAL_SETUP;
      setStep(draft.step === 3 ? 2 : draft.step);
      setSetup(nextSetup);
      setFeeText(centsToText(nextSetup.feeCents));
      setBandDrafts(toBandDrafts(nextSetup.distanceBands));
      setTenantName(draft.tenantName);
      setTenantSlug(draft.tenantSlug);
      setStoreName(draft.storeName);
      setStoreSlug(draft.storeSlug);
      setPublicSlug(draft.publicSlug ?? (draft.tenantName ? suggestStorePublicSlug(draft.tenantName) : ''));
      setPublicSlugEdited(draft.publicSlug !== undefined);
      setStoreCity(draft.storeCity);
      setStoreState(draft.storeState);
    };

    try {
      const raw = sessionStorage.getItem(`${ONBOARDING_DRAFT_PREFIX}:${userId}`);
      const draft = raw ? parseOnboardingDraft(raw) : null;
      if (draft && isCurrent()) {
        applyDraft(draft);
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
      const remote = await apiClient<{ draft: unknown; updatedAt: string | null }>('/onboarding/draft');
      if (isCurrent()) draftRevision.current = remote.updatedAt;
      const draft = remote.draft ? parseOnboardingDraft(JSON.stringify(remote.draft)) : null;
      if (draft && isCurrent()) {
        applyDraft(draft);
        setSaveNotice('Sua configuração salva foi recuperada. Por segurança, preencha novamente telefone, endereço completo e documento (se desejar).');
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
          ...(publicSlugEdited ? { publicSlug } : {}),
          storeCity,
          storeState,
          setup,
        }),
      );
    } catch {
      // Ignore storage quota errors
    }
  }, [isHydrated, draftUserId, authState, step, tenantName, tenantSlug, storeName, storeSlug, publicSlug, publicSlugEdited, storeCity, storeState, setup]);

  const buildValidSetupForPayload = React.useCallback((includeCoordinates: boolean) => {
    const effectiveShifts = setup.shifts.length > 0 ? setup.shifts : [{ opening: setup.opening, closing: setup.closing }];
    const shiftsValid =
      effectiveShifts.length >= 1 &&
      effectiveShifts.every((s) => s.opening && s.closing && s.opening !== s.closing) &&
      !hasShiftOverlap(setup.days, effectiveShifts);
    if (!(setup.pickup || setup.delivery) || !(setup.cash || setup.card || setup.pix) || !setup.days.length || !shiftsValid) {
      return null;
    }
    const base = {
      delivery: setup.delivery,
      pickup: setup.pickup,
      cash: setup.cash,
      card: setup.card,
      pix: setup.pix,
      days: setup.days,
      opening: effectiveShifts[0]!.opening,
      closing: effectiveShifts[0]!.closing,
      shifts: effectiveShifts,
      deliveryMode: setup.deliveryMode,
      neighborhood: setup.neighborhood.trim(),
      feeCents: setup.feeCents,
    };
    if (!setup.delivery) {
      return base;
    }
    if (setup.deliveryMode === 'distance_band') {
      const bands = setup.distanceBands;
      if (!bands.length || bands.some((b) => b.minDistanceMeters < 0 || b.maxDistanceMeters <= b.minDistanceMeters) || hasBandOverlap(bands)) {
        return null;
      }
      if (!includeCoordinates || !storeCoordinates) return null;
      return { ...base, distanceBands: bands, storeCoordinates };
    }
    if (base.neighborhood.length < 2) return null;
    return base;
  }, [setup, storeCoordinates]);

  const saveDraft = async () => {
    if (!draftUserId || savingRef.current || draftConflict.current || authState !== 'ready' || completedRef.current) return;
    const validSetup = buildValidSetupForPayload(false);
    const snapshot = JSON.stringify({
      step,
      tenantName,
      tenantSlug,
      storeName,
      storeSlug,
      ...(publicSlugEdited ? { publicSlug } : {}),
      storeCity,
      storeState,
      ...(validSetup ? { setup: validSetup } : {}),
    });
    if (savedSnapshot.current === snapshot) return;
    savingRef.current = true;
    const epoch = sessionEpochRef.current;
    setSavingDraft(true);
    setSaveNotice(null);
    try {
      const session = await getSupabaseBrowserClient()?.auth.getSession();
      const identity = session?.data.session;
      if (identity?.user.id !== draftUserId || epoch !== sessionEpochRef.current) return;
      const response = await apiClient<{ updatedAt: string }>('/onboarding/draft', {
        method: 'PUT',
        body: JSON.stringify({ ...JSON.parse(snapshot), expectedUpdatedAt: draftRevision.current }),
        token: identity.access_token,
      });
      if (epoch === sessionEpochRef.current) {
        savedSnapshot.current = snapshot;
        draftRevision.current = response.updatedAt;
        setSaveNotice('Configuração salva. Você pode continuar em outro dispositivo usando sua conta. Telefone, documento e endereço completo não são salvos no rascunho.');
      }
    } catch (err) {
      if (epoch === sessionEpochRef.current) {
        if ((err as { status?: number }).status === 409) {
          draftConflict.current = true;
          setHasDraftConflict(true);
          setSaveNotice('Sua configuração mudou em outro dispositivo. Recarregue para recuperar a versão salva.');
        } else {
          setSaveNotice('Não foi possível salvar agora. Tente novamente antes de sair desta página.');
        }
      }
    } finally {
      if (epoch === sessionEpochRef.current) {
        setSavingDraft(false);
        savingRef.current = false;
      }
    }
  };

  React.useEffect(() => {
    if (authState !== 'ready' || !tenantName.trim() || isLoading) return;
    const timer = window.setTimeout(() => { void saveDraft(); }, 1200);
    return () => window.clearTimeout(timer);
  }, [authState, step, tenantName, tenantSlug, storeName, storeSlug, publicSlug, publicSlugEdited, storeCity, storeState, setup, isLoading]);

  // CEP lookup + map pin centering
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
        const nextStreet = res.street || street;
        const nextNeighborhood = res.neighborhood || storeNeighborhood;
        const nextCity = res.city || storeCity;
        const nextState = res.state || storeState;
        if (res.street) setStreet(res.street);
        if (res.neighborhood) setStoreNeighborhood(res.neighborhood);
        if (res.city) setStoreCity(res.city);
        if (res.state) setStoreState(res.state);
        setCepNotice('Endereço preenchido pelo CEP. Confira os dados e informe o número.');
        userDraggedPinRef.current = false;
        const addrPayload = {
          street: nextStreet,
          number,
          neighborhood: nextNeighborhood,
          city: nextCity,
          state: nextState,
          zipCode: cleanCep,
        };
        lastGeocodedKeyRef.current = [cleanCep, nextStreet.trim(), number.trim(), nextNeighborhood.trim(), nextCity.trim(), nextState.trim().toUpperCase()].join('|');
        void triggerGeocode(addrPayload);
      })
      .catch(() => {
        if (!controller.signal.aborted) setCepNotice(null);
      });
    return () => controller.abort();
  }, [zipCode, authState, triggerGeocode]);

  // Re-geocode automatically when the house number or structured address changes
  React.useEffect(() => {
    if (step !== 2 || authState !== 'ready' || userDraggedPinRef.current) return;
    const cleanCep = zipCode.replace(/\D/g, '');
    const cleanStreet = street.trim();
    const cleanNumber = number.trim();
    const cleanNeighborhood = storeNeighborhood.trim();
    const cleanCity = storeCity.trim();
    const cleanState = storeState.trim().toUpperCase();
    if (!cleanNumber || !cleanStreet || !cleanCity || cleanState.length !== 2) return;
    const key = [cleanCep, cleanStreet, cleanNumber, cleanNeighborhood, cleanCity, cleanState].join('|');
    if (key === lastGeocodedKeyRef.current) return;
    const timer = window.setTimeout(() => {
      lastGeocodedKeyRef.current = key;
      void triggerGeocode({
        street: cleanStreet,
        number: cleanNumber,
        neighborhood: cleanNeighborhood,
        city: cleanCity,
        state: cleanState,
        zipCode: cleanCep.length === 8 ? cleanCep : undefined,
      });
    }, 600);
    return () => window.clearTimeout(timer);
  }, [step, authState, zipCode, street, number, storeNeighborhood, storeCity, storeState, triggerGeocode]);

  // Address autocomplete search
  React.useEffect(() => {
    const trimmed = addressQuery.trim();
    if (step !== 2 || authState !== 'ready' || trimmed.length < 3) {
      setSuggestions([]);
      setSearchingAddress(false);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setSearchingAddress(true);
      const params = new URLSearchParams({ q: trimmed });
      if (storeCity.trim()) params.set('city', storeCity.trim());
      if (storeState.trim().length === 2) params.set('state', storeState.trim().toUpperCase());
      apiClient<{ status: string; suggestions: DeliveryAddressSuggestion[] }>(`/onboarding/address-autocomplete?${params.toString()}`, {
        signal: controller.signal,
      })
        .then((res) => {
          if (controller.signal.aborted) return;
          setSuggestions(res.status === 'ok' && Array.isArray(res.suggestions) ? res.suggestions : []);
          setAutocompleteOpen(true);
        })
        .catch(() => {
          if (!controller.signal.aborted) setSuggestions([]);
        })
        .finally(() => {
          if (!controller.signal.aborted) setSearchingAddress(false);
        });
    }, 350);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [addressQuery, step, authState, storeCity, storeState]);

  const handleSelectSuggestion = (item: DeliveryAddressSuggestion) => {
    setAutocompleteOpen(false);
    setAddressQuery(item.label || '');
    const cleanZip = (item.zipCode || '').replace(/\D/g, '');
    if (cleanZip.length === 8) {
      lastCepLookedUpRef.current = cleanZip;
      setZipCode(`${cleanZip.slice(0, 5)}-${cleanZip.slice(5)}`);
    }
    if (item.street) setStreet(item.street);
    if (item.number) setNumber(item.number);
    if (item.neighborhood) setStoreNeighborhood(item.neighborhood);
    if (item.city) setStoreCity(item.city);
    if (item.state) setStoreState(item.state.toUpperCase().slice(0, 2));
    setCepNotice('Endereço preenchido pela busca. Confira o número e ajuste o pino no mapa se necessário.');
    userDraggedPinRef.current = false;
    const nextStreet = item.street || street;
    const nextNumber = item.number || number;
    const nextNeighborhood = item.neighborhood || storeNeighborhood;
    const nextCity = item.city || storeCity;
    const nextState = (item.state || storeState).toUpperCase().slice(0, 2);
    const nextZip = cleanZip || zipCode.replace(/\D/g, '');
    lastGeocodedKeyRef.current = [nextZip, nextStreet.trim(), nextNumber.trim(), nextNeighborhood.trim(), nextCity.trim(), nextState].join('|');
    void triggerGeocode({
      street: nextStreet,
      number: nextNumber,
      neighborhood: nextNeighborhood,
      city: nextCity,
      state: nextState,
      zipCode: nextZip,
    });
  };

  // Auto-generate slugs
  const handleTenantNameChange = (val: string) => {
    setTenantName(val);
    const nextSlug = slugify(val);
    setTenantSlug(nextSlug);
    if (!publicSlugEdited) {
      setPublicSlug(val.trim() ? suggestStorePublicSlug(val) : '');
    }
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

  const updateShifts = (nextShifts: ShiftDraft[]) => {
    setSetup((prev) => ({
      ...prev,
      shifts: nextShifts,
      opening: nextShifts[0]?.opening ?? prev.opening,
      closing: nextShifts[0]?.closing ?? prev.closing,
    }));
  };

  const handleAddShift = () => {
    if (setup.shifts.length >= 4) return;
    const hasMorning = setup.shifts.some((s) => s.opening < '15:00');
    const suggested: ShiftDraft = hasMorning
      ? { opening: '18:00', closing: '23:00' }
      : { opening: '11:00', closing: '15:00' };
    updateShifts([...setup.shifts, suggested]);
  };

  const syncBandDraftsToSetup = (nextDrafts: DistanceBandDraft[]) => {
    setBandDrafts(nextDrafts);
    setSetup((prev) => ({
      ...prev,
      distanceBands: nextDrafts.map(({ minDistanceMeters, maxDistanceMeters, feeCents }) => ({
        minDistanceMeters,
        maxDistanceMeters,
        feeCents,
      })),
    }));
  };

  const handleAddBand = () => {
    if (bandDrafts.length >= 5) return;
    const last = bandDrafts[bandDrafts.length - 1];
    const nextMin = last ? Math.min(99_000, last.maxDistanceMeters) : 0;
    const nextMax = Math.min(100_000, nextMin + 3000);
    const nextFee = last ? last.feeCents + 300 : 500;
    syncBandDraftsToSetup([
      ...bandDrafts,
      {
        minKmText: kmToText(nextMin),
        maxKmText: kmToText(nextMax),
        feeText: centsToText(nextFee),
        minDistanceMeters: nextMin,
        maxDistanceMeters: nextMax,
        feeCents: nextFee,
      },
    ]);
  };

  const handleFinalSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isHydrated || isLoading || authState !== 'ready' || !draftUserId) return;
    if (draftConflict.current) {
      setError('Recarregue a configuração mais recente antes de criar a loja.');
      return;
    }
    if (setup.delivery && setup.deliveryMode === 'distance_band' && !storeCoordinates) {
      setError('Volte à etapa 2 e confirme o pino da loja no mapa para usar entregas por faixa de distância.');
      return;
    }
    const validSetup = buildValidSetupForPayload(true);
    if (!validSetup) {
      setError('Revise os dias, turnos (sem sobreposição), formas de receber pedidos, faixas/bairro e pagamentos.');
      return;
    }
    const submitEpoch = sessionEpochRef.current;
    setIsLoading(true);
    setError(null);

    try {
      const session = await getSupabaseBrowserClient()?.auth.getSession();
      const identity = session?.data.session;
      if (identity?.user.id !== draftUserId || submitEpoch !== sessionEpochRef.current) return;
      const payload = {
        setup: validSetup,
        tenant: {
          name: tenantName.trim(),
          slug: tenantSlug.trim(),
          document: tenantDocument.trim() || undefined,
        },
        store: {
          name: storeName.trim(),
          slug: storeSlug.trim(),
          ...(publicSlug.trim() && validateStorePublicSlug(publicSlug.trim()).valid
            ? { publicSlug: publicSlug.trim().toLowerCase().replace(/-+$/g, '') }
            : {}),
          phone: storePhone.trim(),
          address: {
            street: street.trim(),
            number: number.trim(),
            zipCode: zipCode.replace(/\D/g, ''),
            neighborhood: storeNeighborhood.trim(),
            city: storeCity.trim(),
            state: storeState.trim().toUpperCase().slice(0, 2),
            ...(storeCoordinates ? { latitude: storeCoordinates.latitude, longitude: storeCoordinates.longitude } : {}),
          },
        },
      };

      const response: any = await apiClient('/onboarding', {
        method: 'POST',
        token: identity.access_token,
        body: JSON.stringify(payload),
      });
      if (submitEpoch !== sessionEpochRef.current) return;

      completedRef.current = true;
      localStorage.setItem('saas_tenant_id', response.tenant.id);
      localStorage.setItem('saas_tenant_name', response.tenant.name);
      localStorage.setItem('saas_tenant_slug', response.tenant.slug);
      localStorage.setItem('saas_store_id', response.store.id);
      localStorage.setItem('saas_store_name', response.store.name);
      localStorage.setItem('saas_store_slug', response.store.slug);
      clearForeignOnboardingDrafts(null);

      router.push('/dashboard?onboarding=done');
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

  React.useEffect(() => {
    const candidate = publicSlug.trim().toLowerCase().replace(/-+$/g, '');
    if (authState !== 'ready' || !candidate) {
      setCheckingPublicSlug(false);
      setPublicSlugAvailability(null);
      return;
    }
    const local = validateStorePublicSlug(candidate);
    if (!local.valid) {
      setCheckingPublicSlug(false);
      setPublicSlugAvailability({
        slug: candidate,
        available: false,
        reason: local.reason,
        message: local.message,
        suggestions: [],
      });
      return;
    }
    let cancelled = false;
    setCheckingPublicSlug(true);
    const timer = setTimeout(async () => {
      try {
        const session = await getSupabaseBrowserClient()?.auth.getSession();
        const token = session?.data.session?.access_token;
        if (!token || cancelled) return;
        const res = await apiClient<StorePublicSlugAvailabilityResponse>(
          `/onboarding/public-link/availability?slug=${encodeURIComponent(candidate)}`,
          { token },
        );
        if (!cancelled) {
          setPublicSlugAvailability(res);
          setCheckingPublicSlug(false);
        }
      } catch {
        if (!cancelled) {
          setCheckingPublicSlug(false);
          setPublicSlugAvailability(null);
        }
      }
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [authState, publicSlug]);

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
                    Usaremos este nome para organizar sua conta.
                  </p>
                </div>

                <div>
                  <Label htmlFor="publicSlug">
                    Link do seu cardápio
                  </Label>
                  <div className="flex items-center rounded-md border border-input bg-background focus-within:ring-2 focus-within:ring-ring">
                    <span className="px-2.5 py-2 text-xs text-muted-foreground border-r border-input bg-muted/40 whitespace-nowrap select-none shrink-0 rounded-l-md">
                      {storefrontHostPrefix}
                    </span>
                    <Input
                      id="publicSlug"
                      placeholder="xequemate"
                      autoComplete="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      value={publicSlug}
                      onChange={(e) => {
                        setPublicSlugEdited(true);
                        setPublicSlug(sanitizeStorePublicSlugDraft(e.target.value));
                      }}
                      className="border-0 shadow-none focus-visible:ring-0 min-w-0 text-sm"
                    />
                  </div>
                  <div className="min-h-[1.25rem] mt-1 text-xs">
                    {checkingPublicSlug && (
                      <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                        <Loader2 className="h-3 w-3 animate-spin" />
                        Verificando disponibilidade...
                      </span>
                    )}
                    {!checkingPublicSlug && publicSlug.trim() && publicSlugAvailability && (
                      <div className="space-y-1">
                        <span
                          className={
                            publicSlugAvailability.available
                              ? 'inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400 font-medium'
                              : 'inline-flex items-center gap-1.5 text-destructive font-medium'
                          }
                        >
                          {publicSlugAvailability.available ? (
                            <CheckCircle2 className="h-3 w-3 shrink-0" />
                          ) : (
                            <XCircle className="h-3 w-3 shrink-0" />
                          )}
                          {publicSlugAvailability.message}
                        </span>
                        {!publicSlugAvailability.available && publicSlugAvailability.suggestions.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-muted-foreground">Você pode escolher uma sugestão ou receber um endereço disponível automaticamente:</span>
                            {publicSlugAvailability.suggestions.map((suggestion) => (
                              <button
                                key={suggestion}
                                type="button"
                                onClick={() => {
                                  setPublicSlugEdited(true);
                                  setPublicSlug(suggestion);
                                }}
                                className="px-2 py-0.5 rounded-full border border-border bg-muted/50 hover:bg-muted text-foreground"
                              >
                                {suggestion}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                    {!checkingPublicSlug && !publicSlug.trim() && (
                      <span className="text-muted-foreground">
                        Se deixar em branco, criaremos um endereço curto automaticamente.
                      </span>
                    )}
                  </div>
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

                <div className="grid gap-3 sm:grid-cols-2">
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
                </div>

                {/* Busca rápida de endereço com autocomplete */}
                <div className="relative space-y-1.5 border-t border-border pt-3">
                  <Label htmlFor="addressSearch">Pesquisar endereço (opcional)</Label>
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      id="addressSearch"
                      type="search"
                      placeholder="Digite rua, número ou ponto de referência…"
                      value={addressQuery}
                      onChange={(e) => setAddressQuery(e.target.value)}
                      onFocus={() => { if (suggestions.length > 0) setAutocompleteOpen(true); }}
                      className="pl-9"
                      autoComplete="off"
                    />
                  </div>
                  {searchingAddress && <p className="text-xs text-muted-foreground">Buscando endereços…</p>}
                  {autocompleteOpen && suggestions.length > 0 && (
                    <ul
                      role="listbox"
                      aria-label="Sugestões de endereço"
                      className="z-20 max-h-56 overflow-y-auto rounded-lg border border-border bg-card shadow-lg divide-y divide-border"
                    >
                      {suggestions.map((item, idx) => (
                        <li key={item.suggestionId || `${item.label}-${idx}`}>
                          <button
                            type="button"
                            className="flex w-full items-start gap-2 px-3 py-2.5 text-left text-sm hover:bg-muted/60"
                            onClick={() => handleSelectSuggestion(item)}
                          >
                            <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                            <span className="break-words">{item.label}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {/* CEP primeiro + Número para poupar preenchimento manual */}
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <Label htmlFor="cep" required>CEP</Label>
                    <Input
                      id="cep"
                      inputMode="numeric"
                      required
                      pattern="[0-9]{5}-?[0-9]{3}"
                      value={zipCode}
                      onChange={(e) => setZipCode(e.target.value)}
                      placeholder="00000-000"
                    />
                    <p className="mt-1 text-xs text-muted-foreground">
                      {cepNotice || 'Digite o CEP para preencher automaticamente — depois informe o número.'}
                    </p>
                  </div>
                  <div>
                    <Label htmlFor="number" required>Número</Label>
                    <Input
                      id="number"
                      required
                      placeholder="Ex: 120"
                      value={number}
                      onChange={(e) => {
                        userDraggedPinRef.current = false;
                        setNumber(e.target.value);
                      }}
                    />
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <Label htmlFor="street" required>Rua</Label>
                    <Input id="street" required value={street} onChange={(e) => setStreet(e.target.value)} />
                  </div>
                  <div>
                    <Label htmlFor="neighborhood" required>Bairro</Label>
                    <Input id="neighborhood" required value={storeNeighborhood} onChange={(e) => setStoreNeighborhood(e.target.value)} />
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-3">
                  <div className="col-span-2">
                    <Label htmlFor="storeCity" required>Cidade</Label>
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
                    <Label htmlFor="storeState" required>UF</Label>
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

                <StorePinMap
                  coordinates={storeCoordinates}
                  onChange={(coords) => {
                    userDraggedPinRef.current = true;
                    setStoreCoordinates(coords);
                  }}
                  recentering={geocodingMap}
                  onRecenter={() => {
                    userDraggedPinRef.current = false;
                    void triggerGeocode({
                      street,
                      number,
                      neighborhood: storeNeighborhood,
                      city: storeCity,
                      state: storeState,
                      zipCode: zipCode.replace(/\D/g, ''),
                    });
                  }}
                />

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
                <fieldset className="space-y-3">
                  <legend className="font-semibold mb-2">Quando sua loja abre?</legend>
                  <div className="flex flex-wrap gap-2">
                    {['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'].map((day, i) => (
                      <label key={day} className="flex items-center gap-2 rounded-lg border border-border px-3 min-h-11 text-sm">
                        <input
                          type="checkbox"
                          checked={setup.days.includes(i)}
                          onChange={(e) =>
                            setSetup((v) => ({
                              ...v,
                              days: e.target.checked ? [...v.days, i] : v.days.filter((d) => d !== i),
                            }))
                          }
                        />
                        {day}
                      </label>
                    ))}
                  </div>

                  <div className="space-y-2.5">
                    {setup.shifts.map((shift, idx) => (
                      <div key={idx} className="rounded-lg border border-border p-3 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-muted-foreground">Turno {idx + 1}</span>
                          {setup.shifts.length > 1 && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => updateShifts(setup.shifts.filter((_, i) => i !== idx))}
                              className="h-7 px-2 text-xs gap-1"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              Remover
                            </Button>
                          )}
                        </div>
                        <div className="grid grid-cols-2 gap-3">
                          <div>
                            <Label htmlFor={idx === 0 ? 'open' : `open-${idx}`}>Abre às</Label>
                            <Input
                              id={idx === 0 ? 'open' : `open-${idx}`}
                              type="time"
                              required
                              value={shift.opening}
                              onChange={(e) => {
                                const next = setup.shifts.map((s, i) => (i === idx ? { ...s, opening: e.target.value } : s));
                                updateShifts(next);
                              }}
                            />
                          </div>
                          <div>
                            <Label htmlFor={idx === 0 ? 'close' : `close-${idx}`}>Fecha às</Label>
                            <Input
                              id={idx === 0 ? 'close' : `close-${idx}`}
                              type="time"
                              required
                              value={shift.closing}
                              onChange={(e) => {
                                const next = setup.shifts.map((s, i) => (i === idx ? { ...s, closing: e.target.value } : s));
                                updateShifts(next);
                              }}
                            />
                          </div>
                        </div>
                        {shift.opening && shift.closing && shift.closing < shift.opening && (
                          <p className="text-xs font-medium text-primary">
                            Turno atravessa a meia-noite: abre às {shift.opening} e fecha às {shift.closing} do dia seguinte.
                          </p>
                        )}
                      </div>
                    ))}
                    {setup.shifts.length < 4 && (
                      <Button type="button" size="sm" variant="outline" onClick={handleAddShift} className="gap-1.5">
                        <Plus className="h-4 w-4" />
                        Adicionar turno
                      </Button>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Os turnos acima serão aplicados aos dias marcados. Você pode personalizar horários diferentes por dia depois no painel.
                  </p>
                </fieldset>

                <fieldset className="space-y-3 border-t border-border pt-3">
                  <legend className="font-semibold">Como recebe pedidos?</legend>
                  <label className="flex items-center gap-2 min-h-11">
                    <input
                      type="checkbox"
                      checked={setup.pickup}
                      onChange={(e) => setSetup((v) => ({ ...v, pickup: e.target.checked }))}
                    />
                    Retirada na loja
                  </label>
                  <label className="flex items-center gap-2 min-h-11">
                    <input
                      type="checkbox"
                      checked={setup.delivery}
                      onChange={(e) => setSetup((v) => ({ ...v, delivery: e.target.checked }))}
                    />
                    Entregas
                  </label>

                  {setup.delivery && (
                    <div className="space-y-3 rounded-xl border border-border bg-muted/20 p-3">
                      <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Modelo de entrega">
                        <button
                          type="button"
                          role="radio"
                          aria-checked={setup.deliveryMode === 'neighborhood'}
                          onClick={() => setSetup((v) => ({ ...v, deliveryMode: 'neighborhood' }))}
                          className={`rounded-lg border px-3 py-2 text-sm font-medium transition-colors ${
                            setup.deliveryMode === 'neighborhood'
                              ? 'border-primary bg-primary/10 text-primary'
                              : 'border-border bg-card text-foreground'
                          }`}
                        >
                          Por bairro
                        </button>
                        <button
                          type="button"
                          role="radio"
                          aria-checked={setup.deliveryMode === 'distance_band'}
                          onClick={() => setSetup((v) => ({ ...v, deliveryMode: 'distance_band' }))}
                          className={`rounded-lg border px-3 py-2 text-sm font-medium transition-colors ${
                            setup.deliveryMode === 'distance_band'
                              ? 'border-primary bg-primary/10 text-primary'
                              : 'border-border bg-card text-foreground'
                          }`}
                        >
                          Por faixa de distância
                        </button>
                      </div>

                      {setup.deliveryMode === 'neighborhood' ? (
                        <div className="grid gap-3 sm:grid-cols-2">
                          <div>
                            <Label htmlFor="deliveryNeighborhood" required>Primeiro bairro atendido</Label>
                            <Input
                              id="deliveryNeighborhood"
                              required
                              maxLength={100}
                              value={setup.neighborhood}
                              onChange={(e) => setSetup((v) => ({ ...v, neighborhood: e.target.value }))}
                            />
                          </div>
                          <div>
                            <Label htmlFor="fee" required>Taxa de entrega (R$)</Label>
                            <Input
                              id="fee"
                              type="text"
                              inputMode="decimal"
                              required
                              placeholder="0,00"
                              value={feeText}
                              onChange={(e) => {
                                const raw = e.target.value.replace(/[^\d.,]/g, '');
                                setFeeText(raw);
                                setSetup((v) => ({ ...v, feeCents: parseBrlToCents(raw) }));
                              }}
                              onBlur={() => setFeeText(centsToText(setup.feeCents))}
                            />
                          </div>
                        </div>
                      ) : (
                        <div className="space-y-3">
                          {!storeCoordinates ? (
                            <div role="alert" className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs space-y-2">
                              <p>Para configurar entregas por faixa de distância, confirme primeiro a posição da sua loja no mapa na Etapa 2.</p>
                              <Button type="button" size="sm" variant="outline" onClick={() => setStep(2)}>
                                Voltar à etapa 2 para marcar no mapa
                              </Button>
                            </div>
                          ) : (
                            <p className="text-xs text-muted-foreground">
                              Centro de referência: pino confirmado na Etapa 2 ({storeCoordinates.latitude.toFixed(4)}, {storeCoordinates.longitude.toFixed(4)}).
                            </p>
                          )}

                          <div className="space-y-2.5">
                            {bandDrafts.map((band, idx) => (
                              <div key={idx} className="rounded-lg border border-border bg-card p-3 space-y-2">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-xs font-semibold text-muted-foreground">Faixa {idx + 1}</span>
                                  {bandDrafts.length > 1 && (
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      onClick={() => syncBandDraftsToSetup(bandDrafts.filter((_, i) => i !== idx))}
                                      className="h-7 px-2 text-xs gap-1"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                      Remover
                                    </Button>
                                  )}
                                </div>
                                <div className="grid grid-cols-3 gap-2">
                                  <div>
                                    <Label htmlFor={`band-min-${idx}`} required>De (km)</Label>
                                    <Input
                                      id={`band-min-${idx}`}
                                      type="text"
                                      inputMode="decimal"
                                      required
                                      value={band.minKmText}
                                      onChange={(e) => {
                                        const raw = e.target.value.replace(/[^\d.,]/g, '');
                                        const next = bandDrafts.map((b, i) =>
                                          i === idx ? { ...b, minKmText: raw, minDistanceMeters: parseKmToMeters(raw) } : b,
                                        );
                                        syncBandDraftsToSetup(next);
                                      }}
                                    />
                                  </div>
                                  <div>
                                    <Label htmlFor={`band-max-${idx}`} required>Até (km)</Label>
                                    <Input
                                      id={`band-max-${idx}`}
                                      type="text"
                                      inputMode="decimal"
                                      required
                                      value={band.maxKmText}
                                      onChange={(e) => {
                                        const raw = e.target.value.replace(/[^\d.,]/g, '');
                                        const next = bandDrafts.map((b, i) =>
                                          i === idx ? { ...b, maxKmText: raw, maxDistanceMeters: parseKmToMeters(raw) } : b,
                                        );
                                        syncBandDraftsToSetup(next);
                                      }}
                                    />
                                  </div>
                                  <div>
                                    <Label htmlFor={`band-fee-${idx}`} required>Taxa (R$)</Label>
                                    <Input
                                      id={`band-fee-${idx}`}
                                      type="text"
                                      inputMode="decimal"
                                      required
                                      value={band.feeText}
                                      onChange={(e) => {
                                        const raw = e.target.value.replace(/[^\d.,]/g, '');
                                        const next = bandDrafts.map((b, i) =>
                                          i === idx ? { ...b, feeText: raw, feeCents: parseBrlToCents(raw) } : b,
                                        );
                                        syncBandDraftsToSetup(next);
                                      }}
                                      onBlur={() => {
                                        const next = bandDrafts.map((b, i) =>
                                          i === idx ? { ...b, feeText: centsToText(b.feeCents) } : b,
                                        );
                                        setBandDrafts(next);
                                      }}
                                    />
                                  </div>
                                </div>
                              </div>
                            ))}
                            {bandDrafts.length < 5 && (
                              <Button type="button" size="sm" variant="outline" onClick={handleAddBand} className="gap-1.5">
                                <Plus className="h-4 w-4" />
                                Adicionar faixa
                              </Button>
                            )}
                          </div>
                        </div>
                      )}

                      <p className="text-xs text-muted-foreground">
                        Precisa de polígonos desenhados no mapa, áreas de exclusão ou regras avançadas? Você poderá personalizar tudo depois em <strong>Configurações → Áreas de Entrega</strong>.
                      </p>
                    </div>
                  )}
                </fieldset>

                <fieldset className="space-y-2 border-t border-border pt-3">
                  <legend className="font-semibold">Como seus clientes pagam?</legend>
                  {([
                    ['cash', 'Dinheiro'],
                    ['card', 'Cartão na entrega ou retirada'],
                    ['pix', 'Pix no recebimento'],
                  ] as const).map(([key, label]) => (
                    <label key={key} className="flex items-center gap-2 min-h-11">
                      <input
                        type="checkbox"
                        checked={setup[key]}
                        onChange={(e) => setSetup((v) => ({ ...v, [key]: e.target.checked }))}
                      />
                      {label}
                    </label>
                  ))}
                  <p className="text-xs text-muted-foreground">Pagamentos online podem ser configurados posteriormente.</p>
                </fieldset>

                <div className="flex flex-col-reverse gap-2 sm:flex-row">
                  <Button type="button" variant="outline" disabled={isLoading} onClick={() => setStep(2)}>Voltar</Button>
                  <Button type="submit" variant="primary" className="flex-1 min-h-11" isLoading={isLoading} disabled={savingDraft || authState !== 'ready' || isLoading}>
                    Criar loja e acessar painel
                  </Button>
                </div>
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
